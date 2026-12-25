/**
 * Web-installer provisioning engine (Traks pattern, adapted for email).
 *
 * Pure fetch against the Cloudflare REST API - provisions a complete Postey
 * instance into a USER'S account using tokens they supply, which live only
 * for the duration of the request and are never persisted or logged.
 *
 * Postey-specific legs beyond the Traks engine:
 *  - a Queue (delivery events) with the send worker attached as consumer,
 *  - the send_email binding on the send worker,
 *  - the sending domain is registered (pending) but NOT onboarded here:
 *    Email Sending onboarding is a guided step behind the Sending pill on
 *    the dashboard's Domains page, so a deploy never blocks on a manual
 *    Cloudflare step.
 */

const API = 'https://api.cloudflare.com/client/v4';

export interface StepEvent {
  stepId: string;
  label: string;
  status: 'start' | 'ok' | 'fail' | 'retry';
  detail?: string;
}

/** What this engine can deploy. A release declares the engine it needs
 *  (`engine` in its manifest, set by installer/build-release.mjs); a newer
 *  one is refused rather than deployed without the bindings or steps it
 *  expects. Bump both together. 2 = WEBHOOKS queue producer binding. */
export const ENGINE_VERSION = 2;

export interface DeployArtifacts {
  apiWorker: () => Promise<Uint8Array>;
  sendWorker: () => Promise<Uint8Array>;
  inboundWorker: () => Promise<Uint8Array>;
  webAssets: {
    path: string;
    hash: string;
    size: number;
    contentType: string | null;
    getContent: () => Promise<Uint8Array>;
  }[];
  migrations: { name: string; getSql: () => Promise<string> }[];
  version?: string;
}

export interface SendingDomain {
  zoneId: string;
  /** Full sending domain, e.g. mail.example.com or the apex. */
  hostname: string;
}

/** A sending domain the way the wizard stores it. */
export interface PrimaryDomain {
  zoneId: string;
  zoneName: string;
  /** Empty for the zone's own name. */
  subdomain: string;
}

export interface EngineCtx {
  apiToken: string;
  accountId: string;
  instance: string;
  artifacts: DeployArtifacts;
  sendingDomain: SendingDomain;
  deploySessionId?: string;
  randomHex: (bytes: number) => string;
  emit: (e: StepEvent) => void | Promise<void>;
}

interface CfError extends Error {
  status?: number;
  codes?: number[];
}

export function instanceNames(instance: string) {
  return {
    apiWorker: `${instance}-api`,
    sendWorker: `${instance}-send`,
    inboundWorker: `${instance}-inbound`,
    d1: `${instance}-db`,
    bucket: `${instance}-bodies`,
    /** Legacy send queue - no longer provisioned, still torn down on destroy. */
    queue: `${instance}-send-queue`,
    eventsQueue: `${instance}-events-queue`,
    /** Events that failed every retry land here instead of vanishing. */
    eventsDlq: `${instance}-events-dlq`,
  };
}

