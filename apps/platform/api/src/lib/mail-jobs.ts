/**
 * What the hub's clock runs: sends that are due, snoozed conversations
 * coming back, deleting mail for good, and adding mail to search. Every
 * step takes a bounded amount of work and can be repeated safely, so a run
 * that stops half-way is finished by the next one.
 */
import {
  BIN_DAYS,
  fileArrival,
  indexMessage,
  filesJson,
  plainText,
  refreshThread,
  snippetOf,
} from '@postey/shared';
import type { Bindings } from '../types';
import { deliverWaiting, loadBody } from './outbox';

const DAY = 86_400_000;
const SENDS = 20;
const PURGES = 10;
const INDEXES = 40;

export interface Changed {
  id: string;
  address_id: string;
}

/** Runs everything due. Returns when to run again (null: nothing waits)
 *  and the conversations that came back from snooze. */
export async function runDue(env: Bindings): Promise<{ next: number | null; woke: Changed[] }> {
  const now = Date.now();
  // One part failing must not stop the others: a broken index entry can't
  // hold up someone's scheduled send.
  const quietly = <T>(what: string, p: Promise<T>, fallback: T): Promise<T> =>
    p.catch((err) => {
      console.error(`mail job (${what}) failed:`, err);
      return fallback;
    });
  // Sends first and alone, so the rest never delays them.
  const moreSends = await quietly('send', sendDue(env, now), true);
  const [woke, morePurges, moreIndex] = await Promise.all([
    quietly('snooze', wakeSnoozed(env, now), [] as Changed[]),
    quietly('delete', purgeGone(env), false),
    quietly('index', indexPending(env, now), false),
  ]);
  const waiting = await env.DB.prepare(
    `SELECT MIN(at) AS at FROM (
       SELECT MIN(scheduled_at) AS at FROM messages WHERE status = 'scheduled'
       UNION ALL SELECT MIN(snoozed_until) FROM mail_threads WHERE snoozed_until IS NOT NULL)`
  ).first<{ at: number | null }>();
  const soon = Date.now() + 1000;
  const next =
    moreSends || morePurges || moreIndex
      ? soon
      : waiting?.at != null
        ? Math.max(waiting.at, soon)
        : null;
  return { next, woke };
}

async function sendDue(env: Bindings, now: number): Promise<boolean> {
  const due = (
    await env.DB.prepare(
      "SELECT id FROM messages WHERE status = 'scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT ?"
    )
      .bind(now, SENDS)
      .all<{ id: string }>()
  ).results;
  // A few at a time: attachments are held in memory while they're sent.
  for (let i = 0; i < due.length; i += 3) {
    await Promise.all(due.slice(i, i + 3).map((m) => deliverWaiting(env, m.id)));
  }
  return due.length === SENDS;
}

async function wakeSnoozed(env: Bindings, now: number): Promise<Changed[]> {
  const rows = await env.DB.prepare(
    `UPDATE mail_threads SET inbox_at = MAX(inbox_at, snoozed_until), snoozed_until = NULL
     WHERE snoozed_until <= ? RETURNING id, address_id`
  )
    .bind(now)
    .all<Changed>();
  return rows.results;
}

/* ── deleting for good ───────────────────────────────────────────── */

/** Marks conversations 'gone': they leave every list at once, and
 *  purgeGone removes what is stored for them in the background. */
export async function purgeGone(env: Bindings): Promise<boolean> {
  const gone = (
    await env.DB.prepare("SELECT id, address_id FROM mail_threads WHERE folder = 'gone' LIMIT ?")
      .bind(PURGES)
      .all<Changed>()
  ).results;
  for (const t of gone) await purgeThread(env, t);
  return gone.length === PURGES;
}

