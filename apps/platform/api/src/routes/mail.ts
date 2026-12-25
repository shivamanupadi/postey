/**
 * The mailbox: conversation lists and search, reading, filing, drafts,
 * attachments and sending. Everything here is limited to the mailboxes the
 * signed-in person may open (lib/access.ts); drafts and uploads are theirs
 * alone.
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  contentDisposition,
  filesJson,
  newId,
  notifyInboxHub,
  pageLimit,
  parseSearch,
  refreshThread,
  replyThreadHeaders,
  snippetOf,
  wakeHub,
} from '@postey/shared';
import { validate } from '../lib/validate';
import { canOpenAddress, canSeeFrom, mailScope, scopeSql } from '../lib/access';
import { deliverWaiting, loadBody, type StoredFile } from '../lib/outbox';
import { catchUp } from '../lib/mail-jobs';
import { readPrefs } from './mail-settings';
import type { Bindings, Variables } from '../types';

type Env = { Bindings: Bindings; Variables: Variables };
type Ctx = Context<Env>;
const app = new Hono<Env>();

const parseList = (json: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(json ?? '[]') as unknown;
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
};

/* Once per worker start: files mail an older inbound worker stored while
 * this version was being installed. */
let caughtUp = false;

/** Tells other open tabs that something about these conversations changed. */
function announce(c: Ctx, changed: { id: string; address_id: string }[]): void {
  c.executionCtx.waitUntil(
    Promise.all(
      changed.slice(0, 20).map((t) =>
        notifyInboxHub(c.env.INBOX_HUB, {
          type: 'mail.changed',
          id: t.id,
          thread_id: t.id,
          address_id: t.address_id,
        })
      )
    )
  );
}

/* ── lists ───────────────────────────────────────────────────────── */

interface ThreadRow {
  id: string;
  address_id: string;
  folder: string;
  subject: string;
  snippet: string | null;
  from_email: string | null;
  from_name: string | null;
  to_json: string | null;
  files_json: string | null;
  last_kind: 'in' | 'out';
  in_count: number;
  out_count: number;
  unread: number;
  last_at: number;
  starred_at: number | null;
  snoozed_until: number | null;
  sort: number;
  out_status: string | null;
  out_by: string | null;
}

/** Which conversations each folder shows, and what it is sorted by. */
const VIEWS: Record<
  string,
  {
    where: string;
    sort: string;
    asc?: boolean;
    /** Has a small index of its own, already in order. The "+" before the
     *  other columns keeps SQLite from reading a whole mailbox instead. */
    own?: boolean;
  }
> = {
  inbox: { where: "t.folder = 'inbox' AND t.snoozed_until IS NULL", sort: 't.inbox_at' },
  starred: {
    where: "t.starred_at IS NOT NULL AND +t.folder IN ('inbox', 'archive')",
    sort: 't.last_at',
    own: true,
  },
  snoozed: {
    where: 't.snoozed_until IS NOT NULL',
    sort: 't.snoozed_until',
    asc: true,
    own: true,
  },
  sent: {
    where: "t.sent_at IS NOT NULL AND +t.folder IN ('inbox', 'archive')",
    sort: 't.sent_at',
    own: true,
  },
  all: { where: "+t.folder IN ('inbox', 'archive')", sort: 't.last_at' },
  archive: { where: "+t.folder = 'archive' AND t.in_count > 0", sort: 't.last_at' },
  spam: { where: "t.folder = 'spam'", sort: 't.binned_at' },
  trash: { where: "t.folder = 'trash'", sort: 't.binned_at' },
};

/** Limits a query to one mailbox, one domain ("@bloom.com") or everything
 *  this person may see. Null: they asked for a mailbox that isn't theirs. */
async function boxSql(
  c: Ctx,
  column: string,
  box: string | undefined
): Promise<{ sql: string; binds: string[] } | null> {
  const mine = await mailScope(c);
  const scope = scopeSql(column, mine, 'id');
  if (!box && mine.mode === 'only' && mine.addressIds.length === 1) {
    return { sql: `${column} = ?`, binds: [mine.addressIds[0]] };
  }
  if (!box) return { sql: scope.sql, binds: [scope.bind] };
  if (box.startsWith('@')) {
    return {
      sql: `${column} IN (SELECT a.id FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id WHERE d.name = ?) AND ${scope.sql}`,
      binds: [box.slice(1).toLowerCase(), scope.bind],
    };
  }
  return (await canOpenAddress(c, box)) ? { sql: `${column} = ?`, binds: [box] } : null;
}

const files = (json: string | null): [string, number][] =>
  parseList(json) as unknown as [string, number][];

app.get('/mail/threads', async (c) => {
  if (!caughtUp) {
    caughtUp = true;
    c.executionCtx.waitUntil(
      catchUp(c.env).catch((err) => {
        caughtUp = false;
        console.error('catching up failed:', err);
      })
    );
  }
  const q = (c.req.query('q') ?? '').trim();
  const search = q ? parseSearch(q) : null;
  const asked = search?.folder ?? c.req.query('folder') ?? 'inbox';
  const limit = pageLimit(c.req.query('limit'), 50, 100);
  const cursor = /^(\d+)\.([\w-]+)$/.exec(c.req.query('cursor') ?? '');
  const box = c.req.query('box') || undefined;

  if (asked === 'drafts') return c.json(await draftRows(c, box, limit, cursor));
  if (asked === 'scheduled') return c.json(await scheduledRows(c, box, limit, cursor));

  // A search looks everywhere except Spam and Trash, unless told where.
  const view = VIEWS[search && !search.folder ? 'all' : asked];
  if (!view) return c.json({ data: [], next: null });
  const scope = await boxSql(c, view.own ? '+t.address_id' : 't.address_id', box);
  if (!scope) return c.json({ error: 'Not found' }, 404);

  // A search starts from what matched, not from the newest mail.
  const sort = search?.match ? `+${view.sort}` : view.sort;
  const where = [view.where, scope.sql];
  const binds: unknown[] = [...scope.binds];
  const tab = c.req.query('tab');
  const unread = search?.unread ?? (tab === 'unread' ? true : undefined);
  if (unread !== undefined) where.push(unread ? 't.unread > 0' : 't.unread = 0');
  if (search?.file || tab === 'files') where.push('t.files_json IS NOT NULL');
  if (search?.starred) where.push('t.starred_at IS NOT NULL');
  if (search?.after) {
    where.push('t.last_at >= ?');
    binds.push(search.after);
  }
  if (search?.before) {
    where.push('t.last_at < ?');
    binds.push(search.before);
  }
  if (search?.match) {
    where.push(
      `(t.address_id, t.id) IN (SELECT d.address_id, d.thread_id FROM mail_fts
         JOIN mail_docs d ON d.doc = mail_fts.rowid WHERE mail_fts MATCH ?)`
    );
    binds.push(search.match);
  } else if (
    search &&
    !search.file &&
    !search.starred &&
    !search.folder &&
    search.unread === undefined &&
    !search.after &&
    !search.before
  ) {
    return c.json({ data: [], next: null }); // nothing but punctuation
  }
  if (cursor) {
    where.push(`(${sort}, t.id) ${view.asc ? '>' : '<'} (?, ?)`);
    binds.push(Number(cursor[1]), cursor[2]);
  }
  const dir = view.asc ? 'ASC' : 'DESC';
  const rows = (
    await c.env.DB.prepare(
      `SELECT t.id, t.address_id, t.folder, t.subject, t.snippet, t.from_email, t.from_name, t.to_json,
              t.files_json, t.last_kind, t.in_count, t.out_count, t.unread, t.last_at, t.starred_at,
              t.snoozed_until, ${sort} AS sort, m.status AS out_status, m.sent_by AS out_by
       FROM mail_threads t LEFT JOIN messages m ON m.id = t.last_out_id
       WHERE ${where.join(' AND ')}
       ORDER BY ${sort} ${dir}, t.id ${dir} LIMIT ?`
    )
      .bind(...binds, limit)
      .all<ThreadRow>()
  ).results;

  // A conversation two mailboxes received shows once.
  const seen = new Map<string, ReturnType<typeof threadRow>>();
  for (const r of rows) {
    const known = seen.get(r.id);
    if (known) {
      known.boxes.push(r.address_id);
      known.unread ||= r.unread > 0;
    } else seen.set(r.id, threadRow(r));
  }
  const last = rows.length === limit ? rows[rows.length - 1] : null;
  return c.json({ data: [...seen.values()], next: last ? `${last.sort}.${last.id}` : null });
});