type Cf = (
  method: string,
  path: string,
  body?: unknown,
  opts?: { jwt?: string; formData?: FormData; tolerate?: number[] }
) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function makeApi(ctx: { apiToken: string }): Cf {
  return async function cf(method, path, body, { jwt, formData, tolerate = [] } = {}) {
    const headers: Record<string, string> = { Authorization: `Bearer ${jwt ?? ctx.apiToken}` };
    let payload: BodyInit | undefined;
    if (formData) {
      payload = formData;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${API}${path}`, { method, headers, body: payload });
    let data: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      data = await res.json();
    } catch {
      /* non-JSON body */
    }
    if (res.ok && data?.success !== false) return data?.result ?? data;
    const errors: { code: number; message: string }[] = data?.errors ?? [
      { code: res.status, message: res.statusText },
    ];
    if (errors.some((e) => tolerate.includes(e.code))) return { tolerated: errors[0].code };
    const err = new Error(errors.map((e) => `[${e.code}] ${e.message}`).join('; ')) as CfError;
    err.status = res.status;
    err.codes = errors.map((e) => e.code);
    throw err;
  };
}

class StepFailure extends Error {
  stepId: string;
  constructor(stepId: string, message: string) {
    super(message);
    this.stepId = stepId;
  }
}

/** Cap on a persisted step detail (upstream bodies can be arbitrarily large). */
const MAX_DETAIL = 300;

async function step<T>(
  ctx: { emit: EngineCtx['emit'] },
  stepId: string,
  label: string,
  fn: () => Promise<T>
): Promise<T> {
  await ctx.emit({ stepId, label, status: 'start' });
  try {
    const result = await fn();
    await ctx.emit({ stepId, label, status: 'ok' });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await ctx.emit({ stepId, label, status: 'fail', detail: message.slice(0, MAX_DETAIL) });
    throw new StepFailure(stepId, message);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function base64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/* ── steps ───────────────────────────────────────────────────────── */

async function workersSubdomain(ctx: EngineCtx, cf: Cf): Promise<string> {
  const res = await cf('GET', `/accounts/${ctx.accountId}/workers/subdomain`);
  if (!res?.subdomain) {
    throw new Error(
      'This account has no workers.dev subdomain registered. Open the Cloudflare dashboard → Workers and register one, then retry.'
    );
  }
  return res.subdomain;
}

async function ensureD1(ctx: EngineCtx, cf: Cf, d1Name: string): Promise<string> {
  return step(ctx, 'd1', 'Create D1 database', async () => {
    const list = await cf(
      'GET',
      `/accounts/${ctx.accountId}/d1/database?name=${d1Name}&per_page=100`
    );
    const existing = (Array.isArray(list) ? list : []).find(
      (d: { name: string }) => d.name === d1Name
    );
    if (existing) return existing.uuid as string;
    const created = await cf('POST', `/accounts/${ctx.accountId}/d1/database`, { name: d1Name });
    return created.uuid as string;
  });
}

async function d1Query(ctx: EngineCtx, cf: Cf, d1Id: string, sql: string): Promise<any> {
  // eslint-disable-line @typescript-eslint/no-explicit-any
  for (let attempt = 1; ; attempt++) {
    try {
      return await cf('POST', `/accounts/${ctx.accountId}/d1/database/${d1Id}/query`, { sql });
    } catch (raw) {
      const err = raw as CfError;
      if (attempt >= 4 || ![429, 500, 502, 503].includes(err.status ?? 0)) throw raw;
      await sleep(5_000);
    }
  }
}

async function applyMigrations(ctx: EngineCtx, cf: Cf, d1Id: string): Promise<void> {
  await step(ctx, 'db-migrations', 'Apply database migrations', async () => {
    await d1Query(
      ctx,
      cf,
      d1Id,
      'CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT current_timestamp);'
    );
    const appliedRes = await d1Query(ctx, cf, d1Id, 'SELECT name FROM d1_migrations;');
    const applied = new Set<string>(
      (appliedRes?.[0]?.results ?? []).map((r: { name: string }) => r.name)
    );
    for (const m of ctx.artifacts.migrations) {
      if (applied.has(m.name)) continue;
      const sql = await m.getSql();
      // One request per migration: statements plus the bookkeeping row land
      // together, so a failure leaves no half-applied migration behind.
      const statements = sql
        .split('--> statement-breakpoint')
        .map((stmt) => stmt.trim())
        .filter(Boolean)
        .map((stmt) => (stmt.endsWith(';') ? stmt : `${stmt};`));
      statements.push(
        `INSERT INTO d1_migrations (name) VALUES ('${m.name.replaceAll("'", "''")}');`
      );
      await d1Query(ctx, cf, d1Id, statements.join('\n'));
    }
  });
}

/** The first domain, on a new install. Once any domain is active the person
 *  runs their own list, and an update must not bring back one they deleted. */
async function seedSendingDomain(ctx: EngineCtx, cf: Cf, d1Id: string): Promise<void> {
  const d = ctx.sendingDomain;
  await d1Query(
    ctx,
    cf,
    d1Id,
    `INSERT INTO domains (id, name, zone_id, status, created_at)
     SELECT 'dom_${ctx.randomHex(12)}', '${d.hostname.replaceAll("'", "''")}', '${d.zoneId}', 'pending', ${Date.now()}
     WHERE NOT EXISTS (SELECT 1 FROM domains WHERE status = 'active')
     ON CONFLICT(name) DO NOTHING;`
  );
}

async function ensureBucket(ctx: EngineCtx, cf: Cf, bucket: string): Promise<void> {
  await step(ctx, 'bucket', 'Create R2 bodies bucket', async () => {
    await cf(
      'POST',
      `/accounts/${ctx.accountId}/r2/buckets`,
      { name: bucket },
      { tolerate: [10004] }
    );
  });
}

async function ensureQueue(
  ctx: EngineCtx,
  cf: Cf,
  queueName: string,
  stepId: string,
  label: string
): Promise<string> {
  return step(ctx, stepId, label, async () => {
    try {
      let page = 1;
      for (;;) {
        const list = await cf('GET', `/accounts/${ctx.accountId}/queues?page=${page}&per_page=100`);
        const rows = (Array.isArray(list) ? list : (list?.queues ?? [])) as {
          queue_id: string;
          queue_name: string;
        }[];
        const hit = rows.find((q) => q.queue_name === queueName);
        if (hit) return hit.queue_id;
        if (rows.length < 100) break;
        page++;
      }
      const created = await cf('POST', `/accounts/${ctx.accountId}/queues`, {
        queue_name: queueName,
      });
      return created.queue_id as string;
    } catch (raw) {
      const err = raw as CfError;
      if (err.status === 403 || err.status === 402) {
        throw new Error(
          'Cloudflare refused to create a Queue. Postey requires the Workers Paid plan ($5/mo) - Queues and Email Sending are not available on the free plan. Upgrade the account and retry; the deploy resumes here.'
        );
      }
      throw raw;
    }
  });
}

/** Attaches (or updates) the worker as the queue's consumer. Updating
 *  matters: an instance deployed before the dead-letter queue existed
 *  already has a consumer, and only a PUT gives it the DLQ. */
