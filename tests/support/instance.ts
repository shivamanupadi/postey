/**
 * A Postey instance in memory: the real migrations in SQLite behind D1's
 * API, a bucket, a mail service that records what it was given, and a hub
 * that remembers when it was asked to wake up. Route code runs unchanged.
 */
import { Database } from 'bun:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATIONS = path.join(import.meta.dir, '../../apps/platform/api/src/db/migrations');

class Statement {
  constructor(
    private db: Database,
    readonly sql: string,
    private args: unknown[] = []
  ) {}
  bind(...args: unknown[]): Statement {
    // D1 refuses undefined; so does this.
    if (args.some((a) => a === undefined)) throw new Error(`undefined bound in: ${this.sql}`);
    return new Statement(this.db, this.sql, args);
  }
  exec(): { results: unknown[]; success: true; meta: { changes: number } } {
    const stmt = this.db.query(this.sql);
    const reads = /^\s*(SELECT|WITH)\b/i.test(this.sql) || /\bRETURNING\b/i.test(this.sql);
    if (reads) {
      const results = stmt.all(...(this.args as never[]));
      return { results, success: true, meta: { changes: results.length } };
    }
    const res = stmt.run(...(this.args as never[]));
    return { results: [], success: true, meta: { changes: res.changes } };
  }
  async all() {
    return this.exec();
  }
  async run() {
    return this.exec();
  }
  async first() {
    return this.exec().results[0] ?? null;
  }
}

export function memoryD1() {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  return {
    raw: db,
    prepare: (sql: string) => new Statement(db, sql),
    batch: async (stmts: Statement[]) => db.transaction(() => stmts.map((s) => s.exec()))(),
  };
}

export function migrate(db: ReturnType<typeof memoryD1>, upTo = '9999'): void {
  for (const f of readdirSync(MIGRATIONS)
    .filter((n) => n.endsWith('.sql') && n.slice(0, 4) <= upTo)
    .sort()) {
    if (applied(db).has(f)) continue;
    for (const s of readFileSync(path.join(MIGRATIONS, f), 'utf8').split(
      '--> statement-breakpoint'
    )) {
      if (s.replace(/--.*$/gm, '').trim()) db.raw.exec(s);
    }
    applied(db).add(f);
  }
}
const seen = new WeakMap<object, Set<string>>();
const applied = (db: object): Set<string> => {
  if (!seen.has(db)) seen.set(db, new Set());
  return seen.get(db)!;
};

export function memoryBucket() {
  const files = new Map<string, Uint8Array>();
  const bytes = (v: string | ArrayBuffer | Uint8Array): Uint8Array =>
    typeof v === 'string'
      ? new TextEncoder().encode(v)
      : v instanceof Uint8Array
        ? v
        : new Uint8Array(v);
  return {
    files,
    put: async (key: string, value: string | ArrayBuffer | Uint8Array) => {
      files.set(key, bytes(value));
    },
    get: async (key: string) => {
      const f = files.get(key);
      if (!f) return null;
      return {
        body: f,
        json: async () => JSON.parse(new TextDecoder().decode(f)) as unknown,
        arrayBuffer: async () =>
          f.buffer.slice(f.byteOffset, f.byteOffset + f.byteLength) as ArrayBuffer,
      };
    },
    delete: async (keys: string | string[]) => {
      for (const k of [keys].flat()) files.delete(k);
    },
  };
}

export interface SentMail {
  to: string[];
  cc?: string[];
  bcc?: string[];
  from: string | { email: string; name?: string };
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: ArrayBuffer; disposition: string }[];
}

export function memoryInstance() {
  const DB = memoryD1();
  const outbox: SentMail[] = [];
  const wakes: number[] = [];
  const events: { type: string; thread_id: string; address_id: string }[] = [];
  const mail: { refuse: string | null; seq: number } = { refuse: null, seq: 0 };
  const env = {
    DB,
    BODIES: memoryBucket(),
    ENVIRONMENT: 'development',
    EMAIL: {
      send: async (m: SentMail) => {
        if (mail.refuse) throw Object.assign(new Error('refused'), { code: mail.refuse });
        outbox.push(m);
        return { messageId: `<cf-${++mail.seq}@cloudflare>` };
      },
    },
    INBOX_HUB: {
      idFromName: (n: string) => n,
      get: () => ({
        fetch: async (url: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? '{}'));
          if (url.endsWith('/wake')) wakes.push(body.at);
          else events.push(body);
          return new Response(null, { status: 204 });
        },
      }),
    },
  };
  return { env, DB, outbox, wakes, events, mail };
}

/** Background work the code hands to waitUntil, so a test can wait for it. */
export function memoryContext() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} },
    settle: async () => {
      while (pending.length) await pending.shift();
    },
  };
}
