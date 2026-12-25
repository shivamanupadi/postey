-- The complete mailbox: folders, stars, snooze, drafts, scheduled sends,
-- search, contacts, filters, blocked senders, auto-replies, preferences.

-- Received mail: everyone it was addressed to (for reply all), a short list
-- of its files for the list view, and when it was added to search.
ALTER TABLE inbox_messages ADD COLUMN to_json TEXT;
--> statement-breakpoint
ALTER TABLE inbox_messages ADD COLUMN cc_json TEXT;
--> statement-breakpoint
ALTER TABLE inbox_messages ADD COLUMN files_json TEXT;
--> statement-breakpoint
ALTER TABLE inbox_messages ADD COLUMN indexed_at INTEGER;
--> statement-breakpoint
-- Sent mail that belongs to a mailbox (written by a person, or a reply sent
-- with an inbox key). NULL for everything apps send through the API.
ALTER TABLE messages ADD COLUMN mailbox_id TEXT;
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN snippet TEXT;
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN files_json TEXT;
--> statement-breakpoint
ALTER TABLE messages ADD COLUMN indexed_at INTEGER;
--> statement-breakpoint
-- Why a 'scheduled' message is waiting: 'undo' (just sent, can be taken
-- back), 'later' (the person picked a time), 'auto' (an auto-reply).
ALTER TABLE messages ADD COLUMN outbox TEXT;
--> statement-breakpoint
UPDATE messages SET mailbox_id = (
    SELECT a.id FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id
    WHERE a.domain_id = messages.domain_id
      AND lower(a.local_part || '@' || d.name) = lower(messages.from_email))
  WHERE api_key_id IS NULL OR in_reply_to_inbox_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_messages_mailbox_thread ON messages(thread_id, mailbox_id, created_at)
  WHERE mailbox_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_messages_due ON messages(scheduled_at) WHERE status = 'scheduled';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_inbox_messages_unindexed ON inbox_messages(created_at) WHERE indexed_at IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_messages_unindexed ON messages(created_at)
  WHERE indexed_at IS NULL AND mailbox_id IS NOT NULL;
--> statement-breakpoint