async function attachConsumer(
  ctx: EngineCtx,
  cf: Cf,
  queueId: string,
  scriptName: string,
  deadLetterQueue: string
): Promise<void> {
  const base = `/accounts/${ctx.accountId}/queues/${queueId}/consumers`;
  const list = await cf('GET', base).catch(() => null);
  const consumers = (Array.isArray(list) ? list : (list?.consumers ?? [])) as {
    consumer_id?: string;
    script?: string;
    script_name?: string;
  }[];
  const body = {
    script_name: scriptName,
    type: 'worker',
    dead_letter_queue: deadLetterQueue,
    settings: { batch_size: 10, max_retries: 5, max_wait_time_ms: 2000 },
  };
  const existing = consumers.find((cn) => (cn.script ?? cn.script_name) === scriptName);
  if (existing?.consumer_id) {
    await cf('PUT', `${base}/${existing.consumer_id}`, body);
    return;
  }
  if (existing) return;
  await cf('POST', base, body, { tolerate: [100109, 10023] }); // consumer-already-exists flavors
}

const EMAIL_EVENTS = [
  'message.delivered',
  'message.deferred',
  'message.bounced',
  'message.failed',
  'message.rejected',
  'message.complained',
];

interface DomainRow {
  name: string;
  zone_id: string | null;
  status: string;
}

/** Every domain the instance knows, oldest first. */
async function listDomains(ctx: EngineCtx, cf: Cf, d1Id: string): Promise<DomainRow[]> {
  const res = await d1Query(
    ctx,
    cf,
    d1Id,
    'SELECT name, zone_id, status FROM domains ORDER BY created_at, id;'
  );
  return res?.[0]?.results ?? [];
}

/** The zone a domain belongs to: the closest parent this account has.
 *  Domains added in the dashboard don't carry a zone ID. */
async function findZone(
  ctx: EngineCtx,
  cf: Cf,
  domain: string
): Promise<{ id: string; name: string } | null> {
  const labels = domain.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const name = labels.slice(i).join('.');
    const found = await cf(
      'GET',
      `/zones?name=${encodeURIComponent(name)}&account.id=${ctx.accountId}`
    );
    const zone = (Array.isArray(found) ? found : []).find((z: { name: string }) => z.name === name);
    if (zone) return { id: zone.id as string, name };
  }
  return null;
}

interface EventSubscription {
  id: string;
  name?: string;
  source?: { type?: string; domain?: string };
  destination?: { queue_id?: string };
}

const subscriptionsPath = (ctx: { accountId: string }): string =>
  `/accounts/${ctx.accountId}/event_subscriptions/subscriptions`;

/** Every event subscription in the account, across pages. */
async function listSubscriptions(ctx: { accountId: string }, cf: Cf): Promise<EventSubscription[]> {
  const all = new Map<string, EventSubscription>();
  // Until a page brings nothing new, so a smaller page size than the one
  // asked for can't hide the rest.
  for (let page = 1; page <= 100; page++) {
    const res = await cf('GET', `${subscriptionsPath(ctx)}?page=${page}&per_page=100`);
    const rows = (Array.isArray(res) ? res : (res?.subscriptions ?? [])) as EventSubscription[];
    const before = all.size;
    for (const row of rows) all.set(row.id, row);
    if (all.size === before) break;
  }
  return [...all.values()];
}

/** The subscriptions that feed one queue with Email Sending events. */
const feeding = (subs: EventSubscription[], queueId: string): EventSubscription[] =>
  subs.filter((s) => s.source?.type === 'email.sending' && s.destination?.queue_id === queueId);

/**
 * Subscribe the events queue to every sending domain's lifecycle events.
 * A subscription covers one domain, so this compares domains, never names:
 * one made by hand from the dashboard's instructions counts too. Archived
 * and deleted domains lose theirs.
 *
 * Body shape verified against wrangler 4.125's implementation of `queues
 * subscription create --source email.sending`: source { type, zone_id,
 * domain } and destination { type, queue_id }.
 *
 * Failure degrades gracefully: email still goes out, statuses stay at
 * 'sent', and the wizard names the domains to finish in the dashboard.
 */
