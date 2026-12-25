/**
 * Members (admin only) and the signed-in person's own account.
 *
 * A member is an employee: they sign in with their own mailbox address and
 * see only the mailboxes in inbox_access. Their personal email only ever
 * receives invite and password-reset links. Admins see everything and
 * manage people; there is always at least one active admin.
 */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { newId } from '@postey/shared';
import { validate } from '../lib/validate';
import { requireAdmin } from '../lib/access';
import {
  closeUserSockets,
  createSession,
  createUserToken,
  endUserSessions,
  hashPassword,
  takeLoginAttempt,
  clearLoginAttempts,
  verifyPassword,
  type TokenKind,
} from '../lib/auth';
import type { Bindings, Variables } from '../types';

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
app.use('/members', requireAdmin);
app.use('/members/*', requireAdmin);
app.use('/inbox/addresses/:id/people', requireAdmin);

const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/i;
const RESERVED_LOCAL = /^postey-(probe|verify)/i;

interface UserRow {
  id: string;
  email: string;
  role: string;
  status: string;
  contact_email: string | null;
  created_at: number;
}

/* ── the invite / reset email ──────────────────────────────────────── */

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The dashboard's own origin, for links in emails. In production every
 *  write is already checked to come from this host (index.ts). */
function dashboardOrigin(c: {
  env: Bindings;
  req: { url: string; header(n: string): string | undefined };
}): string {
  if (c.env.ENVIRONMENT === 'development') {
    const origin = c.req.header('Origin');
    if (origin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  }
  return new URL(c.req.url).origin;
}

/**
 * Emails a link from an active sending domain (the person's own mailbox
 * domain when it can send). Returns whether it was handed to Cloudflare;
 * the admin always gets the link to pass on themselves too.
 */
async function sendLinkEmail(
  env: Bindings,
  opts: {
    to: string;
    kind: TokenKind;
    link: string;
    signInAs: string;
    inviter: string;
    preferDomainId?: string | null;
  }
): Promise<boolean> {
  if (!env.EMAIL) return false;
  const domain = await env.DB.prepare(
    `SELECT name FROM domains WHERE status = 'active'
     ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at LIMIT 1`
  )
    .bind(opts.preferDomainId ?? '')
    .first<{ name: string }>();
  if (!domain) return false;
  const invite = opts.kind === 'invite';
  const subject = invite
    ? `Your Postey sign-in for ${opts.signInAs} is ready`
    : 'Reset your Postey password';
  const lines = invite
    ? [
        `${opts.inviter} set up Postey for you.`,
        `You'll sign in as ${opts.signInAs}. Choose a password to get started:`,
        opts.link,
        "This link works once and expires in 7 days. If you weren't expecting it, ignore this email.",
      ]
    : [
        `A password reset was requested for ${opts.signInAs}.`,
        'Choose a new password here:',
        opts.link,
        "This link works once and expires in 2 hours. If you didn't ask for it, ignore this email.",
      ];
  const html = `<div style="font-family:-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.6;color:#111">
<p>${escapeHtml(lines[0])}</p><p>${escapeHtml(lines[1])}</p>
<p><a href="${escapeHtml(opts.link)}" style="display:inline-block;background:#ff9a8a;color:#141416;text-decoration:none;padding:11px 22px;border-radius:22px;font-weight:600">${invite ? 'Accept invite' : 'Choose a new password'}</a></p>
<p style="color:#64615c;font-size:13px">${escapeHtml(lines[3])}</p>
<p style="color:#64615c;font-size:12px">Button not working? Paste this into your browser:<br>${escapeHtml(opts.link)}</p></div>`;
  try {
    await env.EMAIL.send({
      to: [opts.to],
      from: `invite@${domain.name}`,
      subject,
      html,
      text: lines.join('\n\n'),
    });
    return true;
  } catch (err) {
    console.error(`${opts.kind} email to ${opts.to} failed:`, err);
    return false;
  }
}

async function issueLink(
  c: Context<{ Bindings: Bindings; Variables: Variables }>,
  user: UserRow,
  kind: TokenKind,
  preferDomainId?: string | null
): Promise<{ link: string; emailed: boolean; expires_at: number }> {
  const admin = c.get('user')!;
  const { token, expiresAt } = await createUserToken(c.env, user.id, kind, admin.id);
  const link = `${dashboardOrigin(c)}/invite/${token}`;
  const emailed = user.contact_email
    ? await sendLinkEmail(c.env, {
        to: user.contact_email,
        kind,
        link,
        signInAs: user.email,
        inviter: admin.email,
        preferDomainId,
      })
    : false;
  return { link, emailed, expires_at: expiresAt };
}

/** Another active admin exists besides this one: the last one can't be
 *  paused, removed or locked out. */
const OTHER_ACTIVE_ADMIN = `(SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active' AND id != ?) > 0`;

/* ── members ─────────────────────────────────────────────────────────── */

app.get('/members', async (c) => {
  const since = Date.now() - 7 * 24 * 3600 * 1000;
  const [users, access, sent, invites, keys] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, email, role, status, contact_email, created_at FROM users
       ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, created_at`
    ).all<UserRow>(),
    c.env.DB.prepare(
      `SELECT x.user_id, a.id AS address_id, lower(a.local_part || '@' || d.name) AS address
       FROM inbox_access x JOIN inbox_addresses a ON a.id = x.address_id
       JOIN domains d ON d.id = a.domain_id`
    ).all<{ user_id: string; address_id: string; address: string }>(),
    c.env.DB.prepare(
      `SELECT sent_by, COUNT(*) AS n FROM messages
       WHERE sent_by IS NOT NULL AND created_at > ? GROUP BY sent_by`
    )
      .bind(since)
      .all<{ sent_by: string; n: number }>(),
    c.env.DB.prepare(
      `SELECT user_id, MAX(expires_at) AS expires_at, MAX(created_at) AS sent_at FROM user_tokens
       WHERE kind = 'invite' GROUP BY user_id`
    ).all<{ user_id: string; expires_at: number; sent_at: number }>(),
    c.env.DB.prepare(
      `SELECT user_id, COUNT(*) AS n FROM api_keys
       WHERE user_id IS NOT NULL AND revoked_at IS NULL GROUP BY user_id`
    ).all<{ user_id: string; n: number }>(),
  ]);
  const sentBy = new Map(sent.results.map((r) => [r.sent_by.toLowerCase(), Number(r.n)]));
  const inviteBy = new Map(invites.results.map((r) => [r.user_id, r]));
  const keysBy = new Map(keys.results.map((r) => [r.user_id, Number(r.n)]));
  const now = Date.now();
  return c.json({
    data: users.results.map((u) => {
      const mine = access.results.filter((a) => a.user_id === u.id);
      const own = mine.find((a) => a.address === u.email.toLowerCase()) ?? null;
      const invite = inviteBy.get(u.id);
      return {
        ...u,
        mailbox: own ? { id: own.address_id, address: own.address } : null,
        shared: mine
          .filter((a) => a !== own)
          .map((a) => ({ id: a.address_id, address: a.address })),
        sent_7d: sentBy.get(u.email.toLowerCase()) ?? 0,
        active_keys: keysBy.get(u.id) ?? 0,
        invite_sent_at: invite?.sent_at ?? null,
        invite_expired: u.status === 'invited' && (!invite || invite.expires_at < now),
        is_you: u.id === c.get('user')!.id,
      };
    }),
  });
});

app.post(
  '/members',
  validate(
    'json',
    z.discriminatedUnion('role', [
      z.object({
        role: z.literal('member'),
        domain_id: z.string().min(1).max(64),
        local_part: z.string().regex(LOCAL_PART, 'Invalid mailbox name'),
        contact_email: z.string().email().max(320),
      }),
      z.object({
        role: z.literal('admin'),
        email: z.string().email().max(320),
      }),
    ])
  ),
  async (c) => {
    const input = c.req.valid('json');
    const now = Date.now();
    const userId = newId('usr');
    let user: UserRow;
    let preferDomain: string | null = null;

    if (input.role === 'admin') {
      const email = input.email.toLowerCase();
      user = {
        id: userId,
        email,
        role: 'admin',
        status: 'invited',
        contact_email: email,
        created_at: now,
      };
      try {
        await c.env.DB.prepare(
          `INSERT INTO users (id, email, password_hash, role, status, contact_email, created_at)
           VALUES (?, ?, '', 'admin', 'invited', ?, ?)`
        )
          .bind(userId, email, email, now)
          .run();
      } catch (err) {
        if (err instanceof Error && /UNIQUE/i.test(err.message)) {
          return c.json({ error: `${email} already has a sign-in here` }, 409);
        }
        throw err;
      }
    } else {
      if (RESERVED_LOCAL.test(input.local_part)) {
        return c.json({ error: 'That mailbox name is reserved by Postey' }, 409);
      }
      const domain = await c.env.DB.prepare('SELECT id, name FROM domains WHERE id = ?')
        .bind(input.domain_id)
        .first<{ id: string; name: string }>();
      if (!domain) return c.json({ error: 'Domain not found' }, 404);
      const local = input.local_part.toLowerCase();
      const address = `${local}@${domain.name}`.toLowerCase();
      preferDomain = domain.id;

      const taken = await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?')
        .bind(address)
        .first();
      if (taken) return c.json({ error: `${address} already has a sign-in here` }, 409);

      // The mailbox: reuse the address if it exists, else create it.
      await c.env.DB.prepare(
        `INSERT INTO inbox_addresses (id, domain_id, local_part, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (domain_id, local_part) DO NOTHING`
      )
        .bind(newId('adr'), domain.id, local, now)
        .run();
      const adr = await c.env.DB.prepare(
        'SELECT id FROM inbox_addresses WHERE domain_id = ? AND local_part = ?'
      )
        .bind(domain.id, local)
        .first<{ id: string }>();
      if (!adr) return c.json({ error: 'Could not create the mailbox' }, 500);
      // A shared inbox can't silently become one person's private mailbox.
      const sharedWith = await c.env.DB.prepare(
        'SELECT COUNT(*) AS n FROM inbox_access WHERE address_id = ?'
      )
        .bind(adr.id)
        .first<{ n: number }>();
      if ((sharedWith?.n ?? 0) > 0) {
        return c.json(
          {
            error: `${address} is a shared inbox. Stop sharing it before giving it to one person.`,
          },
          409
        );
      }

      user = {
        id: userId,
        email: address,
        role: 'member',
        status: 'invited',
        contact_email: input.contact_email.toLowerCase(),
        created_at: now,
      };
      try {
        await c.env.DB.batch([
          c.env.DB.prepare(
            `INSERT INTO users (id, email, password_hash, role, status, contact_email, created_at)
             VALUES (?, ?, '', 'member', 'invited', ?, ?)`
          ).bind(userId, address, user.contact_email, now),
          c.env.DB.prepare(
            'INSERT INTO inbox_access (address_id, user_id, created_at) VALUES (?, ?, ?)'
          ).bind(adr.id, userId, now),
        ]);
      } catch (err) {
        if (err instanceof Error && /UNIQUE|PRIMARY/i.test(err.message)) {
          return c.json({ error: `${address} already has a sign-in here` }, 409);
        }
        throw err;
      }
    }

    const sent = await issueLink(c, user, 'invite', preferDomain);
    return c.json({ data: { id: userId, email: user.email, ...sent } });
  }
);

const loadUser = (env: Bindings, id: string): Promise<UserRow | null> =>
  env.DB.prepare(
    'SELECT id, email, role, status, contact_email, created_at FROM users WHERE id = ?'
  )
    .bind(id)
    .first<UserRow>();

/** The domain of a member's own mailbox: their invite and reset emails
 *  come from invite@ that domain when it can send. */
async function mailboxDomain(env: Bindings, user: UserRow): Promise<string | null> {
  if (user.role !== 'member') return null;
  const row = await env.DB.prepare(
    `SELECT a.domain_id FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id
     WHERE lower(a.local_part || '@' || d.name) = ?`
  )
    .bind(user.email.toLowerCase())
    .first<{ domain_id: string }>();
  return row?.domain_id ?? null;
}

/** A fresh invite link (the old one stops working). */
app.post('/members/:id/invite', async (c) => {
  const user = await loadUser(c.env, c.req.param('id'));
  if (!user) return c.json({ error: 'Not found' }, 404);
  if (user.status !== 'invited') return c.json({ error: 'They have already joined' }, 409);
  return c.json({ data: await issueLink(c, user, 'invite', await mailboxDomain(c.env, user)) });
});

/** A password-reset link, emailed to their personal address. */
app.post('/members/:id/reset', async (c) => {
  const user = await loadUser(c.env, c.req.param('id'));
  if (!user) return c.json({ error: 'Not found' }, 404);
  if (user.status !== 'active') {
    return c.json({ error: 'Only active people can reset a password' }, 409);
  }
  return c.json({ data: await issueLink(c, user, 'reset', await mailboxDomain(c.env, user)) });
});

/** Members can be made admins. Admins aren't turned back into members:
 *  remove them and invite them again as a member. */
app.put(
  '/members/:id/role',
  validate('json', z.object({ role: z.literal('admin') })),
  async (c) => {
    const { meta } = await c.env.DB.prepare(
      "UPDATE users SET role = 'admin' WHERE id = ? AND role = 'member'"
    )
      .bind(c.req.param('id'))
      .run();
    if (!meta.changes) return c.json({ error: 'Not found or already an admin' }, 409);
    // Their open tabs reconnect seeing everything.
    await closeUserSockets(c.env, c.req.param('id'));
    return c.json({ data: { ok: true } });
  }
);

/** Pause: no sign-in, no sessions, their keys stop working. Nothing is
 *  deleted. Never yourself, never the last active admin. */
app.post('/members/:id/pause', async (c) => {
  const id = c.req.param('id');
  if (id === c.get('user')!.id) return c.json({ error: "You can't pause yourself" }, 409);
  const { meta } = await c.env.DB.prepare(
    `UPDATE users SET status = 'paused'
     WHERE id = ? AND status = 'active' AND (role != 'admin' OR ${OTHER_ACTIVE_ADMIN})`
  )
    .bind(id, id)
    .run();
  if (!meta.changes) {
    return c.json({ error: 'Not found, not active, or the last active admin' }, 409);
  }
  await endUserSessions(c.env, id);
  return c.json({ data: { ok: true } });
});

app.post('/members/:id/resume', async (c) => {
  // Someone paused before they ever set a password goes back to invited.
  const { meta } = await c.env.DB.prepare(
    `UPDATE users SET status = CASE WHEN password_hash = '' THEN 'invited' ELSE 'active' END
     WHERE id = ? AND status = 'paused'`
  )
    .bind(c.req.param('id'))
    .run();
  if (!meta.changes) return c.json({ error: 'Not found or not paused' }, 409);
  return c.json({ data: { ok: true } });
});

/** Remove: signs them out, revokes their keys, ends their links and
 *  access. Their mailbox and its mail stay for admins. */
app.delete('/members/:id', async (c) => {
  const id = c.req.param('id');
  if (id === c.get('user')!.id) return c.json({ error: "You can't remove yourself" }, 409);
  /* One transaction. Every statement carries the same guard, so either all
   * of it happens or none does: two admins removing each other at once
   * can't leave nobody in charge. Dependents go before the person (D1
   * enforces the sessions -> users foreign key). */
  const guard = `EXISTS (SELECT 1 FROM users WHERE id = ?1
    AND (role != 'admin' OR status != 'active'
      OR (SELECT COUNT(*) FROM users WHERE role = 'admin' AND status = 'active' AND id != ?1) > 0))`;
  const now = Date.now();
  const results = await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?1 AND ${guard}`).bind(id),
    c.env.DB.prepare(`DELETE FROM user_tokens WHERE user_id = ?1 AND ${guard}`).bind(id),
    c.env.DB.prepare(`DELETE FROM inbox_access WHERE user_id = ?1 AND ${guard}`).bind(id),
    // What was only theirs. Their files are swept nightly once no draft
    // names them.
    ...['mail_drafts', 'mail_contacts', 'mail_filters', 'mail_blocks', 'user_prefs'].map((table) =>
      c.env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?1 AND ${guard}`).bind(id)
    ),
    c.env.DB.prepare(
      `UPDATE api_keys SET revoked_at = ?2 WHERE user_id = ?1 AND revoked_at IS NULL AND ${guard}`
    ).bind(id, now),
    c.env.DB.prepare(`DELETE FROM users WHERE id = ?1 AND ${guard}`).bind(id),
  ]);
  if (!results[results.length - 1].meta.changes) {
    return c.json({ error: 'Not found, or the last active admin' }, 409);
  }
  await closeUserSockets(c.env, id);
  return c.json({ data: { ok: true } });
});

/* ── who can open a shared inbox ──────────────────────────────────── */

/** The address's owner (someone signs in with it) and who it's shared with. */
async function addressPeople(env: Bindings, addressId: string) {
  const address = await env.DB.prepare(
    `SELECT a.id, lower(a.local_part || '@' || d.name) AS address
     FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id WHERE a.id = ?`
  )
    .bind(addressId)
    .first<{ id: string; address: string }>();
  if (!address) return null;
  const owner = await env.DB.prepare(
    "SELECT id, email, status FROM users WHERE email = ? AND role = 'member'"
  )
    .bind(address.address)
    .first<{ id: string; email: string; status: string }>();
  const people = (
    await env.DB.prepare(
      `SELECT u.id, u.email, u.status FROM inbox_access x JOIN users u ON u.id = x.user_id
       WHERE x.address_id = ? ORDER BY u.email`
    )
      .bind(addressId)
      .all<{ id: string; email: string; status: string }>()
  ).results.filter((p) => p.id !== owner?.id);
  return { ...address, owner: owner ?? null, people };
}

app.get('/inbox/addresses/:id/people', async (c) => {
  const result = await addressPeople(c.env, c.req.param('id'));
  if (!result) return c.json({ error: 'Not found' }, 404);
  return c.json({ data: result });
});

app.put(
  '/inbox/addresses/:id/people',
  validate('json', z.object({ user_ids: z.array(z.string().min(1).max(64)).max(200) })),
  async (c) => {
    const current = await addressPeople(c.env, c.req.param('id'));
    if (!current) return c.json({ error: 'Not found' }, 404);
    if (current.owner) {
      return c.json(
        { error: `${current.address} is ${current.owner.email}'s own mailbox and can't be shared` },
        409
      );
    }
    const wanted = [...new Set(c.req.valid('json').user_ids)];
    // Only members: admins already see every mailbox.
    if (wanted.length) {
      const found = (
        await c.env.DB.prepare(
          `SELECT id FROM users WHERE role = 'member' AND id IN (SELECT value FROM json_each(?))`
        )
          .bind(JSON.stringify(wanted))
          .all<{ id: string }>()
      ).results.map((r) => r.id);
      if (found.length !== wanted.length) return c.json({ error: 'Unknown member' }, 422);
    }
    const before = current.people.map((p) => p.id);
    const added = wanted.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !wanted.includes(id));
    const now = Date.now();
    if (added.length || removed.length) {
      await c.env.DB.batch([
        ...removed.map((id) =>
          c.env.DB.prepare('DELETE FROM inbox_access WHERE address_id = ? AND user_id = ?').bind(
            current.id,
            id
          )
        ),
        ...added.map((id) =>
          c.env.DB.prepare(
            'INSERT INTO inbox_access (address_id, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING'
          ).bind(current.id, id, now)
        ),
      ]);
      // Their open tabs reconnect with the new set of mailboxes.
      await Promise.all([...added, ...removed].map((id) => closeUserSockets(c.env, id)));
    }
    return c.json({ data: await addressPeople(c.env, current.id) });
  }
);

export const membersRoute = app;

/* ── your own account ────────────────────────────────────────────── */

const account = new Hono<{ Bindings: Bindings; Variables: Variables }>();

/** Change your password: needs the current one; every other session ends. */
account.post(
  '/account/password',
  validate('json', z.object({ current: z.string().max(256), next: z.string().min(10).max(256) })),
  async (c) => {
    const me = c.get('user')!;
    const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
    const wait = await takeLoginAttempt(c.env, ip, me.email);
    if (wait > 0) return c.json({ error: `Too many attempts. Try again in ${wait} min.` }, 429);
    const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?')
      .bind(me.id)
      .first<{ password_hash: string }>();
    const { current, next } = c.req.valid('json');
    if (!row?.password_hash || !(await verifyPassword(current, row.password_hash))) {
      return c.json({ error: 'Current password is wrong' }, 403);
    }
    await clearLoginAttempts(c.env, ip, me.email);
    await c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
      .bind(await hashPassword(next), me.id)
      .run();
    await endUserSessions(c.env, me.id);
    await createSession(c, me.id);
    return c.json({ data: { ok: true } });
  }
);

export const accountRoute = account;
