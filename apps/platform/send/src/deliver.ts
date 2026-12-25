/**
 * Inline delivery - a single attempt through Cloudflare Email Service, made
 * in the request path. There is no send queue: the caller gets Cloudflare's
 * real answer. Transient conditions (daily cap, rate limit, internal errors)
 * surface as HTTP errors for the caller to retry - a retried request with the
 * same idempotency key re-attempts the previously failed message instead of
 * replaying the failure. Delivery truth (delivered / bounced / complained)
 * still arrives asynchronously via the events queue (events.ts).
 */
import {
  fanOutWebhook,
  isMemberMailbox,
  newId,
  type EventType,
  type WebhookEvent,
} from '@postey/shared';
import type { Bindings } from './types';

const PERMANENT_CODES = new Set([
  'E_VALIDATION_ERROR',
  'E_FIELD_MISSING',
  'E_TOO_MANY_RECIPIENTS',
  'E_SENDER_NOT_VERIFIED',
  'E_SENDER_DOMAIN_NOT_AVAILABLE',
  'E_RECIPIENT_NOT_ALLOWED',
  'E_CONTENT_TOO_LARGE',
  'E_HEADER_NOT_ALLOWED',
  'E_HEADER_USE_API_FIELD',
  'E_HEADER_VALUE_INVALID',
  'E_HEADER_VALUE_TOO_LONG',
  'E_HEADER_NAME_INVALID',
  'E_HEADERS_TOO_LARGE',
  'E_HEADERS_TOO_MANY',
]);

const today = (): string => new Date().toISOString().slice(0, 10);

/** All we need from an execution context (Hono's and the runtime's both fit). */
interface WaitCtx {
  waitUntil(promise: Promise<unknown>): void;
}

const secondsToUtcMidnight = (): number => {
  const next = new Date();
  next.setUTCHours(24, 0, 0, 0);
  return Math.max(60, Math.ceil((next.getTime() - Date.now()) / 1000));
};

export interface DeliverArgs {
  id: string;
  domainId: string;
  fromEmail: string;
  fromName: string | null;
  replyTo: string | null;
  subject: string;
  headers: Record<string, string> | null;
  tagsJson: string | null;
  /** Live (unsuppressed) recipients only. */
  lists: { to: string[]; cc: string[]; bcc: string[] };
  html: string | null;
  text: string | null;
  attachments?: {
    content: ArrayBuffer;
    filename: string;
    type: string;
    disposition: string;
    contentId?: string;
  }[];
}

export type DeliverOutcome =
  | { kind: 'sent' }
  | { kind: 'suppressed'; code: string }
  | { kind: 'error'; http: 422 | 429 | 502; code: string; message: string; retryAfter?: number };

