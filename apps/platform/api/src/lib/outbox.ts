/**
 * The outbox: every email a person writes is a `messages` row with status
 * 'scheduled' and a time. The hub's alarm delivers it when that time comes:
 * a few seconds later for a normal send (so it can be taken back), at the
 * chosen moment for a scheduled one, at once for an auto-reply.
 *
 * Nothing goes out twice: delivery starts by moving the row from
 * 'scheduled' to 'sending', which only one caller can do, and a row left in
 * 'sending' (the worker stopped mid-send) is never sent again on its own -
 * the nightly sweep marks it failed and says so.
 */
import { newId, notifyInboxHub, refreshThread, type EmailBinding } from '@postey/shared';
import type { Bindings } from '../types';

/** An attachment inside a stored body; `key` is its object in the bucket. */
export interface StoredFile {
  key: string;
  filename: string;
  type: string;
  size: number;
  disposition: string;
  content_id: string | null;
}
export interface StoredBody {
  html: string | null;
  text: string | null;
  attachments?: StoredFile[];
  headers?: [string, string][];
}

export async function loadBody(env: Bindings, key: string | null): Promise<StoredBody> {
  const none: StoredBody = { html: null, text: null };
  if (!key) return none;
  const obj = await env.BODIES.get(key).catch(() => null);
  if (!obj) return none;
  return ((await obj.json().catch(() => null)) as StoredBody | null) ?? none;
}

/** Times a send refused by the rate limit is tried again before it fails. */
const MAX_TRIES = 6;

/** What went wrong, in words the person who pressed Send can act on. */
function plainReason(code: string, message: string): string {
  switch (code) {
    case 'E_DAILY_LIMIT_EXCEEDED':
      return "Cloudflare's daily sending limit is reached. Try again after midnight UTC.";
    case 'E_RATE_LIMIT_EXCEEDED':
      return "Cloudflare's sending rate limit is reached. Try again in a few minutes.";
    case 'E_RECIPIENT_SUPPRESSED':
      return "One of the recipients is on Cloudflare's suppression list, so nobody received it.";
    case 'E_RECIPIENT_NOT_ALLOWED':
      return "Cloudflare doesn't allow sending to one of these recipients on your plan.";
    case 'E_CONTENT_TOO_LARGE':
      return 'The email is too large. Remove an attachment and try again.';
    case 'E_SENDER_NOT_VERIFIED':
    case 'E_SENDER_DOMAIN_NOT_AVAILABLE':
    case 'E_SENDER_DOMAIN_NOT_CONFIGURED':
      return "This domain can't send yet. Check its setup on the Domains page.";
    default:
      return message || 'Cloudflare did not accept the email.';
  }
}

export type SendOutcome =
  | { kind: 'sent' }
  | { kind: 'waiting' }
  | { kind: 'failed'; error: string }
  /** Not ours to send: taken back, already sent, or being sent right now. */
  | { kind: 'skipped' };

interface OutRow {
  id: string;
  thread_id: string;
  mailbox_id: string | null;
  domain_id: string;
  from_email: string;
  from_name: string | null;
  to_json: string;
  cc_json: string | null;
  bcc_json: string | null;
  subject: string;
  headers_json: string | null;
  body_r2_key: string | null;
  outbox: string | null;
  attempts: number;
  sent_by: string | null;
}

const list = (json: string | null): string[] => (json ? (JSON.parse(json) as string[]) : []);

/** Delivers one waiting message. Safe to call at any time, any number of
 *  times, from anywhere. */
