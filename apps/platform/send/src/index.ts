/**
 * Postey send worker - the public send API (Resend-compatible surface).
 *
 * Requests authenticate with an API key (`Authorization: Bearer pk_...`);
 * keys are stored hashed. Sends are recorded in D1 (metadata) and R2 (bodies)
 * and delivered INLINE through Cloudflare Email Service (deliver.ts) - the
 * response carries Cloudflare's real answer. Transient failures (daily cap,
 * rate limit) come back as 429/502 for the caller to retry; a retry with the
 * same idempotency key re-attempts the failed message. Delivery lifecycle
 * events (delivered / bounced / complained) arrive via the events queue.
 */
import { Hono, type Context } from 'hono';
import {
  base64ToBytes,
  newId,
  isMemberMailbox,
  parseAddress,
  renderTemplate,
  likeContains,
  HEADER_BREAK,
  replyThreadHeaders,
  sendEmailSchema,
  sha256Hex,
  toList,
  type SendEmailInput,
  type StoredAttachment,
  pageLimit,
  contentDisposition,
  refreshThread,
  snippetOf,
} from '@postey/shared';
import type { Bindings } from './types';
import { deliverNow } from './deliver';
import { mcpHandler } from './mcp';
import { handleEmailEvents } from './events';

type ApiKeyRow = {
  id: string;
  domain_id: string | null;
  revoked_at: number | null;
  user_id: string | null;
  scope: string;
  address_id: string | null;
  owner_email: string | null;
  owner_role: string | null;
  owner_status: string | null;
};

/**
 * The mail a key may see. An inbox key: 'only' its owner's mailboxes (or the
 * one it's pinned to). An admin key: everything 'except' members' own
 * mailboxes, which are private from admins.
 */
type MailScope = { mode: 'only' | 'except'; addressIds: string[]; emails: string[] };

type Variables = { apiKey: ApiKeyRow; scope: MailScope; inboxOnly: boolean };
type AppCtx = Context<{ Bindings: Bindings; Variables: Variables }>;

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

/* ── error shape (Resend-compatible) ─────────────────────────────────
 * Resend's SDKs read `name` and `message` from an error body. Every error
 * here is built as { error, code? }; this adds { statusCode, name, message }
 * in one place, keeping `error` (and `code`) so existing callers and the
 * MCP tools, which read `error`, work unchanged. JSON-RPC errors from /mcp
 * carry `error` as an object and are left alone. */
const errorName = (status: number, code: unknown, message: string): string => {
  if (typeof code === 'string' && /^[a-z][a-z_]+$/.test(code)) return code;
  if (code === 'E_DAILY_LIMIT_EXCEEDED') return 'daily_quota_exceeded';
  if (typeof code === 'string' && code.startsWith('E_SENDER')) return 'invalid_from_address';
  switch (status) {
    case 400:
    case 422:
      return 'validation_error';
    case 401:
      return /missing/i.test(message) ? 'missing_api_key' : 'invalid_api_key';
    case 403:
      return /api key/i.test(message) ? 'restricted_api_key' : 'invalid_from_address';
    case 404:
      return 'not_found';
    case 405:
      return 'method_not_allowed';
    case 409:
      return 'conflict';
    case 429:
      return 'rate_limit_exceeded';
    case 500:
      return 'internal_server_error';
    default:
      return 'application_error';
  }
};
app.use('*', async (c, next) => {
  await next();
  const res = c.res;
  if (res.status < 400 || !res.headers.get('content-type')?.includes('application/json')) return;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.error !== 'string' || 'name' in body) return;
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  c.res = new Response(
    JSON.stringify({
      statusCode: res.status,
      name: errorName(res.status, body.code, body.error),
      message: body.error,
      ...body,
    }),
    { status: res.status, headers }
  );
});

/* Requests are parsed whole: refuse an oversized body before reading it.
 * The largest valid send (2 MB html + 2 MB text + 4 MiB of attachments as
 * base64) stays under this. */
const MAX_REQUEST_BYTES = 12 * 1024 * 1024;
app.use('*', async (c, next) => {
  const length = Number(c.req.header('content-length') ?? 0);
  if (length > MAX_REQUEST_BYTES) {
    return c.json(
      { error: 'Request body too large (limit 12 MB)', code: 'payload_too_large' },
      413
    );
  }
  await next();
});

app.get('/', (c) => c.json({ name: 'postey-send', status: 'ok' }));
app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

/* ── API-key auth ────────────────────────────────────────────────── */

/** Everything an inbox key may call (method + exact path shape). */
const INBOX_KEY_ROUTES: [string, RegExp][] = [
  ['GET', /^\/(api\/)?replies$/],
  ['GET', /^\/(api\/)?replies\/[^/]+$/],
  ['GET', /^\/(api\/)?replies\/[^/]+\/attachments\/[^/]+$/],
  ['GET', /^\/(api\/)?conversations\/[^/]+$/],
  ['POST', /^\/(api\/)?replies\/[^/]+\/reply$/],
  ['POST', /^\/(api\/)?mcp$/],
];

/** MCP tools an inbox key is offered (the rest would be refused anyway). */
const INBOX_KEY_TOOLS = [
  'list_replies',
  'get_reply',
  'get_reply_attachment',
  'get_conversation',
  'reply_to',
];

const inScope = (scope: MailScope, addressId: unknown): boolean => {
  if (typeof addressId !== 'string') return false;
  const listed = scope.addressIds.includes(addressId);
  return scope.mode === 'only' ? listed : !listed;
};
const fromInScope = (scope: MailScope, email: unknown): boolean => {
  if (typeof email !== 'string') return false;
  const listed = scope.emails.includes(email.toLowerCase());
  return scope.mode === 'only' ? listed : !listed;
};
/** A SQL condition limiting a column to the scope, with its bind value. */
const scopeSql = (column: string, scope: MailScope, by: 'id' | 'email') => ({
  sql: `${by === 'email' ? `lower(${column})` : column} ${scope.mode === 'only' ? 'IN' : 'NOT IN'} (SELECT value FROM json_each(?))`,
  bind: JSON.stringify(by === 'id' ? scope.addressIds : scope.emails),
});

/* Every route but the two probes above needs a key - including the
 * Resend-compatible aliases at the root (/emails, /replies, /mcp, ...),
 * which used to skip auth and crash on the missing key. */
