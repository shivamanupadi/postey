/**
 * Postey inbound worker - Email Routing handler.
 *
 * A zone's catch-all (or per-address rules) routes here. Every delivery
 * stamps the domain's receiving_seen_at - that is how Postey knows
 * receiving works. Then:
 *  1. Postey's own receiving test email is dropped.
 *  2. Mail to a REGISTERED inbox address (inbox_addresses) is parsed, stored
 *     (metadata in D1, body in R2), threaded to the outbound message it
 *     replies to via References headers, and announced with an
 *     email.reply.received webhook.
 *  3. Everything else is rejected so senders learn the mailbox is unattended.
 */
import PostalMime from 'postal-mime';
import {
  blockPatterns,
  fanOutWebhook,
  fileArrival,
  fileMail,
  filesJson,
  indexMessage,
  isMemberMailbox,
  mayAutoReply,
  newId,
  notifyInboxHub,
  plainText,
  refreshThread,
  replyThreadHeaders,
  snippetOf,
  wakeHub,
  type MailFilter,
  type WebhookEvent,
  type WebhookJob,
} from '@postey/shared';

type Bindings = {
  DB: D1Database;
  BODIES: R2Bucket;
  ENVIRONMENT: string;
  /** Dashboard worker's live-updates hub; absent until the wizard updates both workers. */
  INBOX_HUB?: DurableObjectNamespace;
  /** Producer on the events queue for webhook jobs (see @postey/shared). */
  WEBHOOKS?: Queue<WebhookJob>;
};

/** The registered address the mail lands in. `mailbox` is that address
 *  itself: mail to alex+shop@ is in alex@, and everything that asks "whose
 *  mailbox is this" must ask about alex@. */
interface Mailbox {
  id: string;
  domain_id: string;
  mailbox: string;
}

/** Email Routing's own per-message limit. */
const MAX_RAW_BYTES = 25 * 1024 * 1024;
/** Attachments stored per message (inbox/<id>/att/0..19). */
const MAX_ATTACHMENTS = 20;

export default {
  async email(
    message: ForwardableEmailMessage,
    env: Bindings,
    ctx: ExecutionContext
  ): Promise<void> {
    const to = message.to.toLowerCase();
    const from = message.from.toLowerCase();
    const [localPart, toDomain] = [to.split('@')[0], to.split('@')[1]];

    /* Any mail Email Routing hands us for a domain proves that domain's
     * MX -> routing -> catch-all (or rule) -> worker path. Stamp it before
     * anything else, so a rejected or dropped message still counts. */
    ctx.waitUntil(markReceiving(env, toDomain));

    /* Postey's receiving test email (lib/probe.ts in the api worker): sent
     * to a real inbox address with an X-Postey-Probe header, or to
     * postey-probe@ when the domain has none. Infrastructure, not inbox:
     * drop it - but only when the nonce is one Postey sent, so a forged
     * header can't make real mail vanish. Never rejected, so a bounce
     * can't advertise the scheme. */
    if (localPart.startsWith('postey-probe')) return;
    const probeNonce = message.headers.get('x-postey-probe');
    if (probeNonce && (await isOurProbe(env, toDomain, probeNonce))) return;

    /* support+billing@ lands in support@ when there is no exact address.
     * A query error must throw, not read as "no such address": rejecting is
     * a permanent bounce, while a thrown error lets the sender retry. */
    const findAddress = (local: string) =>
      env.DB.prepare(
        `SELECT a.id, a.domain_id, lower(a.local_part || '@' || d.name) AS mailbox
         FROM inbox_addresses a
         JOIN domains d ON d.id = a.domain_id
         WHERE d.name = ? AND a.local_part = ?`
      )
        .bind(toDomain, local)
        .first<Mailbox>();
    let address = await findAddress(localPart);
    if (!address && localPart.includes('+')) address = await findAddress(localPart.split('+')[0]);
    if (!address) {
      message.setReject('This address is not monitored');
      return;
    }

    try {
      await storeInbound(message, env, ctx, { to, from, address });
    } catch (err) {
      // Never setReject here: it is a permanent SMTP error, so a D1 or R2
      // blip would bounce real mail for good. Throwing leaves the message
      // undelivered as a handler failure instead, which the sending server
      // can retry.
      console.error('inbound store failed:', err);
      throw err;
    }
  },
};