export async function deliverWaiting(env: Bindings, id: string): Promise<SendOutcome> {
  const now = Date.now();
  // The claim. A scheduled send is dated when it goes out, not when written.
  const row = await env.DB.prepare(
    `UPDATE messages SET status = 'sending', attempts = attempts + 1, error_code = NULL, error_message = NULL,
       created_at = CASE WHEN outbox = 'later' THEN ?2 ELSE created_at END
     WHERE id = ?1 AND status = 'scheduled'
     RETURNING id, thread_id, mailbox_id, domain_id, from_email, from_name, to_json, cc_json, bcc_json,
       subject, headers_json, body_r2_key, outbox, attempts, sent_by`
  )
    .bind(id, now)
    .first<OutRow>();
  if (!row) return { kind: 'skipped' };

  const to = list(row.to_json);
  const cc = list(row.cc_json);
  const bcc = list(row.bcc_json);
  let mail: Parameters<EmailBinding['send']>[0];
  try {
    if (!env.EMAIL) throw coded('E_NOT_READY', 'This instance needs an update from postey.app.');
    const [ready, blocked] = await env.DB.batch<{ status?: string; address?: string }>([
      env.DB.prepare('SELECT status FROM domains WHERE id = ?').bind(row.domain_id),
      env.DB.prepare(
        `SELECT address FROM suppressions WHERE address IN (SELECT value FROM json_each(?))
           AND (domain_id IS NULL OR domain_id = ?) LIMIT 1`
      ).bind(JSON.stringify([...to, ...cc, ...bcc]), row.domain_id),
    ]);
    if (ready.results[0]?.status !== 'active')
      throw coded('E_DOMAIN_NOT_ACTIVE', `${row.from_email.split('@')[1]} can't send right now.`);
    if (blocked.results[0])
      throw coded('E_SUPPRESSED', `${blocked.results[0].address} is on the suppression list.`);

    const body = await loadBody(env, row.body_r2_key);
    if (!body.html && !body.text) throw coded('E_STORAGE', "The email's text could not be read.");
    const attachments = await Promise.all(
      (body.attachments ?? []).map(async (f) => {
        const obj = await env.BODIES.get(f.key);
        // Sending without a file the person attached would be worse than not sending.
        if (!obj) throw coded('E_STORAGE', `${f.filename} could not be read.`);
        return {
          content: await obj.arrayBuffer(),
          filename: f.filename,
          type: f.type,
          disposition: f.disposition === 'inline' ? 'inline' : 'attachment',
          ...(f.content_id ? { contentId: f.content_id } : {}),
        };
      })
    );
    mail = {
      to,
      ...(cc.length ? { cc } : {}),
      ...(bcc.length ? { bcc } : {}),
      from: row.from_name ? { email: row.from_email, name: row.from_name } : row.from_email,
      subject: row.subject,
      ...(body.html ? { html: body.html } : {}),
      ...(body.text ? { text: body.text } : {}),
      ...(row.headers_json
        ? { headers: JSON.parse(row.headers_json) as Record<string, string> }
        : {}),
      ...(attachments.length ? { attachments } : {}),
    };
  } catch (raw) {
    return fail(env, row, raw);
  }

  let response: { messageId?: string } | undefined;
  try {
    response = await env.EMAIL.send(mail);
  } catch (raw) {
    const code = (raw as { code?: string }).code;
    if (code === 'E_RATE_LIMIT_EXCEEDED' && row.attempts < MAX_TRIES) {
      // Refused outright, so trying again can't send it twice.
      const at = Date.now() + row.attempts * 60_000;
      await env.DB.prepare(
        "UPDATE messages SET status = 'scheduled', scheduled_at = ?, error_code = ? WHERE id = ? AND status = 'sending'"
      )
        .bind(at, code, id)
        .run();
      return { kind: 'waiting' };
    }
    return fail(env, row, raw);
  }

  /* Accepted. From here nothing may report a failure: an error shown after
   * an accepted send invites a second one. */
  const done = Date.now();
  const record = (): Promise<unknown> =>
    env.DB.batch([
      env.DB.prepare(
        "UPDATE messages SET status = 'sent', provider_message_id = ?, sent_at = ?, completed_at = ? WHERE id = ? AND status = 'sending'"
      ).bind(response?.messageId ?? null, done, done, id),
      env.DB.prepare(
        "UPDATE message_recipients SET status = 'sent', updated_at = ? WHERE message_id = ? AND status = 'queued'"
      ).bind(done, id),
      env.DB.prepare(
        "INSERT INTO message_events (id, message_id, event, meta_json, created_at) VALUES (?, ?, 'sent', NULL, ?)"
      ).bind(newId('evt'), id, done),
      env.DB.prepare(
        'INSERT INTO quota_usage (day, sent) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET sent = sent + 1'
      ).bind(new Date(done).toISOString().slice(0, 10)),
      env.DB.prepare('DELETE FROM mail_drafts WHERE message_id = ?').bind(id),
      ...(row.mailbox_id ? refreshThread(env.DB, row.thread_id, row.mailbox_id) : []),
      ...(row.outbox === 'auto' || !row.sent_by
        ? []
        : [
            // Everyone written to becomes a contact, unless they are one.
            env.DB.prepare(
              `INSERT INTO mail_contacts (user_id, email, name, emails, last_at, created_at)
               SELECT u.id, r.value,
                 (SELECT m.from_name FROM inbox_messages m
                  WHERE m.thread_id = ?4 AND m.from_email = r.value AND m.from_name != ''
                  ORDER BY m.created_at DESC LIMIT 1),
                 1, ?2, ?2
               FROM users u, json_each(?3) r WHERE u.email = ?1
               ON CONFLICT(user_id, email) DO UPDATE SET emails = emails + 1,
                 name = COALESCE(name, excluded.name), last_at = excluded.last_at, hidden = 0`
            ).bind(
              row.sent_by,
              done,
              JSON.stringify([...new Set([...to, ...cc, ...bcc])]),
              row.thread_id
            ),
          ]),
    ]);
  try {
    await record();
  } catch (err) {
    console.error(`message ${id}: accepted by Cloudflare, recording failed - retrying`, err);
    await new Promise((r) => setTimeout(r, 1000));
    await record().catch((again) => console.error(`message ${id}: recording failed twice`, again));
  }
  await announce(env, row, 'mail.sent');
  return { kind: 'sent' };
}

