/**
 * Mailbox logic used by every worker that stores or changes mail: keeping
 * mail_threads (one row per conversation per mailbox) current, search,
 * snippets, filters and the rules for automatic replies.
 */

/** Structural D1 view, so this package needs no workers-types dependency. */
interface Db<S> {
  prepare(query: string): { bind(...values: unknown[]): S };
}

export const FOLDERS = ['inbox', 'archive', 'spam', 'trash'] as const;
export type Folder = (typeof FOLDERS)[number];

/** How long mail stays in Trash and Spam before it is deleted for good. */
export const BIN_DAYS = 30;

/* ── conversations ───────────────────────────────────────────────── */

/* Messages that count towards a conversation: everything received, and
 * everything sent except what is still waiting for a time someone picked. */
const IN = 'FROM inbox_messages WHERE thread_id = ?1 AND address_id = ?2';
const OUT = `FROM messages WHERE thread_id = ?1 AND mailbox_id = ?2 AND status != 'canceled'
  AND NOT (status = 'scheduled' AND outbox = 'later')`;
const NEWEST = 'ORDER BY created_at DESC, id DESC LIMIT 1';

const REFRESH = `INSERT INTO mail_threads
  (id, address_id, folder, subject, snippet, from_email, from_name, to_json, files_json, last_kind,
   last_out_id, in_count, out_count, unread, last_at, inbox_at, sent_at)
SELECT ?1, ?2,
  CASE WHEN i.n > 0 THEN 'inbox' ELSE 'archive' END,
  COALESCE((SELECT subject FROM (SELECT subject, created_at, id ${IN}
     UNION ALL SELECT subject, created_at, id ${OUT}) ORDER BY created_at, id LIMIT 1), ''),
  (SELECT snippet FROM (SELECT snippet, created_at, id ${IN}
     UNION ALL SELECT snippet, created_at, id ${OUT}) ${NEWEST}),
  (SELECT from_email ${IN} ${NEWEST}),
  (SELECT from_name ${IN} ${NEWEST}),
  (SELECT to_json ${OUT} ${NEWEST}),
  (SELECT files_json FROM (SELECT files_json, created_at, id ${IN} AND files_json IS NOT NULL
     UNION ALL SELECT files_json, created_at, id ${OUT} AND files_json IS NOT NULL) ${NEWEST}),
  CASE WHEN COALESCE(o.at, 0) > COALESCE(i.at, 0) THEN 'out' ELSE 'in' END,
  (SELECT id ${OUT} ${NEWEST}),
  i.n, o.n, i.unread, MAX(COALESCE(i.at, 0), COALESCE(o.at, 0)), COALESCE(i.at, 0), o.at
FROM (SELECT COUNT(*) AS n, MAX(created_at) AS at, COALESCE(SUM(read_at IS NULL), 0) AS unread ${IN}) i,
     (SELECT COUNT(*) AS n, MAX(created_at) AS at ${OUT}) o
WHERE i.n + o.n > 0
ON CONFLICT(address_id, id) DO UPDATE SET
  subject = excluded.subject, snippet = excluded.snippet, from_email = excluded.from_email,
  from_name = excluded.from_name, to_json = excluded.to_json, files_json = excluded.files_json,
  last_kind = excluded.last_kind, last_out_id = excluded.last_out_id, in_count = excluded.in_count,
  out_count = excluded.out_count, unread = excluded.unread, last_at = excluded.last_at,
  inbox_at = MAX(mail_threads.inbox_at, excluded.inbox_at), sent_at = excluded.sent_at`;

/**
 * Rebuilds one conversation's row from its messages. Idempotent, so it is
 * safe after any change; put it in the same batch as the change. What a
 * person decided (folder, star, snooze) is left alone.
 */
export function refreshThread<S>(db: Db<S>, threadId: string, addressId: string): S[] {
  return [
    db.prepare(REFRESH).bind(threadId, addressId),
    db
      .prepare(
        `DELETE FROM mail_threads WHERE id = ?1 AND address_id = ?2
           AND NOT EXISTS (SELECT 1 ${IN}) AND NOT EXISTS (SELECT 1 ${OUT})`
      )
      .bind(threadId, addressId),
  ];
}

