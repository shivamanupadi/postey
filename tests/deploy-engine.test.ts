import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  destroyInstance,
  provisionInstance,
  type StepEvent,
} from '../apps/home/api/src/deploy/engine';

/** A stand-in Cloudflare: just enough of its API to install, update and
 *  remove an instance, with the instance's domains in a real SQLite. */
const ACCOUNT = 'a'.repeat(32);
const ZONES = ['bloom.com', 'shop.dev', 'gone.dev'].map((name) => ({ id: `zone-${name}`, name }));
interface Sub {
  id: string;
  name: string;
  source: { type: string; domain?: string; zone_id?: string };
  destination: { queue_id: string };
}

let db: Database;
let subs: Sub[];
let queues: { queue_id: string; queue_name: string }[];
let vars: Record<string, string>;
let refuse: string[];
let subsDown: boolean;
let events: StepEvent[];
const realFetch = globalThis.fetch;

const ok = (result: unknown): Response => Response.json({ success: true, result });
const no = (message: string): Response =>
  Response.json({ success: false, errors: [{ code: 1, message }] }, { status: 400 });

async function cloudflare(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const method = init?.method ?? 'GET';
  if (url.hostname.endsWith('.workers.dev')) return Response.json({ status: 'ok', claimed: true });
  const path = url.pathname.replace('/client/v4', '').replace(`/accounts/${ACCOUNT}`, '');
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};

  if (path === '/workers/subdomain') return ok({ subdomain: 'acct' });
  if (path === '/zones') return ok(ZONES.filter((z) => z.name === url.searchParams.get('name')));
  if (path === '/d1/database') return ok([{ name: 'postey-db', uuid: 'db1' }]);
  if (path === '/d1/database/db1/query') {
    if (/^\s*SELECT/i.test(body.sql)) return ok([{ results: db.query(body.sql).all() }]);
    db.exec(body.sql);
    return ok([{ results: [] }]);
  }
  if (path === '/queues' && method === 'GET') return ok(queues);
  if (path === '/queues') {
    const q = { queue_id: `q-${body.queue_name}`, queue_name: body.queue_name };
    queues.push(q);
    return ok(q);
  }
  if (path === '/event_subscriptions/subscriptions') {
    if (subsDown) return no('no access');
    if (method === 'GET') {
      // Two a page, whatever was asked for.
      const at = (Number(url.searchParams.get('page') ?? 1) - 1) * 2;
      return ok(subs.slice(at, at + 2));
    }
    if (refuse.includes(body.source.domain)) return no('sending domain not found');
    if (subs.some((s) => s.name === body.name)) return no('name taken');
    subs.push({ ...body, id: `sub-${body.name}` });
    return ok({});
  }
  if (path.startsWith('/event_subscriptions/subscriptions/')) {
    subs = subs.filter((s) => s.id !== path.split('/').pop());
    return ok({});
  }
  if (init?.body instanceof FormData && path.includes('postey-api')) {
    const meta = init.body.get('metadata')!;
    const parsed = JSON.parse(typeof meta === 'string' ? meta : await (meta as Blob).text());
    for (const b of parsed.bindings) if (b.text) vars[b.name] = b.text;
  }
  return ok(path.includes('assets-upload-session') ? { jwt: 'done', buckets: [] } : {});
}

const base = { apiToken: 't', accountId: ACCOUNT, instance: 'postey' };
const emit = (e: StepEvent): void => void events.push(e);
let hex = 0;
const update = (hostname = 'mail.gone.dev') =>
  provisionInstance({
    ...base,
    emit,
    randomHex: (n) => (++hex).toString(16).padStart(n * 2, '0'),
    sendingDomain: { zoneId: 'zone-gone.dev', hostname },
    artifacts: {
      apiWorker: async () => new Uint8Array(),
      sendWorker: async () => new Uint8Array(),
      inboundWorker: async () => new Uint8Array(),
      webAssets: [],
      migrations: [],
    },
  });

const domain = (name: string, status: string, zone: string | null = null): void =>
  void db.run('INSERT INTO domains VALUES (?, ?, ?, ?, ?)', [name, name, zone, status, ++hex]);
