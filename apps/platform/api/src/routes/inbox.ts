/** Inbox addresses, and the files received mail carries. Reading, filing
 *  and sending mail is routes/mail.ts. */
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '../lib/validate';
import { contentDisposition, newId } from '@postey/shared';
import { purgeAddresses, memberMailboxes } from '../lib/inbox-purge';
import { canOpenAddress, mailScope } from '../lib/access';
import type { Bindings, Variables } from '../types';

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

/** Attachment manifest entry inside an inbound body JSON (inbox/<id>.json);
 *  blobs live at inbox/<id>/att/<n>, written by the inbound worker. */
interface InboxAttachment {
  key: string;
  filename: string;
  type: string;
  size: number;
  disposition: string;
  content_id: string | null;
}

/* ── addresses ───────────────────────────────────────────────────── */

/* The mailbox list. No per-address message totals here: they scan every
 * stored message and only one confirmation dialog wants them (see the :id
 * route). Unread numbers are GET /mail/counts. */
app.get('/inbox/addresses', async (c) => {
  /* A member gets only their own mailbox and the inboxes shared with them.
   * An admin gets every address, but members' own mailboxes come back
   * marked private: their mail isn't the admin's to read. */
  const scope = await mailScope(c);
  const member = scope.mode === 'only';
  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.local_part, a.domain_id, d.name AS domain_name, d.status AS domain_status,
            a.created_at,
            (SELECT u.email FROM users u WHERE u.email = lower(a.local_part || '@' || d.name) AND u.role = 'member') AS owner_email
     FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id
     WHERE ?1 IS NULL OR a.id IN (SELECT value FROM json_each(?1))
     ORDER BY d.name, a.local_part`
  )
    .bind(member ? JSON.stringify(scope.addressIds) : null)
    .all<{ id: string; owner_email: string | null } & Record<string, unknown>>();
  // Who else can open each shared inbox ("Shared with Alex, Kai").
  const people = (
    await c.env.DB.prepare(
      `SELECT x.address_id, u.email FROM inbox_access x JOIN users u ON u.id = x.user_id
       WHERE ?1 IS NULL OR x.address_id IN (SELECT value FROM json_each(?1))`
    )
      .bind(member ? JSON.stringify(scope.addressIds) : null)
      .all<{ address_id: string; email: string }>()
  ).results;
  return c.json({
    data: rows.results.map((r) => ({
      ...r,
      ...(!member && scope.addressIds.includes(r.id) ? { private: true } : {}),
      shared_with: r.owner_email
        ? []
        : people.filter((p) => p.address_id === r.id).map((p) => p.email),
    })),
  });
});

/** One address with its stored-message total, for the remove confirmation. */
app.get('/inbox/addresses/:id', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT a.id, a.local_part, a.domain_id, d.name AS domain_name, a.created_at,
            (SELECT COUNT(*) FROM inbox_messages m WHERE m.address_id = a.id) AS message_count
     FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id
     WHERE a.id = ?`
  )
    .bind(c.req.param('id'))
    .first();
  if (!row) return c.json({ error: 'Not found' }, 404);
  return c.json({ data: row });
});

app.post(
  '/inbox/addresses',
  validate(
    'json',
    z.object({
      domain_id: z.string().min(1),
      local_part: z
        .string()
        .regex(/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/i, 'Invalid local part'),
    })
  ),
  async (c) => {
    const { domain_id, local_part } = c.req.valid('json');
    const domain = await c.env.DB.prepare('SELECT id, name, status FROM domains WHERE id = ?')
      .bind(domain_id)
      .first<{ id: string; name: string; status: string }>();
    if (!domain) return c.json({ error: 'Domain not found' }, 404);
    // No gate on routing: an address is how receiving is turned on for a
    // domain, and the domain's page then shows the Cloudflare steps until
    // mail for it reaches Postey. Until then nothing can arrive, so nothing
    // is lost.
    if (/^postey-(probe|verify)/i.test(local_part)) {
      return c.json(
        { error: 'postey-probe@ and postey-verify@ are reserved for verification' },
        409
      );
    }
    const id = newId('adr');
    try {
      await c.env.DB.prepare(
        'INSERT INTO inbox_addresses (id, domain_id, local_part, created_at) VALUES (?, ?, ?, ?)'
      )
        .bind(id, domain.id, local_part.toLowerCase(), Date.now())
        .run();
    } catch (err) {
      if (err instanceof Error && /UNIQUE/i.test(err.message)) {
        return c.json({ error: `${local_part}@${domain.name} already exists` }, 409);
      }
      throw err;
    }
    return c.json({ data: { id, address: `${local_part.toLowerCase()}@${domain.name}` } });
  }
);

app.delete('/inbox/addresses/:id', async (c) => {
  const owners = await memberMailboxes(c.env, { addressId: c.req.param('id') });
  if (owners.length) {
    return c.json(
      { error: `${owners[0]} is someone's sign-in mailbox. Remove that member first.` },
      409
    );
  }
  // Stored bodies AND their attachment blobs go with the address.
  await purgeAddresses(c.env, { addressId: c.req.param('id') });
  return c.json({ data: { ok: true } });
});

/** Stream one inbound attachment - index addresses the manifest in the body
 *  JSON, same contract as the outbound /messages/:id/attachments/:idx. */
app.get('/inbox/messages/:id/attachments/:idx', async (c) => {
  const idx = Number(c.req.param('idx'));
  if (!Number.isInteger(idx) || idx < 0 || idx > 19) return c.json({ error: 'Not found' }, 404);
  const row = await c.env.DB.prepare(
    'SELECT address_id, body_r2_key FROM inbox_messages WHERE id = ?'
  )
    .bind(c.req.param('id'))
    .first<{ address_id: string; body_r2_key: string | null }>();
  if (!row?.body_r2_key || !(await canOpenAddress(c, row.address_id))) {
    return c.json({ error: 'Not found' }, 404);
  }
  const bodyObj = await c.env.BODIES.get(row.body_r2_key);
  if (!bodyObj) return c.json({ error: 'Not found' }, 404);
  const manifest = (
    (await bodyObj.json().catch(() => null)) as { attachments?: InboxAttachment[] } | null
  )?.attachments?.[idx];
  if (!manifest) return c.json({ error: 'Not found' }, 404);
  const file = await c.env.BODIES.get(manifest.key);
  if (!file) return c.json({ error: 'Not found' }, 404);
  // Only images may render in place (cid: references); anything else - HTML,
  // SVG, PDFs - downloads, so hostile mail can't render on this origin.
  const inline = manifest.disposition === 'inline' && /^image\/(?!svg)/i.test(manifest.type);
  return new Response(file.body, {
    headers: {
      'Content-Type': manifest.type || 'application/octet-stream',
      'Content-Disposition': contentDisposition(
        inline ? 'inline' : 'attachment',
        manifest.filename
      ),
      'Cache-Control': 'private, max-age=300',
      // Hostile mail must never script against the dashboard origin.
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

export const inboxRoute = app;