app.use('*', async (c, next) => {
  if (c.req.path === '/' || c.req.path === '/health') return next();
  const auth = c.req.header('authorization') ?? '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!key.startsWith('pk_')) {
    return c.json({ error: 'Missing API key. Pass Authorization: Bearer pk_...' }, 401);
  }
  const hash = await sha256Hex(key);
  const row = await c.env.DB.prepare(
    `SELECT k.id, k.domain_id, k.revoked_at, k.user_id, k.scope, k.address_id,
            u.email AS owner_email, u.role AS owner_role, u.status AS owner_status
     FROM api_keys k LEFT JOIN users u ON u.id = k.user_id WHERE k.key_hash = ?`
  )
    .bind(hash)
    .first<ApiKeyRow>();
  if (!row || row.revoked_at) return c.json({ error: 'Invalid API key' }, 401);
  // A key belongs to a person: it stops when they're paused or removed.
  if (row.user_id && row.owner_status !== 'active') {
    return c.json({ error: 'Invalid API key' }, 401);
  }
  c.set('apiKey', row);
  /* Inbox keys (every key a member owns) reach only the inbox routes, and
   * only the mailboxes their owner may open right now. Anything that isn't
   * an admin's full key is treated as an inbox key. */
  const fullKey = row.scope === 'full' && (row.user_id === null || row.owner_role === 'admin');
  if (fullKey) {
    const own = (
      await c.env.DB.prepare(
        `SELECT a.id, lower(a.local_part || '@' || d.name) AS email
         FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id
         JOIN users u ON u.email = lower(a.local_part || '@' || d.name) AND u.role = 'member'`
      ).all<{ id: string; email: string }>()
    ).results;
    c.set('inboxOnly', false);
    c.set('scope', {
      mode: 'except',
      addressIds: own.map((m) => m.id),
      emails: own.map((m) => m.email),
    });
  } else {
    if (!INBOX_KEY_ROUTES.some(([m, re]) => m === c.req.method && re.test(c.req.path))) {
      return c.json(
        {
          error:
            'This API key can only use the inbox API: replies, conversations, reply, and the MCP server.',
          code: 'restricted_api_key',
        },
        403
      );
    }
    const mailboxes = row.user_id
      ? (
          await c.env.DB.prepare(
            `SELECT a.id, lower(a.local_part || '@' || d.name) AS email
             FROM inbox_access x
             JOIN inbox_addresses a ON a.id = x.address_id
             JOIN domains d ON d.id = a.domain_id
             WHERE x.user_id = ?1 AND (?2 IS NULL OR x.address_id = ?2)`
          )
            .bind(row.user_id, row.address_id)
            .all<{ id: string; email: string }>()
        ).results
      : [];
    c.set('inboxOnly', true);
    c.set('scope', {
      mode: 'only',
      addressIds: mailboxes.map((m) => m.id),
      emails: mailboxes.map((m) => m.email),
    });
  }
  c.executionCtx.waitUntil(
    // At most one write a minute per key: an MCP tool call authenticates
    // twice (the call, then its internal REST request), and busy keys
    // don't need a write per request to show "last used".
    c.env.DB.prepare(
      'UPDATE api_keys SET last_used_at = ?1 WHERE id = ?2 AND (last_used_at IS NULL OR last_used_at < ?1 - 60000)'
    )
      .bind(Date.now(), row.id)
      .run()
      .then(() => undefined)
      .catch(() => undefined)
  );
  await next();
});

/* ── send ────────────────────────────────────────────────────────── */

/** Body for a retry that arrives while an earlier request with the same
 *  Idempotency-Key is still sending. Its outcome isn't known yet, so this
 *  neither replays a success nor sends a second copy (Resend answers the
 *  same way). */
const inFlight = (id: string) => ({
  id,
  error:
    'A request with this Idempotency-Key is still being sent. Retry in a few seconds; if this persists, check GET /emails/' +
    id +
    ' before sending again with a new key.',
  code: 'concurrent_idempotent_requests',
});

/** Body for a retry of a send the nightly sweep marked E_STUCK: its first
 *  request stopped before Cloudflare's answer was recorded, so it may
 *  already have gone out. Re-sending it could deliver it twice. */
const stuck = (id: string) => ({
  id,
  error:
    "This email's first attempt stopped before its outcome was recorded, so it may already have been sent. It won't be sent again under this Idempotency-Key; check GET /emails/" +
    id +
    ' and use a new key if it needs to go out.',
  code: 'outcome_unknown',
});