/**
 * Files a conversation after new mail arrived in it. Normal mail brings it
 * back to the Inbox. 'archive' never takes a conversation out of the Inbox
 * that was already there. Mail from a blocked or reported sender bins the
 * conversation only when nobody else has written in it, so one blocked
 * person can't hide a thread other people are in.
 */
export function fileArrival<S>(
  db: Db<S>,
  mail: { id: string; threadId: string; addressId: string; from: string },
  filing: { folder: Folder; star?: boolean },
  now: number
): S {
  const alone = `NOT EXISTS (SELECT 1 FROM inbox_messages x WHERE x.thread_id = ?1 AND x.address_id = ?2 AND x.from_email != ?5)`;
  return db
    .prepare(
      `UPDATE mail_threads SET
         folder = CASE ?4
           WHEN 'inbox' THEN 'inbox'
           WHEN 'archive' THEN CASE WHEN folder = 'inbox' AND in_count > 1 THEN 'inbox' ELSE 'archive' END
           ELSE CASE WHEN ${alone} THEN ?4 ELSE folder END END,
         binned_at = CASE WHEN ?4 IN ('inbox', 'archive') THEN NULL
           WHEN ${alone} THEN ?6 ELSE binned_at END,
         snoozed_until = CASE WHEN ?4 = 'inbox' THEN NULL ELSE snoozed_until END,
         starred_at = CASE WHEN ?7 = 1 THEN COALESCE(starred_at, ?6) ELSE starred_at END
       WHERE id = ?1 AND address_id = ?2 AND EXISTS (SELECT 1 FROM inbox_messages WHERE id = ?3)`
    )
    .bind(
      mail.threadId,
      mail.addressId,
      mail.id,
      filing.folder,
      mail.from,
      now,
      filing.star ? 1 : 0
    );
}

/* ── search index ────────────────────────────────────────────────── */

export interface SearchDoc {
  table: 'inbox_messages' | 'messages';
  id: string;
  threadId: string;
  addressId: string;
  subject: string;
  sender: string;
  recipients: string;
  body: string;
}

/** Text worth indexing: capped, without the long tokens (tracking links,
 *  encoded blobs) nobody types into a search box. */
export const searchText = (body: string): string =>
  body
    .slice(0, 60_000)
    .replace(/\S{80,}/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 20_000);

/** Adds one message to search. Safe to repeat. */
export function indexMessage<S>(db: Db<S>, d: SearchDoc, now: number): S[] {
  return [
    db
      .prepare(
        'INSERT OR IGNORE INTO mail_docs (message_id, thread_id, address_id) VALUES (?, ?, ?)'
      )
      .bind(d.id, d.threadId, d.addressId),
    db
      .prepare(
        `INSERT OR REPLACE INTO mail_fts (rowid, subject, sender, recipients, body)
         SELECT doc, ?2, ?3, ?4, ?5 FROM mail_docs WHERE message_id = ?1`
      )
      .bind(d.id, d.subject, d.sender, d.recipients, searchText(d.body)),
    db.prepare(`UPDATE ${d.table} SET indexed_at = ? WHERE id = ?`).bind(now, d.id),
  ];
}

export interface MailSearch {
  /** An FTS5 query, or null when only the flags below narrow the list. */
  match: string | null;
  unread?: boolean;
  starred?: boolean;
  file?: boolean;
  folder?: string;
  after?: number;
  before?: number;
}

const FTS_COLUMN: Record<string, string> = {
  from: 'sender',
  to: 'recipients',
  subject: 'subject',
};

/**
 * Reads what people type in the search box: words, "exact phrases", -not,
 * from: to: subject: has:attachment is:unread is:starred in:sent
 * after:2026-01-31 before:2026-02-28. Everything has to match.
 */