async function storeInbound(
  message: ForwardableEmailMessage,
  env: Bindings,
  ctx: ExecutionContext,
  meta: { to: string; from: string; address: Mailbox }
): Promise<void> {
  /* Email Routing caps messages at 25 MiB; anything claiming more is
   * refused before it's buffered and parsed in the worker's memory. */
  if (message.rawSize > MAX_RAW_BYTES) {
    message.setReject('Message too large (limit 25 MB)');
    return;
  }
  const parsed = await PostalMime.parse(message.raw);
  const now = Date.now();
  const id = newId('inb');

  /* A sending server that retries after a lost acknowledgement delivers the
   * same Message-ID again: keep one copy. */
  if (parsed.messageId) {
    const dup = await env.DB.prepare(
      'SELECT 1 AS ok FROM inbox_messages WHERE message_id_header = ? AND address_id = ? LIMIT 1'
    )
      .bind(parsed.messageId, meta.address.id)
      .first<{ ok: number }>();
    if (dup) return;
  }

  const text = parsed.text ?? null;
  const html = parsed.html ?? null;
  // The From header's address; the envelope sender (meta.from) is checked
  // alongside it, since forwarders rewrite one or the other.
  const senderHeader = parsed.from?.address?.toLowerCase() ?? meta.from;
  const snippet = snippetOf(text, html);

  /* Thread to the outbound send this replies to: any id in References /
   * In-Reply-To that matches a provider_message_id we recorded. */
  /* In-Reply-To first, then References newest-first: References lists the
   * thread oldest-first, so in a long thread the recent ids - the likeliest
   * to be ours - would otherwise be the ones cut by the limit of 10. */
  const refIds = [
    ...(parsed.inReplyTo ? [parsed.inReplyTo] : []),
    ...(parsed.references ? parsed.references.split(/\s+/).reverse() : []),
  ]
    .map((r) => r.trim())
    .filter(Boolean)
    .slice(0, 10);
  let parentId: string | null = null;
  // The thread root: the parent's thread if this is a reply, else this mail.
  let threadId = id;
  // One indexed lookup per table for every form of every reference (with
  // and without angle brackets). The earliest reference that matches wins,
  // so In-Reply-To beats older References. A match on our own send sets the
  // parent; a match on earlier received mail (a follow-up, a reply-all)
  // joins that thread.
  const forms = refIds.map((ref) => {
    const bare = ref.replace(/^<|>$/g, '');
    return [ref, `<${bare}>`, bare];
  });
  const keys = [...new Set(forms.flat())];
  if (keys.length) {
    const marks = keys.map(() => '?').join(', ');
    const [sent, received] = await Promise.all([
      /* Only sends from this domain whose recipients include the sender.
       * Message-IDs travel in every copy of a mail (forwards, leaks), so
       * matching any of them let anyone put mail into a thread - and into
       * the reply webhook's message_id, which integrations act on. */
      env.DB.prepare(
        `SELECT m.id, m.thread_id, m.provider_message_id AS ref FROM messages m
         WHERE m.provider_message_id IN (${marks}) AND m.domain_id = ?
           AND EXISTS (SELECT 1 FROM message_recipients r
                       WHERE r.message_id = m.id AND r.address IN (?, ?))`
      )
        .bind(...keys, meta.address.domain_id, senderHeader, meta.from)
        .all<{ id: string; thread_id: string | null; ref: string }>(),
      env.DB.prepare(
        `SELECT id, thread_id, message_id_header AS ref FROM inbox_messages
         WHERE message_id_header IN (${marks}) AND address_id = ?`
      )
        .bind(...keys, meta.address.id)
        .all<{ id: string; thread_id: string | null; ref: string }>(),
    ]);
    for (const f of forms) {
      const out = sent.results.find((h) => f.includes(h.ref));
      if (out) {
        parentId = out.id;
        threadId = out.thread_id ?? out.id;
        break;
      }
      const inb = received.results.find((h) => f.includes(h.ref));
      if (inb) {
        threadId = inb.thread_id ?? inb.id;
        break;
      }
    }
  }

  /* Attachments: blobs as separate R2 objects, manifest in the body JSON -
   * the same layout the send worker uses for outbound mail. Email Routing
   * caps messages at 25MB, so no extra size policing here. */
  const attachments: {
    key: string;
    filename: string;
    type: string;
    size: number;
    disposition: string;
    content_id: string | null;
  }[] = [];
  const parts = parsed.attachments ?? [];
  if (parts.length > MAX_ATTACHMENTS) {
    // The manifest stays bounded; say so rather than dropping them silently.
    console.warn(
      `inbound ${id}: kept the first ${MAX_ATTACHMENTS} of ${parts.length} attachments`,
      parsed.messageId
    );
  }
  for (const [i, att] of parts.entries()) {
    if (i >= MAX_ATTACHMENTS) break;
    const key = `inbox/${id}/att/${i}`;
    const content =
      typeof att.content === 'string' ? new TextEncoder().encode(att.content) : att.content;
    try {
      await env.BODIES.put(key, content, {
        httpMetadata: { contentType: att.mimeType || 'application/octet-stream' },
      });
      attachments.push({
        key,
        filename: att.filename || `attachment-${i + 1}`,
        type: att.mimeType || 'application/octet-stream',
        size: content.byteLength,
        disposition: att.disposition === 'inline' ? 'inline' : 'attachment',
        content_id: att.contentId?.replace(/^<|>$/g, '') ?? null,
      });
    } catch (err) {
      /* Storing the mail without one of its attachments would hand the
       * webhook an incomplete set with nothing to say so. Fail instead: the
       * sending server retries the whole message. */
      console.error(`inbound ${id}: attachment ${i} store failed`, err);
      await env.BODIES.delete(attachments.map((a) => a.key)).catch(() => undefined);
      throw err;
    }
  }

  const bodyKey = `inbox/${id}.json`;
  // Headers are kept for "Show original", bounded so a hostile mail can't
  // make every read of its body slow.
  const headers: [string, string][] = [];
  let headerSize = 0;
  for (const h of parsed.headers ?? []) {
    headerSize += h.key.length + h.value.length;
    if (headerSize > 64_000) break;
    headers.push([h.key, h.value]);
  }
  await env.BODIES.put(bodyKey, JSON.stringify({ html, text, attachments, headers }));

  const fromEmail = parsed.from?.address?.toLowerCase() ?? meta.from;
  const subject = parsed.subject ?? '(no subject)';
  const toList = addressList(parsed.to);
  const ccList = addressList(parsed.cc);
  const files = filesJson(attachments);
  // Replies go to Reply-To when the sender set one (contact forms, help
  // desks, noreply@ senders).
  const replyTo = parsed.replyTo?.find((a) => a.address)?.address?.toLowerCase() ?? null;
  /* What the people who can open this mailbox asked for: their filters, and
   * senders they blocked or reported. Never holds up storing the mail: if
   * it can't be read, the mail goes to the Inbox. */
  const rules = await mailboxRules(env, meta.address, [fromEmail, meta.from]).catch((err) => {
    console.error(`inbound ${id}: reading filters failed`, err);
    return { filters: [], blocked: null, viewers: [] };
  });
  const filing = fileMail(rules.filters, rules.blocked, {
    from: fromEmail,
    fromName: parsed.from?.name || null,
    to: [meta.to, ...toList, ...ccList].join(' '),
    subject,
    hasFile: files !== null,
  });

  /* The row goes in only if no copy with the same Message-ID is stored for
   * this address: two concurrent retries of one message can both pass the
   * check above, and only one inserts here. The conversation's list row is
   * updated in the same transaction. */
  const messageIdHeader = parsed.messageId ?? null;
  let inserted = true;
  try {
    const [res] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO inbox_messages (id, thread_id, address_id, domain_id, from_email, from_name, to_email,
           subject, snippet, body_r2_key, message_id_header, references_header,
           reply_to_message_id, reply_to_email, to_json, cc_json, files_json, read_at, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ? IS NULL OR NOT EXISTS (
           SELECT 1 FROM inbox_messages WHERE message_id_header = ? AND address_id = ?
         )`
      ).bind(
        id,
        threadId,
        meta.address.id,
        meta.address.domain_id,
        fromEmail,
        parsed.from?.name || null,
        meta.to,
        subject,
        snippet || null,
        bodyKey,
        messageIdHeader,
        parsed.references?.trim().slice(0, 4000) || null,
        parentId,
        replyTo && replyTo !== fromEmail ? replyTo : null,
        toList.length ? JSON.stringify(toList) : null,
        ccList.length ? JSON.stringify(ccList) : null,
        files,
        // Mail a person asked never to see doesn't ask for their attention.
        filing.read || filing.folder === 'trash' ? now : null,
        now,
        messageIdHeader,
        messageIdHeader,
        meta.address.id
      ),
      ...refreshThread(env.DB, threadId, meta.address.id),
      fileArrival(
        env.DB,
        { id, threadId, addressId: meta.address.id, from: fromEmail },
        filing,
        now
      ),
    ]);
    inserted = (res.meta.changes ?? 0) > 0;
  } catch (err) {
    // Nothing points at the objects written above; don't leave them behind.
    await env.BODIES.delete([bodyKey, ...attachments.map((a) => a.key)]).catch(() => undefined);
    throw err;
  }
  if (!inserted) {
    // A concurrent delivery of the same message stored it first.
    await env.BODIES.delete([bodyKey, ...attachments.map((a) => a.key)]).catch(() => undefined);
    return;
  }

  // Open dashboard tabs refresh their inbox; never blocks storing the mail.
  ctx.waitUntil(
    notifyInboxHub(env.INBOX_HUB, {
      type: 'inbox.message',
      id,
      address_id: meta.address.id,
      thread_id: threadId,
    })
  );

  /* Search and contacts. If this fails, the hub indexes the mail later (it
   * picks up every message without indexed_at). */
  ctx.waitUntil(
    env.DB.batch([
      ...indexMessage(
        env.DB,
        {
          table: 'inbox_messages',
          id,
          threadId,
          addressId: meta.address.id,
          subject,
          sender: `${parsed.from?.name ?? ''} ${fromEmail}`,
          recipients: [meta.to, ...toList, ...ccList].join(' '),
          body: [plainText(text, html), ...attachments.map((a) => a.filename)].join(' '),
        },
        now
      ),
      // Someone they already know wrote: keep "last email" right, and learn
      // the name if we only had an address.
      env.DB.prepare(
        `UPDATE mail_contacts SET last_at = ?, emails = emails + 1, name = COALESCE(name, ?)
         WHERE email = ? AND user_id IN (SELECT value FROM json_each(?))`
      ).bind(now, parsed.from?.name || null, fromEmail, JSON.stringify(rules.viewers)),
    ]).catch((err) => console.error(`inbound ${id}: indexing failed`, err))
  );

  if (filing.folder === 'inbox' || filing.folder === 'archive') {
    ctx.waitUntil(
      queueAutoReply(env, message, {
        id,
        threadId,
        address: meta.address,
        envelopeFrom: meta.from,
        from: replyTo ?? fromEmail,
        subject,
        messageIdHeader,
        references: parsed.references ?? null,
        now,
      }).catch((err) => console.error(`inbound ${id}: auto-reply failed`, err))
    );
  }

  /* Full-fidelity webhook: receivers get the parsed text (capped) and the
   * attachment manifest inline, so acting on a reply needs no fetch back.
   * html stays behind GET /api/replies/:id - it can be arbitrarily large. */
  const webhookText = text ?? plainText(null, html).replace(/\s+/g, ' ').trim();
  // Mail someone chose to bin (a blocked sender, a filter) isn't announced.
  if (filing.folder === 'trash' || filing.folder === 'spam') return;
  // After the insert, nothing may fail the handler: the mail is stored, so
  // an error here must not turn into a bounce (and a duplicate on resend).
  ctx.waitUntil(
    dispatchReplyWebhook(env, ctx, meta.address.mailbox, {
      reply_id: id,
      from: parsed.from?.address?.toLowerCase() ?? meta.from,
      to: meta.to,
      subject,
      ...(parentId ? { message_id: parentId } : {}),
      text: webhookText.slice(0, 20_000),
      ...(webhookText.length > 20_000 ? { text_truncated: true } : {}),
      attachments: attachments.map((a, index) => ({
        index,
        filename: a.filename,
        type: a.type,
        size: a.size,
      })),
    }).catch((err) => console.error('reply webhook failed:', err))
  );
}

/** Lowercase addresses of a To or Cc header, groups flattened. */
function addressList(
  list: { address?: string; group?: { address?: string }[] }[] | undefined
): string[] {
  const all = (list ?? []).flatMap((a) => (a.group ? a.group : [a]));
  return [
    ...new Set(all.map((a) => a.address?.toLowerCase().trim()).filter((a): a is string => !!a)),
  ].slice(0, 100);
}

/** The filters and blocked senders of everyone who can open this mailbox:
 *  the member it belongs to, or for a shared one the admins and the people
 *  it is shared with. */
async function mailboxRules(
  env: Bindings,
  address: Mailbox,
  senders: string[]
): Promise<{ filters: MailFilter[]; blocked: 'block' | 'spam' | null; viewers: string[] }> {
  const viewers = `SELECT u.id FROM users u
    WHERE (u.role = 'member' AND u.email = ?1)
       OR EXISTS (SELECT 1 FROM inbox_access x WHERE x.address_id = ?2 AND x.user_id = u.id)
       OR (u.role = 'admin' AND NOT EXISTS (SELECT 1 FROM users o WHERE o.email = ?1 AND o.role = 'member'))`;
  const patterns = [...new Set(senders.flatMap(blockPatterns))];
  const [people, filters, blocks] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(viewers).bind(address.mailbox, address.id),
    env.DB.prepare(
      `SELECT from_has, to_has, subject_has, has_file, action FROM mail_filters
       WHERE enabled = 1 AND user_id IN (${viewers}) LIMIT 500`
    ).bind(address.mailbox, address.id),
    env.DB.prepare(
      `SELECT kind FROM mail_blocks WHERE pattern IN (SELECT value FROM json_each(?3))
         AND user_id IN (${viewers})`
    ).bind(address.mailbox, address.id, JSON.stringify(patterns)),
  ]);
  const kinds = blocks.results.map((b) => b.kind);
  return {
    viewers: people.results.map((p) => p.id as string),
    filters: filters.results as unknown as MailFilter[],
    blocked: kinds.includes('block') ? 'block' : kinds.includes('spam') ? 'spam' : null,
  };
}

/**
 * Answers for someone who is away, once per person each time it's turned
 * on. The reply goes into the outbox like any waiting send and the
 * dashboard worker's hub delivers it (this worker can't send mail).
 */
async function queueAutoReply(
  env: Bindings,
  message: ForwardableEmailMessage,
  mail: {
    id: string;
    threadId: string;
    address: Mailbox;
    envelopeFrom: string;
    from: string;
    subject: string;
    messageIdHeader: string | null;
    references: string | null;
    now: number;
  }
): Promise<void> {
  if (!env.INBOX_HUB) return;
  const { address, now } = mail;
  const reply = await env.DB.prepare(
    `SELECT message, run, updated_by FROM mail_autoreply
     WHERE address_id = ? AND enabled = 1 AND message != ''
       AND (starts_at IS NULL OR starts_at <= ?) AND (ends_at IS NULL OR ends_at > ?)`
  )
    .bind(address.id, now, now)
    .first<{ message: string; run: number; updated_by: string | null }>();
  if (!reply) return;
  if (
    !mayAutoReply({
      envelopeFrom: mail.envelopeFrom,
      from: mail.from,
      mailbox: address.mailbox,
      header: (name) => message.headers.get(name),
    })
  )
    return;
  const suppressed = await env.DB.prepare(
    'SELECT 1 AS ok FROM suppressions WHERE address = ? AND (domain_id IS NULL OR domain_id = ?) LIMIT 1'
  )
    .bind(mail.from, address.domain_id)
    .first();
  if (suppressed) return;
  // The insert is the claim: a person is answered once, however fast they write.
  const claim = await env.DB.prepare(
    'INSERT OR IGNORE INTO mail_autoreply_sent (address_id, run, email, created_at) VALUES (?, ?, ?, ?)'
  )
    .bind(address.id, reply.run, mail.from, now)
    .run();
  if (!claim.meta.changes) return;

  const id = newId('msg');
  const subject = `Re: ${mail.subject.replace(/[\r\n\0]+/g, ' ').replace(/^(re:\s*)+/i, '')}`.slice(
    0,
    998
  );
  const bodyKey = `bodies/${id}.json`;
  const escape = (t: string): string =>
    t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  await env.BODIES.put(
    bodyKey,
    JSON.stringify({
      html: `<div style="white-space:pre-wrap">${escape(reply.message)}</div>`,
      text: reply.message,
    })
  );
  const headers = {
    ...(replyThreadHeaders({
      message_id_header: mail.messageIdHeader,
      references_header: mail.references,
    }) ?? {}),
    'Auto-Submitted': 'auto-replied',
    'X-Auto-Response-Suppress': 'All',
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO messages (id, thread_id, domain_id, api_key_id, from_email, to_json, reply_to, subject,
         snippet, body_r2_key, headers_json, status, outbox, scheduled_at, in_reply_to_inbox_id,
         mailbox_id, sent_by, created_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'scheduled', 'auto', ?, ?, ?, ?, ?)`
    ).bind(
      id,
      mail.threadId,
      address.domain_id,
      address.mailbox,
      JSON.stringify([mail.from]),
      address.mailbox,
      subject,
      snippetOf(reply.message, null),
      bodyKey,
      JSON.stringify(headers),
      now,
      mail.id,
      address.id,
      reply.updated_by,
      now
    ),
    env.DB.prepare(
      "INSERT INTO message_recipients (message_id, address, kind, status, updated_at) VALUES (?, ?, 'to', 'queued', ?)"
    ).bind(id, mail.from, now),
    env.DB.prepare(
      "INSERT INTO message_events (id, message_id, event, meta_json, created_at) VALUES (?, ?, 'queued', ?, ?)"
    ).bind(newId('evt'), id, JSON.stringify({ auto_reply_to: mail.id }), now),
    ...refreshThread(env.DB, mail.threadId, address.id),
  ]);
  await wakeHub(env.INBOX_HUB, now);
}