const threadRow = (r: ThreadRow) => ({
  kind: 'thread' as const,
  id: r.id,
  boxes: [r.address_id],
  folder: r.folder,
  subject: r.subject,
  snippet: r.snippet ?? '',
  from: r.from_email ? { email: r.from_email, name: r.from_name } : null,
  to: parseList(r.to_json),
  files: files(r.files_json),
  count: r.in_count + r.out_count,
  received: r.in_count,
  unread: r.unread > 0,
  starred: r.starred_at !== null,
  snoozed_until: r.snoozed_until,
  at: r.last_at,
  last_kind: r.last_kind,
  /** The newest email sent in it: how delivery went, and who wrote it. */
  status: r.out_status,
  sent_by: r.out_by,
});

type Cursor = RegExpExecArray | null;
const nextOf = (rows: { id: string; sort: number }[], limit: number): string | null =>
  rows.length === limit ? `${rows[limit - 1].sort}.${rows[limit - 1].id}` : null;

async function draftRows(c: Ctx, box: string | undefined, limit: number, cursor: Cursor) {
  const scope = await boxSql(c, 'address_id', box);
  const rows = (
    await c.env.DB.prepare(
      `SELECT id, address_id, thread_id, mode, to_json, subject, text, uploads_json, updated_at AS sort
       FROM mail_drafts WHERE user_id = ? AND message_id IS NULL ${box ? `AND ${scope?.sql ?? '0'}` : ''}
         ${cursor ? 'AND (updated_at, id) < (?, ?)' : ''}
       ORDER BY updated_at DESC, id DESC LIMIT ?`
    )
      .bind(
        c.get('user')!.id,
        ...(box ? (scope?.binds ?? []) : []),
        ...(cursor ? [Number(cursor[1]), cursor[2]] : []),
        limit
      )
      .all<{
        id: string;
        address_id: string;
        thread_id: string | null;
        mode: string;
        to_json: string;
        subject: string;
        text: string;
        uploads_json: string;
        sort: number;
      }>()
  ).results;
  return {
    data: rows.map((r) => ({
      kind: 'draft' as const,
      id: r.id,
      boxes: [r.address_id],
      thread_id: r.thread_id,
      subject: r.subject,
      snippet: snippetOf(r.text, null),
      to: parseList(r.to_json),
      file_count: parseList(r.uploads_json).length,
      at: r.sort,
    })),
    next: nextOf(rows, limit),
  };
}

async function scheduledRows(c: Ctx, box: string | undefined, limit: number, cursor: Cursor) {
  const scope = await boxSql(c, 'mailbox_id', box);
  if (!scope) return { data: [], next: null };
  const rows = (
    await c.env.DB.prepare(
      `SELECT id, mailbox_id, thread_id, to_json, subject, snippet, files_json, sent_by, scheduled_at AS sort
       FROM messages WHERE status = 'scheduled' AND outbox = 'later' AND ${scope.sql}
         ${cursor ? 'AND (scheduled_at, id) > (?, ?)' : ''}
       ORDER BY scheduled_at, id LIMIT ?`
    )
      .bind(...scope.binds, ...(cursor ? [Number(cursor[1]), cursor[2]] : []), limit)
      .all<{
        id: string;
        mailbox_id: string;
        thread_id: string;
        to_json: string;
        subject: string;
        snippet: string | null;
        files_json: string | null;
        sent_by: string | null;
        sort: number;
      }>()
  ).results;
  return {
    data: rows.map((r) => ({
      kind: 'scheduled' as const,
      id: r.id,
      boxes: [r.mailbox_id],
      thread_id: r.thread_id,
      subject: r.subject,
      snippet: r.snippet ?? '',
      to: parseList(r.to_json),
      files: files(r.files_json),
      sent_by: r.sent_by,
      at: r.sort,
    })),
    next: nextOf(rows, limit),
  };
}

/** The sidebar's numbers, per mailbox so the picker can add them up. */
app.get('/mail/counts', async (c) => {
  const threads = scopeSql('address_id', await mailScope(c), 'id');
  const out = scopeSql('mailbox_id', await mailScope(c), 'id');
  const [unread, snoozed, scheduled, drafts] = await c.env.DB.batch<{
    address_id: string;
    folder: string;
    n: number;
  }>([
    c.env.DB.prepare(
      `SELECT address_id, folder, COUNT(*) AS n FROM mail_threads
       WHERE unread > 0 AND folder IN ('inbox', 'spam') AND snoozed_until IS NULL AND ${threads.sql}
       GROUP BY address_id, folder`
    ).bind(threads.bind),
    c.env.DB.prepare(
      `SELECT address_id, COUNT(*) AS n FROM mail_threads
       WHERE snoozed_until IS NOT NULL AND ${threads.sql} GROUP BY address_id`
    ).bind(threads.bind),
    c.env.DB.prepare(
      `SELECT mailbox_id AS address_id, COUNT(*) AS n FROM messages
       WHERE status = 'scheduled' AND outbox = 'later' AND ${out.sql} GROUP BY mailbox_id`
    ).bind(out.bind),
    c.env.DB.prepare(
      'SELECT address_id, COUNT(*) AS n FROM mail_drafts WHERE user_id = ? AND message_id IS NULL GROUP BY address_id'
    ).bind(c.get('user')!.id),
  ]);
  const boxes: Record<string, Record<string, number>> = {};
  const add = (id: string, key: string, n: number): void => {
    (boxes[id] ??= {})[key] = n;
  };
  for (const r of unread.results) add(r.address_id, r.folder, r.n);
  for (const r of snoozed.results) add(r.address_id, 'snoozed', r.n);
  for (const r of scheduled.results) add(r.address_id, 'scheduled', r.n);
  for (const r of drafts.results) add(r.address_id, 'drafts', r.n);
  return c.json({ data: boxes });
});