export function parseSearch(input: string): MailSearch {
  const out: MailSearch = { match: null };
  const want: string[] = [];
  const not: string[] = [];
  const tokens = input.slice(0, 500).match(/-?\w+:"[^"]*"?|-?"[^"]*"?|\S+/g) ?? [];
  for (const token of tokens.slice(0, 20)) {
    const negated = token.length > 1 && token.startsWith('-');
    const raw = negated ? token.slice(1) : token;
    const op = /^(from|to|subject|has|is|in|after|before):(.+)$/is.exec(raw);
    const key = op?.[1].toLowerCase();
    const value = (op ? op[2] : raw).replace(/"/g, ' ').trim();
    if (key === 'has') {
      if (/^(attachments?|files?)$/i.test(value)) out.file = true;
      continue;
    }
    if (key === 'is') {
      if (/^unread$/i.test(value)) out.unread = true;
      if (/^read$/i.test(value)) out.unread = false;
      if (/^starred$/i.test(value)) out.starred = true;
      continue;
    }
    if (key === 'in') {
      out.folder = value.toLowerCase();
      continue;
    }
    if (key === 'after' || key === 'before') {
      const at = Date.parse(value.replace(/\//g, '-'));
      if (Number.isFinite(at)) out[key] = at;
      continue;
    }
    // Punctuation alone has nothing to look up.
    if (!/[\p{L}\p{N}]/u.test(value)) continue;
    const quoted = raw.includes('"');
    const phrase = `"${value}"${quoted ? '' : '*'}`;
    (negated ? not : want).push(key ? `{${FTS_COLUMN[key]}} : ${phrase}` : phrase);
  }
  if (want.length) {
    out.match = want.join(' AND ') + not.map((n) => ` NOT ${n}`).join('');
  }
  return out;
}

/* ── text ────────────────────────────────────────────────────────── */

const HISTORY_MARKERS = [
  /^On\s.{4,160}\swrote:$/,
  /^-{2,}\s*Original Message\s*-{2,}$/i,
  /^_{8,}$/,
  /^(-{2,}\s*)?(Begin forwarded message|Forwarded message)\b/i,
];

/* [^<>]* rather than [^>]+: with no closing '>', the latter rescans to the
 * end of the string from every '<', which hostile mail can turn into
 * minutes of CPU. This one is linear. */
const htmlToLines = (html: string): string =>
  html
    .replace(/<(style|script|head|title)\b[^<>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/gi, '&');

/** The readable text of an email, for search and webhooks. */
export function plainText(text: string | null, html: string | null, cap = 256_000): string {
  return text?.trim() ? text.slice(0, cap) : html ? htmlToLines(html.slice(0, cap)) : '';
}

function stripHistory(body: string): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const idx = lines.findIndex(
    (l, i) =>
      HISTORY_MARKERS.some((re) => re.test(l.trim())) ||
      l.startsWith('>') ||
      (/^From:/i.test(l.trim()) && lines.slice(i, i + 6).some((n) => /^Subject:/i.test(n.trim())))
  );
  if (idx < 0) return body;
  return lines.slice(0, idx).join('\n').trim() || body;
}

/** The first words a person wrote, without quoted history. */
export function snippetOf(text: string | null, html: string | null): string {
  const source = text?.trim()
    ? text.slice(0, 64_000)
    : html
      ? htmlToLines(
          html
            .slice(0, 64_000)
            .replace(/<blockquote[^<>]*type="cite"[\s\S]*$/i, '')
            .replace(
              /<div[^<>]*class="(?:gmail_quote|yahoo_quoted|moz-cite-prefix)[^<>]*>[\s\S]*$/i,
              ''
            )
        )
      : '';
  // Marketing mail pads its preview with invisible characters.
  return stripHistory(source)
    .replace(/[\u00ad\u034f\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

/** The short file list a conversation row shows: [[name, bytes], …].
 *  Images placed inside the text aren't files to the reader. */
export function filesJson(
  files: { filename: string; size: number; disposition?: string }[]
): string | null {
  const shown = files.filter((f) => f.disposition !== 'inline');
  return shown.length
    ? JSON.stringify(shown.slice(0, 20).map((f) => [f.filename.slice(0, 120), f.size]))
    : null;
}

/* ── filters and blocked senders ─────────────────────────────────── */

export const FILTER_ACTIONS = ['archive', 'star', 'read', 'not_spam', 'trash'] as const;
export type FilterAction = (typeof FILTER_ACTIONS)[number];

export interface MailFilter {
  from_has: string | null;
  to_has: string | null;
  subject_has: string | null;
  has_file: number;
  action: string;
}

export interface FilterableMail {
  from: string;
  fromName: string | null;
  /** Every address it was sent to, joined. */
  to: string;
  subject: string;
  hasFile: boolean;
}

/** Every box a person filled in has to match; an empty filter never does. */
export function filterMatches(f: MailFilter, mail: FilterableMail): boolean {
  const has = (hay: string, needle: string | null): boolean =>
    !needle || hay.toLowerCase().includes(needle.toLowerCase());
  if (!f.from_has && !f.to_has && !f.subject_has && !f.has_file) return false;
  return (
    has(`${mail.fromName ?? ''} ${mail.from}`, f.from_has) &&
    has(mail.to, f.to_has) &&
    has(mail.subject, f.subject_has) &&
    (!f.has_file || mail.hasFile)
  );
}

/** The patterns that would block this sender: the address and its domain. */
export const blockPatterns = (email: string): string[] => {
  const e = email.toLowerCase();
  return [e, e.slice(e.lastIndexOf('@') + 1)];
};

/** Where new mail goes, from the filters it matches and whether its sender
 *  was blocked or reported. Trash wins, then spam, then archive. */
export function fileMail(
  filters: MailFilter[],
  blocked: 'block' | 'spam' | null,
  mail: FilterableMail
): { folder: Folder; star: boolean; read: boolean } {
  const actions = new Set(filters.filter((f) => filterMatches(f, mail)).map((f) => f.action));
  const folder: Folder =
    blocked === 'block' || actions.has('trash')
      ? 'trash'
      : blocked === 'spam' && !actions.has('not_spam')
        ? 'spam'
        : actions.has('archive')
          ? 'archive'
          : 'inbox';
  return { folder, star: actions.has('star'), read: actions.has('read') };
}

/* ── automatic replies ───────────────────────────────────────────── */

/**
 * Whether an automatic reply may answer this mail (RFC 3834): never to
 * other machines, lists or bounces, or two auto-replies answer each other
 * forever.
 */
export function mayAutoReply(mail: {
  envelopeFrom: string;
  from: string;
  mailbox: string;
  header(name: string): string | null | undefined;
}): boolean {
  const { from, mailbox, header } = mail;
  if (!mail.envelopeFrom || mail.envelopeFrom === '<>' || !from.includes('@')) return false;
  if (from === mailbox) return false;
  if (/^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?)\b/i.test(from))
    return false;
  const auto = header('auto-submitted');
  if (auto && auto.trim().toLowerCase() !== 'no') return false;
  if (/^\s*(bulk|list|junk|auto_reply)/i.test(header('precedence') ?? '')) return false;
  return ![
    'list-id',
    'list-unsubscribe',
    'x-auto-response-suppress',
    'x-autoreply',
    'feedback-id',
  ].some((h) => header(h));
}

/* ── the hub's clock ─────────────────────────────────────────────── */

/** Asks the hub to run what is due at `at` (scheduled sends, snoozes).
 *  Best effort: the nightly job and every new dashboard tab also check. */
export async function wakeHub<Id>(
  hub:
    | {
        idFromName(name: string): Id;
        get(id: Id): { fetch(url: string, init?: RequestInit): Promise<Response> };
      }
    | undefined,
  at: number
): Promise<boolean> {
  if (!hub) return false;
  try {
    const res = await hub
      .get(hub.idFromName('inbox'))
      .fetch('https://inbox-hub/wake', { method: 'POST', body: JSON.stringify({ at }) });
    return res.ok;
  } catch (err) {
    console.error('inbox hub wake failed:', err);
    return false;
  }
}
