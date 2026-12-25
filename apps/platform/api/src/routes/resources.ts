/** Dashboard CRUD: API keys, templates, suppressions, webhooks, settings. Domains live in routes/domains.ts. */
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from '../lib/validate';
import {
  EVENT_TYPES,
  newId,
  randomHex,
  sha256Hex,
  webhookSignatureHeaders,
  SUPPRESSION_REASONS,
  type WebhookEvent,
  likeContains,
} from '@postey/shared';
import { canOpenAddress, isAdmin } from '../lib/access';
import type { Bindings, Variables } from '../types';

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

/* ── sidebar counts ──────────────────────────────────────────────── */

/* The sidebar badges. Scalar counts over small tables in one round trip;
 * deliberately not the overview payload, which scans messages. Each count
 * matches what its page lists by default: current domains. */
app.get('/counts', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM domains WHERE status != 'archived') AS domains,
            (SELECT COUNT(*) FROM suppressions) AS suppressions,
            (SELECT COUNT(*) FROM webhooks) AS webhooks`
  ).first<{ domains: number; suppressions: number; webhooks: number }>();
  return c.json({
    data: {
      domains: row?.domains ?? 0,
      suppressions: row?.suppressions ?? 0,
      webhooks: row?.webhooks ?? 0,
    },
  });
});

/* ── api keys ────────────────────────────────────────────────────── */

/* Admins see every key, with its owner. A member sees only their own,
 * and can only make inbox keys: the inbox routes of their own mailboxes,
 * optionally narrowed to one of them. */
app.get('/keys', async (c) => {
  const mine = isAdmin(c) ? null : c.get('user')!.id;
  const rows = await c.env.DB.prepare(
    `SELECT k.id, k.name, k.key_prefix, k.domain_id, d.name AS domain_name, k.scope,
            k.address_id, lower(a.local_part || '@' || ad.name) AS address,
            u.email AS owner_email, k.last_used_at, k.created_at, k.revoked_at
     FROM api_keys k
     LEFT JOIN domains d ON d.id = k.domain_id
     LEFT JOIN inbox_addresses a ON a.id = k.address_id
     LEFT JOIN domains ad ON ad.id = a.domain_id
     LEFT JOIN users u ON u.id = k.user_id
     WHERE ?1 IS NULL OR k.user_id = ?1
     ORDER BY k.created_at DESC`
  )
    .bind(mine)
    .all();
  return c.json({ data: rows.results });
});

app.post(
  '/keys',
  validate(
    'json',
    z.object({
      name: z.string().min(1).max(100),
      domain_id: z.string().max(64).optional(),
      address_id: z.string().max(64).optional(),
    })
  ),
  async (c) => {
    const { name, domain_id, address_id } = c.req.valid('json');
    const admin = isAdmin(c);
    if (admin && address_id) {
      return c.json({ error: 'Admin keys use the whole API; address_id is for inbox keys' }, 422);
    }
    if (!admin && domain_id) {
      return c.json({ error: 'Inbox keys follow your mailboxes; pick one with address_id' }, 422);
    }
    if (!admin && address_id && !(await canOpenAddress(c, address_id))) {
      return c.json({ error: 'Unknown mailbox' }, 422);
    }
    if (domain_id) {
      const domain = await c.env.DB.prepare('SELECT id FROM domains WHERE id = ?')
        .bind(domain_id)
        .first();
      if (!domain) return c.json({ error: 'Unknown domain for key scope' }, 422);
    }
    const plaintext = `pk_live_${randomHex(20)}`;
    const id = newId('key');
    await c.env.DB.prepare(
      `INSERT INTO api_keys (id, name, key_hash, key_prefix, domain_id, user_id, scope, address_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        id,
        name,
        await sha256Hex(plaintext),
        plaintext.slice(0, 12),
        domain_id ?? null,
        c.get('user')!.id,
        admin ? 'full' : 'inbox',
        admin ? null : (address_id ?? null),
        Date.now()
      )
      .run();
    // The plaintext key travels to the browser exactly once, here.
    return c.json({ data: { id, name, key: plaintext, scope: admin ? 'full' : 'inbox' } });
  }
);

app.delete('/keys/:id', async (c) => {
  // A member revokes only their own keys; an admin any key.
  const mine = isAdmin(c) ? null : c.get('user')!.id;
  const { meta } = await c.env.DB.prepare(
    'UPDATE api_keys SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL AND (?3 IS NULL OR user_id = ?3)'
  )
    .bind(Date.now(), c.req.param('id'), mine)
    .run();
  if (!meta.changes) return c.json({ error: 'Not found' }, 404);
  return c.json({ data: { ok: true } });
});