const sub = (name: string, on: string, queue = 'q-postey-events-queue'): Sub => ({
  id: name,
  name,
  source: { type: 'email.sending', domain: on },
  destination: { queue_id: queue },
});
const covered = (): string[] =>
  subs
    .filter((s) => s.destination.queue_id === 'q-postey-events-queue')
    .map((s) => s.source.domain ?? '')
    .sort();
const warnings = (): string[] =>
  events
    .filter((e) => e.stepId === 'event-subscription' && e.status === 'retry')
    .map((e) => e.detail ?? '');

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(
    'CREATE TABLE domains (id TEXT, name TEXT UNIQUE, zone_id TEXT, status TEXT, created_at INT)'
  );
  db.exec('CREATE TABLE d1_migrations (name TEXT)');
  subs = [];
  queues = [{ queue_id: 'q-postey-events-queue', queue_name: 'postey-events-queue' }];
  vars = {};
  refuse = [];
  subsDown = false;
  events = [];
  globalThis.fetch = cloudflare as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('a new install subscribes the domain picked in the wizard', async () => {
  const result = await update();
  expect(covered()).toEqual(['mail.gone.dev']);
  expect(vars.SENDING_DOMAIN).toBe('mail.gone.dev');
  expect(result.sendingDomain).toBeUndefined();
});

test('an update subscribes every active domain and drops the archived one', async () => {
  domain('mail.gone.dev', 'archived', 'zone-gone.dev');
  domain('bloom.com', 'active');
  domain('news.shop.dev', 'active');
  domain('hand.bloom.com', 'active');
  subs = [
    sub('postey-email-events', 'mail.gone.dev'),
    sub('made-by-hand', 'hand.bloom.com'),
    // Someone else's: another queue, even for a domain of ours.
    sub('other-app', 'bloom.com', 'q-other'),
    sub('postey-events-bloom-com', 'old.dev', 'q-deleted'),
  ];
  const result = await update();
  expect(covered()).toEqual(['bloom.com', 'hand.bloom.com', 'news.shop.dev']);
  expect(subs.filter((s) => s.destination.queue_id !== 'q-postey-events-queue').length).toBe(2);
  expect(subs.find((s) => s.source.domain === 'news.shop.dev')?.source.zone_id).toBe(
    'zone-shop.dev'
  );
  expect(warnings()).toEqual([]);
  // The archived install domain no longer stands for the instance.
  expect(vars.SENDING_DOMAIN).toBe('bloom.com');
  expect(result.sendingDomain).toEqual({
    zoneId: 'zone-bloom.com',
    zoneName: 'bloom.com',
    subdomain: '',
  });

  const after = subs.map((s) => s.id);
  await update('bloom.com');
  expect(subs.map((s) => s.id)).toEqual(after);
});

test('a domain Cloudflare refuses is named, and the rest still work', async () => {
  domain('bloom.com', 'active');
  domain('shop.dev', 'active');
  domain('elsewhere.org', 'active');
  domain('new.bloom.com', 'pending');
  refuse = ['bloom.com', 'new.bloom.com'];
  await update('bloom.com');
  expect(covered()).toEqual(['shop.dev']);
  expect(warnings().length).toBe(1);
  expect(warnings()[0]).toContain('bloom.com, elsewhere.org');
  expect(warnings()[0]).not.toContain('new.bloom.com');
});

test('no access to subscriptions never fails the update', async () => {
  domain('bloom.com', 'active');
  subsDown = true;
  await update('bloom.com');
  expect(warnings()[0]).toContain('could not be checked');
});

test('an update does not bring back a deleted install domain', async () => {
  domain('shop.dev', 'active');
  await update();
  expect(db.query('SELECT name FROM domains').all()).toEqual([{ name: 'shop.dev' }]);
  expect(vars.SENDING_DOMAIN).toBe('shop.dev');
});

test('removing Postey removes its subscriptions and no others', async () => {
  subs = [
    sub('postey-email-events', 'mail.gone.dev'),
    sub('postey-events-shop-dev', 'shop.dev'),
    sub('made-by-hand', 'bloom.com'),
    sub('other-app', 'bloom.com', 'q-other'),
  ];
  await destroyInstance({ ...base, emit });
  expect(subs.map((s) => s.name)).toEqual(['other-app']);
});