async function ensureEventSubscriptions(
  ctx: EngineCtx,
  cf: Cf,
  domains: DomainRow[],
  eventsQueueId: string
): Promise<void> {
  const stepId = 'event-subscription';
  const label = 'Subscribe to delivery events';
  const base = subscriptionsPath(ctx);
  const warn = (detail: string): void | Promise<void> =>
    ctx.emit({ stepId, label, status: 'retry', detail: detail.slice(0, MAX_DETAIL) });

  await step(ctx, stepId, label, async () => {
    try {
      const subs = await listSubscriptions(ctx, cf);
      const ours = feeding(subs, eventsQueueId);
      const covered = new Set(ours.map((s) => s.source?.domain?.toLowerCase()));
      const names = new Set(subs.map((s) => s.name));
      const missed: string[] = [];
      let reason = '';

      for (const d of domains) {
        if (d.status === 'archived' || covered.has(d.name.toLowerCase())) continue;
        try {
          const zoneId = d.zone_id ?? (await findZone(ctx, cf, d.name))?.id;
          if (!zoneId) throw new Error('its zone is not in this account');
          // An earlier install may have left this name on a queue that is gone.
          let name = `${ctx.instance}-events-${d.name.replaceAll('.', '-')}`;
          if (names.has(name)) name += `-${ctx.randomHex(3)}`;
          names.add(name);
          await cf('POST', base, {
            name,
            enabled: true,
            source: { type: 'email.sending', zone_id: zoneId, domain: d.name },
            destination: { type: 'queues.queue', queue_id: eventsQueueId },
            events: EMAIL_EVENTS,
          });
        } catch (err) {
          // A domain still being set up may not be in Email Sending yet; the
          // dashboard walks through it, and the next update tries again.
          if (d.status !== 'active') continue;
          missed.push(d.name);
          reason ||= err instanceof Error ? err.message.slice(0, 80) : 'error';
        }
      }

      const live = new Set(
        domains.filter((d) => d.status !== 'archived').map((d) => d.name.toLowerCase())
      );
      for (const s of ours) {
        const domain = s.source?.domain?.toLowerCase();
        if (!domain || live.has(domain)) continue;
        // Harmless if it stays: nothing is sent from that domain any more.
        await cf('DELETE', `${base}/${s.id}`).catch(() => undefined);
      }

      if (missed.length) {
        await warn(
          `Delivery tracking could not be turned on (${reason}). In Postey, open Domains and set up Delivery tracking for: ${missed.join(', ')}`
        );
      }
    } catch (err) {
      await warn(
        `Delivery tracking could not be checked (${err instanceof Error ? err.message.slice(0, 80) : 'error'}). In Postey, open Domains and set up Delivery tracking for any domain where it is off.`
      );
    }
  });
}

/** One label at most, as the wizard's own domain picker allows: anything
 *  else would be refused when the next update sends it back. */
const SUBDOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)?$/;

/**
 * The domain that stands for this instance: the one picked at install while
 * it is in use, then the oldest active one.
 */
async function primaryDomain(
  ctx: EngineCtx,
  cf: Cf,
  domains: DomainRow[]
): Promise<PrimaryDomain | null> {
  const active = domains.filter((d) => d.status === 'active');
  const installed = domains.find((d) => d.name === ctx.sendingDomain.hostname);
  if (!active.length || (installed && installed.status !== 'archived')) return null;
  for (const d of active) {
    const zone = await findZone(ctx, cf, d.name).catch(() => null);
    if (!zone) continue;
    const subdomain = d.name === zone.name ? '' : d.name.slice(0, -zone.name.length - 1);
    if (SUBDOMAIN.test(subdomain)) {
      return { zoneId: zone.id, zoneName: zone.name, subdomain };
    }
  }
  return null;
}

/** Current Durable Object migration tag of a script, or null when the
 *  script has none (or does not exist). Same field wrangler reads. */
async function migrationTag(ctx: EngineCtx, cf: Cf, name: string): Promise<string | null> {
  try {
    const svc = (await cf('GET', `/accounts/${ctx.accountId}/workers/services/${name}`)) as {
      default_environment?: { script?: { migration_tag?: string | null } };
    };
    return svc?.default_environment?.script?.migration_tag ?? null;
  } catch {
    return null;
  }
}

async function scriptExists(ctx: EngineCtx, cf: Cf, name: string): Promise<boolean> {
  try {
    await cf('GET', `/accounts/${ctx.accountId}/workers/services/${name}`);
    return true;
  } catch {
    return false;
  }
}

async function uploadWorker(
  ctx: EngineCtx,
  cf: Cf,
  name: string,
  moduleBytes: Uint8Array,
  metadata: Record<string, unknown>
): Promise<void> {
  const fd = new FormData();
  // keep_bindings: uploads replace the ENTIRE binding set - without it every
  // update drops the worker's secrets (CLAIM_TOKEN and friends).
  // observability: Workers Logs, so a failure is still readable in the
  // Cloudflare dashboard after the fact, not only on a live tail.
  const withKeep = {
    observability: { enabled: true },
    ...metadata,
    keep_bindings: ['secret_text', 'secret_key'],
  };
  fd.append(
    'metadata',
    new Blob([JSON.stringify(withKeep)], { type: 'application/json' }),
    'metadata.json'
  );
  fd.append(
    'worker.js',
    new Blob([moduleBytes as unknown as ArrayBuffer], { type: 'application/javascript+module' }),
    'worker.js'
  );
  await cf('PUT', `/accounts/${ctx.accountId}/workers/scripts/${name}`, undefined, {
    formData: fd,
  });
  await cf('POST', `/accounts/${ctx.accountId}/workers/scripts/${name}/subdomain`, {
    enabled: true,
    previews_enabled: false,
  });
}

/* The dashboard's security headers (CSP, frame-ancestors, ...). Like
 * wrangler, the file isn't uploaded as an asset: its text rides in the
 * script's assets config. Releases without one deploy without it. */
const HEADERS_PATH = '/_headers';
async function headersRules(ctx: EngineCtx): Promise<string | undefined> {
  const asset = ctx.artifacts.webAssets.find((a) => a.path === HEADERS_PATH);
  return asset ? new TextDecoder().decode(await asset.getContent()) : undefined;
}