async function purgeThread(env: Bindings, t: Changed): Promise<void> {
  /* Received mail, and mail a person wrote here. Sends made with an API key
   * stay in the email log; they only leave the mailbox. */
  const CHUNK = 40;
  for (;;) {
    const [inbound, outbound] = await env.DB.batch<{ id: string; body_r2_key: string | null }>([
      env.DB.prepare(
        `SELECT id, body_r2_key FROM inbox_messages WHERE thread_id = ? AND address_id = ? LIMIT ${CHUNK}`
      ).bind(t.id, t.address_id),
      env.DB.prepare(
        `SELECT id, body_r2_key FROM messages WHERE thread_id = ? AND mailbox_id = ? AND api_key_id IS NULL
           AND status NOT IN ('scheduled', 'sending') LIMIT ${CHUNK}`
      ).bind(t.id, t.address_id),
    ]);
    const all = [...inbound.results, ...outbound.results];
    if (all.length === 0) break;
    // Files go before the rows that name them, so a failure part-way leaves
    // rows that still point at what's left.
    const keys = (
      await Promise.all(
        all.map(async (m) => [
          ...((await loadBody(env, m.body_r2_key)).attachments ?? []).map((f) => f.key),
          ...(m.body_r2_key ? [m.body_r2_key] : []),
        ])
      )
    ).flat();
    for (let i = 0; i < keys.length; i += 900) await env.BODIES.delete(keys.slice(i, i + 900));
    const ids = JSON.stringify(all.map((m) => m.id));
    const these = '(SELECT value FROM json_each(?))';
    await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM mail_fts WHERE rowid IN (SELECT doc FROM mail_docs WHERE message_id IN ${these})`
      ).bind(ids),
      env.DB.prepare(`DELETE FROM mail_docs WHERE message_id IN ${these}`).bind(ids),
      env.DB.prepare(`DELETE FROM mail_uploads WHERE message_id IN ${these}`).bind(ids),
      env.DB.prepare(`DELETE FROM inbox_messages WHERE id IN ${these}`).bind(ids),
      env.DB.prepare(`DELETE FROM message_events WHERE message_id IN ${these}`).bind(ids),
      env.DB.prepare(`DELETE FROM message_recipients WHERE message_id IN ${these}`).bind(ids),
      env.DB.prepare(`DELETE FROM messages WHERE id IN ${these}`).bind(ids),
    ]);
  }
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE messages SET mailbox_id = NULL WHERE thread_id = ? AND mailbox_id = ? AND status NOT IN ('scheduled', 'sending')"
    ).bind(t.id, t.address_id),
    env.DB.prepare(
      "DELETE FROM mail_threads WHERE id = ? AND address_id = ? AND folder = 'gone'"
    ).bind(t.id, t.address_id),
  ]);
}

/* ── search ──────────────────────────────────────────────────────── */

interface Unindexed {
  kind: 'inbox_messages' | 'messages';
  id: string;
  thread_id: string | null;
  box: string;
  subject: string;
  sender: string;
  recipients: string;
  body_r2_key: string | null;
  snippet: string | null;
  files_json: string | null;
}

/** Adds the newest mail that isn't in search yet: mail from before search
 *  existed, sent mail, and anything whose indexing failed. */
async function indexPending(env: Bindings, now: number): Promise<boolean> {
  const rows = (
    await env.DB.prepare(
      `SELECT * FROM (SELECT 'inbox_messages' AS kind, id, thread_id, address_id AS box, subject,
           COALESCE(from_name, '') || ' ' || from_email AS sender,
           to_email || ' ' || COALESCE(to_json, '') || ' ' || COALESCE(cc_json, '') AS recipients,
           body_r2_key, snippet, files_json, created_at
         FROM inbox_messages WHERE indexed_at IS NULL ORDER BY created_at DESC LIMIT ?1)
       UNION ALL
       SELECT * FROM (SELECT 'messages', id, thread_id, mailbox_id, subject,
           COALESCE(from_name, '') || ' ' || from_email,
           to_json || ' ' || COALESCE(cc_json, '') || ' ' || COALESCE(bcc_json, ''),
           body_r2_key, snippet, files_json, created_at
         FROM messages WHERE indexed_at IS NULL AND mailbox_id IS NOT NULL
           AND status NOT IN ('scheduled', 'sending') ORDER BY created_at DESC LIMIT ?1)
       LIMIT ?1`
    )
      .bind(INDEXES)
      .all<Unindexed>()
  ).results;
  for (let i = 0; i < rows.length; i += 10) {
    await Promise.all(
      rows.slice(i, i + 10).map(async (m) => {
        const thread = m.thread_id ?? m.id;
        const body = await loadBody(env, m.body_r2_key);
        // Mail from before this version has no file list or sent snippet.
        const files = m.files_json ?? filesJson(body.attachments ?? []);
        const snippet = m.snippet ?? (snippetOf(body.text, body.html) || null);
        const fill = files !== m.files_json || snippet !== m.snippet;
        await env.DB.batch([
          ...indexMessage(
            env.DB,
            {
              table: m.kind,
              id: m.id,
              threadId: thread,
              addressId: m.box,
              subject: m.subject,
              sender: m.sender,
              recipients: m.recipients,
              body: [
                plainText(body.text, body.html),
                ...(body.attachments ?? []).map((a) => a.filename),
              ].join(' '),
            },
            now
          ),
          ...(fill
            ? [
                env.DB.prepare(
                  `UPDATE ${m.kind} SET files_json = ?, snippet = ? WHERE id = ?`
                ).bind(files, snippet, m.id),
                ...refreshThread(env.DB, thread, m.box),
              ]
            : []),
        ]);
      })
    );
  }
  return rows.length === INDEXES;
}

/* ── catching up ─────────────────────────────────────────────────── */

/**
 * Files recent mail that has no conversation row or a stale one. During an
 * update the old inbound worker keeps storing mail for a minute after the
 * database has moved on; this makes sure none of it stays out of sight.
 */
export async function catchUp(env: Bindings, days = 2): Promise<number> {
  const since = Date.now() - days * DAY;
  await env.DB.prepare(
    `UPDATE messages SET mailbox_id = (SELECT i.address_id FROM inbox_messages i WHERE i.id = messages.in_reply_to_inbox_id)
     WHERE created_at > ? AND in_reply_to_inbox_id IS NOT NULL AND mailbox_id IS NULL AND api_key_id IS NOT NULL`
  )
    .bind(since)
    .run();
  const missed = (
    await env.DB.prepare(
      `SELECT m.id, COALESCE(m.thread_id, m.id) AS thread_id, m.address_id, m.from_email, m.created_at, 1 AS received
         FROM inbox_messages m LEFT JOIN mail_threads t ON t.address_id = m.address_id AND t.id = COALESCE(m.thread_id, m.id)
         WHERE m.created_at > ?1 AND (t.id IS NULL OR t.last_at < m.created_at)
           AND EXISTS (SELECT 1 FROM inbox_addresses a WHERE a.id = m.address_id)
       UNION ALL
       SELECT m.id, m.thread_id, m.mailbox_id, m.from_email, m.created_at, 0
         FROM messages m LEFT JOIN mail_threads t ON t.address_id = m.mailbox_id AND t.id = m.thread_id
         WHERE m.created_at > ?1 AND m.mailbox_id IS NOT NULL AND m.status NOT IN ('scheduled', 'canceled')
           AND (t.id IS NULL OR t.last_at < m.created_at)
       LIMIT 200`
    )
      .bind(since)
      .all<{
        id: string;
        thread_id: string;
        address_id: string;
        from_email: string;
        created_at: number;
        received: number;
      }>()
  ).results;
  for (const m of missed) {
    await env.DB.batch([
      ...refreshThread(env.DB, m.thread_id, m.address_id),
      ...(m.received
        ? [
            fileArrival(
              env.DB,
              { id: m.id, threadId: m.thread_id, addressId: m.address_id, from: m.from_email },
              { folder: 'inbox' },
              m.created_at
            ),
          ]
        : []),
    ]);
  }
  return missed.length;
}

/** Nightly: mail 30 days in Trash or Spam goes for good, and files added to
 *  emails that were never sent or kept are removed. */
export async function sweepMail(env: Bindings): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    "UPDATE mail_threads SET folder = 'gone' WHERE binned_at < ? AND folder IN ('trash', 'spam')"
  )
    .bind(now - BIN_DAYS * DAY)
    .run();
  const loose = (
    await env.DB.prepare(
      `SELECT id FROM mail_uploads u WHERE u.message_id IS NULL AND u.created_at < ?
         AND NOT EXISTS (SELECT 1 FROM mail_drafts d, json_each(d.uploads_json) f
                         WHERE d.user_id = u.user_id AND f.value = u.id)
       LIMIT 500`
    )
      .bind(now - 2 * DAY)
      .all<{ id: string }>()
  ).results.map((r) => r.id);
  if (loose.length) {
    await env.BODIES.delete(loose.map((id) => `uploads/${id}`));
    await env.DB.prepare('DELETE FROM mail_uploads WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(loose))
      .run();
  }
  // A send taken back while the worker stopped: the draft comes back too.
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE mail_drafts SET message_id = NULL WHERE message_id IS NOT NULL AND updated_at < ?
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = mail_drafts.message_id AND m.status != 'canceled')`
    ).bind(now - DAY / 24),
    env.DB.prepare(
      `DELETE FROM mail_drafts WHERE message_id IN (SELECT id FROM messages
         WHERE status NOT IN ('scheduled', 'sending', 'failed', 'canceled')
           AND id IN (SELECT message_id FROM mail_drafts WHERE message_id IS NOT NULL))`
    ),
  ]);
  await env.DB.prepare('DELETE FROM mail_autoreply_sent WHERE created_at < ?')
    .bind(now - 180 * DAY)
    .run();
  await catchUp(env, 7);
}