/* ── one conversation ────────────────────────────────────────────── */

interface MessageRow {
  kind: 'in' | 'out';
  id: string;
  /** Null: an app sent it with an API key, from no one's mailbox. */
  box: string | null;
  from_email: string;
  from_name: string | null;
  reply_to: string | null;
  to_email: string | null;
  to_json: string | null;
  cc_json: string | null;
  bcc_json: string | null;
  subject: string;
  snippet: string | null;
  body_r2_key: string | null;
  read_at: number | null;
  status: string | null;
  error_message: string | null;
  outbox: string | null;
  scheduled_at: number | null;
  sent_by: string | null;
  at: number;
}
const IN_COLS = `'in' AS kind, id, address_id AS box, from_email, from_name, reply_to_email AS reply_to, to_email,
  to_json, cc_json, NULL AS bcc_json, subject, snippet, body_r2_key, read_at, NULL AS status,
  NULL AS error_message, NULL AS outbox, NULL AS scheduled_at, NULL AS sent_by, created_at AS at`;
const OUT_COLS = `'out' AS kind, id, mailbox_id AS box, from_email, from_name, NULL AS reply_to, NULL AS to_email,
  to_json, cc_json, bcc_json, subject, snippet, body_r2_key, NULL AS read_at, status,
  error_message, outbox, scheduled_at, sent_by, created_at AS at`;

async function withBody(c: Ctx, r: MessageRow) {
  const body = await loadBody(c.env, r.body_r2_key);
  return {
    html: body.html,
    text: body.text,
    attachments: (body.attachments ?? []).map(({ key: _k, ...meta }, index) => ({
      index,
      ...meta,
    })),
  };
}
const messageOf = (r: MessageRow) => ({
  kind: r.kind,
  id: r.id,
  box: r.box ?? '',
  /** Sent by an app through the API. */
  app: r.box === null,
  from: { email: r.from_email, name: r.from_name },
  reply_to: r.reply_to,
  // The To header, else the address it was delivered to.
  to: r.to_json ? parseList(r.to_json) : r.to_email ? [r.to_email] : [],
  cc: parseList(r.cc_json),
  bcc: parseList(r.bcc_json),
  /** The address it arrived at, when the To header doesn't say. */
  delivered_to: r.to_email,
  subject: r.subject,
  snippet: r.snippet ?? '',
  unread: r.kind === 'in' && r.read_at === null,
  status: r.status,
  error: r.error_message,
  waiting: r.status === 'scheduled' ? r.outbox : null,
  scheduled_at: r.status === 'scheduled' ? r.scheduled_at : null,
  sent_by: r.sent_by,
  at: r.at,
});

/** Email an app sent. (One taken back to edit has no key.) */
const FROM_APP = "mailbox_id IS NULL AND api_key_id IS NOT NULL AND status != 'canceled'";

/** Messages kept in one view of a conversation; bodies loaded up front. */
const THREAD_MAX = 200;
const OPEN_FIRST = 3;

app.get('/mail/threads/:id', async (c) => {
  const id = c.req.param('id');
  const scope = await mailScope(c);
  const inScope = scopeSql('address_id', scope, 'id');
  const outScope = scopeSql('mailbox_id', scope, 'id');
  /* The app email people answered, for whoever may read the address it was
   * sent from. */
  const appScope = scopeSql('from_email', scope, 'email');
  const user = c.get('user')!;
  const [state, received, sent, app, draft] = await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare(
      `SELECT address_id, folder, starred_at, snoozed_until FROM mail_threads WHERE id = ? AND ${inScope.sql}`
    ).bind(id, inScope.bind),
    c.env.DB.prepare(
      `SELECT ${IN_COLS} FROM inbox_messages WHERE thread_id = ? AND ${inScope.sql}
       ORDER BY created_at DESC LIMIT ${THREAD_MAX}`
    ).bind(id, inScope.bind),
    c.env.DB.prepare(
      `SELECT ${OUT_COLS} FROM messages WHERE thread_id = ? AND mailbox_id IS NOT NULL AND status != 'canceled'
         AND ${outScope.sql} ORDER BY created_at DESC LIMIT ${THREAD_MAX}`
    ).bind(id, outScope.bind),
    c.env.DB.prepare(
      `SELECT ${OUT_COLS} FROM messages WHERE thread_id = ? AND ${FROM_APP}
         AND ${appScope.sql} ORDER BY created_at DESC LIMIT ${THREAD_MAX}`
    ).bind(id, appScope.bind),
    c.env.DB.prepare(
      'SELECT id FROM mail_drafts WHERE thread_id = ? AND user_id = ? AND message_id IS NULL ORDER BY updated_at DESC LIMIT 1'
    ).bind(id, user.id),
  ]);
  const boxes = (
    state.results as {
      address_id: string;
      folder: string;
      starred_at: number | null;
      snoozed_until: number | null;
    }[]
  ).filter((b) => b.folder !== 'gone');
  const visible = new Set(boxes.map((b) => b.address_id));
  const own = [
    ...(received.results as unknown as MessageRow[]).filter((r) => visible.has(r.box!)),
    // A message waiting for its time has no conversation row of its own yet.
    ...(sent.results as unknown as MessageRow[]).filter(
      (r) => visible.has(r.box!) || r.status === 'scheduled'
    ),
  ];
  if (own.length === 0) return c.json({ error: 'Not found' }, 404);
  const rows = [...own, ...(app.results as unknown as MessageRow[])]
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
    .slice(-THREAD_MAX);

  /* Bodies live in R2, one object each. The newest few and everything
   * unread come with the conversation; the rest load when unfolded. */
  const open = new Set(rows.slice(-OPEN_FIRST).map((r) => r.id));
  for (const r of rows.filter((m) => m.kind === 'in' && m.read_at === null).slice(-10)) {
    open.add(r.id);
  }
  const outIds = rows.filter((r) => r.kind === 'out').map((r) => r.id);
  const [messages, people] = await Promise.all([
    Promise.all(
      rows.map(async (r) => {
        const body = open.has(r.id) ? await withBody(c, r) : null;
        const snippet = r.snippet ?? (body ? snippetOf(body.text, body.html) : '');
        return { ...messageOf(r), snippet, body };
      })
    ),
    outIds.length
      ? c.env.DB.prepare(
          `SELECT message_id, address, kind, status, error FROM message_recipients
           WHERE message_id IN (SELECT value FROM json_each(?))`
        )
          .bind(JSON.stringify(outIds))
          .all<{
            message_id: string;
            address: string;
            kind: string;
            status: string;
            error: string | null;
          }>()
          .then((r) => r.results)
      : [],
  ]);
  const order = ['inbox', 'archive', 'spam', 'trash'];
  const main = [...boxes].sort((a, b) => order.indexOf(a.folder) - order.indexOf(b.folder))[0];
  return c.json({
    data: {
      id,
      subject: rows[0].subject,
      boxes: [...new Set(rows.map((r) => r.box))],
      folder: main?.folder ?? 'scheduled',
      starred: boxes.some((b) => b.starred_at !== null),
      snoozed_until: main?.snoozed_until ?? null,
      draft_id: (draft.results[0]?.id as string | undefined) ?? null,
      messages: messages.map((m) => ({
        ...m,
        recipients: people
          .filter((p) => p.message_id === m.id)
          .map(({ message_id: _m, ...rest }) => rest),
      })),
    },
  });
});