async function uploadAssets(ctx: EngineCtx, cf: Cf, apiWorkerName: string): Promise<string> {
  return step(ctx, 'assets', 'Upload dashboard assets', async () => {
    const manifest: Record<string, { hash: string; size: number }> = {};
    const byHash = new Map<string, DeployArtifacts['webAssets'][number]>();
    for (const asset of ctx.artifacts.webAssets) {
      // Rules, not a served file: it goes in the script's assets config.
      if (asset.path === HEADERS_PATH) continue;
      manifest[asset.path] = { hash: asset.hash, size: asset.size };
      byHash.set(asset.hash, asset);
    }
    const session = await cf(
      'POST',
      `/accounts/${ctx.accountId}/workers/scripts/${apiWorkerName}/assets-upload-session`,
      { manifest }
    );
    if (!session?.jwt) throw new Error('assets-upload-session returned no jwt');
    let completionJwt: string = session.buckets?.length ? '' : session.jwt;
    for (const bucket of session.buckets ?? []) {
      const fd = new FormData();
      for (const hash of bucket as string[]) {
        const asset = byHash.get(hash);
        if (!asset) throw new Error(`upload session requested unknown asset hash ${hash}`);
        const content = await asset.getContent();
        fd.append(
          hash,
          new Blob([base64(content)], { type: asset.contentType ?? 'application/null' }),
          hash
        );
      }
      const res = await cf(
        'POST',
        `/accounts/${ctx.accountId}/workers/assets/upload?base64=true`,
        undefined,
        { jwt: session.jwt, formData: fd }
      );
      if (res?.jwt) completionJwt = res.jwt;
    }
    if (!completionJwt) throw new Error('asset upload did not return a completion token');
    return completionJwt;
  });
}

async function ensureSecrets(
  ctx: EngineCtx,
  cf: Cf,
  N: ReturnType<typeof instanceNames>
): Promise<void> {
  // Postey's platform auth is DB-session based; the only managed secret is
  // CLAIM_TOKEN, minted in the claim step. This hook stays for future secrets.
  void ctx;
  void cf;
  void N;
}

/* ── public API ──────────────────────────────────────────────────── */

export interface ProvisionResult {
  apiUrl: string;
  sendUrl: string;
  /** One-time code the first sign-up must present. Only present while the
   *  instance is unclaimed; travels to the user's browser once. */
  claimCode?: string;
  /** Set when the domain picked at install is no longer used: the one to
   *  remember for this instance instead. */
  sendingDomain?: PrimaryDomain;
}

