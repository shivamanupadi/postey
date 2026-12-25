/**
 * Postey dashboard worker: session-authenticated API + the dashboard SPA
 * assets. The public send API is a separate worker (send); this one never
 * accepts API keys - only browser sessions.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { validate } from './lib/validate';
import type { Bindings, Variables } from './types';
import {
  claim,
  clearLoginAttempts,
  createSession,
  destroyAllSessions,
  destroySession,
  isClaimed,
  peekUserToken,
  redeemUserToken,
  takeLoginAttempt,
  requireAuth,
  sessionUser,
  sweepAuth,
  unknownUserHash,
  verifyPassword,
} from './lib/auth';
import { resourcesRoute } from './routes/resources';
import { domainsRoute } from './routes/domains';
import { messagesRoute } from './routes/messages';
import { inboxRoute } from './routes/inbox';
import { membersRoute, accountRoute } from './routes/members';
import { mailScope, memberGate } from './lib/access';
import { runBackup } from './lib/backup';
import { flagStuckSends, pruneHistory } from './lib/retention';
import { resumeInboxPurges } from './lib/inbox-purge';
import { sweepMail } from './lib/mail-jobs';
import { mailRoute } from './routes/mail';
import { mailSettingsRoute } from './routes/mail-settings';
import { wakeHub } from '@postey/shared';

export { InboxHub } from './lib/inbox-hub';

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();

app.get('/', (c) => c.json({ name: 'postey-api', status: 'ok' }));
app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));
app.get('/api/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

/* Login-page switch: first-run claim screen vs sign-in. Mirrors Traks: says
 * nothing about who may claim; the code is enforced server-side only. */
app.get('/api/claim-status', async (c) => {
  const claimed = await isClaimed(c.env);
  return c.json({ claimed, needsCode: !claimed && Boolean(c.env.CLAIM_TOKEN) });
});

/* Instance facts (Cloudflare account id, instance name, version) for the
 * signed-in dashboard only: before sign-in they'd tell anyone which
 * account and release this is. The sign-in page needs none of it. */
app.get('/api/config', async (c) => {
  const user = await sessionUser(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  // Members need the send URL for their inbox keys and nothing else: the
  // account, instance and version are an admin's business.
  if (user.role !== 'admin') return c.json({ sendUrl: c.env.SEND_URL ?? null });
  return c.json({
    sendUrl: c.env.SEND_URL ?? null,
    sendingDomain: c.env.SENDING_DOMAIN ?? null,
    version: c.env.POSTEY_VERSION ?? null,
    deployInstanceId: c.env.DEPLOY_INSTANCE_ID ?? null,
    /* Stamped by the deploy engine so setup links land on the right
     * Cloudflare page and commands name the right resources. */
    accountId: c.env.CF_ACCOUNT_ID ?? null,
    instance: c.env.POSTEY_INSTANCE ?? null,
  });
});

/* Worker responses skip the dashboard's _headers rules (those cover static
 * assets only), so /api/* sets the basics itself. Routes that set their own
 * (attachment downloads carry a CSP) keep theirs. */
app.use('/api/*', async (c, next) => {
  await next();
  if (c.res.status === 101) return; // WebSocket upgrade: leave it alone
  const set = (h: Headers): void => {
    if (!h.has('X-Content-Type-Options')) h.set('X-Content-Type-Options', 'nosniff');
    if (!h.has('X-Frame-Options')) h.set('X-Frame-Options', 'DENY');
    if (!h.has('Referrer-Policy')) h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  };
  try {
    set(c.res.headers);
  } catch {
    // Headers of a response passed through from fetch() are immutable.
    c.res = new Response(c.res.body, c.res);
    set(c.res.headers);
  }
});

/* Session cookies are SameSite=Lax, which stops other sites but not a
 * sibling subdomain on a custom domain. Writes and the live WebSocket must
 * come from this origin. (Requests without an Origin header - curl,
 * scripts - carry no browser cookie trick to defend against.) Local dev is
 * exempt: Vite's proxy rewrites Host but not Origin. */
app.use('/api/*', async (c, next) => {
  const writes = !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method);
  const upgrade = c.req.header('Upgrade')?.toLowerCase() === 'websocket';
  const origin = c.req.header('Origin');
  /* Browsers label every request with Sec-Fetch-Site. The dashboard only
   * calls its API from its own pages, so anything a browser marks as coming
   * from another site - reads included, since a few GETs have effects
   * (setup checks that send verification mail, opening a thread marks it
   * read) - is refused, even when it carries no Origin header. */
  const site = c.req.header('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none' && c.env.ENVIRONMENT !== 'development') {
    return c.json({ error: 'Cross-site request refused' }, 403);
  }
  if ((writes || upgrade) && origin && c.env.ENVIRONMENT !== 'development') {
    let sameHost = false;
    try {
      sameHost = new URL(origin).host === new URL(c.req.url).host;
    } catch {
      sameHost = false;
    }
    if (!sameHost) return c.json({ error: 'Cross-origin request refused' }, 403);
  }
  await next();
});