-- One row per conversation per mailbox: what every list shows, kept current
-- by whoever stores mail (see refreshThread in @postey/shared), so a list is
-- one indexed read however large the mailbox gets.
CREATE TABLE IF NOT EXISTS mail_threads (
  id TEXT NOT NULL,
  address_id TEXT NOT NULL,
  -- inbox, archive, spam or trash. Conversations nobody has answered yet
  -- are 'archive': they show in Sent and All mail, not in the Inbox.
  folder TEXT NOT NULL DEFAULT 'inbox',
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT,
  from_email TEXT,
  from_name TEXT,
  to_json TEXT,
  files_json TEXT,
  last_kind TEXT NOT NULL DEFAULT 'in',
  last_out_id TEXT,
  in_count INTEGER NOT NULL DEFAULT 0,
  out_count INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER NOT NULL,
  inbox_at INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER,
  starred_at INTEGER,
  snoozed_until INTEGER,
  -- When it went to Trash or Spam; deleted for good 30 days later.
  binned_at INTEGER,
  PRIMARY KEY (address_id, id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_id ON mail_threads(id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_folder ON mail_threads(folder, inbox_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_box_folder ON mail_threads(address_id, folder, inbox_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_last ON mail_threads(last_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_box_last ON mail_threads(address_id, last_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_sent ON mail_threads(sent_at DESC, id DESC) WHERE sent_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_starred ON mail_threads(last_at DESC, id DESC) WHERE starred_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_files ON mail_threads(last_at DESC, id DESC) WHERE files_json IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_snoozed ON mail_threads(snoozed_until) WHERE snoozed_until IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_unread ON mail_threads(address_id, folder) WHERE unread > 0;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_threads_binned ON mail_threads(binned_at) WHERE binned_at IS NOT NULL;
--> statement-breakpoint
INSERT OR IGNORE INTO mail_threads
  (id, address_id, folder, subject, snippet, from_email, from_name, to_json, last_kind, last_out_id,
   in_count, out_count, unread, last_at, inbox_at, sent_at)
WITH parts AS (
  SELECT COALESCE(m.thread_id, m.id) AS tid, m.address_id AS box, 'in' AS kind, m.id, m.subject,
         m.snippet, m.from_email, m.from_name, NULL AS to_json, m.read_at IS NULL AS un, m.created_at AS at
    FROM inbox_messages m WHERE EXISTS (SELECT 1 FROM inbox_addresses a WHERE a.id = m.address_id)
  UNION ALL
  SELECT COALESCE(o.thread_id, o.id), o.mailbox_id, 'out', o.id, o.subject,
         NULL, NULL, NULL, o.to_json, 0, o.created_at
    FROM messages o WHERE o.mailbox_id IS NOT NULL
),
ranked AS (
  SELECT *,
    ROW_NUMBER() OVER (PARTITION BY tid, box ORDER BY at, id) AS first,
    ROW_NUMBER() OVER (PARTITION BY tid, box ORDER BY at DESC, id DESC) AS last,
    ROW_NUMBER() OVER (PARTITION BY tid, box, kind ORDER BY at DESC, id DESC) AS last_of_kind
  FROM parts
)
SELECT tid, box,
  CASE WHEN SUM(kind = 'in') > 0 THEN 'inbox' ELSE 'archive' END,
  COALESCE(MAX(CASE WHEN first = 1 THEN subject END), ''),
  MAX(CASE WHEN kind = 'in' AND last_of_kind = 1 THEN snippet END),
  MAX(CASE WHEN kind = 'in' AND last_of_kind = 1 THEN from_email END),
  MAX(CASE WHEN kind = 'in' AND last_of_kind = 1 THEN from_name END),
  MAX(CASE WHEN kind = 'out' AND last_of_kind = 1 THEN to_json END),
  MAX(CASE WHEN last = 1 THEN kind END),
  MAX(CASE WHEN kind = 'out' AND last_of_kind = 1 THEN id END),
  SUM(kind = 'in'), SUM(kind = 'out'), SUM(un), MAX(at),
  COALESCE(MAX(CASE WHEN kind = 'in' THEN at END), 0),
  MAX(CASE WHEN kind = 'out' THEN at END)
FROM ranked GROUP BY tid, box;
--> statement-breakpoint

-- Search over subject, people and the text of every email in a mailbox.
-- Contentless: the index holds words only, the mail itself stays in R2.
-- mail_docs maps an index row back to its conversation.
CREATE TABLE IF NOT EXISTS mail_docs (
  doc INTEGER PRIMARY KEY,
  message_id TEXT NOT NULL UNIQUE,
  thread_id TEXT NOT NULL,
  address_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mail_docs_thread ON mail_docs(address_id, thread_id);
--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS mail_fts USING fts5(
  subject, sender, recipients, body,
  content='', contentless_delete=1, prefix='2 3',
  tokenize="unicode61 remove_diacritics 2"
);
--> statement-breakpoint

-- Unfinished emails. Personal: only the person writing sees them.
CREATE TABLE IF NOT EXISTS mail_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  address_id TEXT NOT NULL,
  -- reply, reply_all or forward, and the message it answers.
  mode TEXT NOT NULL DEFAULT 'new',
  source_id TEXT,
  thread_id TEXT,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  html TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  quote INTEGER NOT NULL DEFAULT 1,
  uploads_json TEXT NOT NULL DEFAULT '[]',
  -- Set while the email waits to go out, so it can come back as a draft.
  message_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_drafts_user ON mail_drafts(user_id, updated_at DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_drafts_message ON mail_drafts(message_id) WHERE message_id IS NOT NULL;
--> statement-breakpoint
-- Files added to an email being written, at uploads/<id> in the bucket.
CREATE TABLE IF NOT EXISTS mail_uploads (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  -- The message it went out with; those files are kept.
  message_id TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_uploads_loose ON mail_uploads(created_at) WHERE message_id IS NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS mail_contacts (
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT,
  notes TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  emails INTEGER NOT NULL DEFAULT 0,
  last_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, email)
);
--> statement-breakpoint
-- People already written to from the dashboard. Sends from before members
-- existed carry no sender: those were an admin's.
INSERT OR IGNORE INTO mail_contacts (user_id, email, emails, last_at, created_at)
SELECT u.id, lower(r.address), COUNT(*), MAX(m.created_at), MIN(m.created_at)
FROM messages m
JOIN message_recipients r ON r.message_id = m.id
JOIN users u ON (m.sent_by IS NOT NULL AND u.email = m.sent_by) OR (m.sent_by IS NULL AND u.role = 'admin')
WHERE m.api_key_id IS NULL AND m.mailbox_id IS NOT NULL
GROUP BY u.id, lower(r.address);
--> statement-breakpoint
UPDATE mail_contacts SET name = n.name
  FROM (SELECT from_email, MAX(from_name) AS name FROM inbox_messages
        WHERE from_name IS NOT NULL GROUP BY from_email) AS n
  WHERE n.from_email = mail_contacts.email;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS mail_filters (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  from_has TEXT,
  to_has TEXT,
  subject_has TEXT,
  has_file INTEGER NOT NULL DEFAULT 0,
  -- archive, star, read, not_spam or trash.
  action TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_filters_user ON mail_filters(user_id);
--> statement-breakpoint
-- kind 'block': new email goes to Trash. 'spam': it was reported, new email
-- goes to Spam. pattern is an address or a whole domain.
CREATE TABLE IF NOT EXISTS mail_blocks (
  user_id TEXT NOT NULL,
  pattern TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'block',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, pattern)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_blocks_pattern ON mail_blocks(pattern);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS user_prefs (
  user_id TEXT PRIMARY KEY,
  prefs_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS mail_autoreply (
  address_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  starts_at INTEGER,
  ends_at INTEGER,
  message TEXT NOT NULL DEFAULT '',
  -- Bumped each time it is switched on: people are answered once per run.
  run INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS mail_autoreply_sent (
  address_id TEXT NOT NULL,
  run INTEGER NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (address_id, run, email)
);