export async function deliverNow(
  env: Bindings,
  ctx: WaitCtx,
  args: DeliverArgs
): Promise<DeliverOutcome> {
  const { lists } = args;
  const day = today();
  const webhookRow = {
    id: args.id,
    subject: args.subject,
    from_email: args.fromEmail,
    tags_json: args.tagsJson,
  };

  /* Cloudflare needs a To. When suppression emptied To, CC stands in (those
   * addresses were visible anyway). BCC never does: listing them in To
   * would show every BCC recipient to the others, so with only BCC left
   * each gets their own copy, addressed to them alone. */
  const envelopes: { to: string[]; cc: string[]; bcc: string[] }[] =
    lists.to.length || lists.cc.length
      ? [
          {
            to: lists.to.length ? lists.to : lists.cc,
            cc: lists.to.length ? lists.cc : [],
            bcc: lists.bcc,
          },
        ]
      : lists.bcc.map((address) => ({ to: [address], cc: [], bcc: [] }));

  let response: { messageId?: string } | undefined;
  /** Copies Cloudflare refused, by the address they were addressed to. */
  const refused: { to: string; err: Error & { code?: string } }[] = [];
  for (const [i, envelope] of envelopes.entries()) {
    try {
      const accepted = await env.EMAIL.send({
        to: envelope.to,
        ...(envelope.cc.length ? { cc: envelope.cc } : {}),
        ...(envelope.bcc.length ? { bcc: envelope.bcc } : {}),
        from: { email: args.fromEmail, ...(args.fromName ? { name: args.fromName } : {}) },
        ...(args.replyTo ? { replyTo: args.replyTo } : {}),
        subject: args.subject,
        ...(args.html ? { html: args.html } : {}),
        ...(args.text ? { text: args.text } : {}),
        ...(args.headers ? { headers: args.headers } : {}),
        ...(args.attachments?.length ? { attachments: args.attachments } : {}),
      });
      response ??= accepted;
    } catch (raw) {
      const err = raw as Error & { code?: string };
      refused.push({ to: envelope.to[0] ?? '', err });
      // A cap or rate limit refuses every remaining copy too.
      if (err.code === 'E_DAILY_LIMIT_EXCEEDED' || err.code === 'E_RATE_LIMIT_EXCEEDED') {
        // Recorded as failed, or the copies never tried would count as sent.
        for (const rest of envelopes.slice(i + 1)) refused.push({ to: rest.to[0] ?? '', err });
        break;
      }
    }
  }

  const firstRefusal = refused[0];
  if (!response && firstRefusal) {
    const err = firstRefusal.err;
    const code = err.code ?? 'E_UNKNOWN';

    if (code === 'E_DAILY_LIMIT_EXCEEDED') {
      await env.DB.prepare(
        'INSERT INTO quota_usage (day, rejected) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET rejected = rejected + 1'
      )
        .bind(day)
        .run()
        .catch((err) =>
          console.error(`send ${args.id}: counting the daily-cap rejection failed`, err)
        );
      // Retryable: no email.failed webhook, or receivers would see
      // failed and then sent once the caller's retry goes through.
      await setStatus(env, args.id, 'failed', code, err.message);
      return {
        kind: 'error',
        http: 429,
        code,
        message: 'Cloudflare daily sending limit reached - retry after midnight UTC',
        retryAfter: secondsToUtcMidnight(),
      };
    }

    if (code === 'E_RATE_LIMIT_EXCEEDED') {
      await setStatus(env, args.id, 'failed', code, err.message);
      return {
        kind: 'error',
        http: 429,
        code,
        message: 'Cloudflare sending rate limit reached - retry shortly',
        retryAfter: 300,
      };
    }

    if (code === 'E_RECIPIENT_SUPPRESSED') {
      // Cloudflare's own suppression list refused a recipient. With one
      // recipient we know exactly who - mirror it into our list.
      const now = Date.now();
      const only = [...lists.to, ...lists.cc, ...lists.bcc];
      if (only.length > 1) {
        // Cloudflare refuses the whole send and doesn't say which address,
        // so nobody got it: say so instead of answering 200.
        await setStatus(env, args.id, 'failed', code, err.message);
        await dispatchWebhooks(env, ctx, webhookRow, 'failed');
        return {
          kind: 'error',
          http: 422,
          code,
          message:
            'Cloudflare refused the send because one of the recipients is on its suppression list, so no one received it. Remove that address and send again with a new Idempotency-Key.',
        };
      }
      await env.DB.prepare(
        'INSERT INTO suppressions (id, domain_id, address, reason, source_message_id, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
      )
        .bind(newId('sup'), null, only[0], 'hard_bounce', args.id, now)
        .run();
      await setStatus(env, args.id, 'suppressed', code, err.message);
      await dispatchWebhooks(env, ctx, webhookRow, 'suppressed');
      return { kind: 'suppressed', code };
    }

    if (PERMANENT_CODES.has(code)) {
      if (code === 'E_SENDER_NOT_VERIFIED' || code === 'E_SENDER_DOMAIN_NOT_AVAILABLE') {
        await noteSenderUnverified(env, args.domainId).catch(() => undefined);
      }
      await setStatus(env, args.id, 'failed', code, err.message);
      await dispatchWebhooks(env, ctx, webhookRow, 'failed');
      return { kind: 'error', http: 422, code, message: err.message };
    }

    /* E_DELIVERY_FAILED, E_INTERNAL_SERVER_ERROR, unknown: the caller retries
     * (safely, thanks to idempotency keys re-attempting failed messages).
     * Retryable, so no email.failed webhook. */
    await setStatus(env, args.id, 'failed', code, err.message);
    return { kind: 'error', http: 502, code, message: err.message };
  }

  /* Cloudflare accepted the mail. From here nothing may report a failure:
   * a 'failed' status would make the caller's idempotent retry send it
   * again. Bookkeeping errors are logged and retried once in the
   * background; the row stays 'sending' meanwhile, which replays as
   * success rather than resending.
   *
   * 'sent' = accepted by Cloudflare. The real outcome (delivered / bounced /
   * complained) arrives asynchronously via the Email Sending event
   * subscription and is applied in events.ts. */
  const now = Date.now();
  const record = (): Promise<unknown> =>
    env.DB.batch([
      env.DB.prepare(
        "UPDATE messages SET status = 'sent', provider_message_id = ?, sent_at = ?, completed_at = ?, error_code = NULL, error_message = NULL WHERE id = ?"
      ).bind(response?.messageId ?? null, now, now, args.id),
      env.DB.prepare(
        "UPDATE message_recipients SET status = 'sent', updated_at = ? WHERE message_id = ? AND status = 'queued'"
      ).bind(now, args.id),
      env.DB.prepare(
        'INSERT INTO quota_usage (day, sent) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET sent = sent + 1'
      ).bind(day),
      eventStmt(env, args.id, 'sent', null),
    ]);
  try {
    await record();
  } catch (err) {
    console.error(`send ${args.id}: accepted by Cloudflare, recording failed - retrying`, err);
    ctx.waitUntil(
      new Promise((r) => setTimeout(r, 2000))
        .then(record)
        .catch((again) => console.error(`send ${args.id}: recording failed twice`, again))
    );
  }
  /* Separate BCC copies Cloudflare refused while others went out: the
   * message counts as sent, those recipients as failed. */
  if (refused.length) {
    await env.DB.batch(
      refused.map(({ to, err }) =>
        env.DB.prepare(
          "UPDATE message_recipients SET status = 'failed', error = ?, updated_at = ? WHERE message_id = ? AND address = ?"
        ).bind(err.code ?? 'E_UNKNOWN', now, args.id, to)
      )
    ).catch((err) => console.error(`send ${args.id}: recording refused copies failed`, err));
  }
  await dispatchWebhooks(env, ctx, webhookRow, 'sent');
  return { kind: 'sent' };
}