export async function provisionInstance(ctx: EngineCtx): Promise<ProvisionResult> {
  const cf = makeApi(ctx);
  const N = instanceNames(ctx.instance);

  const subdomain = await step(ctx, 'preflight', 'Check account readiness', () =>
    workersSubdomain(ctx, cf)
  );
  const apiUrl = `https://${N.apiWorker}.${subdomain}.workers.dev`;
  const sendUrl = `https://${N.sendWorker}.${subdomain}.workers.dev`;

  const d1Id = await ensureD1(ctx, cf, N.d1);
  await applyMigrations(ctx, cf, d1Id);
  await step(ctx, 'seed-domain', 'Register the sending domain', () =>
    seedSendingDomain(ctx, cf, d1Id)
  );
  await ensureBucket(ctx, cf, N.bucket);
  const eventsQueueId = await ensureQueue(
    ctx,
    cf,
    N.eventsQueue,
    'events-queue',
    'Create delivery-events queue'
  );

  await ensureQueue(
    ctx,
    cf,
    N.eventsDlq,
    'events-dlq',
    'Create dead-letter queue for delivery events'
  );

  await step(ctx, 'send-worker', 'Deploy send worker', async () => {
    await uploadWorker(ctx, cf, N.sendWorker, await ctx.artifacts.sendWorker(), {
      main_module: 'worker.js',
      compatibility_date: '2026-08-01',
      compatibility_flags: ['nodejs_compat'],
      bindings: [
        { type: 'd1', name: 'DB', id: d1Id },
        { type: 'r2_bucket', name: 'BODIES', bucket_name: N.bucket },
        { type: 'send_email', name: 'EMAIL' },
        { type: 'plain_text', name: 'ENVIRONMENT', text: 'production' },
        // Webhook jobs ride the events queue this worker consumes, so
        // retries are durable and never outlive a request.
        { type: 'queue', name: 'WEBHOOKS', queue_name: N.eventsQueue },
      ],
    });
    await attachConsumer(ctx, cf, eventsQueueId, N.sendWorker, N.eventsDlq);
    // Legacy cleanup: instances deployed before v0.0.25 had a send queue
    // (delivery is inline now). Best-effort delete on update - any jobs
    // still in it are already stranded; the new worker ignores them.
    await (async () => {
      const legacy = (await listQueues(ctx, cf)).find((q) => q.queue_name === N.queue);
      if (legacy) await cf('DELETE', `/accounts/${ctx.accountId}/queues/${legacy.queue_id}`);
    })().catch(() => undefined);
  });

  const domains = await listDomains(ctx, cf, d1Id);
  await ensureEventSubscriptions(ctx, cf, domains, eventsQueueId);
  const primary = await primaryDomain(ctx, cf, domains);
  const sendingHost = primary
    ? [primary.subdomain, primary.zoneName].filter(Boolean).join('.')
    : ctx.sendingDomain.hostname;

  const assetsJwt = await uploadAssets(ctx, cf, N.apiWorker);
  const headers = await headersRules(ctx);

  await step(ctx, 'api-worker', 'Deploy dashboard worker', async () => {
    // The InboxHub class needs a one-time "new class" migration; the API
    // rejects a repeat, so only send it while the script carries no tag yet.
    const migrated = Boolean(await migrationTag(ctx, cf, N.apiWorker));
    await uploadWorker(ctx, cf, N.apiWorker, await ctx.artifacts.apiWorker(), {
      main_module: 'worker.js',
      compatibility_date: '2026-08-01',
      compatibility_flags: ['nodejs_compat'],
      ...(migrated ? {} : { migrations: { new_tag: 'v1', new_sqlite_classes: ['InboxHub'] } }),
      // The nightly backup pages through every table; large logs need more
      // than the 30 s default CPU budget.
      limits: { cpu_ms: 300_000 },
      bindings: [
        { type: 'd1', name: 'DB', id: d1Id },
        { type: 'r2_bucket', name: 'BODIES', bucket_name: N.bucket },
        { type: 'assets', name: 'ASSETS' },
        { type: 'durable_object_namespace', name: 'INBOX_HUB', class_name: 'InboxHub' },
        { type: 'send_email', name: 'EMAIL' },
        { type: 'plain_text', name: 'ENVIRONMENT', text: 'production' },
        { type: 'plain_text', name: 'SEND_URL', text: sendUrl },
        { type: 'plain_text', name: 'SENDING_DOMAIN', text: sendingHost },
        // The dashboard's domain setup deep-links into this account's Email
        // Service pages and names this instance's inbound worker and events
        // queue in the steps it shows (the instance holds no token).
        { type: 'plain_text', name: 'CF_ACCOUNT_ID', text: ctx.accountId },
        { type: 'plain_text', name: 'POSTEY_INSTANCE', text: ctx.instance },
        ...(ctx.artifacts.version
          ? [{ type: 'plain_text', name: 'POSTEY_VERSION', text: ctx.artifacts.version }]
          : []),
        ...(ctx.deploySessionId
          ? [{ type: 'plain_text', name: 'DEPLOY_INSTANCE_ID', text: ctx.deploySessionId }]
          : []),
      ],
      assets: {
        jwt: assetsJwt,
        config: {
          not_found_handling: 'single-page-application',
          run_worker_first: ['/api/*'],
          ...(headers ? { _headers: headers } : {}),
        },
      },
    });
    // Nightly JSON backup of the database into the bodies bucket.
    await cf('PUT', `/accounts/${ctx.accountId}/workers/scripts/${N.apiWorker}/schedules`, [
      { cron: '0 2 * * *' },
    ]);
  });

  await step(ctx, 'inbound-worker', 'Deploy inbound worker', async () => {
    await uploadWorker(ctx, cf, N.inboundWorker, await ctx.artifacts.inboundWorker(), {
      main_module: 'worker.js',
      compatibility_date: '2026-08-01',
      // Parsing a large, hostile message is bounded work: a runaway parse
      // stops here instead of running as long as the platform allows.
      limits: { cpu_ms: 60_000 },
      bindings: [
        { type: 'd1', name: 'DB', id: d1Id },
        { type: 'r2_bucket', name: 'BODIES', bucket_name: N.bucket },
        { type: 'plain_text', name: 'ENVIRONMENT', text: 'production' },
        { type: 'queue', name: 'WEBHOOKS', queue_name: N.eventsQueue },
        // Live inbox updates: pokes the dashboard worker's hub when mail
        // lands. Cross-script, so the dashboard worker must exist first.
        {
          type: 'durable_object_namespace',
          name: 'INBOX_HUB',
          class_name: 'InboxHub',
          script_name: N.apiWorker,
        },
      ],
    });
  });

  await ensureSecrets(ctx, cf, N);

  await step(ctx, 'smoke', 'Verify the deployment', async () => {
    const probe = async (url: string, path: string, expect: string): Promise<void> => {
      for (let i = 0; i < 9; i++) {
        let why = '';
        try {
          const res = await fetch(url + path);
          const body = await res.text();
          if (res.ok && body.includes(expect)) return;
          why = `HTTP ${res.status}`;
        } catch (err) {
          why = err instanceof Error ? err.message : 'unreachable';
        }
        await ctx.emit({
          stepId: 'smoke',
          label: 'Verify the deployment',
          status: 'retry',
          detail: `Waiting for ${url}${path} (${why}) - attempt ${i + 1}/9`.slice(0, MAX_DETAIL),
        });
        await sleep(10_000);
      }
      throw new Error(`${url}${path} did not become healthy`);
    };
    await probe(apiUrl, '/api/health', '"ok"');
    await probe(sendUrl, '/health', '"ok"');
  });

  // Predictable hostnames must not be claimable by whoever finds them first.
  let claimCode: string | undefined;
  await step(ctx, 'claim', 'Secure the first sign-up', async () => {
    let unclaimed = false;
    try {
      const res = await fetch(apiUrl + '/api/claim-status');
      const data = (await res.json()) as { claimed?: boolean };
      unclaimed = res.ok && data?.claimed === false;
    } catch {
      /* treat as claimed; a re-run re-mints */
    }
    if (!unclaimed) return;
    const code = ctx.randomHex(12);
    await cf('PUT', `/accounts/${ctx.accountId}/workers/scripts/${N.apiWorker}/secrets`, {
      name: 'CLAIM_TOKEN',
      text: code,
      type: 'secret_text',
    });
    claimCode = code;
  });

  return { apiUrl, sendUrl, claimCode, ...(primary ? { sendingDomain: primary } : {}) };
}