/* ── templates ───────────────────────────────────────────────────── */

const templateSchema = z.object({
  slug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/, 'use lowercase letters, numbers and hyphens, like welcome-email'),
  name: z.string().min(1).max(100),
  subject: z.string().min(1).max(998),
  html: z.string().max(500_000).nullable().optional(),
  text: z.string().max(500_000).nullable().optional(),
  variables: z.array(z.string().max(64)).max(50).optional(),
  /** NULL/absent = shared across all domains. */
  domain_id: z.string().max(64).nullable().optional(),
});

app.get('/templates', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT t.*, d.name AS domain_name FROM templates t
     LEFT JOIN domains d ON d.id = t.domain_id ORDER BY t.updated_at DESC`
  ).all();
  return c.json({ data: rows.results });
});

/** A domain id from the request must name a real domain: otherwise the
 *  foreign key fails and the caller sees a bare 500. */
const unknownDomain = async (env: Bindings, id: string | null | undefined): Promise<boolean> =>
  Boolean(id) &&
  !(await env.DB.prepare('SELECT 1 AS ok FROM domains WHERE id = ?').bind(id).first());

app.post('/templates', validate('json', templateSchema), async (c) => {
  const t = c.req.valid('json');
  if (await unknownDomain(c.env, t.domain_id)) return c.json({ error: 'Unknown domain' }, 422);
  const id = newId('tpl');
  const now = Date.now();
  try {
    await c.env.DB.prepare(
      'INSERT INTO templates (id, slug, name, subject, html, text, variables_json, domain_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(
        id,
        t.slug,
        t.name,
        t.subject,
        t.html ?? null,
        t.text ?? null,
        t.variables ? JSON.stringify(t.variables) : null,
        t.domain_id ?? null,
        now,
        now
      )
      .run();
  } catch (err) {
    if (err instanceof Error && /UNIQUE/i.test(err.message)) {
      return c.json({ error: 'A template with that slug already exists' }, 409);
    }
    throw err;
  }
  return c.json({ data: { id } });
});

app.put('/templates/:id', validate('json', templateSchema.partial()), async (c) => {
  const t = c.req.valid('json');
  if (await unknownDomain(c.env, t.domain_id)) return c.json({ error: 'Unknown domain' }, 422);
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [col, val] of Object.entries({
    slug: t.slug,
    name: t.name,
    subject: t.subject,
    html: t.html,
    text: t.text,
    variables_json: t.variables ? JSON.stringify(t.variables) : undefined,
    domain_id: t.domain_id,
  })) {
    if (val !== undefined) {
      sets.push(`${col} = ?`);
      binds.push(val);
    }
  }
  if (!sets.length) return c.json({ error: 'Nothing to update' }, 400);
  sets.push('updated_at = ?', 'version = version + 1');
  binds.push(Date.now(), c.req.param('id'));
  const { meta } = await c.env.DB.prepare(`UPDATE templates SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...binds)
    .run();
  if (!meta.changes) return c.json({ error: 'Not found' }, 404);
  return c.json({ data: { ok: true } });
});

app.delete('/templates/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM templates WHERE id = ?').bind(c.req.param('id')).run();
  return c.json({ data: { ok: true } });
});

/* ── suppressions ────────────────────────────────────────────────── */

app.get('/suppressions', async (c) => {
  const q = c.req.query('q')?.toLowerCase() ?? '';
  const reason = c.req.query('reason') ?? '';
  let sql = `SELECT s.*, d.name AS domain_name FROM suppressions s
     LEFT JOIN domains d ON d.id = s.domain_id
     WHERE s.address LIKE ? ESCAPE '\\'`;
  const binds: unknown[] = [likeContains(q)];
  if ((SUPPRESSION_REASONS as readonly string[]).includes(reason)) {
    sql += ' AND s.reason = ?';
    binds.push(reason);
  }
  sql += ' ORDER BY s.created_at DESC LIMIT 200';
  const rows = await c.env.DB.prepare(sql)
    .bind(...binds)
    .all();
  return c.json({ data: rows.results });
});

/** Entry counts per reason, for the filter chips. */
app.get('/suppressions/counts', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT reason, COUNT(*) AS n FROM suppressions GROUP BY reason'
  ).all<{ reason: string; n: number }>();
  return c.json({ data: rows.results });
});