/** One message this person may open, or null. */
async function findMessage(c: Ctx, id: string): Promise<MessageRow | null> {
  const row = await c.env.DB.prepare(
    id.startsWith('inb')
      ? `SELECT ${IN_COLS} FROM inbox_messages WHERE id = ?`
      : `SELECT ${OUT_COLS} FROM messages WHERE id = ? AND (mailbox_id IS NOT NULL OR (${FROM_APP}))`
  )
    .bind(id)
    .first<MessageRow>();
  if (!row) return null;
  const mine = row.box ? await canOpenAddress(c, row.box) : await canSeeFrom(c, row.from_email);
  return mine ? row : null;
}

app.get('/mail/messages/:id', async (c) => {
  const row = await findMessage(c, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  return c.json({ data: { ...messageOf(row), body: await withBody(c, row) } });
});

/** "Show original": the headers and both parts, as they were received. */
app.get('/mail/messages/:id/original', async (c) => {
  const row = await findMessage(c, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  const body = await loadBody(c.env, row.body_r2_key);
  return c.json({ data: { headers: body.headers ?? null, text: body.text, html: body.html } });
});

/* ── filing ──────────────────────────────────────────────────────── */

const ids = z.array(z.string().max(64)).min(1).max(200);

interface Before {
  id: string;
  address_id: string;
  folder: string;
  starred_at: number | null;
  snoozed_until: number | null;
  binned_at: number | null;
  inbox_at: number;
  from_email: string | null;
}

/** What each action changes. `?1` is now, `?2` the snooze time. */
const ACTIONS: Record<string, string> = {
  archive: "folder = 'archive', snoozed_until = NULL, binned_at = NULL",
  inbox:
    "folder = 'inbox', snoozed_until = NULL, binned_at = NULL, inbox_at = CASE WHEN inbox_at = 0 THEN last_at ELSE inbox_at END",
  trash: "folder = 'trash', snoozed_until = NULL, binned_at = ?1",
  spam: "folder = 'spam', snoozed_until = NULL, binned_at = ?1",
  star: 'starred_at = COALESCE(starred_at, ?1)',
  unstar: 'starred_at = NULL',
  snooze: "folder = 'inbox', snoozed_until = ?2, binned_at = NULL",
  read: 'unread = 0',
  unread: 'unread = MAX(unread, 1)',
};

app.post(
  '/mail/update',
  validate(
    'json',
    z.object({
      ids,
      action: z.enum(Object.keys(ACTIONS) as [string, ...string[]]),
      until: z.number().int().optional(),
    })
  ),
  async (c) => {
    const { ids: threads, action, until } = c.req.valid('json');
    const now = Date.now();
    if (action === 'snooze' && (!until || until <= now || until > now + 5 * 366 * 86_400_000)) {
      return c.json({ error: 'Pick a time in the future.' }, 422);
    }
    const scope = scopeSql('address_id', await mailScope(c), 'id');
    const list = JSON.stringify(threads);
    const target = `id IN (SELECT value FROM json_each(?3)) AND ${scope.sql.replace('?', '?4')} AND folder != 'gone'`;
    const user = c.get('user')!;
    const db = c.env.DB;
    const [before] = await db.batch<Before>([
      // What it was, so Undo can put it back exactly.
      db
        .prepare(
          `SELECT id, address_id, folder, starred_at, snoozed_until, binned_at, inbox_at, from_email
           FROM mail_threads WHERE ?1 IS NOT NULL AND ?2 IS NOT NULL AND ${target}`
        )
        .bind(now, 0, list, scope.bind),
      ...(action === 'read'
        ? [
            db
              .prepare(
                `UPDATE inbox_messages SET read_at = ? WHERE read_at IS NULL
                   AND thread_id IN (SELECT value FROM json_each(?)) AND ${scope.sql}`
              )
              .bind(now, list, scope.bind),
          ]
        : []),
      ...(action === 'unread'
        ? [
            // The newest received message, as if it had just come in.
            db
              .prepare(
                `UPDATE inbox_messages SET read_at = NULL WHERE id IN (
                   SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY thread_id, address_id
                       ORDER BY created_at DESC, id DESC) AS n
                     FROM inbox_messages WHERE thread_id IN (SELECT value FROM json_each(?)) AND ${scope.sql})
                   WHERE n = 1)`
              )
              .bind(list, scope.bind),
          ]
        : []),
      db
        .prepare(
          `UPDATE mail_threads SET ${ACTIONS[action]}
           WHERE COALESCE(?1, ?2) IS NOT NULL AND ${target} ${action === 'unread' ? 'AND in_count > 0' : ''}`
        )
        .bind(now, until ?? 0, list, scope.bind),
      ...(action === 'spam'
        ? [
            /* Reported: new mail from these senders goes to Spam. Never an
             * address on one of our own domains, or a colleague's mail could
             * be sent there by one click. */
            db
              .prepare(
                `INSERT OR IGNORE INTO mail_blocks (user_id, pattern, kind, created_at)
                 SELECT DISTINCT ?5, from_email, 'spam', ?1 FROM mail_threads
                 WHERE COALESCE(?1, ?2) IS NOT NULL AND ${target} AND from_email IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM domains d WHERE from_email LIKE '%@' || d.name)`
              )
              .bind(now, 0, list, scope.bind, user.id),
          ]
        : []),
      ...(action === 'inbox'
        ? [
            // "Not spam": stop sending their mail there.
            db
              .prepare(
                `DELETE FROM mail_blocks WHERE user_id = ? AND kind = 'spam' AND pattern IN (
                   SELECT from_email FROM mail_threads WHERE id IN (SELECT value FROM json_each(?)) AND ${scope.sql})`
              )
              .bind(user.id, list, scope.bind),
          ]
        : []),
    ]);
    if (action === 'snooze') c.executionCtx.waitUntil(wakeHub(c.env.INBOX_HUB, until!));
    announce(c, before.results);
    return c.json({ data: { before: before.results } });
  }
);

/** Undo: puts conversations back the way /mail/update found them. */
app.post(
  '/mail/restore',
  validate(
    'json',
    z.object({
      before: z
        .array(
          z.object({
            id: z.string().max(64),
            address_id: z.string().max(64),
            folder: z.enum(['inbox', 'archive', 'spam', 'trash']),
            starred_at: z.number().nullable(),
            snoozed_until: z.number().nullable(),
            binned_at: z.number().nullable(),
            inbox_at: z.number(),
            from_email: z.string().max(320).nullish(),
          })
        )
        .min(1)
        .max(400),
      reported: z.boolean().optional(),
    })
  ),
  async (c) => {
    const { before, reported } = c.req.valid('json');
    const scope = scopeSql('address_id', await mailScope(c), 'id');
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE mail_threads SET folder = b.value ->> 'folder', starred_at = b.value ->> 'starred_at',
           snoozed_until = b.value ->> 'snoozed_until', binned_at = b.value ->> 'binned_at',
           inbox_at = b.value ->> 'inbox_at'
         FROM json_each(?) b
         WHERE mail_threads.id = b.value ->> 'id' AND mail_threads.address_id = b.value ->> 'address_id'
           AND mail_threads.folder != 'gone' AND ${scope.sql.replace('address_id', 'mail_threads.address_id')}`
      ).bind(JSON.stringify(before), scope.bind),
      ...(reported
        ? [
            c.env.DB.prepare(
              `DELETE FROM mail_blocks WHERE user_id = ? AND kind = 'spam' AND pattern IN (SELECT value FROM json_each(?))`
            ).bind(c.get('user')!.id, JSON.stringify(before.map((b) => b.from_email ?? ''))),
          ]
        : []),
    ]);
    const next = Math.min(...before.map((b) => b.snoozed_until ?? Infinity));
    if (Number.isFinite(next)) c.executionCtx.waitUntil(wakeHub(c.env.INBOX_HUB, next));
    announce(c, before);
    return c.json({ data: { ok: true } });
  }
);

/** Deletes for good: these conversations, or a whole Trash or Spam. Only
 *  what is already in one of the two. */
app.post(
  '/mail/delete',
  validate(
    'json',
    z.union([
      z.object({ ids }),
      z.object({ empty: z.enum(['trash', 'spam']), box: z.string().max(300).optional() }),
    ])
  ),
  async (c) => {
    const input = c.req.valid('json');
    const scope = await boxSql(c, 'address_id', 'empty' in input ? input.box : undefined);
    if (!scope) return c.json({ error: 'Not found' }, 404);
    const res = await (
      'ids' in input
        ? c.env.DB.prepare(
            `UPDATE mail_threads SET folder = 'gone' WHERE folder IN ('trash', 'spam')
             AND id IN (SELECT value FROM json_each(?)) AND ${scope.sql}`
          ).bind(JSON.stringify(input.ids), ...scope.binds)
        : c.env.DB.prepare(
            `UPDATE mail_threads SET folder = 'gone' WHERE folder = ? AND ${scope.sql}`
          ).bind(input.empty, ...scope.binds)
    ).run();
    c.executionCtx.waitUntil(wakeHub(c.env.INBOX_HUB, Date.now()));
    return c.json({ data: { deleted: res.meta.changes ?? 0 } });
  }
);

/* ── files for an email being written ────────────────────────────── */

/** Everything attached to one email. Cloudflare takes 25 MiB per message,
 *  and encoding a file for email makes it a third larger. */
const MAX_FILES_BYTES = 15 * 1024 * 1024;
const MAX_FILES = 20;

app.post('/mail/uploads', async (c) => {
  const filename =
    (c.req.query('name') ?? 'file').replace(/[\r\n\0/\\]/g, '_').slice(0, 200) || 'file';
  const size = Number(c.req.header('content-length') ?? 0);
  if (size > MAX_FILES_BYTES) return c.json({ error: `${filename} is over the 15 MB limit.` }, 413);
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength === 0) return c.json({ error: `${filename} is empty.` }, 422);
  if (bytes.byteLength > MAX_FILES_BYTES) {
    return c.json({ error: `${filename} is over the 15 MB limit.` }, 413);
  }
  const type = (c.req.header('content-type') || 'application/octet-stream').slice(0, 200);
  const id = newId('upl');
  await c.env.BODIES.put(`uploads/${id}`, bytes, { httpMetadata: { contentType: type } });
  await c.env.DB.prepare(
    'INSERT INTO mail_uploads (id, user_id, filename, type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
    .bind(id, c.get('user')!.id, filename, type, bytes.byteLength, Date.now())
    .run();
  return c.json({ data: { id, filename, type, size: bytes.byteLength } });
});

/** Forwarding: copies a received or sent email's files into a new one. */
app.post(
  '/mail/uploads/copy',
  validate('json', z.object({ message_id: z.string().max(64) })),
  async (c) => {
    const row = await findMessage(c, c.req.valid('json').message_id);
    if (!row) return c.json({ error: 'Not found' }, 404);
    const body = await loadBody(c.env, row.body_r2_key);
    const chosen: StoredFile[] = [];
    let total = 0;
    let skipped = 0;
    for (const f of (body.attachments ?? []).filter((a) => a.disposition !== 'inline')) {
      if (chosen.length >= MAX_FILES || total + f.size > MAX_FILES_BYTES) skipped++;
      else {
        chosen.push(f);
        total += f.size;
      }
    }
    const copied = await Promise.all(
      chosen.map(async (f) => {
        const obj = await c.env.BODIES.get(f.key);
        if (!obj) return null;
        const id = newId('upl');
        await c.env.BODIES.put(`uploads/${id}`, await obj.arrayBuffer(), {
          httpMetadata: { contentType: f.type },
        });
        await c.env.DB.prepare(
          'INSERT INTO mail_uploads (id, user_id, filename, type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
          .bind(id, c.get('user')!.id, f.filename, f.type, f.size, Date.now())
          .run();
        return { id, filename: f.filename, type: f.type, size: f.size };
      })
    );
    const done = copied.filter((f) => f !== null);
    return c.json({ data: { files: done, skipped: skipped + chosen.length - done.length } });
  }
);

app.get('/mail/uploads/:id', async (c) => {
  const row = await c.env.DB.prepare(
    'SELECT filename, type FROM mail_uploads WHERE id = ? AND user_id = ?'
  )
    .bind(c.req.param('id'), c.get('user')!.id)
    .first<{ filename: string; type: string }>();
  const obj = row && (await c.env.BODIES.get(`uploads/${c.req.param('id')}`));
  if (!row || !obj) return c.json({ error: 'Not found' }, 404);
  const inline = /^image\/(?!svg)/i.test(row.type);
  return new Response(obj.body, {
    headers: {
      'Content-Type': row.type,
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', row.filename),
      'Cache-Control': 'private, max-age=300',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

/* ── drafts ──────────────────────────────────────────────────────── */

const email = z.string().trim().toLowerCase().max(320).pipe(z.email());
const draftFields = {
  address_id: z.string().min(1).max(64),
  mode: z.enum(['new', 'reply', 'reply_all', 'forward']).default('new'),
  /** The message it answers or forwards. */
  source_id: z.string().max(64).nullish(),
  subject: z
    .string()
    .max(990)
    .transform((s) => s.replace(/[\r\n\0]+/g, ' ')),
  html: z.string().max(1_000_000),
  text: z.string().max(500_000),
  /** Put the email it answers underneath. */
  quote: z.boolean().default(true),
  uploads: z.array(z.string().max(64)).max(MAX_FILES).default([]),
};
// A draft keeps whatever was typed, complete addresses or not.
const loose = z.array(z.string().max(320)).max(60).default([]);
const draftInput = z.object({ ...draftFields, to: loose, cc: loose, bcc: loose });

interface DraftRow {
  id: string;
  address_id: string;
  mode: string;
  source_id: string | null;
  thread_id: string | null;
  to_json: string;
  cc_json: string;
  bcc_json: string;
  subject: string;
  html: string;
  text: string;
  quote: number;
  uploads_json: string;
  updated_at: number;
}

/** Creates or replaces a draft of this person's. Returns false when the id
 *  is someone else's or already sent. */
async function saveDraft(
  c: Ctx,
  id: string,
  d: z.infer<typeof draftInput>,
  threadId: string | null
): Promise<boolean> {
  const now = Date.now();
  const res = await c.env.DB.prepare(
    `INSERT INTO mail_drafts (id, user_id, address_id, mode, source_id, thread_id, to_json, cc_json, bcc_json,
       subject, html, text, quote, uploads_json, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15)
     ON CONFLICT(id) DO UPDATE SET address_id = ?3, mode = ?4, source_id = ?5, thread_id = ?6, to_json = ?7,
       cc_json = ?8, bcc_json = ?9, subject = ?10, html = ?11, text = ?12, quote = ?13, uploads_json = ?14,
       updated_at = ?15
     WHERE mail_drafts.user_id = ?2 AND mail_drafts.message_id IS NULL`
  )
    .bind(
      id,
      c.get('user')!.id,
      d.address_id,
      d.mode,
      d.source_id ?? null,
      threadId,
      JSON.stringify(d.to),
      JSON.stringify(d.cc),
      JSON.stringify(d.bcc),
      d.subject,
      d.html,
      d.text,
      d.quote ? 1 : 0,
      JSON.stringify(d.uploads),
      now
    )
    .run();
  return (res.meta.changes ?? 0) > 0;
}

const DRAFT_ID = /^drf_[0-9a-f]{24}$/;

/* The browser names the draft, so a save that is retried or overtaken by
 * the next one can't leave two copies. */
app.put('/mail/drafts/:id', validate('json', draftInput), async (c) => {
  const id = c.req.param('id');
  if (!DRAFT_ID.test(id)) return c.json({ error: 'Not found' }, 404);
  const d = c.req.valid('json');
  const source = d.source_id ? await findMessage(c, d.source_id) : null;
  const thread = source && d.mode !== 'forward' ? await threadOf(c.env, source) : null;
  if (!(await saveDraft(c, id, d, thread))) {
    return c.json({ error: 'This draft was already sent or deleted.' }, 409);
  }
  return c.json({ data: { id, saved_at: Date.now() } });
});

app.get('/mail/drafts/:id', async (c) => {
  const row = await c.env.DB.prepare(
    'SELECT * FROM mail_drafts WHERE id = ? AND user_id = ? AND message_id IS NULL'
  )
    .bind(c.req.param('id'), c.get('user')!.id)
    .first<DraftRow>();
  if (!row) return c.json({ error: 'Not found' }, 404);
  const uploads = await uploadRows(c, parseList(row.uploads_json));
  return c.json({
    data: {
      id: row.id,
      address_id: row.address_id,
      mode: row.mode,
      source_id: row.source_id,
      thread_id: row.thread_id,
      to: parseList(row.to_json),
      cc: parseList(row.cc_json),
      bcc: parseList(row.bcc_json),
      subject: row.subject,
      html: row.html,
      quote: row.quote === 1,
      files: uploads.map(({ id, filename, type, size }) => ({ id, filename, type, size })),
    },
  });
});

app.delete('/mail/drafts/:id', async (c) => {
  // Its files are swept nightly; keeping them a while lets Undo bring it back.
  await c.env.DB.prepare(
    'DELETE FROM mail_drafts WHERE id = ? AND user_id = ? AND message_id IS NULL'
  )
    .bind(c.req.param('id'), c.get('user')!.id)
    .run();
  return c.json({ data: { ok: true } });
});

interface UploadRow {
  id: string;
  filename: string;
  type: string;
  size: number;
}
async function uploadRows(c: Ctx, wanted: string[]): Promise<UploadRow[]> {
  if (wanted.length === 0) return [];
  const rows = (
    await c.env.DB.prepare(
      `SELECT id, filename, type, size FROM mail_uploads
       WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`
    )
      .bind(c.get('user')!.id, JSON.stringify(wanted))
      .all<UploadRow>()
  ).results;
  return wanted.flatMap((id) => rows.find((r) => r.id === id) ?? []);
}

/* ── sending ─────────────────────────────────────────────────────── */

const threadOf = async (env: Bindings, m: MessageRow): Promise<string> =>
  (
    await env.DB.prepare(
      `SELECT thread_id FROM ${m.kind === 'in' ? 'inbox_messages' : 'messages'} WHERE id = ?`
    )
      .bind(m.id)
      .first<{ thread_id: string | null }>()
  )?.thread_id ?? m.id;

/** Headers that make mail apps show a reply in its conversation. */
async function threadHeaders(
  env: Bindings,
  source: MessageRow
): Promise<Record<string, string> | undefined> {
  if (source.kind === 'in') {
    const row = await env.DB.prepare(
      `SELECT m.message_id_header, m.references_header, p.provider_message_id AS parent_provider_message_id
       FROM inbox_messages m LEFT JOIN messages p ON p.id = m.reply_to_message_id WHERE m.id = ?`
    )
      .bind(source.id)
      .first<Parameters<typeof replyThreadHeaders>[0]>();
    return row ? replyThreadHeaders(row) : undefined;
  }
  // Following up on our own email.
  const row = await env.DB.prepare(
    'SELECT provider_message_id, headers_json FROM messages WHERE id = ?'
  )
    .bind(source.id)
    .first<{ provider_message_id: string | null; headers_json: string | null }>();
  if (!row?.provider_message_id) return undefined;
  const earlier = row.headers_json
    ? ((JSON.parse(row.headers_json) as Record<string, string>).References ?? null)
    : null;
  return replyThreadHeaders({
    message_id_header: row.provider_message_id,
    references_header: earlier,
  });
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The answered or forwarded email, placed under the new text the way other
 *  mail apps do it, so they fold it away. */
async function quoted(
  env: Bindings,
  source: MessageRow,
  forward: boolean,
  timeZone: string | undefined
): Promise<{ html: string; text: string; inline: StoredFile[] }> {
  const body = await loadBody(env, source.body_r2_key);
  let when: string;
  try {
    when = new Date(source.at).toLocaleString('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timeZone || 'UTC',
    });
  } catch {
    when = new Date(source.at).toUTCString();
  }
  const who = source.from_name ? `${source.from_name} <${source.from_email}>` : source.from_email;
  const to = (source.to_json ? parseList(source.to_json) : [source.to_email ?? '']).join(', ');
  // Only what's inside <body>, without scripts; very large mail as text.
  let html = body.html && body.html.length < 700_000 ? body.html : null;
  if (html) {
    html = (/<body[^<>]*>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(html)?.[1] ?? html)
      .replace(/<!doctype[^<>]*>|<\/?html[^<>]*>|<\/?body[^<>]*>/gi, '')
      .replace(/<head\b[^<>]*>[\s\S]*?<\/head\s*>/gi, '')
      .replace(/<script\b[^<>]*>[\s\S]*?<\/script\s*>/gi, '');
  }
  const text = body.text ?? '';
  const inner = html ?? `<div style="white-space:pre-wrap">${escapeHtml(text)}</div>`;
  // Pictures inside the text travel with a forward; a reply leaves them out.
  const used = (body.attachments ?? []).filter(
    (f) => f.content_id && inner.includes(`cid:${f.content_id}`)
  );
  if (forward) {
    const lines = [`From: ${who}`, `Date: ${when}`, `Subject: ${source.subject}`, `To: ${to}`];
    return {
      html: `<br><div class="gmail_quote"><div>---------- Forwarded message ---------<br>${lines.map(escapeHtml).join('<br>')}</div><br>${inner}</div>`,
      text: `\n\n---------- Forwarded message ---------\n${lines.join('\n')}\n\n${text}`,
      inline: used.map((f) => ({ ...f, disposition: 'inline' })),
    };
  }
  return {
    html: `<br><div class="gmail_quote"><div>On ${escapeHtml(when)}, ${escapeHtml(who)} wrote:</div><blockquote type="cite" class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${inner.replace(/<img\b[^<>]*src=["']?cid:[^<>]*>/gi, '')}</blockquote></div>`,
    text: `\n\nOn ${when}, ${who} wrote:\n${text
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n')}`,
    inline: [],
  };
}

const sendInput = z
  .object({
    ...draftFields,
    /** The draft being sent; the browser made up its id. */
    draft_id: z.string().regex(DRAFT_ID),
    to: z.array(email).min(1, 'Add at least one person in To'),
    cc: z.array(email).default([]),
    bcc: z.array(email).default([]),
    /** When to send it. Absent: now, after the undo time. */
    send_at: z.number().int().nullish(),
    time_zone: z.string().max(64).optional(),
  })
  .refine((d) => d.to.length + d.cc.length + d.bcc.length <= 50, {
    message: 'An email can have at most 50 recipients.',
  });

app.post('/mail/send', validate('json', sendInput), async (c) => {
  const d = c.req.valid('json');
  const env = c.env;
  const user = c.get('user')!;
  const now = Date.now();
  if (!env.EMAIL) {
    return c.json({ error: 'This instance needs an update from postey.app to send email.' }, 501);
  }
  if (d.send_at && (d.send_at < now || d.send_at > now + 366 * 86_400_000)) {
    return c.json({ error: 'Pick a time in the next 12 months.' }, 422);
  }
  if (!(await canOpenAddress(c, d.address_id))) return c.json({ error: 'Mailbox not found' }, 404);

  const seen = new Set<string>();
  const once = (list: string[]): string[] =>
    list.filter((a) => (seen.has(a) ? false : (seen.add(a), true)));
  const to = once(d.to);
  const cc = once(d.cc);
  const bcc = once(d.bcc);
  const everyone = [...to, ...cc, ...bcc];

  const [boxes, stopped, already] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT a.local_part, d.id AS domain_id, d.name, d.status
       FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id WHERE a.id = ?`
    ).bind(d.address_id),
    env.DB.prepare(
      `SELECT s.address FROM suppressions s WHERE s.address IN (SELECT value FROM json_each(?1))
         AND (s.domain_id IS NULL OR s.domain_id = (SELECT domain_id FROM inbox_addresses WHERE id = ?2))`
    ).bind(JSON.stringify(everyone), d.address_id),
    env.DB.prepare('SELECT message_id FROM mail_drafts WHERE id = ? AND user_id = ?').bind(
      d.draft_id,
      user.id
    ),
  ]);
  const box = boxes.results[0] as
    { local_part: string; domain_id: string; name: string; status: string } | undefined;
  if (!box) return c.json({ error: 'Mailbox not found' }, 404);
  if (box.status !== 'active') {
    return c.json(
      { error: `${box.name} can't send yet. Finish its setup on the Domains page.` },
      409
    );
  }
  if (stopped.results.length) {
    const who = stopped.results.map((r) => r.address as string);
    return c.json(
      { error: `${who.join(', ')} ${who.length > 1 ? 'are' : 'is'} on the suppression list.` },
      409
    );
  }
  // The same draft sent twice (a double click, a retried request): one email.
  const priorId = already.results[0]?.message_id as string | null | undefined;
  if (priorId) return c.json({ data: { id: priorId, repeated: true } });

  const uploads = await uploadRows(c, d.uploads);
  if (uploads.length !== d.uploads.length) {
    return c.json({ error: 'An attachment is missing. Remove it and add it again.' }, 409);
  }
  if (uploads.reduce((n, f) => n + f.size, 0) > MAX_FILES_BYTES) {
    return c.json({ error: 'Attachments can be 15 MB in total.' }, 413);
  }

  const source = d.source_id ? await findMessage(c, d.source_id) : null;
  if (d.mode !== 'new' && !source) {
    return c.json({ error: 'The email this answers no longer exists.' }, 409);
  }
  const forward = d.mode === 'forward';
  const [headers, quote, prefs, thread] = await Promise.all([
    source && !forward ? threadHeaders(env, source) : undefined,
    source && (d.quote || forward) ? quoted(env, source, forward, d.time_zone) : null,
    readPrefs(env, user.id),
    source && !forward ? threadOf(env, source) : null,
  ]);

  const id = newId('msg');
  const threadId = thread ?? id;
  const fromEmail = `${box.local_part}@${box.name}`;
  const attachments: StoredFile[] = [
    ...uploads.map((f) => ({
      key: `uploads/${f.id}`,
      filename: f.filename,
      type: f.type,
      size: f.size,
      disposition: 'attachment',
      content_id: null,
    })),
    ...(quote?.inline ?? []),
  ];
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:14px;line-height:1.55">${d.html}</div>${quote?.html ?? ''}`;
  const bodyKey = `bodies/${id}.json`;
  await env.BODIES.put(
    bodyKey,
    JSON.stringify({
      html,
      text: d.text + (quote?.text ?? ''),
      ...(attachments.length ? { attachments } : {}),
    })
  );

  const later = Boolean(d.send_at);
  const due = d.send_at ?? now + prefs.undo_seconds * 1000;
  if (!(await saveDraft(c, d.draft_id, d, thread))) {
    await env.BODIES.delete(bodyKey);
    return c.json({ error: 'This email was already sent.' }, 409);
  }
  /* The claim, first in the transaction: the draft can carry one message, so
   * of two requests at once only one inserts anything. */
  const mine = 'EXISTS (SELECT 1 FROM mail_drafts WHERE id = ? AND message_id = ?)';
  const [claim] = await env.DB.batch([
    env.DB.prepare(
      'UPDATE mail_drafts SET message_id = ? WHERE id = ? AND user_id = ? AND message_id IS NULL'
    ).bind(id, d.draft_id, user.id),
    env.DB.prepare(
      `INSERT INTO messages (id, thread_id, domain_id, api_key_id, from_email, from_name, to_json, cc_json,
         bcc_json, reply_to, subject, snippet, files_json, body_r2_key, headers_json, status, outbox,
         scheduled_at, in_reply_to_inbox_id, mailbox_id, sent_by, created_at)
       SELECT ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ? WHERE ${mine}`
    ).bind(
      id,
      threadId,
      box.domain_id,
      fromEmail,
      prefs.name || null,
      JSON.stringify(to),
      cc.length ? JSON.stringify(cc) : null,
      bcc.length ? JSON.stringify(bcc) : null,
      fromEmail,
      d.subject || '(no subject)',
      snippetOf(d.text, null) || null,
      filesJson(attachments),
      bodyKey,
      headers ? JSON.stringify(headers) : null,
      later ? 'later' : 'undo',
      due,
      source?.kind === 'in' && !forward ? source.id : null,
      d.address_id,
      user.email,
      now,
      d.draft_id,
      id
    ),
    ...(
      [
        [to, 'to'],
        [cc, 'cc'],
        [bcc, 'bcc'],
      ] as const
    ).map(([list, kind]) =>
      env.DB.prepare(
        `INSERT INTO message_recipients (message_id, address, kind, status, updated_at)
         SELECT ?, r.value, ?, 'queued', ? FROM json_each(?) r WHERE ${mine}`
      ).bind(id, kind, now, JSON.stringify(list), d.draft_id, id)
    ),
    env.DB.prepare(
      `INSERT INTO message_events (id, message_id, event, meta_json, created_at)
       SELECT ?, ?, 'queued', ?, ? WHERE ${mine}`
    ).bind(newId('evt'), id, JSON.stringify({ composed_from: d.address_id }), now, d.draft_id, id),
    env.DB.prepare(
      `UPDATE mail_uploads SET message_id = ? WHERE user_id = ? AND id IN (SELECT value FROM json_each(?)) AND ${mine}`
    ).bind(id, user.id, JSON.stringify(d.uploads), d.draft_id, id),
    ...refreshThread(env.DB, threadId, d.address_id),
  ]);
  if (!claim.meta.changes) {
    await env.BODIES.delete(bodyKey);
    const other = await env.DB.prepare(
      'SELECT message_id FROM mail_drafts WHERE id = ? AND user_id = ?'
    )
      .bind(d.draft_id, user.id)
      .first<{ message_id: string | null }>();
    return other?.message_id
      ? c.json({ data: { id: other.message_id, repeated: true } })
      : c.json({ error: 'This email was already sent.' }, 409);
  }
  announce(c, [{ id: threadId, address_id: d.address_id }]);

  // Undo switched off: send while they wait, so they see the real answer.
  if (!later && prefs.undo_seconds === 0) {
    const sending = deliverWaiting(env, id);
    c.executionCtx.waitUntil(sending);
    const outcome = await sending;
    if (outcome.kind === 'failed') return c.json({ error: outcome.error, id }, 502);
    if (outcome.kind === 'waiting') await wakeHub(env.INBOX_HUB, now + 60_000);
    return c.json({ data: { id, thread_id: threadId, undo_until: null, send_at: null } });
  }
  if (!(await wakeHub(env.INBOX_HUB, due)) && !(await wakeHub(env.INBOX_HUB, due))) {
    if (later) {
      // Nothing would send it at that time, so say so instead of "Scheduled".
      await takeBack(env, id, user.id);
      return c.json({ error: 'Scheduling is not available right now. Try again.' }, 503);
    }
    c.executionCtx.waitUntil(
      new Promise((r) => setTimeout(r, Math.min(due - now, 20_000))).then(async () => {
        await env.DB.prepare(
          "UPDATE messages SET scheduled_at = ? WHERE id = ? AND status = 'scheduled'"
        )
          .bind(Date.now(), id)
          .run();
        await deliverWaiting(env, id);
      })
    );
  }
  return c.json({
    data: {
      id,
      thread_id: threadId,
      undo_until: later ? null : due,
      send_at: later ? due : null,
    },
  });
});

/** Turns a message that hasn't gone out (or that failed) back into the
 *  draft it came from. Null when it's too late. */
async function takeBack(env: Bindings, id: string, userId: string): Promise<string | null> {
  const [row] = (
    await env.DB.batch<{ id: string; thread_id: string; mailbox_id: string; was: string }>([
      /* 'canceled' first: from here the clock can't send it. A failed send
       * stays in the email log and leaves the mailbox. */
      env.DB.prepare(
        `UPDATE messages SET status = CASE status WHEN 'scheduled' THEN 'canceled' ELSE status END,
           mailbox_id = CASE status WHEN 'failed' THEN NULL ELSE mailbox_id END
         WHERE id = ?1 AND status IN ('scheduled', 'failed')
           AND EXISTS (SELECT 1 FROM mail_drafts WHERE message_id = ?1 AND user_id = ?2)
         RETURNING id, thread_id, status AS was,
           (SELECT address_id FROM mail_drafts WHERE message_id = ?1) AS mailbox_id`
      ).bind(id, userId),
    ])
  )[0].results;
  if (!row) return null;
  const canceled = row.was === 'canceled';
  const res = await env.DB.batch<{ id: string }>([
    env.DB.prepare(
      'UPDATE mail_drafts SET message_id = NULL, updated_at = ? WHERE message_id = ? RETURNING id'
    ).bind(Date.now(), id),
    env.DB.prepare('UPDATE mail_uploads SET message_id = NULL WHERE message_id = ?').bind(id),
    ...(canceled
      ? [
          env.DB.prepare('DELETE FROM message_events WHERE message_id = ?').bind(id),
          env.DB.prepare('DELETE FROM message_recipients WHERE message_id = ?').bind(id),
          env.DB.prepare('DELETE FROM messages WHERE id = ?').bind(id),
        ]
      : []),
    ...refreshThread(env.DB, row.thread_id, row.mailbox_id),
  ]);
  if (canceled) await env.BODIES.delete(`bodies/${id}.json`).catch(() => undefined);
  return res[0].results[0]?.id ?? null;
}

/** Undo send, Edit on a scheduled email, and "Edit and try again". */
app.post('/mail/outbox/:id/edit', async (c) => {
  const draft = await takeBack(c.env, c.req.param('id'), c.get('user')!.id);
  if (!draft) return c.json({ error: "It's too late to change this email. It was sent." }, 409);
  return c.json({ data: { draft_id: draft } });
});

/** Sends a scheduled email now. */
app.post('/mail/outbox/:id/now', async (c) => {
  const row = await findMessage(c, c.req.param('id'));
  if (!row) return c.json({ error: 'Not found' }, 404);
  const sending = deliverWaiting(c.env, row.id);
  c.executionCtx.waitUntil(sending);
  const outcome = await sending;
  if (outcome.kind === 'failed') return c.json({ error: outcome.error }, 502);
  if (outcome.kind === 'waiting') await wakeHub(c.env.INBOX_HUB, Date.now() + 60_000);
  return c.json({ data: { ok: true } });
});

export const mailRoute = app;
