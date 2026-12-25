/**
 * Who may see what mail.
 *
 * - A member sees only the inbox addresses in inbox_access: their own
 *   mailbox (the address equal to their sign-in email) and any shared inbox
 *   an admin gave them.
 * - An admin sees every mailbox EXCEPT members' own mailboxes, which are
 *   private inside Postey (dashboard, admin API keys, webhooks). Shared
 *   inboxes and addresses nobody signs in with stay visible to admins.
 *
 * Members are also denied by default: MEMBER_ROUTES lists every dashboard
 * route a member may call at all, and each of those routes then checks the
 * specific mailbox or record against mailScope(). Anything not listed is 403.
 */
import type { Context, Next } from 'hono';
import type { Bindings, Variables } from '../types';

type Ctx = Context<{ Bindings: Bindings; Variables: Variables }>;

export interface MailScope {
  /** 'only' = just these mailboxes (a member); 'except' = all but these (an admin). */
  mode: 'only' | 'except';
  /** inbox_addresses.id values. */
  addressIds: string[];
  /** The same addresses as lowercase "local@domain" strings. */
  emails: string[];
}

export const isAdmin = (c: Ctx): boolean => c.get('user')?.role === 'admin';

/**
 * The mail this request may see, loaded once per request. Fails closed: a
 * request without a signed-in user gets an empty 'only' scope.
 */
export async function mailScope(c: Ctx): Promise<MailScope> {
  const cached = c.get('access');
  if (cached) return cached;
  const user = c.get('user');
  const scope: MailScope = !user
    ? { mode: 'only', addressIds: [], emails: [] }
    : user.role === 'admin'
      ? { mode: 'except', ...(await memberMailboxRows(c.env.DB)) }
      : { mode: 'only', ...(await loadAccess(c.env.DB, user.id)) };
  c.set('access', scope);
  return scope;
}

const toLists = (rows: { id: string; email: string }[]) => ({
  addressIds: rows.map((r) => r.id),
  emails: rows.map((r) => r.email),
});

/** A member's mailboxes: their own and the shared ones they were given. */
export async function loadAccess(
  db: D1Database,
  userId: string
): Promise<{ addressIds: string[]; emails: string[] }> {
  const rows = (
    await db
      .prepare(
        `SELECT a.id, lower(a.local_part || '@' || d.name) AS email
         FROM inbox_access x
         JOIN inbox_addresses a ON a.id = x.address_id
         JOIN domains d ON d.id = a.domain_id
         WHERE x.user_id = ?`
      )
      .bind(userId)
      .all<{ id: string; email: string }>()
  ).results;
  return toLists(rows);
}

/** Every member's own mailbox: what admins don't see. */
export async function memberMailboxRows(
  db: D1Database
): Promise<{ addressIds: string[]; emails: string[] }> {
  const rows = (
    await db
      .prepare(
        `SELECT a.id, lower(a.local_part || '@' || d.name) AS email
         FROM inbox_addresses a
         JOIN domains d ON d.id = a.domain_id
         JOIN users u ON u.email = lower(a.local_part || '@' || d.name) AND u.role = 'member'`
      )
      .all<{ id: string; email: string }>()
  ).results;
  return toLists(rows);
}

/** True when the request may open this inbox address. */
export async function canOpenAddress(
  c: Ctx,
  addressId: string | null | undefined
): Promise<boolean> {
  if (!addressId) return false;
  const scope = await mailScope(c);
  const listed = scope.addressIds.includes(addressId);
  return scope.mode === 'only' ? listed : !listed;
}

/** True when the request may see outbound mail sent from this address. */
export async function canSeeFrom(c: Ctx, fromEmail: string | null | undefined): Promise<boolean> {
  if (!fromEmail) return false;
  const scope = await mailScope(c);
  const listed = scope.emails.includes(String(fromEmail).toLowerCase());
  return scope.mode === 'only' ? listed : !listed;
}

/**
 * A SQL condition limiting `column` to the scope, with its one bind value.
 * `by: 'id'` compares inbox address ids, `by: 'email'` lowercase addresses.
 */
export function scopeSql(
  column: string,
  scope: MailScope,
  by: 'id' | 'email'
): { sql: string; bind: string } {
  const expr = by === 'email' ? `lower(${column})` : column;
  return {
    sql: `${expr} ${scope.mode === 'only' ? 'IN' : 'NOT IN'} (SELECT value FROM json_each(?))`,
    bind: JSON.stringify(by === 'id' ? scope.addressIds : scope.emails),
  };
}

/* Every dashboard route a member may reach. Method + exact path shape;
 * everything else answers 403. Each listed route still checks ownership of
 * the mailbox or record it touches. */
const MEMBER_ROUTES: [string, RegExp][] = [
  ['GET', /^\/api\/inbox\/live$/],
  ['GET', /^\/api\/inbox\/addresses$/],
  ['GET', /^\/api\/inbox\/messages\/[^/]+\/attachments\/[^/]+$/],
  /* The mailbox. Every handler in routes/mail.ts limits itself to the
   * mailboxes in mailScope(), and drafts, contacts, filters and settings
   * (routes/mail-settings.ts) to the signed-in person's own rows. */
  ['GET', /^\/api\/mail\/[a-z]+(\/[^/]+){0,2}$/],
  ['POST', /^\/api\/mail\/[a-z]+(\/[^/]+){0,2}$/],
  ['PUT', /^\/api\/mail\/[a-z]+(\/[^/]+)?$/],
  ['DELETE', /^\/api\/mail\/[a-z]+\/[^/]+$/],
  // Attachments of our own sent mail, shown inside conversations.
  ['GET', /^\/api\/messages\/[^/]+\/attachments\/[^/]+$/],
  ['GET', /^\/api\/keys$/],
  ['POST', /^\/api\/keys$/],
  ['DELETE', /^\/api\/keys\/[^/]+$/],
  ['POST', /^\/api\/account\/password$/],
];

/** Runs after requireAuth: members may only reach MEMBER_ROUTES. */
export async function memberGate(c: Ctx, next: Next): Promise<Response | void> {
  if (isAdmin(c)) return next();
  const method = c.req.method === 'HEAD' ? 'GET' : c.req.method;
  const path = c.req.path;
  if (MEMBER_ROUTES.some(([m, re]) => m === method && re.test(path))) return next();
  return c.json({ error: 'Only admins can do this' }, 403);
}

/** Route-level guard for admin-only handlers (defense in depth). */
export async function requireAdmin(c: Ctx, next: Next): Promise<Response | void> {
  if (!isAdmin(c)) return c.json({ error: 'Only admins can do this' }, 403);
  return next();
}