app.post(
  '/suppressions',
  validate(
    'json',
    z.object({
      address: z.string().email(),
      reason: z.enum(SUPPRESSION_REASONS).default('manual'),
      domain_id: z.string().max(64).nullable().optional(),
    })
  ),
  async (c) => {
    const s = c.req.valid('json');
    if (await unknownDomain(c.env, s.domain_id)) return c.json({ error: 'Unknown domain' }, 422);
    const address = s.address.toLowerCase();
    await c.env.DB.prepare(
      'INSERT INTO suppressions (id, domain_id, address, reason, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
    )
      .bind(newId('sup'), s.domain_id ?? null, address, s.reason, Date.now())
      .run();
    // Return the row's id (existing one on conflict) so the caller can undo.
    const row = await c.env.DB.prepare(
      "SELECT id FROM suppressions WHERE address = ? AND COALESCE(domain_id, '') = ?"
    )
      .bind(address, s.domain_id ?? '')
      .first<{ id: string }>();
    return c.json({ data: { ok: true, id: row?.id ?? null } });
  }
);

app.delete('/suppressions/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM suppressions WHERE id = ?').bind(c.req.param('id')).run();
  return c.json({ data: { ok: true } });
});

/* ── webhooks ────────────────────────────────────────────────────── */

/* The old regex (no dot after "email.") rejected email.reply.received - the
 * exact strings the dispatchers emit are the only valid subscriptions. */
const VALID_WEBHOOK_EVENTS = new Set(['*', ...EVENT_TYPES.map((t) => `email.${t}`)]);
/** Deliveries carry people's addresses and email text: https only. */
const webhookUrl = z
  .string()
  .url()
  .max(2048)
  .refine((u) => /^https:\/\//i.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)[:/]/i.test(u), {
    message: 'The address must start with https://',
  });
const webhookEvents = z
  .array(z.string().refine((e) => VALID_WEBHOOK_EVENTS.has(e), 'Unknown event type'))
  .min(1)
  .max(20);

/* The list carries only the start of each signing secret; the full value
 * is fetched when someone reveals or copies it, so it isn't sitting in the
 * browser's memory for every endpoint all session. */