async function handleSend(c: AppCtx): Promise<Response> {
  const key = c.get('apiKey');
  const parsed = sendEmailSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return c.json(
      {
        error: `Invalid payload: ${issue ? `${issue.path.join('.')}: ${issue.message}` : 'body must be JSON'}`,
      },
      422
    );
  }
  const input: SendEmailInput = parsed.data;

  const from = parseAddress(input.from);
  if (!from) return c.json({ error: 'Invalid from address' }, 422);
  const fromDomain = from.email.split('@')[1];

  const domain = await c.env.DB.prepare('SELECT id, name, status FROM domains WHERE name = ?')
    .bind(fromDomain)
    .first<{ id: string; name: string; status: string }>();
  if (!domain) {
    return c.json({ error: `Domain ${fromDomain} is not configured on this instance` }, 403);
  }
  if (domain.status !== 'active') {
    return c.json(
      { error: `Domain ${fromDomain} is not active yet (status: ${domain.status})` },
      403
    );
  }
  if (key.domain_id && key.domain_id !== domain.id) {
    return c.json({ error: 'This API key cannot send from that domain' }, 403);
  }
  // A member's own address is theirs alone: no admin key sends as them.
  if (await isMemberMailbox(c.env.DB, from.email)) {
    return c.json(
      {
        error: `${from.email} is a member's own mailbox; only they can send from it.`,
        code: 'invalid_from_address',
      },
      403
    );
  }

  /* Template merge - a template is usable if shared (no domain) or owned by
   * the message's sending domain. */
  let { subject, html, text } = input;
  if (input.template_id) {
    const tpl = await c.env.DB.prepare(
      'SELECT subject, html, text FROM templates WHERE (id = ? OR slug = ?) AND (domain_id IS NULL OR domain_id = ?)'
    )
      .bind(input.template_id, input.template_id, domain.id)
      .first<{ subject: string; html: string | null; text: string | null }>();
    if (!tpl) return c.json({ error: `Template ${input.template_id} not found` }, 422);
    const vars = input.variables ?? {};
    subject = subject ?? renderTemplate(tpl.subject, vars);
    html = html ?? (tpl.html ? renderTemplate(tpl.html, vars, { html: true }) : undefined);
    text = text ?? (tpl.text ? renderTemplate(tpl.text, vars) : undefined);
  }
  if (!subject) return c.json({ error: 'subject is required' }, 422);
  // A template variable can carry a line break into the subject.
  if (HEADER_BREAK.test(subject)) {
    return c.json({ error: 'subject must not contain line breaks' }, 422);
  }
  if (!html && !text) return c.json({ error: 'One of html or text is required' }, 422);

  /* Recipients: dedupe across to/cc/bcc, cap 50 (Email Service limit). */
  const to = toList(input.to);
  const cc = toList(input.cc);
  const bcc = toList(input.bcc);
  const kinds = new Map<string, 'to' | 'cc' | 'bcc'>();
  for (const [kind, list] of [
    ['to', to],
    ['cc', cc],
    ['bcc', bcc],
  ] as const) {
    for (const addr of list) if (!kinds.has(addr)) kinds.set(addr, kind);
  }
  if (kinds.size === 0) return c.json({ error: 'At least one recipient is required' }, 422);
  if (kinds.size > 50) return c.json({ error: 'At most 50 recipients per email' }, 422);

  if (input.scheduled_at) {
    return c.json({ error: 'scheduled_at is not supported: emails send immediately' }, 422);
  }

  /* Attachments: decode and size-check everything before anything is
   * stored, so a 422 or an idempotency race never leaves R2 objects behind.
   * Total decoded size ≤ 4 MiB. */
  const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;
  const MAX_MESSAGE_BYTES = 4.5 * 1024 * 1024;
  const decoded: { bytes: Uint8Array; a: NonNullable<SendEmailInput['attachments']>[number] }[] =
    [];
  if (input.attachments?.length) {
    let total = 0;
    for (let i = 0; i < input.attachments.length; i++) {
      const a = input.attachments[i];
      let bytes: Uint8Array;
      try {
        bytes = base64ToBytes(a.content);
      } catch {
        return c.json({ error: `attachments[${i}].content is not valid base64` }, 422);
      }
      total += bytes.length;
      if (total > MAX_ATTACHMENT_BYTES) {
        return c.json({ error: 'Attachments exceed the 4 MiB total limit' }, 422);
      }
      decoded.push({ bytes, a });
    }
  }
  /* Cloudflare refuses messages over 5 MiB. Checked here, before a row or
   * any stored object exists, instead of failing after both. The margin
   * covers headers and MIME encoding of the bodies. */
  const encoder = new TextEncoder();
  const messageBytes =
    encoder.encode(html ?? '').length +
    encoder.encode(text ?? '').length +
    decoded.reduce((n, d) => n + d.bytes.length, 0);
  if (messageBytes > MAX_MESSAGE_BYTES) {
    return c.json(
      {
        error: `The email is ${(messageBytes / 1048576).toFixed(1)} MiB; bodies and attachments together must stay under 4.5 MiB`,
        code: 'payload_too_large',
      },
      422
    );
  }

  /* Idempotency: header wins over body. A previously FAILED message is
   * re-attempted under its original id (the whole point of retrying after a
   * 429/502); any other status replays the original acceptance. The key must
   * come with the same payload: a different one is refused, like Resend. */
  const idem = c.req.header('idempotency-key') ?? input.idempotency_key ?? null;
  const requestHash = idem
    ? await sha256Hex(JSON.stringify({ ...input, idempotency_key: undefined }))
    : null;
  let retryOfFailed = false;
  let existingId: string | null = null;
  if (idem) {
    const existing = await c.env.DB.prepare(
      'SELECT id, status, error_code, request_hash FROM messages WHERE api_key_id = ? AND idempotency_key = ?'
    )
      .bind(key.id, idem)
      .first<{
        id: string;
        status: string;
        error_code: string | null;
        request_hash: string | null;
      }>();
    if (existing?.request_hash && existing.request_hash !== requestHash) {
      return c.json(
        {
          error:
            'This Idempotency-Key was already used with a different request. Use a new key for a different email.',
          code: 'invalid_idempotent_request',
        },
        409
      );
    }
    if (existing?.status === 'sending') return c.json(inFlight(existing.id), 409);
    if (existing?.error_code === 'E_STUCK') return c.json(stuck(existing.id), 409);
    if (existing && existing.status !== 'failed') return c.json({ id: existing.id });
    if (existing) {
      existingId = existing.id;
      retryOfFailed = true;
    }
  }

  /* Suppression check - suppressed recipients never leave the API boundary. */
  const addresses = [...kinds.keys()];
  const placeholders = addresses.map(() => '?').join(',');
  const suppressed = new Set(
    (
      await c.env.DB.prepare(
        `SELECT address FROM suppressions WHERE address IN (${placeholders}) AND (domain_id IS NULL OR domain_id = ?)`
      )
        .bind(...addresses, domain.id)
        .all<{ address: string }>()
    ).results.map((r) => r.address)
  );
  const live = addresses.filter((a) => !suppressed.has(a));

  const id = existingId ?? newId('msg');
  const now = Date.now();
  const status = live.length === 0 ? 'suppressed' : 'sending';
  const bodyKey = `bodies/${id}.json`;
  const recipientRows = addresses.map((addr) =>
    c.env.DB.prepare(
      'INSERT INTO message_recipients (message_id, address, kind, status, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).bind(id, addr, kinds.get(addr)!, suppressed.has(addr) ? 'suppressed' : 'queued', now)
  );

  if (retryOfFailed) {
    /* Re-attempt of a failed message. Claim it first: of two concurrent
     * retries only one flips 'failed' → 'sending', and only that one sends. */
    const claim = await c.env.DB.prepare(
      "UPDATE messages SET status = ?, error_code = NULL, error_message = NULL, completed_at = NULL, attempts = attempts + 1 WHERE id = ? AND status = 'failed'"
    )
      .bind(status, id)
      .run();
    // Lost the claim: a concurrent retry is sending it now.
    if (!claim.meta.changes) return c.json(inFlight(id), 409);
    // Recipients are rebuilt: someone suppressed since the first attempt
    // must not sit in 'queued' forever.
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM message_recipients WHERE message_id = ?').bind(id),
      ...recipientRows,
      c.env.DB.prepare(
        'INSERT INTO message_events (id, message_id, event, meta_json, created_at) VALUES (?, ?, ?, ?, ?)'
      ).bind(newId('evt'), id, 'queued', JSON.stringify({ retry: true }), now),
    ]);
  } else {
    const statements = [
      c.env.DB.prepare(
        `INSERT INTO messages (id, thread_id, domain_id, api_key_id, from_email, from_name, to_json, cc_json, bcc_json,
           reply_to, subject, body_r2_key, headers_json, template_id, tags_json, idempotency_key, request_hash,
           status, scheduled_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id,
        id,
        domain.id,
        key.id,
        from.email,
        from.name ?? null,
        JSON.stringify(to),
        cc.length ? JSON.stringify(cc) : null,
        bcc.length ? JSON.stringify(bcc) : null,
        toList(input.reply_to)[0] ?? null,
        subject,
        bodyKey,
        input.headers ? JSON.stringify(input.headers) : null,
        input.template_id ?? null,
        input.tags ? JSON.stringify(input.tags) : null,
        idem,
        requestHash,
        status,
        null,
        now
      ),
      ...recipientRows,
      c.env.DB.prepare(
        'INSERT INTO message_events (id, message_id, event, meta_json, created_at) VALUES (?, ?, ?, ?, ?)'
      ).bind(
        newId('evt'),
        id,
        status === 'suppressed' ? 'suppressed' : 'queued',
        suppressed.size ? JSON.stringify({ suppressed: [...suppressed] }) : null,
        now
      ),
    ];
    try {
      await c.env.DB.batch(statements);
    } catch (err) {
      // Idempotency race: two identical requests inserted concurrently.
      if (idem && err instanceof Error && /UNIQUE/i.test(err.message)) {
        const existing = await c.env.DB.prepare(
          'SELECT id, status FROM messages WHERE api_key_id = ? AND idempotency_key = ?'
        )
          .bind(key.id, idem)
          .first<{ id: string; status: string }>();
        // Only a finished send replays as success.
        if (existing && existing.status !== 'sending' && existing.status !== 'failed') {
          return c.json({ id: existing.id });
        }
        if (existing) return c.json(inFlight(existing.id), 409);
      }
      throw err;
    }
  }

  /* Store the body and attachments (for the email log) now that this
   * request owns the row. If storage fails the row is marked failed, so the
   * caller's retry re-attempts it instead of replaying a phantom success. */
  const attachments: StoredAttachment[] = [];
  const attachmentBinaries: NonNullable<Parameters<typeof deliverNow>[2]['attachments']> = [];
  for (const [i, { bytes, a }] of decoded.entries()) {
    const type = a.content_type ?? 'application/octet-stream';
    const disposition = a.disposition ?? 'attachment';
    attachments.push({
      key: `bodies/${id}/att/${i}`,
      filename: a.filename,
      type,
      disposition,
      content_id: a.content_id ?? null,
      size: bytes.length,
    });
    attachmentBinaries.push({
      content: (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.slice().buffer) as ArrayBuffer,
      filename: a.filename,
      type,
      disposition,
      ...(a.content_id ? { contentId: a.content_id } : {}),
    });
  }
  try {
    await Promise.all([
      ...decoded.map(({ bytes }, i) =>
        c.env.BODIES.put(`bodies/${id}/att/${i}`, bytes as unknown as ArrayBuffer)
      ),
      c.env.BODIES.put(
        bodyKey,
        JSON.stringify({
          html: html ?? null,
          text: text ?? null,
          ...(attachments.length ? { attachments } : {}),
        })
      ),
    ]);
  } catch (err) {
    console.error(`send ${id}: storing the body failed`, err);
    await c.env.DB.prepare(
      "UPDATE messages SET status = 'failed', error_code = 'E_STORAGE', error_message = 'Could not store the message body - retry', completed_at = ? WHERE id = ?"
    )
      .bind(Date.now(), id)
      .run();
    return c.json(
      { id, error: 'Could not store the message body - retry', code: 'E_STORAGE' },
      502
    );
  }

  if (live.length === 0) return c.json({ id }, 200);

  /* Inline delivery: the response is Cloudflare's real answer. */
  const lists = { to: [] as string[], cc: [] as string[], bcc: [] as string[] };
  for (const addr of live) lists[kinds.get(addr)!].push(addr);
  const outcome = await deliverNow(c.env, c.executionCtx, {
    id,
    domainId: domain.id,
    fromEmail: from.email,
    fromName: from.name ?? null,
    replyTo: toList(input.reply_to)[0] ?? null,
    subject,
    headers: input.headers ?? null,
    tagsJson: input.tags ? JSON.stringify(input.tags) : null,
    lists,
    html: html ?? null,
    text: text ?? null,
    ...(attachmentBinaries.length ? { attachments: attachmentBinaries } : {}),
  });

  if (outcome.kind === 'error') {
    if (outcome.retryAfter) c.header('Retry-After', String(outcome.retryAfter));
    return c.json({ id, error: outcome.message, code: outcome.code }, outcome.http);
  }
  return c.json({ id }, 200);
}

app.post('/api/emails', handleSend);
app.post('/emails', handleSend); // Resend SDKs post to /emails

/* ── status ──────────────────────────────────────────────────────── */

async function getEmail(c: AppCtx): Promise<Response> {
  const key = c.get('apiKey');
  const row = await c.env.DB.prepare(
    `SELECT id, domain_id, from_email, from_name, to_json, cc_json, bcc_json, subject, status,
            provider_message_id, error_code, error_message, created_at, sent_at, completed_at
     FROM messages WHERE id = ?`
  )
    .bind(c.req.param('id'))
    .first<Record<string, unknown>>();
  if (!row) return c.json({ error: 'Not found' }, 404);
  if (key.domain_id && row.domain_id !== key.domain_id) return c.json({ error: 'Not found' }, 404);
  if (!fromInScope(c.get('scope'), row.from_email)) return c.json({ error: 'Not found' }, 404);
  const recipients = await c.env.DB.prepare(
    'SELECT address, kind, status, error FROM message_recipients WHERE message_id = ?'
  )
    .bind(row.id)
    .all();
  return c.json({
    id: row.id,
    from: row.from_name ? `${row.from_name} <${row.from_email}>` : row.from_email,
    to: JSON.parse(String(row.to_json)),
    subject: row.subject,
    status: row.status,
    error: row.error_code ? { code: row.error_code, message: row.error_message } : null,
    created_at: row.created_at,
    sent_at: row.sent_at,
    completed_at: row.completed_at,
    recipients: recipients.results,
  });
}

/* ── list pagination (Resend-compatible) ──────────────────────────────
 * Newest first. `after=<id>` pages to older items than that one, `before=<id>`
 * to newer ones; the response says whether more exist. Keyset on
 * (created_at, id), so items sent in the same millisecond never repeat or
 * vanish at a page boundary. */
async function listPage(
  c: AppCtx,
  opts: {
    table: 'messages' | 'inbox_messages';
    cols: string;
    where: string[];
    binds: unknown[];
  }
): Promise<Response> {
  const limit = pageLimit(c.req.query('limit'), 20, 100);
  const after = c.req.query('after');
  const before = c.req.query('before');
  if (after && before) {
    return c.json({ error: 'Pass either after or before, not both' }, 422);
  }
  const where = [...opts.where];
  const binds = [...opts.binds];
  const cursorId = after ?? before;
  if (cursorId) {
    // The cursor must be an item this key can list, under the same filters.
    const cursor = await c.env.DB.prepare(
      `SELECT m.created_at FROM ${opts.table} m WHERE m.id = ?${where.length ? ` AND ${where.join(' AND ')}` : ''}`
    )
      .bind(cursorId, ...binds)
      .first<{ created_at: number }>();
    if (!cursor) return c.json({ error: `${after ? 'after' : 'before'}: no such item` }, 422);
    const op = after ? '<' : '>';
    where.push(`(m.created_at ${op} ? OR (m.created_at = ? AND m.id ${op} ?))`);
    binds.push(cursor.created_at, cursor.created_at, cursorId);
  }
  const order = before ? 'ASC' : 'DESC';
  const rows = (
    await c.env.DB.prepare(
      `SELECT ${opts.cols} FROM ${opts.table} m ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY m.created_at ${order}, m.id ${order} LIMIT ?`
    )
      .bind(...binds, limit + 1)
      .all<Record<string, unknown>>()
  ).results;
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  if (before) page.reverse();
  return c.json({ object: 'list', has_more: hasMore, data: page });
}

async function listEmails(c: AppCtx): Promise<Response> {
  const key = c.get('apiKey');
  const status = c.req.query('status');
  const where: string[] = [];
  const binds: unknown[] = [];
  if (key.domain_id) {
    where.push('m.domain_id = ?');
    binds.push(key.domain_id);
  }
  if (status) {
    where.push('m.status = ?');
    binds.push(status);
  }
  // Admin keys don't list mail sent from members' own mailboxes.
  const own = scopeSql('m.from_email', c.get('scope'), 'email');
  where.push(own.sql);
  binds.push(own.bind);
  return listPage(c, {
    table: 'messages',
    cols: 'm.id, m.from_email, m.to_json, m.subject, m.status, m.error_code, m.created_at, m.completed_at',
    where,
    binds,
  });
}

app.get('/api/emails', listEmails);
app.get('/emails', listEmails);
app.get('/api/emails/:id', getEmail);
app.get('/emails/:id', getEmail);

/* ── inbound replies (the dashboard's Inbox is the other writer) ─── */

async function listReplies(c: AppCtx): Promise<Response> {
  const key = c.get('apiKey');
  const scope = scopeSql('m.address_id', c.get('scope'), 'id');
  const unreadOnly = c.req.query('unread') === 'true';
  const where: string[] = [];
  const binds: unknown[] = [];
  if (key.domain_id) {
    where.push('m.domain_id = ?');
    binds.push(key.domain_id);
  }
  where.push(scope.sql);
  binds.push(scope.bind);
  if (unreadOnly) where.push('m.read_at IS NULL');
  // Spam, Trash and mail being deleted aren't replies anyone wants acted on.
  where.push(
    `NOT EXISTS (SELECT 1 FROM mail_threads t WHERE t.address_id = m.address_id AND t.id = m.thread_id
       AND t.folder IN ('spam', 'trash', 'gone'))`
  );
  return listPage(c, {
    table: 'inbox_messages',
    cols: `m.id, m.from_email, m.from_name, m.to_email, m.subject, m.snippet,
           m.reply_to_message_id, m.read_at, m.created_at`,
    where,
    binds,
  });
}

async function getReply(c: AppCtx): Promise<Response> {
  const key = c.get('apiKey');
  const row = await c.env.DB.prepare('SELECT * FROM inbox_messages WHERE id = ?')
    .bind(c.req.param('id'))
    .first<{ domain_id: string; body_r2_key: string | null } & Record<string, unknown>>();
  if (!row) return c.json({ error: 'Not found' }, 404);
  if (key.domain_id && row.domain_id !== key.domain_id) return c.json({ error: 'Not found' }, 404);
  if (!inScope(c.get('scope'), row.address_id)) return c.json({ error: 'Not found' }, 404);
  const body = row.body_r2_key ? await c.env.BODIES.get(row.body_r2_key) : null;
  const content = body
    ? ((await body.json()) as {
        html: string | null;
        text: string | null;
        attachments?: {
          key: string;
          filename: string;
          type: string;
          size: number;
          disposition: string;
        }[];
      })
    : { html: null, text: null, attachments: [] };
  // Reading marks it read - agent reads clear the dashboard's unread badges
  // exactly like a human opening the thread.
  if (!row.read_at) {
    c.executionCtx.waitUntil(
      c.env.DB.batch([
        c.env.DB.prepare(
          'UPDATE inbox_messages SET read_at = ? WHERE id = ? AND read_at IS NULL'
        ).bind(Date.now(), row.id),
        ...refreshThread(c.env.DB, (row.thread_id ?? row.id) as string, row.address_id as string),
      ])
        .then(() => undefined)
        .catch(() => undefined)
    );
  }
  const { body_r2_key: _key, indexed_at: _i, files_json: _f, to_json, cc_json, ...rest } = row;
  return c.json({
    data: {
      ...rest,
      to: to_json ? (JSON.parse(String(to_json)) as string[]) : [row.to_email],
      cc: cc_json ? (JSON.parse(String(cc_json)) as string[]) : [],
      text: content.text,
      html: content.html,
      attachments: (content.attachments ?? []).map(({ key: _k, ...meta }, index) => ({
        index,
        ...meta,
      })),
    },
  });
}

const b64 = (buf: ArrayBuffer): string => {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
};

/** Attachment content that could fit through the send pipeline can come back
 *  out inline; anything larger streams raw. */
const INLINE_ATTACHMENT_LIMIT = 4 * 1024 * 1024;

/** One inbound attachment - raw bytes by default (curl/SDK consumers), or
 *  ?format=base64 for a JSON envelope (what the MCP tool uses, since tool
 *  results are text). Domain scoping matches getReply. */
async function getReplyAttachment(c: AppCtx): Promise<Response> {
  const key = c.get('apiKey');
  const idx = Number(c.req.param('idx'));
  if (!Number.isInteger(idx) || idx < 0 || idx > 19) return c.json({ error: 'Not found' }, 404);
  const row = await c.env.DB.prepare(
    'SELECT domain_id, address_id, body_r2_key FROM inbox_messages WHERE id = ?'
  )
    .bind(c.req.param('id'))
    .first<{ domain_id: string; address_id: string; body_r2_key: string | null }>();
  if (!row?.body_r2_key) return c.json({ error: 'Not found' }, 404);
  if (key.domain_id && row.domain_id !== key.domain_id) return c.json({ error: 'Not found' }, 404);
  if (!inScope(c.get('scope'), row.address_id)) return c.json({ error: 'Not found' }, 404);
  const bodyObj = await c.env.BODIES.get(row.body_r2_key);
  if (!bodyObj) return c.json({ error: 'Not found' }, 404);
  const manifest = (
    (await bodyObj.json()) as {
      attachments?: {
        key: string;
        filename: string;
        type: string;
        size: number;
        disposition: string;
      }[];
    }
  ).attachments?.[idx];
  if (!manifest) return c.json({ error: 'Not found' }, 404);
  const file = await c.env.BODIES.get(manifest.key);
  if (!file) return c.json({ error: 'Not found' }, 404);

  if (c.req.query('format') === 'base64') {
    if (manifest.size > INLINE_ATTACHMENT_LIMIT) {
      return c.json(
        {
          error: `Attachment is ${manifest.size} bytes - over the 4 MiB inline limit. Fetch it raw: GET /api/replies/${c.req.param('id')}/attachments/${idx}`,
        },
        413
      );
    }
    const buf = await file.arrayBuffer();
    return c.json({
      data: {
        index: idx,
        filename: manifest.filename,
        type: manifest.type,
        size: buf.byteLength,
        disposition: manifest.disposition,
        content_base64: b64(buf),
      },
    });
  }

  return new Response(file.body, {
    headers: {
      'Content-Type': manifest.type || 'application/octet-stream',
      'Content-Disposition': contentDisposition('attachment', manifest.filename),
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/* ── conversations ────────────────────────────────────────────────────
 * A thread in Postey is a chain of alternating links: an outbound send,
 * inbound replies pointing at it (reply_to_message_id), our answers
 * pointing at those (in_reply_to_inbox_id), further replies pointing at
 * the answers, and so on. Every row carries the id of the chain's root
 * (thread_id, stamped at insert), so given ANY id in the chain the whole
 * exchange is two indexed reads - bodies included - as one chronological
 * list. One call, full context. */

const CONVERSATION_CAP = 50;

async function getConversation(c: AppCtx): Promise<Response> {
  const key = c.get('apiKey');
  const seed = c.req.param('id') ?? '';
  if (!seed) return c.json({ error: 'Not found' }, 404);
  const scope = c.get('scope');
  const seedRow = seed.startsWith('inb')
    ? await c.env.DB.prepare(
        'SELECT thread_id, address_id, NULL AS from_email FROM inbox_messages WHERE id = ?'
      )
        .bind(seed)
        .first<{ thread_id: string | null; address_id: string | null; from_email: string | null }>()
    : await c.env.DB.prepare(
        'SELECT thread_id, NULL AS address_id, from_email FROM messages WHERE id = ?'
      )
        .bind(seed)
        .first<{
          thread_id: string | null;
          address_id: string | null;
          from_email: string | null;
        }>();
  if (!seedRow) return c.json({ error: 'Not found' }, 404);
  // The message asked for must be in a mailbox this key may see.
  if (
    !(seed.startsWith('inb')
      ? inScope(scope, seedRow.address_id)
      : fromInScope(scope, seedRow.from_email))
  ) {
    return c.json({ error: 'Not found' }, 404);
  }
  const threadId = seedRow.thread_id ?? seed;

  const loadBody = async (
    bodyKey: string | null
  ): Promise<{
    html: string | null;
    text: string | null;
    attachments?: {
      key: string;
      filename: string;
      type: string;
      size: number;
      disposition: string;
    }[];
  }> => {
    if (!bodyKey) return { html: null, text: null };
    const obj = await c.env.BODIES.get(bodyKey).catch(() => null);
    if (!obj) return { html: null, text: null };
    try {
      return (await obj.json()) as { html: string | null; text: string | null };
    } catch {
      return { html: null, text: null };
    }
  };

  const outbound = (
    await c.env.DB.prepare(
      `SELECT id, domain_id, from_email, from_name, to_json, subject, status, body_r2_key,
              in_reply_to_inbox_id, created_at, sent_at, sent_by
       FROM messages WHERE thread_id = ? AND ${scopeSql('from_email', scope, 'email').sql}
       ORDER BY created_at DESC LIMIT ?`
    )
      .bind(threadId, scopeSql('from_email', scope, 'email').bind, CONVERSATION_CAP)
      .all<Record<string, unknown>>()
  ).results.reverse(); // the newest ones, oldest first
  const inbound = (
    await c.env.DB.prepare(
      `SELECT id, domain_id, from_email, from_name, reply_to_email, to_email, subject, body_r2_key,
              reply_to_message_id, read_at, created_at
       FROM inbox_messages WHERE thread_id = ? AND ${scopeSql('address_id', scope, 'id').sql}
       ORDER BY created_at DESC LIMIT ?`
    )
      .bind(threadId, scopeSql('address_id', scope, 'id').bind, CONVERSATION_CAP)
      .all<Record<string, unknown>>()
  ).results.reverse(); // the newest ones, oldest first

  if (outbound.length + inbound.length === 0) return c.json({ error: 'Not found' }, 404);
  if (key.domain_id && [...outbound, ...inbound].some((r) => r.domain_id !== key.domain_id)) {
    return c.json({ error: 'Not found' }, 404);
  }

  /* The newest CONVERSATION_CAP messages across BOTH directions. Windowing
   * each table separately could leave gaps in the merged list, and loading
   * every body cost up to twice the R2 reads. */
  const newest = [
    ...outbound.map((r) => ({ kind: 'outbound' as const, r })),
    ...inbound.map((r) => ({ kind: 'inbound' as const, r })),
  ]
    .sort((a, b) => Number(b.r.created_at) - Number(a.r.created_at))
    .slice(0, CONVERSATION_CAP);
  const entries = await Promise.all(
    newest.map(async ({ kind, r }) => {
      const body = await loadBody(r.body_r2_key as string | null);
      if (kind === 'outbound') {
        return {
          kind,
          id: r.id,
          from: r.from_email,
          from_name: r.from_name,
          to: JSON.parse((r.to_json as string) ?? '[]') as string[],
          subject: r.subject,
          status: r.status,
          sent_by: r.sent_by ?? null,
          text: body.text,
          html: body.html,
          in_reply_to: r.in_reply_to_inbox_id,
          created_at: r.created_at,
          sent_at: r.sent_at,
        };
      }
      return {
        kind,
        id: r.id,
        from: r.from_email,
        from_name: r.from_name,
        to: [r.to_email as string],
        subject: r.subject,
        text: body.text,
        html: body.html,
        attachments: (body.attachments ?? []).map(({ key: _k, ...meta }, index) => ({
          index,
          ...meta,
        })),
        in_reply_to: r.reply_to_message_id,
        read_at: r.read_at,
        created_at: r.created_at,
      };
    })
  );
  entries.sort((a, b) => Number(a.created_at) - Number(b.created_at));

  /* Reading the conversation reads its mail - same semantics as get_reply. */
  const unread = newest
    .filter(({ kind, r }) => kind === 'inbound' && !r.read_at)
    .map(({ r }) => r.id as string);
  if (unread.length > 0) {
    c.executionCtx.waitUntil(
      c.env.DB.batch([
        c.env.DB.prepare(
          `UPDATE inbox_messages SET read_at = ? WHERE id IN (${unread.map(() => '?').join(', ')}) AND read_at IS NULL`
        ).bind(Date.now(), ...unread),
        ...[...new Set(inbound.map((r) => r.address_id as string))].flatMap((box) =>
          refreshThread(c.env.DB, threadId, box)
        ),
      ])
        .then(() => undefined)
        .catch(() => undefined)
    );
  }

  return c.json({
    data: {
      seed,
      message_count: entries.length,
      // More exist when either table filled its window, or the merge cut some.
      capped:
        outbound.length >= CONVERSATION_CAP ||
        inbound.length >= CONVERSATION_CAP ||
        outbound.length + inbound.length > CONVERSATION_CAP,
      messages: entries,
    },
  });
}

/** Reply as the address that received the mail - same shape as the dashboard
 *  composer: threaded via In-Reply-To, recorded in the outbound log. */
async function replyToInbound(c: AppCtx): Promise<Response> {
  const key = c.get('apiKey');
  const input = (await c.req.json().catch(() => null)) as {
    text?: string;
    idempotency_key?: string;
  } | null;
  const text = input?.text?.trim();
  if (!text) return c.json({ error: 'text is required' }, 422);
  if (text.length > 500_000) return c.json({ error: 'Reply too large' }, 422);

  const inbound = await c.env.DB.prepare(
    `SELECT m.id, m.thread_id, m.domain_id, m.address_id, m.from_email, m.reply_to_email, m.subject,
            m.message_id_header, m.references_header,
            p.provider_message_id AS parent_provider_message_id,
            a.local_part, d.name AS domain_name, d.status AS domain_status
     FROM inbox_messages m
     JOIN inbox_addresses a ON a.id = m.address_id
     JOIN domains d ON d.id = a.domain_id
     LEFT JOIN messages p ON p.id = m.reply_to_message_id
     WHERE m.id = ?`
  )
    .bind(c.req.param('id'))
    .first<{
      id: string;
      thread_id: string | null;
      domain_id: string;
      address_id: string;
      from_email: string;
      reply_to_email: string | null;
      subject: string;
      message_id_header: string | null;
      references_header: string | null;
      parent_provider_message_id: string | null;
      local_part: string;
      domain_name: string;
      domain_status: string;
    }>();
  if (!inbound) return c.json({ error: 'Not found' }, 404);
  if (key.domain_id && inbound.domain_id !== key.domain_id) {
    return c.json({ error: 'Not found' }, 404);
  }
  if (!inScope(c.get('scope'), inbound.address_id)) {
    return c.json({ error: 'Not found' }, 404);
  }
  if (inbound.domain_status !== 'active') {
    return c.json({ error: `${inbound.domain_name} is not active` }, 409);
  }
  // Contact forms and help desks send from noreply@ with the person in
  // Reply-To; the reply goes to them.
  const recipient = inbound.reply_to_email ?? inbound.from_email;
  const suppressedRow = await c.env.DB.prepare(
    'SELECT 1 FROM suppressions WHERE address = ? AND (domain_id IS NULL OR domain_id = ?) LIMIT 1'
  )
    .bind(recipient, inbound.domain_id)
    .first();
  if (suppressedRow) {
    return c.json({ error: `${recipient} is on the suppression list` }, 409);
  }

  /* Idempotency, same contract as POST /emails: an agent retrying after a
   * timeout must not send the reply twice. */
  const idem = c.req.header('idempotency-key') ?? input?.idempotency_key ?? null;
  const requestHash = idem ? await sha256Hex(JSON.stringify({ reply_to: inbound.id, text })) : null;
  let id = newId('msg');
  let retry = false;
  if (idem) {
    const existing = await c.env.DB.prepare(
      'SELECT id, status, error_code, request_hash FROM messages WHERE api_key_id = ? AND idempotency_key = ?'
    )
      .bind(key.id, idem)
      .first<{
        id: string;
        status: string;
        error_code: string | null;
        request_hash: string | null;
      }>();
    if (existing?.request_hash && existing.request_hash !== requestHash) {
      return c.json(
        {
          error: 'This Idempotency-Key was already used with a different request.',
          code: 'invalid_idempotent_request',
        },
        409
      );
    }
    if (existing?.status === 'sending') return c.json(inFlight(existing.id), 409);
    if (existing?.error_code === 'E_STUCK') return c.json(stuck(existing.id), 409);
    if (existing && existing.status !== 'failed') return c.json({ data: { id: existing.id } });
    if (existing) {
      const claim = await c.env.DB.prepare(
        "UPDATE messages SET status = 'sending', error_code = NULL, error_message = NULL, completed_at = NULL, attempts = attempts + 1 WHERE id = ? AND status = 'failed'"
      )
        .bind(existing.id)
        .run();
      if (!claim.meta.changes) return c.json(inFlight(existing.id), 409);
      await c.env.DB.prepare(
        "UPDATE message_recipients SET status = 'queued', error = NULL, updated_at = ? WHERE message_id = ?"
      )
        .bind(Date.now(), existing.id)
        .run();
      id = existing.id;
      retry = true;
    }
  }

  const fromEmail = `${inbound.local_part}@${inbound.domain_name}`;
  // The received subject can decode to text with line breaks: fold them.
  const original = inbound.subject.replace(/[\r\n\0]+/g, ' ');
  const subject = /^re:/i.test(original) ? original : `Re: ${original}`;
  const threadHeaders = replyThreadHeaders(inbound);
  const now = Date.now();
  const escapeHtml = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = `<div style="font-family:-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.6;white-space:pre-wrap">${escapeHtml(text)}</div>`;
  const bodyKey = `bodies/${id}.json`;

  if (!retry) {
    try {
      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO messages (id, thread_id, domain_id, api_key_id, from_email, to_json, reply_to, subject,
             body_r2_key, status, in_reply_to_inbox_id, idempotency_key, request_hash, sent_by, created_at,
             mailbox_id, snippet)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id,
          inbound.thread_id ?? inbound.id,
          inbound.domain_id,
          key.id,
          fromEmail,
          JSON.stringify([recipient]),
          fromEmail,
          subject,
          bodyKey,
          inbound.id,
          idem,
          requestHash,
          key.owner_email,
          now,
          inbound.address_id,
          snippetOf(text, null) || null
        ),
        c.env.DB.prepare(
          "INSERT INTO message_recipients (message_id, address, kind, status, updated_at) VALUES (?, ?, 'to', 'queued', ?)"
        ).bind(id, recipient, now),
        c.env.DB.prepare(
          "INSERT INTO message_events (id, message_id, event, meta_json, created_at) VALUES (?, ?, 'queued', ?, ?)"
        ).bind(newId('evt'), id, JSON.stringify({ reply_to: inbound.id }), now),
        ...refreshThread(c.env.DB, inbound.thread_id ?? inbound.id, inbound.address_id),
      ]);
    } catch (err) {
      // Two identical requests raced; the other one owns the send.
      if (idem && err instanceof Error && /UNIQUE/i.test(err.message)) {
        const other = await c.env.DB.prepare(
          'SELECT id, status FROM messages WHERE api_key_id = ? AND idempotency_key = ?'
        )
          .bind(key.id, idem)
          .first<{ id: string; status: string }>();
        // Only a finished send replays as success.
        if (other && other.status !== 'sending' && other.status !== 'failed') {
          return c.json({ data: { id: other.id } });
        }
        if (other) return c.json(inFlight(other.id), 409);
      }
      throw err;
    }
  }
  /* Same rule as POST /emails: if storage fails the row is marked failed,
   * so the caller's retry re-attempts it instead of finding it stuck. */
  try {
    await c.env.BODIES.put(bodyKey, JSON.stringify({ html, text }));
  } catch (err) {
    console.error(`reply ${id}: storing the body failed`, err);
    await c.env.DB.prepare(
      "UPDATE messages SET status = 'failed', error_code = 'E_STORAGE', error_message = 'Could not store the message body - retry', completed_at = ? WHERE id = ?"
    )
      .bind(Date.now(), id)
      .run();
    return c.json({ error: 'Could not store the message body - retry', code: 'E_STORAGE' }, 502);
  }

  /* The same delivery path as POST /emails: webhooks, quota handling, and
   * the rule that an accepted send is never reported as failed. */
  const outcome = await deliverNow(c.env, c.executionCtx, {
    id,
    domainId: inbound.domain_id,
    fromEmail,
    fromName: null,
    replyTo: null,
    subject,
    headers: threadHeaders ?? null,
    tagsJson: null,
    lists: { to: [recipient], cc: [], bcc: [] },
    html,
    text,
  });
  if (outcome.kind === 'error') {
    if (outcome.retryAfter) c.header('Retry-After', String(outcome.retryAfter));
    return c.json(
      { error: `${outcome.code}: ${outcome.message}`, code: outcome.code },
      outcome.http
    );
  }
  if (outcome.kind === 'suppressed') {
    return c.json({ error: `${recipient} is on Cloudflare's suppression list` }, 409);
  }
  return c.json({ data: { id } });
}

app.get('/api/replies', listReplies);
app.get('/replies', listReplies);
app.get('/api/replies/:id', getReply);
app.get('/replies/:id', getReply);
app.get('/api/replies/:id/attachments/:idx', getReplyAttachment);
app.get('/replies/:id/attachments/:idx', getReplyAttachment);
app.get('/api/conversations/:id', getConversation);
app.get('/conversations/:id', getConversation);
app.post('/api/replies/:id/reply', replyToInbound);
app.post('/replies/:id/reply', replyToInbound);

app.get('/api/templates', async (c) => {
  const key = c.get('apiKey');
  // A domain-scoped key sees shared templates plus its own domain's.
  const rows = key.domain_id
    ? await c.env.DB.prepare(
        'SELECT id, slug, name, subject, variables_json, domain_id FROM templates WHERE domain_id IS NULL OR domain_id = ? ORDER BY updated_at DESC'
      )
        .bind(key.domain_id)
        .all()
    : await c.env.DB.prepare(
        'SELECT id, slug, name, subject, variables_json, domain_id FROM templates ORDER BY updated_at DESC'
      ).all();
  return c.json({ data: rows.results });
});

app.post('/api/templates', async (c) => {
  const key = c.get('apiKey');
  const body = (await c.req.json().catch(() => null)) as {
    slug?: string;
    name?: string;
    subject?: string;
    html?: string;
    text?: string;
    variables?: string[];
  } | null;
  if (!body?.slug || !/^[a-z0-9-]{1,64}$/.test(body.slug)) {
    return c.json({ error: 'slug is required (lowercase letters, digits, dashes)' }, 422);
  }
  if (!body.name || !body.subject) return c.json({ error: 'name and subject are required' }, 422);
  if (!body.html && !body.text) return c.json({ error: 'One of html or text is required' }, 422);
  if ((body.html?.length ?? 0) > 500_000 || (body.text?.length ?? 0) > 500_000) {
    return c.json({ error: 'Template body too large' }, 422);
  }
  // A scoped key creates templates owned by its domain; an unscoped key
  // creates shared ones. Slugs are global - replacing requires ownership.
  const scope = key.domain_id ?? null;
  const existing = await c.env.DB.prepare('SELECT domain_id FROM templates WHERE slug = ?')
    .bind(body.slug)
    .first<{ domain_id: string | null }>();
  if (existing && existing.domain_id !== scope) {
    return c.json({ error: `Slug "${body.slug}" is taken by a different domain scope` }, 409);
  }
  const now = Date.now();
  const id = newId('tpl');
  const res = await c.env.DB.prepare(
    `INSERT INTO templates (id, slug, name, subject, html, text, variables_json, domain_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET name = excluded.name, subject = excluded.subject,
       html = excluded.html, text = excluded.text, variables_json = excluded.variables_json,
       version = version + 1, updated_at = excluded.updated_at
     WHERE templates.domain_id IS excluded.domain_id`
  )
    .bind(
      id,
      body.slug,
      body.name,
      body.subject,
      body.html ?? null,
      body.text ?? null,
      body.variables ? JSON.stringify(body.variables.slice(0, 50)) : null,
      scope,
      now,
      now
    )
    .run();
  /* The ownership check above can race another key creating the same slug;
   * the upsert's WHERE is the real guard: a slug owned by another scope is
   * left untouched, and nothing changes. */
  if (!res.meta.changes) {
    return c.json({ error: `Slug "${body.slug}" is taken by a different domain scope` }, 409);
  }
  return c.json({ data: { slug: body.slug } });
});

app.post('/api/suppressions', async (c) => {
  const key = c.get('apiKey');
  const body = (await c.req.json().catch(() => null)) as { address?: string } | null;
  const address = body?.address?.toLowerCase().trim();
  if (!address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    return c.json({ error: 'A valid address is required' }, 422);
  }
  await c.env.DB.prepare(
    'INSERT INTO suppressions (id, domain_id, address, reason, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
  )
    .bind(newId('sup'), key.domain_id ?? null, address, 'manual', Date.now())
    .run();
  return c.json({ data: { ok: true, address } });
});

app.get('/api/suppressions', async (c) => {
  const key = c.get('apiKey');
  const q = c.req.query('q')?.toLowerCase() ?? '';
  // A domain-scoped key sees instance-wide entries plus its own domain's.
  const rows = key.domain_id
    ? await c.env.DB.prepare(
        "SELECT address, reason, created_at FROM suppressions WHERE address LIKE ? ESCAPE '\\' AND (domain_id IS NULL OR domain_id = ?) ORDER BY created_at DESC LIMIT 100"
      )
        .bind(likeContains(q), key.domain_id)
        .all()
    : await c.env.DB.prepare(
        "SELECT address, reason, created_at FROM suppressions WHERE address LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 100"
      )
        .bind(likeContains(q))
        .all();
  return c.json({ data: rows.results });
});

/* MCP endpoint (Streamable HTTP, stateless): behind the same key auth,
 * dispatching in-process so tools reuse the real routes. */
const mcp = mcpHandler(
  (path, init, c) => Promise.resolve(app.request(path, init, c.env, c.executionCtx)),
  () => 'postey',
  // Inbox keys are offered only the inbox tools.
  (c) => (c.get('inboxOnly') ? INBOX_KEY_TOOLS : null)
);
app.post('/api/mcp', (c) => mcp(c));
app.post('/mcp', (c) => mcp(c));
app.on(['GET', 'DELETE'], ['/api/mcp', '/mcp'], (c) =>
  c.json({ error: 'Method not allowed' }, 405)
);

app.notFound((c) => c.json({ error: 'Not found' }, 404));
app.onError((err, c) => {
  /* The request id (Cloudflare's ray id) is in the response and in the
   * log line, so a failure someone reports can be found in Workers Logs. */
  const requestId = c.req.header('cf-ray') ?? crypto.randomUUID();
  console.error(`[${requestId}] send worker error on ${c.req.method} ${c.req.path}:`, err);
  c.header('X-Request-Id', requestId);
  return c.json({ error: 'Internal server error', request_id: requestId }, 500);
});

export default {
  fetch: app.fetch,
  // The events queue carries Cloudflare's Email Sending lifecycle events and
  // Postey's own webhook jobs. (Delivery itself is inline; no send queue.)
  queue: handleEmailEvents,
};