const coded = (code: string, message: string): Error & { code: string } =>
  Object.assign(new Error(message), { code });

async function fail(env: Bindings, row: OutRow, raw: unknown): Promise<SendOutcome> {
  const err = raw as Error & { code?: string };
  const code = err.code ?? 'E_UNKNOWN';
  const reason = plainReason(code, err.message).slice(0, 500);
  const now = Date.now();
  const settle = (): Promise<unknown> =>
    env.DB.batch([
      env.DB.prepare(
        "UPDATE messages SET status = 'failed', error_code = ?, error_message = ?, completed_at = ? WHERE id = ?"
      ).bind(code, reason, now, row.id),
      env.DB.prepare(
        "UPDATE message_recipients SET status = 'failed', error = ?, updated_at = ? WHERE message_id = ?"
      ).bind(code, now, row.id),
      env.DB.prepare(
        "INSERT INTO message_events (id, message_id, event, meta_json, created_at) VALUES (?, ?, 'failed', ?, ?)"
      ).bind(newId('evt'), row.id, JSON.stringify({ code }), now),
      ...(row.mailbox_id ? refreshThread(env.DB, row.thread_id, row.mailbox_id) : []),
    ]);
  // Nothing was sent, so the row must not stay in 'sending'. One retry, then
  // the nightly sweep is the backstop.
  await settle().catch(async () => {
    await new Promise((r) => setTimeout(r, 500));
    await settle().catch((again) =>
      console.error(`message ${row.id}: settling failed twice`, again)
    );
  });
  await announce(env, row, 'mail.failed');
  return { kind: 'failed', error: reason };
}

const announce = (env: Bindings, row: OutRow, type: 'mail.sent' | 'mail.failed'): Promise<void> =>
  row.mailbox_id
    ? notifyInboxHub(env.INBOX_HUB, {
        type,
        id: row.id,
        address_id: row.mailbox_id,
        thread_id: row.thread_id,
      })
    : Promise.resolve();