app.get('/webhooks', async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, url, substr(secret, 1, 10) AS secret_prefix, events_json, enabled, created_at
     FROM webhooks ORDER BY created_at`
  ).all();
  return c.json({ data: rows.results });
});

app.get('/webhooks/:id/secret', async (c) => {
  const row = await c.env.DB.prepare('SELECT secret FROM webhooks WHERE id = ?')
    .bind(c.req.param('id'))
    .first<{ secret: string }>();
  if (!row) return c.json({ error: 'Not found' }, 404);
  // Never cached: the response holds a credential.
  c.header('Cache-Control', 'no-store');
  return c.json({ data: { secret: row.secret } });
});

app.post(
  '/webhooks',
  validate('json', z.object({ url: webhookUrl, events: webhookEvents })),
  async (c) => {
    const { url, events } = c.req.valid('json');
    const id = newId('wh');
    const secret = `whsec_${randomHex(24)}`;
    await c.env.DB.prepare(
      'INSERT INTO webhooks (id, url, secret, events_json, created_at) VALUES (?, ?, ?, ?, ?)'
    )
      .bind(id, url, secret, JSON.stringify(events), Date.now())
      .run();
    return c.json({ data: { id, secret } });
  }
);

app.put(
  '/webhooks/:id',
  validate(
    'json',
    z.object({
      url: webhookUrl.optional(),
      events: webhookEvents.optional(),
      enabled: z.boolean().optional(),
    })
  ),
  async (c) => {
    const w = c.req.valid('json');
    const sets: string[] = [];
    const binds: unknown[] = [];
    if (w.url !== undefined) {
      sets.push('url = ?');
      binds.push(w.url);
    }
    if (w.events !== undefined) {
      sets.push('events_json = ?');
      binds.push(JSON.stringify(w.events));
    }
    if (w.enabled !== undefined) {
      sets.push('enabled = ?');
      binds.push(w.enabled ? 1 : 0);
    }
    if (!sets.length) return c.json({ error: 'Nothing to update' }, 400);
    binds.push(c.req.param('id'));
    const { meta } = await c.env.DB.prepare(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...binds)
      .run();
    if (!meta.changes) return c.json({ error: 'Not found' }, 404);
    return c.json({ data: { ok: true } });
  }
);

app.delete('/webhooks/:id', async (c) => {
  const id = c.req.param('id');
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM webhooks WHERE id = ?').bind(id),
  ]);
  return c.json({ data: { ok: true } });
});

app.get('/webhooks/:id/deliveries', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY last_attempt_at DESC LIMIT 50'
  )
    .bind(c.req.param('id'))
    .all();
  return c.json({ data: rows.results });
});

/** Sample payload for test deliveries - clearly fake ids, real shape, and a
 *  detail line so receiving handlers can tell it apart from live traffic. */
function sampleWebhookEvent(type: string): WebhookEvent {
  const detail = 'Test delivery from the dashboard - not a real event';
  const data =
    type === 'email.reply.received'
      ? {
          reply_id: 'inb_test_0000000000000000',
          message_id: 'msg_test_0000000000000000',
          from: 'customer@example.com',
          to: 'support@yourdomain.com',
          subject: 'Re: Welcome aboard',
          detail,
        }
      : {
          message_id: 'msg_test_0000000000000000',
          recipient: 'customer@example.com',
          from: 'hello@yourdomain.com',
          subject: 'Welcome aboard',
          detail,
        };
  return { type: type as WebhookEvent['type'], created_at: new Date().toISOString(), data };
}

/* One signed delivery to the endpoint, exactly as the live dispatchers send
 * it (timestamped signature headers + Postey-Event), but a single
 * attempt with the requester watching - no retries. Recorded in the
 * delivery log so the ticks and drawer history show it. */
app.post('/webhooks/:id/test', async (c) => {
  const hook = await c.env.DB.prepare(
    'SELECT id, url, secret, events_json FROM webhooks WHERE id = ?'
  )
    .bind(c.req.param('id'))
    .first<{ id: string; url: string; secret: string; events_json: string }>();
  if (!hook) return c.json({ error: 'Not found' }, 404);

  let events: string[] = [];
  try {
    events = JSON.parse(hook.events_json) as string[];
  } catch {
    /* fall through to the default event */
  }
  const eventType = events.find((e) => e !== '*') ?? 'email.delivered';
  const body = JSON.stringify(sampleWebhookEvent(eventType));

  const started = Date.now();
  let responseCode: number | null = null;
  let ok = false;
  let failure: string | null = null;
  try {
    const res = await fetch(hook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await webhookSignatureHeaders(hook.secret, body)),
        'Postey-Event': eventType,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    responseCode = res.status;
    ok = res.ok;
  } catch (err) {
    failure = err instanceof Error ? err.message : 'request failed';
  }
  const duration = Date.now() - started;

  await c.env.DB.prepare(
    'INSERT INTO webhook_deliveries (id, webhook_id, event_id, event_type, status, attempts, response_code, last_attempt_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)'
  )
    .bind(
      newId('whd'),
      hook.id,
      newId('evt'),
      eventType,
      ok ? 'delivered' : 'failed',
      responseCode,
      Date.now()
    )
    .run()
    .catch(() => undefined);

  return c.json({
    data: {
      ok,
      event: eventType,
      response_code: responseCode,
      duration_ms: duration,
      ...(failure ? { error: failure.slice(0, 200) } : {}),
    },
  });
});

/* ── template test sends ─────────────────────────────────────────── */

/** Sends the (already variable-filled) template content straight through the
 *  Email Service binding. Deliberately outside the message log - it's a
 *  preview in your inbox, not traffic. */
app.post(
  '/test-send',
  validate(
    'json',
    z.object({
      to: z.string().email(),
      subject: z.string().min(1).max(998),
      html: z.string().max(500_000).nullable(),
      text: z.string().max(500_000).nullable(),
      domain_id: z.string().optional(),
    })
  ),
  async (c) => {
    if (!c.env.EMAIL) {
      return c.json(
        {
          error:
            'This instance predates test sends - run an update from postey.app to enable them.',
        },
        501
      );
    }
    const body = c.req.valid('json');
    if (!body.html && !body.text) {
      return c.json({ error: 'The template has no HTML or text body yet' }, 422);
    }
    const domain = body.domain_id
      ? await c.env.DB.prepare('SELECT name, status, default_from FROM domains WHERE id = ?')
          .bind(body.domain_id)
          .first<{ name: string; status: string; default_from: string | null }>()
      : await c.env.DB.prepare(
          "SELECT name, status, default_from FROM domains WHERE status = 'active' LIMIT 1"
        ).first<{ name: string; status: string; default_from: string | null }>();
    if (!domain)
      return c.json({ error: 'No sending domain found - add one on the Domains page' }, 409);
    if (domain.status !== 'active') {
      return c.json({ error: `${domain.name} is not active - verify & activate it first` }, 409);
    }
    try {
      await c.env.EMAIL.send({
        to: [body.to],
        from: domain.default_from ?? `test@${domain.name}`,
        subject: `[Test] ${body.subject}`,
        ...(body.html ? { html: body.html } : {}),
        ...(body.text ? { text: body.text } : {}),
      });
      return c.json({ data: { ok: true } });
    } catch (raw) {
      const err = raw as Error & { code?: string };
      return c.json({ error: `${err.code ?? 'E_UNKNOWN'}: ${err.message ?? 'send failed'}` }, 502);
    }
  }
);

export const resourcesRoute = app;
