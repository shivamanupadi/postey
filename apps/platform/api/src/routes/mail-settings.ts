/**
 * What each person sets up for their own mail: preferences, contacts,
 * filters and blocked senders (all theirs alone), and the auto-reply of a
 * mailbox (shared by whoever can open it).
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { FILTER_ACTIONS, newId, notifyInboxHub } from '@postey/shared';
import { validate } from '../lib/validate';
import { canOpenAddress, mailScope, scopeSql } from '../lib/access';
import type { Bindings, Variables } from '../types';

type Env = { Bindings: Bindings; Variables: Variables };
type Ctx = Context<Env>;
const app = new Hono<Env>();
const me = (c: Ctx): string => c.get('user')!.id;

/* ── preferences ─────────────────────────────────────────────────── */

const line = (max: number) =>
  z
    .string()
    .max(max)
    .transform((s) => s.replace(/[\r\n\0<>"]+/g, ' ').trim());
const prefsInput = z.object({
  /** Shown to people as the sender. */
  name: line(100),
  signature: z.string().max(4000),
  signature_on: z.boolean(),
  undo_seconds: z.union([z.literal(0), z.literal(5), z.literal(10), z.literal(20), z.literal(30)]),
  layout: z.enum(['split', 'list']),
  /** inbox_addresses.id new emails start from; '' is the first one. */
  default_from: z.string().max(64),
});
export type Prefs = z.infer<typeof prefsInput>;
const DEFAULTS: Prefs = {
  name: '',
  signature: '',
  signature_on: true,
  undo_seconds: 10,
  layout: 'split',
  default_from: '',
};

export async function readPrefs(env: Bindings, userId: string): Promise<Prefs> {
  const row = await env.DB.prepare('SELECT prefs_json FROM user_prefs WHERE user_id = ?')
    .bind(userId)
    .first<{ prefs_json: string }>();
  if (!row) return DEFAULTS;
  try {
    const saved = prefsInput.partial().safeParse(JSON.parse(row.prefs_json));
    return saved.success ? { ...DEFAULTS, ...saved.data } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

app.get('/mail/prefs', async (c) => c.json({ data: await readPrefs(c.env, me(c)) }));
app.put('/mail/prefs', validate('json', prefsInput.partial()), async (c) => {
  // Merged in the database, so two settings saved at once both stick.
  await c.env.DB.prepare(
    `INSERT INTO user_prefs (user_id, prefs_json, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET prefs_json = json_patch(prefs_json, ?2), updated_at = ?3`
  )
    .bind(me(c), JSON.stringify(c.req.valid('json')), Date.now())
    .run();
  return c.json({ data: await readPrefs(c.env, me(c)) });
});

/* ── contacts ────────────────────────────────────────────────────── */

const address = z.string().trim().toLowerCase().max(320).pipe(z.email());
const contact = z.object({
  email: address,
  name: z.string().trim().max(200).nullish(),
  notes: z.string().max(2000).nullish(),
});

app.get('/mail/contacts', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT email, name, notes, emails, last_at FROM mail_contacts
     WHERE user_id = ? AND hidden = 0 ORDER BY COALESCE(last_at, created_at) DESC LIMIT 5000`
  )
    .bind(me(c))
    .all();
  return c.json({ data: rows.results });
});

/** Adds or edits one. `was` is the address it had, when that changes too. */
app.post(
  '/mail/contacts',
  validate('json', contact.extend({ was: address.optional() })),
  async (c) => {
    const p = c.req.valid('json');
    const now = Date.now();
    const res = await c.env.DB.batch([
      ...(p.was && p.was !== p.email
        ? [
            c.env.DB.prepare(
              `INSERT OR IGNORE INTO mail_contacts (user_id, email, name, notes, emails, last_at, created_at)
               SELECT user_id, ?3, name, notes, emails, last_at, created_at FROM mail_contacts
               WHERE user_id = ?1 AND email = ?2`
            ).bind(me(c), p.was, p.email),
            c.env.DB.prepare('DELETE FROM mail_contacts WHERE user_id = ? AND email = ?').bind(
              me(c),
              p.was
            ),
          ]
        : []),
      c.env.DB.prepare(
        `INSERT INTO mail_contacts (user_id, email, name, notes, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(user_id, email) DO UPDATE SET name = ?3, notes = ?4, hidden = 0
         RETURNING email, name, notes, emails, last_at`
      ).bind(me(c), p.email, p.name || null, p.notes || null, now),
    ]);
    return c.json({ data: res[res.length - 1].results[0] });
  }
);

/** Import: people already there are left as they are. The file is read in
 *  the browser; this takes the people found in it. */
app.post(
  '/mail/contacts/import',
  validate('json', z.object({ people: z.array(contact).min(1).max(2000) })),
  async (c) => {
    const res = await c.env.DB.prepare(
      `INSERT INTO mail_contacts (user_id, email, name, notes, created_at)
       SELECT ?1, p.value ->> 'email', NULLIF(p.value ->> 'name', ''), NULLIF(p.value ->> 'notes', ''), ?3
       FROM json_each(?2) p WHERE true
       ON CONFLICT(user_id, email) DO UPDATE SET hidden = 0, name = COALESCE(name, excluded.name)
         WHERE hidden = 1`
    )
      .bind(me(c), JSON.stringify(c.req.valid('json').people), Date.now())
      .run();
    return c.json({ data: { added: res.meta.changes ?? 0 } });
  }
);

/** Hidden rather than deleted, so an address only seen in passing doesn't
 *  come back by itself. Writing to them again brings them back. */
app.delete('/mail/contacts/:email', async (c) => {
  await c.env.DB.prepare('UPDATE mail_contacts SET hidden = 1 WHERE user_id = ? AND email = ?')
    .bind(me(c), decodeURIComponent(c.req.param('email')).toLowerCase())
    .run();
  return c.json({ data: { ok: true } });
});

/* ── filters ─────────────────────────────────────────────────────── */

const needle = z
  .string()
  .trim()
  .max(200)
  .nullish()
  .transform((v) => v || null);
const filterInput = z
  .object({
    from_has: needle,
    to_has: needle,
    subject_has: needle,
    has_file: z.boolean().default(false),
    action: z.enum(FILTER_ACTIONS),
    enabled: z.boolean().default(true),
    /** Also do it to mail that already arrived. */
    existing: z.boolean().optional(),
  })
  .refine((f) => f.from_has || f.to_has || f.subject_has || f.has_file, {
    message: 'Fill in at least one box.',
  });
type FilterInput = z.infer<typeof filterInput>;

app.get('/mail/filters', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, from_has, to_has, subject_has, has_file, action, enabled
     FROM mail_filters WHERE user_id = ? ORDER BY created_at DESC`
  )
    .bind(me(c))
    .all<{ has_file: number; enabled: number }>();
  return c.json({
    data: rows.results.map((r) => ({ ...r, has_file: r.has_file === 1, enabled: r.enabled === 1 })),
  });
});

/** Does a filter's action to mail that is already here. */
async function applyToExisting(c: Ctx, f: FilterInput): Promise<number> {
  const scope = scopeSql('m.address_id', await mailScope(c), 'id');
  const now = Date.now();
  const like = (v: string): string => `%${v.replace(/[\\%_]/g, '\\$&')}%`;
  const where: string[] = [scope.sql];
  const binds: unknown[] = [scope.bind];
  if (f.from_has) {
    where.push("(COALESCE(m.from_name, '') || ' ' || m.from_email) LIKE ? ESCAPE '\\'");
    binds.push(like(f.from_has));
  }
  if (f.to_has) {
    where.push(
      "(m.to_email || ' ' || COALESCE(m.to_json, '') || ' ' || COALESCE(m.cc_json, '')) LIKE ? ESCAPE '\\'"
    );
    binds.push(like(f.to_has));
  }
  if (f.subject_has) {
    where.push("m.subject LIKE ? ESCAPE '\\'");
    binds.push(like(f.subject_has));
  }
  if (f.has_file) where.push('m.files_json IS NOT NULL');
  const matching = `SELECT m.address_id, m.thread_id FROM inbox_messages m WHERE ${where.join(' AND ')}`;
  const target = `(address_id, id) IN (${matching})`;
  const db = c.env.DB;
  const res = await db.batch(
    {
      archive: [
        db
          .prepare(
            `UPDATE mail_threads SET folder = 'archive' WHERE folder = 'inbox' AND snoozed_until IS NULL AND ${target}`
          )
          .bind(...binds),
      ],
      trash: [
        db
          .prepare(
            `UPDATE mail_threads SET folder = 'trash', binned_at = ?, snoozed_until = NULL
             WHERE folder IN ('inbox', 'archive') AND ${target}`
          )
          .bind(now, ...binds),
      ],
      star: [
        db
          .prepare(
            `UPDATE mail_threads SET starred_at = ? WHERE starred_at IS NULL AND folder IN ('inbox', 'archive') AND ${target}`
          )
          .bind(now, ...binds),
      ],
      read: [
        db
          .prepare(
            `UPDATE inbox_messages SET read_at = ? WHERE read_at IS NULL AND (address_id, thread_id) IN (${matching})`
          )
          .bind(now, ...binds),
        db
          .prepare(`UPDATE mail_threads SET unread = 0 WHERE unread > 0 AND ${target}`)
          .bind(...binds),
      ],
      not_spam: [
        db
          .prepare(
            `UPDATE mail_threads SET folder = 'inbox', binned_at = NULL WHERE folder = 'spam' AND ${target}`
          )
          .bind(...binds),
      ],
    }[f.action]
  );
  return res[res.length - 1].meta.changes ?? 0;
}

const filterRow = (f: FilterInput): unknown[] => [
  f.from_has,
  f.to_has,
  f.subject_has,
  f.has_file ? 1 : 0,
  f.action,
  f.enabled ? 1 : 0,
];

app.post('/mail/filters', validate('json', filterInput), async (c) => {
  const f = c.req.valid('json');
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM mail_filters WHERE user_id = ?')
    .bind(me(c))
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= 200) return c.json({ error: 'You can have up to 200 filters.' }, 409);
  const id = newId('flt');
  await c.env.DB.prepare(
    `INSERT INTO mail_filters (from_has, to_has, subject_has, has_file, action, enabled, id, user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(...filterRow(f), id, me(c), Date.now())
    .run();
  return c.json({ data: { id, applied: f.existing ? await applyToExisting(c, f) : 0 } });
});

app.put('/mail/filters/:id', validate('json', filterInput), async (c) => {
  const f = c.req.valid('json');
  const res = await c.env.DB.prepare(
    `UPDATE mail_filters SET from_has = ?, to_has = ?, subject_has = ?, has_file = ?, action = ?, enabled = ?
     WHERE id = ? AND user_id = ?`
  )
    .bind(...filterRow(f), c.req.param('id'), me(c))
    .run();
  if (!res.meta.changes) return c.json({ error: 'Not found' }, 404);
  return c.json({
    data: { id: c.req.param('id'), applied: f.existing ? await applyToExisting(c, f) : 0 },
  });
});

app.delete('/mail/filters/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM mail_filters WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), me(c))
    .run();
  return c.json({ data: { ok: true } });
});

/* ── blocked senders ─────────────────────────────────────────────── */

app.get('/mail/blocks', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT pattern, kind, created_at FROM mail_blocks WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000'
  )
    .bind(me(c))
    .all();
  return c.json({ data: rows.results });
});

const DOMAIN = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

app.post(
  '/mail/blocks',
  validate('json', z.object({ pattern: z.string().trim().toLowerCase().max(320) })),
  async (c) => {
    const pattern = c.req.valid('json').pattern.replace(/^@/, '');
    if (!DOMAIN.test(pattern) && !address.safeParse(pattern).success) {
      return c.json({ error: 'Type an email address or a domain.' }, 422);
    }
    const host = pattern.slice(pattern.lastIndexOf('@') + 1);
    const own = await c.env.DB.prepare('SELECT 1 AS ok FROM domains WHERE name = ?')
      .bind(host)
      .first();
    if (own && !pattern.includes('@')) {
      return c.json({ error: "That is one of your own domains, so it can't be blocked." }, 422);
    }
    await c.env.DB.prepare(
      `INSERT INTO mail_blocks (user_id, pattern, kind, created_at) VALUES (?, ?, 'block', ?)
       ON CONFLICT(user_id, pattern) DO UPDATE SET kind = 'block', created_at = excluded.created_at`
    )
      .bind(me(c), pattern, Date.now())
      .run();
    return c.json({ data: { pattern } });
  }
);

app.delete('/mail/blocks/:pattern', async (c) => {
  await c.env.DB.prepare('DELETE FROM mail_blocks WHERE user_id = ? AND pattern = ?')
    .bind(me(c), decodeURIComponent(c.req.param('pattern')).toLowerCase())
    .run();
  return c.json({ data: { ok: true } });
});

/* ── auto-reply ──────────────────────────────────────────────────── */

app.get('/mail/autoreply/:address', async (c) => {
  const id = c.req.param('address');
  if (!(await canOpenAddress(c, id))) return c.json({ error: 'Not found' }, 404);
  const row = await c.env.DB.prepare(
    'SELECT enabled, starts_at, ends_at, message, updated_by FROM mail_autoreply WHERE address_id = ?'
  )
    .bind(id)
    .first<{ enabled: number }>();
  return c.json({
    data: row
      ? { ...row, enabled: row.enabled === 1 }
      : { enabled: false, starts_at: null, ends_at: null, message: '', updated_by: null },
  });
});

app.put(
  '/mail/autoreply/:address',
  validate(
    'json',
    z
      .object({
        enabled: z.boolean(),
        starts_at: z.number().int().nullable(),
        ends_at: z.number().int().nullable(),
        message: z.string().trim().max(5000),
      })
      .refine((v) => !v.enabled || v.message, { message: 'Write a message first.' })
      .refine((v) => !v.starts_at || !v.ends_at || v.ends_at > v.starts_at, {
        message: 'The last day is before the first day.',
      })
  ),
  async (c) => {
    const id = c.req.param('address');
    if (!(await canOpenAddress(c, id))) return c.json({ error: 'Not found' }, 404);
    const v = c.req.valid('json');
    // Turning it on starts a new run, so people hear once per absence.
    await c.env.DB.prepare(
      `INSERT INTO mail_autoreply (address_id, enabled, starts_at, ends_at, message, run, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)
       ON CONFLICT(address_id) DO UPDATE SET run = run + (enabled = 0 AND ?2 = 1), enabled = ?2,
         starts_at = ?3, ends_at = ?4, message = ?5, updated_by = ?6, updated_at = ?7`
    )
      .bind(
        id,
        v.enabled ? 1 : 0,
        v.starts_at,
        v.ends_at,
        v.message,
        c.get('user')!.email,
        Date.now()
      )
      .run();
    c.executionCtx.waitUntil(
      notifyInboxHub(c.env.INBOX_HUB, {
        type: 'mail.changed',
        id: 'autoreply',
        thread_id: 'autoreply',
        address_id: id,
      })
    );
    return c.json({ data: { ok: true } });
  }
);

export const mailSettingsRoute = app;