/* ── account helpers (tokens never stored) ───────────────────────── */

export async function userEmail(apiToken: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${API}/user`, { headers: { Authorization: `Bearer ${apiToken}` } });
    const data: any = await res.json(); // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!res.ok || data?.success === false) return undefined;
    const email = data?.result?.email;
    return typeof email === 'string' && email.includes('@') ? email : undefined;
  } catch {
    return undefined;
  }
}

export async function listAccounts(apiToken: string): Promise<{ id: string; name: string }[]> {
  const res = await fetch(`${API}/accounts?per_page=50`, {
    headers: { Authorization: `Bearer ${apiToken}` },
  });
  const data: any = await res.json().catch(() => null); // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!res.ok || data?.success === false) {
    const msg =
      data?.errors?.map((e: { message: string }) => e.message).join('; ') ?? res.statusText;
    throw new Error(msg);
  }
  return (data.result ?? []).map((a: { id: string; name: string }) => ({ id: a.id, name: a.name }));
}

export async function listZones(
  apiToken: string,
  accountId: string
): Promise<{ id: string; name: string }[]> {
  const res = await fetch(`${API}/zones?account.id=${accountId}&status=active&per_page=50`, {
    headers: { Authorization: `Bearer ${apiToken}` },
  });
  const data: any = await res.json().catch(() => null); // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!res.ok || data?.success === false) {
    const msg =
      data?.errors?.map((e: { message: string }) => e.message).join('; ') ?? res.statusText;
    throw new Error(msg);
  }
  return (data.result ?? []).map((z: { id: string; name: string }) => ({ id: z.id, name: z.name }));
}

/* ── destroy ─────────────────────────────────────────────────────── */

const sha256Hex = async (s: string | Uint8Array): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        typeof s === 'string' ? new TextEncoder().encode(s) : (s as BufferSource)
      )
    ),
  ]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

const hmacSha256 = async (key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> => {
  const k = await crypto.subtle.importKey(
    'raw',
    key as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return crypto.subtle.sign('HMAC', k, new TextEncoder().encode(data));
};

async function s3KeyId(accountId: string, token: string): Promise<string> {
  for (const url of [`${API}/accounts/${accountId}/tokens/verify`, `${API}/user/tokens/verify`]) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json() as Promise<any>) // eslint-disable-line @typescript-eslint/no-explicit-any
      .catch(() => null);
    if (res?.success && res.result?.status === 'active') return res.result.id as string;
  }
  throw new Error('not a valid, active Cloudflare API token');
}

/** Empty an R2 bucket via the S3 API before deletion (R2 refuses to delete
 *  non-empty buckets, and the management API has no purge). */
export async function emptyBucket(
  accountId: string,
  token: string,
  bucket: string
): Promise<number> {
  const keyId = await s3KeyId(accountId, token);
  const secret = await sha256Hex(token);
  const host = `${accountId}.r2.cloudflarestorage.com`;

  const signedFetch = async (
    method: string,
    path: string,
    query: string,
    body: string
  ): Promise<Response> => {
    const amzDate = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}/, '');
    const datestamp = amzDate.slice(0, 8);
    const payloadHash = await sha256Hex(body);
    const canonicalPath = path.split('/').map(encodeURIComponent).join('/');
    const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = [
      method,
      canonicalPath,
      query,
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');
    const scope = `${datestamp}/auto/s3/aws4_request`;
    const sts = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join('\n');
    let key = await hmacSha256(new TextEncoder().encode(`AWS4${secret}`), datestamp);
    key = await hmacSha256(key, 'auto');
    key = await hmacSha256(key, 's3');
    key = await hmacSha256(key, 'aws4_request');
    const signature = [...new Uint8Array(await hmacSha256(key, sts))]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return fetch(`https://${host}${canonicalPath}${query ? `?${query}` : ''}`, {
      method,
      headers: {
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
        Authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      body: body || undefined,
    });
  };

  const unescapeXml = (s: string): string =>
    s
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  const escapeXml = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  let total = 0;
  for (let round = 0; round < 500; round++) {
    const listRes = await signedFetch('GET', `/${bucket}/`, 'list-type=2', '');
    if (listRes.status === 404) return total;
    if (!listRes.ok) throw new Error(`bucket list failed (${listRes.status})`);
    const keys = [...(await listRes.text()).matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) =>
      unescapeXml(m[1])
    );
    if (keys.length === 0) return total;
    const xml = `<?xml version="1.0" encoding="UTF-8"?><Delete>${keys
      .map((k) => `<Object><Key>${escapeXml(k)}</Key></Object>`)
      .join('')}<Quiet>true</Quiet></Delete>`;
    const delRes = await signedFetch('POST', `/${bucket}/`, 'delete=', xml);
    if (!delRes.ok) throw new Error(`bucket purge failed (${delRes.status})`);
    total += keys.length;
  }
  throw new Error('bucket purge did not converge');
}