/* ── auth ────────────────────────────────────────────────────────── */

app.post(
  '/api/auth/claim',
  validate(
    'json',
    z.object({
      code: z.string().max(128).optional(),
      email: z.string().email(),
      password: z.string().min(1).max(256),
    })
  ),
  async (c) => {
    const result = await claim(c, c.req.valid('json'));
    if (!result.ok) return c.json({ error: result.error }, result.status);
    return c.json({ data: { ok: true } });
  }
);

app.post(
  '/api/auth/login',
  validate('json', z.object({ email: z.string().email(), password: z.string().max(256) })),
  async (c) => {
    const { email: rawEmail, password } = c.req.valid('json');
    const email = rawEmail.toLowerCase();
    const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
    // Counted before the password check, so parallel guesses can't race it.
    const wait = await takeLoginAttempt(c.env, ip, email);
    if (wait > 0) {
      return c.json(
        {
          error: `Too many sign-in attempts. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`,
        },
        429
      );
    }
    const user = await c.env.DB.prepare(
      'SELECT id, password_hash, status FROM users WHERE email = ?'
    )
      .bind(email)
      .first<{ id: string; password_hash: string; status: string }>();
    // Same error, and the same PBKDF2 cost, either way - never reveal which
    // half was wrong, whether the email exists, or whether the person is
    // invited-but-not-joined or paused. Only active people sign in.
    const usable = user && user.status === 'active' && user.password_hash ? user : null;
    const ok = await verifyPassword(password, usable?.password_hash ?? (await unknownUserHash()));
    if (!usable || !ok) return c.json({ error: 'Invalid email or password' }, 401);
    await clearLoginAttempts(c.env, ip, email);
    await createSession(c, usable.id);
    return c.json({ data: { ok: true } });
  }
);

app.post('/api/auth/logout', async (c) => {
  await destroySession(c);
  return c.json({ data: { ok: true } });
});