/* One "sender not verified" answer can be a blip on Cloudflare's side; the
 * domain goes back to pending (and the dashboard shows it stopped) only
 * after three within ten minutes. Counted atomically in settings. */
const UNVERIFIED_WINDOW_MS = 10 * 60_000;
const UNVERIFIED_LIMIT = 3;
async function noteSenderUnverified(env: Bindings, domainId: string): Promise<void> {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO settings (key, value) VALUES (?1, json_object('n', 1, 'first', ?2))
     ON CONFLICT(key) DO UPDATE SET value = CASE
       WHEN ?2 - CAST(json_extract(settings.value, '$.first') AS INTEGER) >= ?3
         THEN json_object('n', 1, 'first', ?2)
       ELSE json_set(settings.value, '$.n', CAST(json_extract(settings.value, '$.n') AS INTEGER) + 1)
     END
     RETURNING CAST(json_extract(value, '$.n') AS INTEGER) AS n`
  )
    .bind(`sender_unverified:${domainId}`, now, UNVERIFIED_WINDOW_MS)
    .first<{ n: number }>();
  if ((row?.n ?? 0) < UNVERIFIED_LIMIT) return;
  await env.DB.batch([
    env.DB.prepare("UPDATE domains SET status = 'pending' WHERE id = ?").bind(domainId),
    env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(`sender_unverified:${domainId}`),
  ]);
}

function eventStmt(
  env: Bindings,
  messageId: string,
  event: EventType,
  meta: string | null
): D1PreparedStatement {
  return env.DB.prepare(
    'INSERT INTO message_events (id, message_id, event, meta_json, created_at) VALUES (?, ?, ?, ?, ?)'
  ).bind(newId('evt'), messageId, event, meta, Date.now());
}

async function setStatus(
  env: Bindings,
  messageId: string,
  status: string,
  code: string | null,
  message: string | null
): Promise<void> {
  const now = Date.now();
  const write = (): Promise<unknown> =>
    env.DB.batch([
      env.DB.prepare(
        'UPDATE messages SET status = ?, error_code = ?, error_message = ?, completed_at = ? WHERE id = ?'
      ).bind(status, code, message ? message.slice(0, 500) : null, now, messageId),
      env.DB.prepare(
        "UPDATE message_recipients SET status = ?, error = ?, updated_at = ? WHERE message_id = ? AND status IN ('queued')"
      ).bind(status, code, now, messageId),
      eventStmt(
        env,
        messageId,
        status === 'suppressed' ? 'suppressed' : 'failed',
        code ? JSON.stringify({ code }) : null
      ),
    ]);
  /* Nothing was sent, so the caller must still get Cloudflare's answer: a
   * throw here would turn it into a 500 and leave the row in 'sending'. One
   * retry, then log - a row left in 'sending' answers retries with 409. */
  try {
    await write();
  } catch {
    await new Promise((r) => setTimeout(r, 500));
    await write().catch((err) =>
      console.error(`send ${messageId}: recording status '${status}' failed twice`, err)
    );
  }
}

/* ── outbound webhooks ───────────────────────────────────────────── */

/** Fires matching webhooks in the background. Never throws and never
 *  delays the caller: the webhook lookup runs inside waitUntil too. */
export async function dispatchWebhooks(
  env: Bindings,
  ctx: WaitCtx,
  row: { id: string; subject: string; from_email: string; tags_json: string | null },
  event: EventType,
  extra?: { recipient?: string; detail?: string }
): Promise<void> {
  ctx.waitUntil(
    runWebhooks(env, ctx, row, event, extra).catch((err) =>
      console.error(`webhooks for ${row.id} (${event}) failed:`, err)
    )
  );
}

async function runWebhooks(
  env: Bindings,
  ctx: WaitCtx,
  row: { id: string; subject: string; from_email: string; tags_json: string | null },
  event: EventType,
  extra?: { recipient?: string; detail?: string }
): Promise<void> {
  // A member's own mailbox is private from admins: no webhooks for it.
  if (await isMemberMailbox(env.DB, row.from_email)) return;
  const payload: WebhookEvent = {
    type: `email.${event}`,
    created_at: new Date().toISOString(),
    data: {
      message_id: row.id,
      subject: row.subject,
      from: row.from_email,
      ...(extra?.recipient ? { recipient: extra.recipient } : {}),
      ...(extra?.detail ? { detail: extra.detail } : {}),
      ...(row.tags_json ? { tags: JSON.parse(row.tags_json) } : {}),
    },
  };
  await fanOutWebhook(env, ctx, payload.type, payload);
}