export interface DestroyCtx {
  apiToken: string;
  accountId: string;
  instance: string;
  emit: (e: StepEvent) => void | Promise<void>;
  emptyBucket?: (bucket: string) => Promise<void>;
}

/** Every queue in the account, across pages. */
async function listQueues(
  ctx: { accountId: string },
  cf: Cf
): Promise<{ queue_id: string; queue_name: string }[]> {
  const all: { queue_id: string; queue_name: string }[] = [];
  for (let page = 1; ; page++) {
    const list = await cf('GET', `/accounts/${ctx.accountId}/queues?page=${page}&per_page=100`);
    const rows = (Array.isArray(list) ? list : (list?.queues ?? [])) as {
      queue_id: string;
      queue_name: string;
    }[];
    all.push(...rows);
    if (rows.length < 100) return all;
  }
}

export interface DestroyResult {
  retainedBucket: string | null;
  retainedReason: string | null;
}

/** Tear down everything provisionInstance created. Idempotent: "already
 *  gone" is tolerated, but any other error fails its step, so the wizard
 *  never reports a teardown that didn't happen. */
export async function destroyInstance(ctx: DestroyCtx): Promise<DestroyResult> {
  const cf = makeApi(ctx);
  const N = instanceNames(ctx.instance);
  const gone = [10007, 10000, 7003, 1000, 11000, 100123];
  let retainedBucket: string | null = null;
  let retainedReason: string | null = null;

  await step(ctx, 'workers', 'Delete workers', async () => {
    for (const name of [N.apiWorker, N.sendWorker, N.inboundWorker]) {
      await cf(
        'DELETE',
        `/accounts/${ctx.accountId}/workers/scripts/${name}?force=true`,
        undefined,
        { tolerate: gone }
      );
    }
  });

  // Before the queue they deliver to: afterwards nothing says which
  // subscriptions were this instance's.
  await step(ctx, 'subscription-teardown', 'Delete delivery-event subscriptions', async () => {
    try {
      const queue = (await listQueues(ctx, cf)).find((q) => q.queue_name === N.eventsQueue);
      if (!queue) return;
      for (const s of feeding(await listSubscriptions(ctx, cf), queue.queue_id)) {
        await cf('DELETE', `${subscriptionsPath(ctx)}/${s.id}`, undefined, { tolerate: gone });
      }
    } catch (err) {
      // Tokens without event-subscription access can't do this; like the
      // deploy side, say how to finish by hand rather than block teardown.
      await ctx.emit({
        stepId: 'subscription-teardown',
        label: 'Delete delivery-event subscriptions',
        status: 'retry',
        detail:
          `Could not delete the delivery-event subscriptions (${err instanceof Error ? err.message.slice(0, 80) : 'error'}). Delete them in Cloudflare: Queues › ${N.eventsQueue} › Subscriptions.`.slice(
            0,
            MAX_DETAIL
          ),
      });
    }
  });

  await step(ctx, 'queue-teardown', 'Delete queues', async () => {
    const rows = await listQueues(ctx, cf);
    for (const name of [N.queue, N.eventsQueue, N.eventsDlq]) {
      const hit = rows.find((q) => q.queue_name === name);
      if (hit) {
        await cf('DELETE', `/accounts/${ctx.accountId}/queues/${hit.queue_id}`, undefined, {
          tolerate: gone,
        });
      }
    }
  });

  await step(ctx, 'bucket-teardown', 'Empty and delete bodies bucket', async () => {
    if (ctx.emptyBucket) {
      try {
        await ctx.emptyBucket(N.bucket);
      } catch (err) {
        retainedBucket = N.bucket;
        retainedReason = `The bucket could not be emptied: ${err instanceof Error ? err.message : String(err)}`;
        return;
      }
    }
    try {
      await cf('DELETE', `/accounts/${ctx.accountId}/r2/buckets/${N.bucket}`, undefined, {
        tolerate: gone,
      });
    } catch (err) {
      // Most often "bucket not empty". Report it instead of claiming success.
      retainedBucket = N.bucket;
      retainedReason = `The bucket could not be deleted: ${err instanceof Error ? err.message : String(err)}`;
    }
  });

  await step(ctx, 'storage-teardown', 'Delete database', async () => {
    const list = await cf(
      'GET',
      `/accounts/${ctx.accountId}/d1/database?name=${N.d1}&per_page=100`
    );
    const db = ((Array.isArray(list) ? list : []) as { uuid: string; name: string }[]).find(
      (d) => d.name === N.d1
    );
    if (db) {
      await cf('DELETE', `/accounts/${ctx.accountId}/d1/database/${db.uuid}`, undefined, {
        tolerate: gone,
      });
    }
  });

  return { retainedBucket, retainedReason };
}
