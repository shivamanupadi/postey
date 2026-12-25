import type { Bindings } from '../types';

/**
 * Nightly export of the D1 records into the instance's own R2 bucket, as
 * one JSON-lines file per table under backups/<date>/, plus a manifest.
 * No configuration: it runs at 02:00 UTC from the cron trigger the wizard
 * sets, and keeps the last KEEP_DAYS days. Bodies and attachments already
 * live in the same bucket, so a date folder plus the bodies/ and inbox/
 * prefixes is a complete copy of the instance.
 *
 * Big tables stream through an R2 multipart upload in exactly-5 MiB parts
 * (R2 requires every part but the last to be the same size), paged by
 * rowid, so memory stays flat however large the email log gets.
 */
const TABLES = [
  'users',
  'domains',
  'api_keys',
  'messages',
  'message_recipients',
  'message_events',
  'suppressions',
  'templates',
  'webhooks',
  'webhook_deliveries',
  'inbox_addresses',
  'inbox_messages',
  'inbox_access',
  'user_tokens',
  'settings',
  // The mailbox. Search is not here: it is rebuilt from the mail itself.
  'mail_threads',
  'mail_drafts',
  'mail_uploads',
  'mail_contacts',
  'mail_filters',
  'mail_blocks',
  'mail_autoreply',
  'mail_autoreply_sent',
  'user_prefs',
] as const;

/* Credentials never go into the backup: anyone who can read the bucket
 * could otherwise sign webhooks as this instance or attack the password
 * hash offline. After a restore, set a new password and rotate each
 * webhook's secret. (Sessions are not backed up at all.) */
const REDACT: Partial<Record<(typeof TABLES)[number], string[]>> = {
  users: ['password_hash'],
  webhooks: ['secret'],
  user_tokens: ['token_hash'],
};

const KEEP_DAYS = 14;
const PAGE = 1000;
const PART_BYTES = 5 * 1024 * 1024;

export interface BackupSummary {
  date: string;
  at: number;
  rows: Record<string, number>;
  /** Tables that exist but could not be exported this run. */
  failed?: string[];
}

export async function runBackup(env: Bindings): Promise<BackupSummary> {
  const at = Date.now();
  const date = new Date(at).toISOString().slice(0, 10);
  const prefix = `backups/${date}/`;
  const rows: Record<string, number> = {};
  const failed: string[] = [];

  for (const table of TABLES) {
    rows[table] = await exportTable(env, table, `${prefix}${table}.jsonl`).catch((err) => {
      // A table that does not exist yet (older schema) is skipped quietly;
      // any other failure is reported, so the Overview never shows a
      // backup as complete when it isn't.
      if (!/no such table/i.test(String(err))) failed.push(table);
      console.error(`backup: ${table} failed:`, err);
      return -1;
    });
  }

  await env.BODIES.put(
    `${prefix}manifest.json`,
    JSON.stringify({
      version: env.POSTEY_VERSION ?? null,
      created_at: at,
      date,
      tables: rows,
      failed,
    }),
    { httpMetadata: { contentType: 'application/json' } }
  );

  await pruneOld(env, at);

  const summary: BackupSummary = { date, at, rows, failed };
  await env.DB.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  )
    .bind('last_backup', JSON.stringify(summary))
    .run();
  return summary;
}

/** Last completed backup, for the Overview's quiet status line. */
export async function lastBackup(env: Bindings): Promise<BackupSummary | null> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'last_backup'")
    .first<{ value: string }>()
    .catch(() => null);
  if (!row) return null;
  try {
    return JSON.parse(row.value) as BackupSummary;
  } catch {
    return null;
  }
}

async function exportTable(env: Bindings, table: string, key: string): Promise<number> {
  const encoder = new TextEncoder();
  const redact = REDACT[table as (typeof TABLES)[number]] ?? [];
  let upload: R2MultipartUpload | null = null;
  const parts: R2UploadedPart[] = [];
  let buffer: Uint8Array[] = [];
  let buffered = 0;
  let count = 0;
  let lastRowid = 0;

  /** Uploads every full PART_BYTES slice and keeps the remainder buffered. */
  const drain = async (): Promise<void> => {
    if (buffered < PART_BYTES) return;
    let all = concat(buffer, buffered);
    let offset = 0;
    if (!upload) upload = await env.BODIES.createMultipartUpload(key);
    while (all.byteLength - offset >= PART_BYTES) {
      parts.push(
        await upload.uploadPart(parts.length + 1, all.subarray(offset, offset + PART_BYTES))
      );
      offset += PART_BYTES;
    }
    all = all.slice(offset);
    buffer = all.byteLength ? [all] : [];
    buffered = all.byteLength;
  };

  try {
    for (;;) {
      const page = await env.DB.prepare(
        `SELECT rowid AS _rowid, * FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT ?`
      )
        .bind(lastRowid, PAGE)
        .all<Record<string, unknown> & { _rowid: number }>();
      if (page.results.length === 0) break;
      for (const { _rowid, ...row } of page.results) {
        lastRowid = Number(_rowid);
        for (const column of redact) if (column in row) row[column] = null;
        const line = encoder.encode(`${JSON.stringify(row)}\n`);
        buffer.push(line);
        buffered += line.byteLength;
        count++;
      }
      await drain();
      if (page.results.length < PAGE) break;
    }

    // Read through a function: `upload` is only ever assigned inside drain(),
    // which TypeScript's flow analysis cannot see.
    const started = (): R2MultipartUpload | null => upload;
    const mpu = started();
    if (!mpu) {
      // Small table: a single put, no multipart bookkeeping.
      await env.BODIES.put(key, concat(buffer, buffered), {
        httpMetadata: { contentType: 'application/x-ndjson' },
      });
      return count;
    }
    // The remainder is the (smaller) last part; none when it divided evenly.
    if (buffered > 0) parts.push(await mpu.uploadPart(parts.length + 1, concat(buffer, buffered)));
    await mpu.complete(parts);
    return count;
  } catch (err) {
    const started = (): R2MultipartUpload | null => upload;
    await started()
      ?.abort()
      .catch(() => undefined);
    throw err;
  }
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** Delete backup folders older than KEEP_DAYS. Folder names are dates. */
async function pruneOld(env: Bindings, now: number): Promise<void> {
  const cutoff = new Date(now - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  const listing = await env.BODIES.list({ prefix: 'backups/', delimiter: '/' });
  for (const folder of listing.delimitedPrefixes) {
    const date = folder.slice('backups/'.length, -1);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= cutoff) continue;
    let cursor: string | undefined;
    do {
      const objects = await env.BODIES.list({ prefix: folder, cursor });
      if (objects.objects.length) await env.BODIES.delete(objects.objects.map((o) => o.key));
      cursor = objects.truncated ? objects.cursor : undefined;
    } while (cursor);
  }
}