app.post('/api/auth/logout-all', async (c) => {
  const user = await sessionUser(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  await destroyAllSessions(c, user.id);
  return c.json({ data: { ok: true } });
});

app.get('/api/me', async (c) => {
  const user = await sessionUser(c);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  return c.json({ data: user });
});

/* ── invite and password-reset links (no session) ────────────────────
 * The link's token is the credential: 32 random bytes, stored hashed,
 * single use, expiring. Attempts are throttled per IP like sign-in. */
const tokenParam = (c: { req: { param(k: string): string } }): string => c.req.param('token');

app.get('/api/invites/:token', async (c) => {
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  const wait = await takeLoginAttempt(c.env, ip, 'link');
  if (wait > 0) return c.json({ error: `Too many attempts. Try again in ${wait} min.` }, 429);
  const state = await peekUserToken(c.env, tokenParam(c));
  if (!state.ok) return c.json({ data: { ok: false, reason: state.reason } });
  return c.json({
    data: { ok: true, kind: state.kind, email: state.email, expires_at: state.expiresAt },
  });
});

app.post(
  '/api/invites/:token',
  validate('json', z.object({ password: z.string().min(10).max(256) })),
  async (c) => {
    const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
    const wait = await takeLoginAttempt(c.env, ip, 'link');
    if (wait > 0) return c.json({ error: `Too many attempts. Try again in ${wait} min.` }, 429);
    const result = await redeemUserToken(c.env, tokenParam(c), c.req.valid('json').password);
    if (!result.ok) {
      const why = {
        expired: 'This link has expired. Ask your admin for a new one.',
        used: 'This link was already used. Sign in instead.',
        invalid: 'This link is not valid.',
      }[result.reason];
      return c.json({ error: why, reason: result.reason }, 410);
    }
    await createSession(c, result.userId);
    return c.json({ data: { ok: true } });
  }
);

/* ── authenticated dashboard API ─────────────────────────────────── */

app.use('/api/*', requireAuth);
// Members may reach only the inbox, their own keys and their password.
app.use('/api/*', memberGate);

/* Live inbox updates: the browser's WebSocket is handed to the instance's
 * InboxHub object. Session-authenticated like everything else under /api. */
app.get('/api/inbox/live', async (c) => {
  if (!c.env.INBOX_HUB) {
    return c.json({ error: 'Live updates need an update from postey.app.' }, 501);
  }
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: 'Expected WebSocket upgrade' }, 426);
  }
  const user = c.get('user')!;
  const scope = await mailScope(c);
  // Who this socket belongs to and what it may see, set here and never
  // taken from the browser: the header is overwritten, not merged.
  const headers = new Headers(c.req.raw.headers);
  headers.set(
    'X-Postey-Scope',
    JSON.stringify({ user_id: user.id, mode: scope.mode, addresses: scope.addressIds })
  );
  const stub = c.env.INBOX_HUB.get(c.env.INBOX_HUB.idFromName('inbox'));
  return stub.fetch(new Request('https://inbox-hub/connect', { method: 'GET', headers }));
});

const routes = app
  .route('/api', messagesRoute)
  .route('/api', domainsRoute)
  .route('/api', resourcesRoute)
  .route('/api', inboxRoute)
  .route('/api', mailRoute)
  .route('/api', mailSettingsRoute)
  .route('/api', membersRoute)
  .route('/api', accountRoute);

/* Unmatched non-API paths are SPA routes: serve the assets fallback. */
app.notFound((c) => {
  if (!c.req.path.startsWith('/api/') && c.env.ASSETS) {
    return c.env.ASSETS.fetch(c.req.raw);
  }
  return c.json({ error: 'Not found' }, 404);
});
app.onError((err, c) => {
  /* The request id (Cloudflare's ray id) is in the response and in the
   * log line, so a failure someone reports can be found in Workers Logs. */
  const requestId = c.req.header('cf-ray') ?? crypto.randomUUID();
  console.error(`[${requestId}] Unhandled error on ${c.req.method} ${c.req.path}:`, err);
  c.header('X-Request-Id', requestId);
  return c.json({ error: 'Internal server error', request_id: requestId }, 500);
});

export type AppType = typeof routes;

export default {
  fetch: app.fetch,
  /* Nightly backup (cron set by the wizard; see lib/backup.ts). */
  scheduled(_event: ScheduledEvent, env: Bindings, ctx: ExecutionContext): void {
    // Pruning waits for the backup, so each night's backup still has the
    // rows that are about to go.
    ctx.waitUntil(
      runBackup(env)
        .then((s) => console.log(`backup ${s.date}: ${JSON.stringify(s.rows)}`))
        .catch((err) => console.error('backup failed:', err))
        .then(() => pruneHistory(env))
        .then((p) => console.log(`pruned ${p.events} events, ${p.deliveries} webhook deliveries`))
        .catch((err) => console.error('pruning failed:', err))
    );
    ctx.waitUntil(resumeInboxPurges(env).catch((err) => console.error('inbox purge failed:', err)));
    ctx.waitUntil(
      flagStuckSends(env)
        .then((n) => n && console.warn(`marked ${n} stuck send(s) failed (E_STUCK)`))
        .catch((err) => console.error('stuck-send sweep failed:', err))
    );
    // Old Trash and Spam, unused files; then the clock, in case it stopped.
    ctx.waitUntil(
      sweepMail(env)
        .catch((err) => console.error('mail sweep failed:', err))
        .then(() => wakeHub(env.INBOX_HUB, Date.now()))
    );
    ctx.waitUntil(sweepAuth(env).catch((err) => console.error('auth sweep failed:', err)));
  },
};
