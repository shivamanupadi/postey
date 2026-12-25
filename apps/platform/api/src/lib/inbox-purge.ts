/**
 * Removes inbox addresses and everything stored for them: message rows, R2
 * bodies, and the attachment blobs each body's manifest names. Used when an
 * address is removed, when a domain's receiving is turned off, and when a
 * domain is deleted - so none of them leaves orphaned rows or objects.
 */
import type { Bindings } from '../types';

type Scope = { addressId: string } | { domainId: string };

/** Stored attachments per message: the inbound worker keeps at most 20,
 *  at inbox/<id>/att/0..19. Deleting a key that doesn't exist is fine. */
const MAX_ATTACHMENTS = 20;
/** Messages per R2 delete call: (1 body + 20 attachments) × 45 < 1000 keys. */
const CHUNK = 45;
/** Chunks one request works through (2 subrequests each). What's left
 *  continues nightly, so a large inbox can't time out the request or hit
 *  the subrequest limit. */
const REQUEST_CHUNKS = 40;
const NIGHTLY_CHUNKS = 400;
const PENDING_PREFIX = 'inbox_purge:';

const scopeColumn = (scope: Scope): ['address_id' | 'domain_id', string] =>
  'addressId' in scope ? ['address_id', scope.addressId] : ['domain_id', scope.domainId];
const pendingKey = (scope: Scope): string =>
  'addressId' in scope
    ? `${PENDING_PREFIX}address:${scope.addressId}`
    : `${PENDING_PREFIX}domain:${scope.domainId}`;

/**
 * Removes the scope's addresses at once - so the inbound worker rejects new
 * mail for them from this moment - then their stored mail in bounded
 * chunks. Mail left over when the budget runs out is recorded and finished
 * by the nightly job (resumeInboxPurges). Returns the messages still left.
 */
export async function purgeAddresses(env: Bindings, scope: Scope): Promise<number> {
  const [column, id] = scopeColumn(scope);
  const addresses = `(SELECT id FROM inbox_addresses WHERE ${'addressId' in scope ? 'id' : 'domain_id'} = ?)`;
  await env.DB.batch([
    // The conversations leave every list at once; nothing waiting to be
    // sent from these addresses goes out any more.
    env.DB.prepare(
      `UPDATE messages SET status = 'canceled', completed_at = unixepoch() * 1000
       WHERE status = 'scheduled' AND mailbox_id IN ${addresses}`
    ).bind(id),
    env.DB.prepare(`UPDATE messages SET mailbox_id = NULL WHERE mailbox_id IN ${addresses}`).bind(
      id
    ),
    env.DB.prepare(`DELETE FROM mail_threads WHERE address_id IN ${addresses}`).bind(id),
    env.DB.prepare(
      `DELETE FROM mail_fts WHERE rowid IN (SELECT doc FROM mail_docs WHERE address_id IN ${addresses})`
    ).bind(id),
    env.DB.prepare(`DELETE FROM mail_docs WHERE address_id IN ${addresses}`).bind(id),
    env.DB.prepare(`DELETE FROM mail_autoreply WHERE address_id IN ${addresses}`).bind(id),
    env.DB.prepare(`DELETE FROM mail_autoreply_sent WHERE address_id IN ${addresses}`).bind(id),
    // Shared-inbox access goes with the addresses.
    env.DB.prepare(
      `DELETE FROM inbox_access WHERE address_id IN (SELECT id FROM inbox_addresses WHERE ${'addressId' in scope ? 'id' : 'domain_id'} = ?)`
    ).bind(id),
    env.DB.prepare(
      `DELETE FROM inbox_addresses WHERE ${'addressId' in scope ? 'id' : 'domain_id'} = ?`
    ).bind(id),
    // Recorded before any mail goes, so an interrupted purge still resumes.
    env.DB.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING'
    ).bind(pendingKey(scope), String(Date.now())),
  ]);
  return (await purgeMessages(env, scope, column, id, REQUEST_CHUNKS)).left;
}

async function purgeMessages(
  env: Bindings,
  scope: Scope,
  column: 'address_id' | 'domain_id',
  id: string,
  budget: number
): Promise<{ left: number; used: number }> {
  // Chunk by chunk: a chunk's rows go only after its objects are gone, so a
  // failure part-way leaves every remaining row still pointing at its files
  // (and the next run picks up where this stopped) instead of orphaning them.
  for (let n = 0; n < budget; n++) {
    const chunk = (
      await env.DB.prepare(
        `SELECT id, body_r2_key FROM inbox_messages WHERE ${column} = ? LIMIT ${CHUNK}`
      )
        .bind(id)
        .all<{ id: string; body_r2_key: string | null }>()
    ).results;
    if (chunk.length === 0) {
      await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(pendingKey(scope)).run();
      return { left: 0, used: n };
    }
    const keys = chunk.flatMap((r) => [
      ...(r.body_r2_key ? [r.body_r2_key] : []),
      ...Array.from({ length: MAX_ATTACHMENTS }, (_, i) => `inbox/${r.id}/att/${i}`),
    ]);
    await env.BODIES.delete(keys);
    await env.DB.prepare(
      `DELETE FROM inbox_messages WHERE id IN (${chunk.map(() => '?').join(', ')})`
    )
      .bind(...chunk.map((r) => r.id))
      .run();
  }
  const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM inbox_messages WHERE ${column} = ?`)
    .bind(id)
    .first<{ n: number }>();
  return { left: left?.n ?? 0, used: budget };
}

/** Nightly: continues purges that ran out of budget in their request. */
export async function resumeInboxPurges(env: Bindings): Promise<void> {
  const pending = (
    await env.DB.prepare('SELECT key FROM settings WHERE key LIKE ?')
      .bind(`${PENDING_PREFIX}%`)
      .all<{ key: string }>()
  ).results;
  let budget = NIGHTLY_CHUNKS;
  for (const { key } of pending) {
    if (budget <= 0) break;
    const [kind, id] = key.slice(PENDING_PREFIX.length).split(':') as [string, string];
    const scope: Scope = kind === 'address' ? { addressId: id } : { domainId: id };
    const [column] = scopeColumn(scope);
    budget -= (await purgeMessages(env, scope, column, id, budget)).used;
  }
}

/** Addresses in the scope that someone signs in with (a member's own
 *  mailbox). Those can't be removed while the member exists: callers
 *  refuse, and the admin removes the member first. */
export async function memberMailboxes(env: Bindings, scope: Scope): Promise<string[]> {
  const where = 'addressId' in scope ? 'a.id = ?' : 'a.domain_id = ?';
  const rows = await env.DB.prepare(
    `SELECT u.email FROM inbox_addresses a JOIN domains d ON d.id = a.domain_id
     JOIN users u ON u.email = lower(a.local_part || '@' || d.name) AND u.role = 'member'
     WHERE ${where}`
  )
    .bind('addressId' in scope ? scope.addressId : scope.domainId)
    .all<{ email: string }>();
  return rows.results.map((r) => r.email);
}

/** How much a purge would remove, for confirmations. */
export async function inboxFootprint(
  env: Bindings,
  domainId: string
): Promise<{ addresses: number; messages: number }> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM inbox_addresses WHERE domain_id = ?1) AS addresses,
            (SELECT COUNT(*) FROM inbox_messages WHERE domain_id = ?1) AS messages`
  )
    .bind(domainId)
    .first<{ addresses: number; messages: number }>();
  return { addresses: row?.addresses ?? 0, messages: row?.messages ?? 0 };
}
