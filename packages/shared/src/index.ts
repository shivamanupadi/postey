import { z } from 'zod';

export * from './mail';

/* ── ids ─────────────────────────────────────────────────────────── */

export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `${prefix}_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/* ── send API (Resend-compatible surface) ────────────────────────── */

/** A value that ends up in a mail header. A line break (or NUL) would let
 *  the caller start a new header or the body, so it's refused outright
 *  rather than left to the provider. */
export const HEADER_BREAK = /[\r\n\0]/;
const singleLine = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => !HEADER_BREAK.test(v), 'must not contain line breaks');
/** RFC 5322 field name: printable ASCII, no colon or space. */
const headerName = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[!-9;-~]+$/, 'must be a valid header name');

/** "Name <a@b.c>" or bare address or {email,name} - normalized by parseAddress. */
const addressInput = z.union([
  singleLine(320).pipe(z.string().min(3)),
  z.object({ email: z.string().email(), name: singleLine(200).optional() }),
]);

const recipients = z.union([z.string().email(), z.array(z.string().email()).min(1).max(50)]);

export const sendEmailSchema = z.object({
  from: addressInput,
  to: recipients,
  cc: recipients.optional(),
  bcc: recipients.optional(),
  reply_to: z.union([z.string().email(), z.array(z.string().email()).max(1)]).optional(),
  /** Optional when template_id is set and the template supplies one. */
  subject: singleLine(998).pipe(z.string().min(1)).optional(),
  html: z.string().max(2_000_000).optional(),
  text: z.string().max(2_000_000).optional(),
  headers: z.record(headerName, singleLine(2048)).optional(),
  template_id: z.string().max(64).optional(),
  variables: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  scheduled_at: z.string().datetime({ offset: true }).optional(),
  tags: z
    .array(z.object({ name: singleLine(64), value: singleLine(256) }))
    .max(10)
    .optional(),
  /** Resend-compatible: base64 content. Total decoded size capped at 4 MiB
   *  (Cloudflare's 5 MiB message limit, minus room for headers + body). */
  attachments: z
    .array(
      z.object({
        filename: singleLine(255).pipe(z.string().min(1)),
        content: z.string().min(1).max(5_600_000),
        content_type: singleLine(200).optional(),
        disposition: z.enum(['attachment', 'inline']).optional(),
        content_id: singleLine(200).optional(),
      })
    )
    .max(10)
    .optional(),
  idempotency_key: z.string().max(256).optional(),
});

export type SendEmailInput = z.infer<typeof sendEmailSchema>;

export interface ParsedAddress {
  email: string;
  name?: string;
}

/** Accepts "Name <a@b.c>", "a@b.c", or {email,name}. Returns null when invalid. */
export function parseAddress(input: z.infer<typeof addressInput>): ParsedAddress | null {
  if (typeof input === 'object') return { email: input.email.toLowerCase(), name: input.name };
  const match = input.match(/^\s*(?:"?([^"<]*)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/);
  if (match) {
    const name = match[1]?.trim();
    return { email: match[2].toLowerCase(), ...(name ? { name } : {}) };
  }
  const bare = input.trim();
  if (/^[^<>\s]+@[^<>\s]+\.[^<>\s]+$/.test(bare)) return { email: bare.toLowerCase() };
  return null;
}

/** A LIKE pattern matching `q` anywhere, with its own % and _ (and the
 *  escape character) taken literally. Use with ESCAPE '\\'. */
export function likeContains(q: string): string {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

export function toList(value: string | string[] | undefined): string[] {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).map((v) => v.toLowerCase());
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Attachment manifest entry stored in the body JSON; binary lives in R2. */
export interface StoredAttachment {
  key: string;
  filename: string;
  type: string;
  disposition: 'attachment' | 'inline';
  content_id: string | null;
  size: number;
}

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Minimal template rendering - no logic, just substitution. In HTML,
 *  {{var}} is escaped so a value like a user's name can't inject markup or
 *  links into mail from your domain; {{{var}}} inserts it as-is, for values
 *  you trust to be HTML. Subject and text are plain, so both forms insert
 *  the value unchanged there. */
export function renderTemplate(
  source: string,
  variables: Record<string, string | number | boolean>,
  opts: { html?: boolean } = {}
): string {
  return source.replace(
    /\{\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}\}|\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g,
    (_, raw: string | undefined, escaped: string | undefined) => {
      const value = variables[(raw ?? escaped) as string];
      if (value === undefined) return '';
      return opts.html && escaped ? escapeHtml(String(value)) : String(value);
    }
  );
}

/* ── statuses & events ───────────────────────────────────────────── */

export const MESSAGE_STATUSES = [
  'queued',
  'scheduled',
  'sending',
  /** Accepted by Cloudflare; real delivery outcome arrives via events. */
  'sent',
  'delivered',
  'partial',
  'bounced',
  'failed',
  'suppressed',
  'canceled',
] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

export const EVENT_TYPES = [
  'queued',
  'attempted',
  'sent',
  'delivered',
  'deferred',
  'bounced',
  'complained',
  'rejected',
  'failed',
  'suppressed',
  'rate_limited',
  'reply.received',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const SUPPRESSION_REASONS = ['hard_bounce', 'complaint', 'manual', 'unsubscribe'] as const;
export type SuppressionReason = (typeof SUPPRESSION_REASONS)[number];

/** Outbound webhook payload shape (signed: see webhookSignatureHeaders). */
export interface WebhookEvent {
  type: `email.${EventType}`;
  created_at: string;
  data: {
    /** Outbound message id; for email.reply.received, the send being replied
     *  to (absent when the inbound mail started a new thread). */
    message_id?: string;
    /** Inbound mail id (inb_…) - present on email.reply.received. */
    reply_id?: string;
    recipient?: string;
    subject?: string;
    from?: string;
    to?: string;
    tags?: { name: string; value: string }[];
    detail?: string;
    /* email.reply.received carries the parsed message so receivers can act
     * without a fetch back. text is capped at 20k chars; html stays behind
     * the replies API. */
    text?: string;
    text_truncated?: boolean;
    attachments?: { index: number; filename: string; type: string; size: number }[];
  };
}

/** Threading headers for a reply to inbound mail. References carries the
 *  whole ancestry (the inbound's own References, else the send it answered,
 *  then the inbound Message-ID). Gmail threads on In-Reply-To alone; Outlook
 *  wants the full chain or it files the reply as a new conversation. */
export function replyThreadHeaders(inbound: {
  message_id_header: string | null;
  references_header?: string | null;
  parent_provider_message_id?: string | null;
}): Record<string, string> | undefined {
  const angle = (id: string): string => (id.startsWith('<') ? id : `<${id}>`);
  const chain: string[] = [];
  const push = (id: string | null | undefined): void => {
    if (!id) return;
    const v = angle(id.trim());
    if (v.length > 2 && !chain.includes(v)) chain.push(v);
  };
  if (inbound.references_header) inbound.references_header.split(/\s+/).forEach(push);
  else push(inbound.parent_provider_message_id);
  push(inbound.message_id_header);
  if (chain.length === 0) return undefined;
  // Keep the root and the most recent links if a thread runs absurdly long.
  // Cloudflare refuses a header value over 2,048 bytes, so the newest links
  // that fit are kept after the root.
  const refs = [chain[0]];
  let size = chain[0].length;
  const recent: string[] = [];
  for (const link of chain.slice(1).reverse()) {
    if (recent.length === 29 || size + link.length + 1 > 2000) break;
    recent.unshift(link);
    size += link.length + 1;
  }
  refs.push(...recent);
  return {
    ...(inbound.message_id_header
      ? { 'In-Reply-To': angle(inbound.message_id_header.trim()) }
      : {}),
    References: refs.join(' '),
  };
}

/** Structural type for the Email Service send_email binding - kept minimal so
 *  release bundles do not depend on generated worker-configuration types.
 *  Attached to the send worker (delivery) and the api worker (test sends). */
export interface EmailBinding {
  send(message: {
    to: string | string[];
    cc?: string[];
    bcc?: string[];
    from: { email: string; name?: string } | string;
    replyTo?: string;
    subject: string;
    html?: string;
    text?: string;
    headers?: Record<string, string>;
    attachments?: {
      /** Strings are RAW content (not base64); binary goes as ArrayBuffer. */
      content: string | ArrayBuffer;
      filename: string;
      type?: string;
      disposition?: string;
      contentId?: string;
    }[];
  }): Promise<{ messageId?: string }>;
}

/** Signing headers for one webhook request. Postey-Signature-V2 covers a
 *  timestamp as well as the body, so a receiver that checks
 *  Postey-Timestamp is recent can reject a captured request replayed later.
 *  Postey-Signature (body only) stays for receivers that already verify it. */
export async function webhookSignatureHeaders(
  secret: string,
  body: string
): Promise<Record<string, string>> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return {
    'Postey-Timestamp': timestamp,
    'Postey-Signature': await signWebhook(secret, body),
    'Postey-Signature-V2': await signWebhook(secret, `${timestamp}.${body}`),
  };
}

export async function signWebhook(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `sha256=${[...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/* ── live inbox events ───────────────────────────────────────────────
 * Sent by whoever stores mail (inbound worker, dashboard compose/reply) to
 * the api worker's InboxHub Durable Object, which fans it out to open
 * dashboard tabs. The dashboard treats it as a hint to refetch, never as
 * data. */
export interface InboxLiveEvent {
  /** inbox.message: mail was stored. mail.changed: it was moved, read or
   *  starred. mail.sent / mail.failed: a waiting send finished. */
  type: 'inbox.message' | 'mail.changed' | 'mail.sent' | 'mail.failed';
  id: string;
  address_id: string;
  thread_id: string;
}

/** Structural view of a DurableObjectNamespace, so this package needs no
 *  workers-types dependency. */
export interface InboxHubNamespace<Id = unknown> {
  idFromName(name: string): Id;
  get(id: Id): { fetch(url: string, init?: RequestInit): Promise<Response> };
}

/** Best-effort: a hub that is missing (instance not yet updated) or down
 *  never affects storing the mail itself. */
export async function notifyInboxHub<Id>(
  hub: InboxHubNamespace<Id> | undefined,
  event: InboxLiveEvent
): Promise<void> {
  if (!hub) return;
  try {
    await hub.get(hub.idFromName('inbox')).fetch('https://inbox-hub/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    });
  } catch (err) {
    console.error('inbox hub notify failed:', err);
  }
}

/* ── webhook delivery ────────────────────────────────────────────────
 * Every webhook event fans out to the matching enabled webhooks. Each one
 * becomes a job on the instance's events queue (the WEBHOOKS producer
 * binding), which the send worker consumes with delayed retries - so a
 * slow or failing endpoint never outlives a request's waitUntil budget and
 * its delivery row is always written. Instances whose workers don't have
 * the binding yet deliver inline, as before, within the waitUntil budget. */

/** Structural D1 view (no workers-types dependency). */
/**
 * True when a member signs in with this address: it is their own mailbox,
 * private from admins inside Postey (dashboard, admin API keys, webhooks).
 * Shared inboxes and addresses nobody signs in with are not.
 */
export async function isMemberMailbox(
  db: WebhookDb,
  address: string | null | undefined
): Promise<boolean> {
  if (!address) return false;
  const row = await db
    .prepare("SELECT 1 AS hit FROM users WHERE email = lower(?) AND role = 'member'")
    .bind(address)
    .first<{ hit: number }>();
  return Boolean(row);
}

export interface WebhookDb {
  prepare(query: string): {
    bind(...values: unknown[]): {
      all<T = unknown>(): Promise<{ results: T[] }>;
      first<T = unknown>(): Promise<T | null>;
      run(): Promise<unknown>;
    };
  };
}

export interface WebhookProducer {
  sendBatch(messages: { body: WebhookJob }[]): Promise<unknown>;
}

export interface WebhookJob {
  kind: 'webhook';
  webhook_id: string;
  /** Stable across retries, so receivers can dedupe. */
  event_id: string;
  type: string;
  body: string;
}

export interface WebhookJobMessage {
  body: WebhookJob;
  attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

/** Attempts per event; the queue consumers allow at least this many. */
export const WEBHOOK_ATTEMPTS = 4;
/** Wait before attempt 2, 3, 4. */
const RETRY_DELAYS = [30, 120, 600];

export function isWebhookJob(body: unknown): body is WebhookJob {
  return (body as { kind?: unknown } | null)?.kind === 'webhook';
}

/** One POST, 10 s cap. The status code, or null when unreachable. */
async function postWebhook(
  hook: { url: string; secret: string },
  type: string,
  eventId: string,
  body: string
): Promise<number | null> {
  try {
    const res = await fetch(hook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await webhookSignatureHeaders(hook.secret, body)),
        'Postey-Event': type,
        'Postey-Event-Id': eventId,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    return res.status;
  } catch {
    return null;
  }
}

async function recordDelivery(
  db: WebhookDb,
  job: WebhookJob,
  ok: boolean,
  attempts: number,
  code: number | null
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO webhook_deliveries (id, webhook_id, event_id, event_type, status, attempts, response_code, last_attempt_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(
      newId('whd'),
      job.webhook_id,
      job.event_id,
      job.type,
      ok ? 'delivered' : 'failed',
      attempts,
      code,
      Date.now()
    )
    .run()
    .catch((err) => console.error('webhook delivery log failed:', err));
}

/** Finds the webhooks subscribed to `type` and hands each a job. */
export async function fanOutWebhook(
  env: { DB: WebhookDb; WEBHOOKS?: WebhookProducer },
  ctx: { waitUntil(p: Promise<unknown>): void },
  type: string,
  payload: unknown
): Promise<void> {
  const hooks = (
    await env.DB.prepare('SELECT id, url, secret, events_json FROM webhooks WHERE enabled = 1')
      .bind()
      .all<{ id: string; url: string; secret: string; events_json: string }>()
  ).results.filter((h) => {
    try {
      const events = JSON.parse(h.events_json) as string[];
      return events.includes(type) || events.includes('*');
    } catch {
      return false;
    }
  });
  if (hooks.length === 0) return;
  const body = JSON.stringify(payload);
  const jobs: WebhookJob[] = hooks.map((h) => ({
    kind: 'webhook',
    webhook_id: h.id,
    event_id: newId('evt'),
    type,
    body,
  }));

  if (env.WEBHOOKS) {
    try {
      await env.WEBHOOKS.sendBatch(jobs.map((job) => ({ body: job })));
      return;
    } catch (err) {
      console.error('webhook enqueue failed, delivering inline:', err);
    }
  }
  // Inline fallback: 3 attempts, 8 s each, 1 s + 2 s apart - at most ~27 s,
  // inside waitUntil's budget, so the delivery row is always written.
  ctx.waitUntil(
    Promise.all(
      jobs.map(async (job) => {
        const hook = hooks.find((h) => h.id === job.webhook_id)!;
        let code: number | null = null;
        let attempt = 0;
        while (attempt < 3) {
          attempt++;
          code = await postWebhook(hook, job.type, job.event_id, job.body);
          if (code !== null && code >= 200 && code < 300) break;
          if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1000));
        }
        await recordDelivery(
          env.DB,
          job,
          code !== null && code >= 200 && code < 300,
          attempt,
          code
        );
      })
    )
  );
}

/** Queue consumer side: one attempt per delivery, retried with backoff. */
export async function processWebhookJob(db: WebhookDb, msg: WebhookJobMessage): Promise<void> {
  const job = msg.body;
  const hook = await db
    .prepare('SELECT url, secret FROM webhooks WHERE id = ? AND enabled = 1')
    .bind(job.webhook_id)
    .first<{ url: string; secret: string }>();
  if (!hook) {
    msg.ack(); // deleted or disabled since: nothing to deliver
    return;
  }
  const code = await postWebhook(hook, job.type, job.event_id, job.body);
  const ok = code !== null && code >= 200 && code < 300;
  if (ok || msg.attempts >= WEBHOOK_ATTEMPTS) {
    await recordDelivery(db, job, ok, msg.attempts, code);
    msg.ack();
    return;
  }
  msg.retry({ delaySeconds: RETRY_DELAYS[msg.attempts - 1] ?? 600 });
}

/** A `?limit=` value clamped to 1..max. Blank, NaN or negative (SQLite
 *  treats LIMIT -1 as "no limit") fall back to the default. */
export function pageLimit(raw: string | undefined, fallback: number, max: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
}

/** A Content-Disposition value that survives any filename: an ASCII
 *  fallback (quotes, controls and non-ASCII replaced) plus the RFC 5987
 *  UTF-8 form. A raw "简历.pdf" or a CR/LF would make the Response
 *  constructor throw. */
export function contentDisposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_').trim() || 'download';
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}