/** True when `nonce` is one of the last test emails Postey sent the domain. */
async function isOurProbe(env: Bindings, domainName: string, nonce: string): Promise<boolean> {
  try {
    const row = await env.DB.prepare(
      `SELECT s.value FROM settings s JOIN domains d ON s.key = 'receiving_probe:' || d.id
       WHERE d.name = ?`
    )
      .bind(domainName)
      .first<{ value: string }>();
    const nonces = row ? ((JSON.parse(row.value) as { nonces?: string[] }).nonces ?? []) : [];
    return nonces.includes(nonce.trim());
  } catch {
    return false;
  }
}

/** Record that mail for this domain reached the worker. Written at most
 *  once a minute per domain, so a burst of mail costs one row write. */
async function markReceiving(env: Bindings, domainName: string): Promise<void> {
  if (!domainName) return;
  const now = Date.now();
  try {
    await env.DB.prepare(
      `UPDATE domains SET receiving_seen_at = ?
       WHERE name = ? AND (receiving_seen_at IS NULL OR receiving_seen_at < ?)`
    )
      .bind(now, domainName, now - 60_000)
      .run();
  } catch (err) {
    console.error('receiving stamp failed:', err);
  }
}

/** email.reply.received webhooks - same fan-out and signing as the send
 *  worker's (fanOutWebhook in @postey/shared). */
async function dispatchReplyWebhook(
  env: Bindings,
  ctx: ExecutionContext,
  mailbox: string,
  data: WebhookEvent['data']
): Promise<void> {
  // A member's own mailbox is private from admins: no webhooks for it.
  // Asked about the mailbox, not the To address: alex+shop@ is alex@'s.
  if (await isMemberMailbox(env.DB, mailbox)) return;
  const payload: WebhookEvent = {
    type: 'email.reply.received',
    created_at: new Date().toISOString(),
    data,
  };
  await fanOutWebhook(env, ctx, payload.type, payload);
}
