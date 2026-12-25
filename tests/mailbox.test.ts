import { beforeEach, describe, expect, test } from 'bun:test';
import { Hono } from '../apps/platform/api/node_modules/hono';
import { memoryContext, memoryInstance, migrate } from './support/instance';
import { mailRoute } from '../apps/platform/api/src/routes/mail';
import { mailSettingsRoute } from '../apps/platform/api/src/routes/mail-settings';
import { runDue, sweepMail } from '../apps/platform/api/src/lib/mail-jobs';
import { memberGate } from '../apps/platform/api/src/lib/access';
import inbound from '../apps/platform/inbound/src/index';

const ADMIN = { id: 'usr_admin', email: 'alex@bloom.com', role: 'admin' };
const KAI = { id: 'usr_kai', email: 'kai@bloom.com', role: 'member' };
type User = typeof ADMIN;

let I: ReturnType<typeof memoryInstance>;
let bg: ReturnType<typeof memoryContext>;

const app = new Hono<{ Variables: { user: User } }>();
app.use('*', async (c, next) => {
  c.set('user', JSON.parse(c.req.header('x-user')!) as User);
  await next();
});
app.use('/api/*', memberGate as never);
app.route('/api', mailRoute as never);
app.route('/api', mailSettingsRoute as never);

async function call(user: User, method: string, path: string, body?: unknown) {
  const res = await app.request(
    `/api/mail${path}`,
    {
      method,
      headers: { 'x-user': JSON.stringify(user), 'Content-Type': 'application/json' },
      ...(body === undefined
        ? {}
        : { body: body instanceof Uint8Array ? body : JSON.stringify(body) }),
    },
    I.env as never,
    bg.ctx as never
  );
  await bg.settle();
  const json = (await res.json().catch(() => null)) as {
    data: any;
    error?: any;
    next?: string | null;
  };
  return { status: res.status, ...json };
}

/** One received email, through the real inbound worker. */
async function receive(m: {
  from?: string;
  name?: string;
  to?: string;
  subject?: string;
  text?: string;
  html?: string;
  id?: string;
  refs?: string;
  cc?: string;
  headers?: Record<string, string>;
  file?: string;
}) {
  const from = m.from ?? 'nora@example.com';
  const to = m.to ?? 'alex@bloom.com';
  const headers: Record<string, string> = {
    From: `${m.name ?? 'Nora Lindqvist'} <${from}>`,
    To: to,
    ...(m.cc ? { Cc: m.cc } : {}),
    Subject: m.subject ?? 'Hello',
    'Message-ID': m.id ?? `<${Math.random()}@example.com>`,
    ...(m.refs ? { 'In-Reply-To': m.refs, References: m.refs } : {}),
    ...m.headers,
    'MIME-Version': '1.0',
    'Content-Type': m.file
      ? 'multipart/mixed; boundary=XX'
      : m.html
        ? 'text/html; charset=utf-8'
        : 'text/plain; charset=utf-8',
  };
  const text = m.html ?? m.text ?? 'Hi there';
  const body = m.file
    ? `--XX\r\nContent-Type: text/plain\r\n\r\n${text}\r\n--XX\r\nContent-Type: application/pdf; name="${m.file}"\r\nContent-Disposition: attachment; filename="${m.file}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${btoa('pdf bytes')}\r\n--XX--`
    : text;
  const raw = `${Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\r\n')}\r\n\r\n${body}`;
  let rejected: string | null = null;
  await inbound.email(
    {
      from,
      to,
      raw: new Response(raw).body,
      rawSize: raw.length,
      headers: new Headers(m.headers ?? {}),
      setReject: (r: string) => (rejected = r),
    } as never,
    I.env as never,
    bg.ctx as never
  );
  await bg.settle();
  return { rejected };
}

const list = async (user: User, query: string) =>
  (await call(user, 'GET', `/threads?${query}`)).data as any[];
const draftId = () =>
  `drf_${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
const compose = (over: Record<string, unknown> = {}) => ({
  draft_id: draftId(),
  address_id: 'adr_alex',
  to: ['nora@example.com'],
  subject: 'Plans',
  html: '<p>See you <b>Friday</b></p>',
  text: 'See you Friday',
  ...over,
});
/** Moves every waiting send's time into the past and runs the clock. */
async function clock() {
  I.DB.raw.exec("UPDATE messages SET scheduled_at = 1 WHERE status = 'scheduled'");
  return runDue(I.env as never);
}

beforeEach(() => {
  I = memoryInstance();
  bg = memoryContext();
  migrate(I.DB);
  I.DB.raw.exec(`
    INSERT INTO domains (id, name, status, created_at) VALUES ('dom_1', 'bloom.com', 'active', 1);
    INSERT INTO users (id, email, password_hash, role, status, created_at) VALUES
      ('usr_admin', 'alex@bloom.com', 'x', 'admin', 'active', 1), ('usr_kai', 'kai@bloom.com', 'x', 'member', 'active', 1);
    INSERT INTO inbox_addresses (id, domain_id, local_part, created_at) VALUES
      ('adr_alex', 'dom_1', 'alex', 1), ('adr_kai', 'dom_1', 'kai', 1), ('adr_support', 'dom_1', 'support', 1);
    INSERT INTO inbox_access (address_id, user_id, created_at) VALUES ('adr_kai', 'usr_kai', 1), ('adr_support', 'usr_kai', 1);`);
});

describe('receiving', () => {
  test('new mail is an unread conversation in the Inbox, and a reply joins it', async () => {
    await receive({ id: '<a@x>', subject: 'Order 12', cc: 'sam@example.com', file: 'order.pdf' });
    await receive({ id: '<b@x>', subject: 'Re: Order 12', refs: '<a@x>', text: 'One more thing' });
    const rows = await list(ADMIN, 'folder=inbox');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      subject: 'Order 12',
      snippet: 'One more thing',
      count: 2,
      unread: true,
      files: [['order.pdf', 9]],
    });
    const open = (await call(ADMIN, 'GET', `/threads/${rows[0].id}`)).data;
    expect(open.messages.map((m: any) => m.cc)).toEqual([['sam@example.com'], []]);
    expect(open.messages[0].body.attachments[0].filename).toBe('order.pdf');
    expect((await call(ADMIN, 'GET', '/counts')).data.adr_alex.inbox).toBe(1);
  });

  test('the same message delivered twice is kept once', async () => {
    await receive({ id: '<a@x>' });
    await receive({ id: '<a@x>' });
    expect((await list(ADMIN, 'folder=inbox'))[0].count).toBe(1);
  });

  test('filters, blocked senders and reported spam file mail as it arrives', async () => {
    await call(ADMIN, 'POST', '/filters', { subject_has: 'newsletter', action: 'archive' });
    await call(ADMIN, 'POST', '/filters', { from_has: 'boss', action: 'star' });
    await call(ADMIN, 'POST', '/blocks', { pattern: 'pest.com' });
    await receive({ subject: 'Weekly newsletter' });
    await receive({ from: 'boss@example.com', subject: 'Call me' });
    await receive({ from: 'a@pest.com', subject: 'Buy now' });
    expect((await list(ADMIN, 'folder=inbox')).map((r) => [r.subject, r.starred])).toEqual([
      ['Call me', true],
    ]);
    expect((await list(ADMIN, 'folder=archive')).map((r) => r.subject)).toEqual([
      'Weekly newsletter',
    ]);
    expect((await list(ADMIN, 'folder=trash')).map((r) => r.subject)).toEqual(['Buy now']);

    const [boss] = await list(ADMIN, 'folder=inbox');
    await call(ADMIN, 'POST', '/update', { ids: [boss.id], action: 'spam' });
    await receive({ from: 'boss@example.com', subject: 'Again' });
    expect((await list(ADMIN, 'folder=spam')).map((r) => r.subject).sort()).toEqual([
      'Again',
      'Call me',
    ]);
    await call(ADMIN, 'POST', '/update', { ids: [boss.id], action: 'inbox' });
    await receive({ from: 'boss@example.com', subject: 'Third' });
    expect((await list(ADMIN, 'folder=inbox')).map((r) => r.subject)).toContain('Third');
  });

  test("a blocked person can't bin a conversation other people are in", async () => {
    await receive({ id: '<a@x>', subject: 'Group' });
    await call(ADMIN, 'POST', '/blocks', { pattern: 'troll@example.com' });
    await receive({ from: 'troll@example.com', refs: '<a@x>', subject: 'Re: Group' });
    expect(await list(ADMIN, 'folder=inbox')).toHaveLength(1);
  });

  test('one person’s filters never touch a mailbox they can’t open', async () => {
    await call(ADMIN, 'POST', '/filters', { subject_has: 'hello', action: 'trash' });
    await receive({ to: 'kai@bloom.com' });
    expect(await list(KAI, 'folder=inbox')).toHaveLength(1);
  });

  test('a new reply brings an archived or snoozed conversation back', async () => {
    await receive({ id: '<a@x>' });
    const [t] = await list(ADMIN, 'folder=inbox');
    await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'archive' });
    expect(await list(ADMIN, 'folder=inbox')).toHaveLength(0);
    await receive({ refs: '<a@x>' });
    expect(await list(ADMIN, 'folder=inbox')).toHaveLength(1);
  });
});

describe('privacy', () => {
  test("an admin never sees a member's own mailbox, not even through plus addresses", async () => {
    I.DB.raw.exec(
      `INSERT INTO webhooks (id, url, secret, events_json, enabled, created_at) VALUES ('wh', 'https://x.test', 's', '["*"]', 1, 1)`
    );
    let posted = 0;
    (I.env as any).WEBHOOKS = { sendBatch: async (b: unknown[]) => void (posted += b.length) };
    await receive({ to: 'kai+shop@bloom.com', subject: 'Private' });
    expect(posted).toBe(0);
    const [t] = await list(KAI, 'folder=inbox');
    expect(t.subject).toBe('Private');
    for (const q of ['folder=inbox', 'folder=all', 'q=private', 'box=@bloom.com']) {
      expect(await list(ADMIN, q)).toHaveLength(0);
    }
    expect((await call(ADMIN, 'GET', '/threads?box=adr_kai')).status).toBe(404);
    expect((await call(ADMIN, 'GET', `/threads/${t.id}`)).status).toBe(404);
    const m = (await call(KAI, 'GET', `/threads/${t.id}`)).data.messages[0];
    expect((await call(ADMIN, 'GET', `/messages/${m.id}`)).status).toBe(404);
    expect((await call(ADMIN, 'GET', `/messages/${m.id}/original`)).status).toBe(404);
    await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'trash' });
    expect(await list(KAI, 'folder=inbox')).toHaveLength(1);
    expect((await call(ADMIN, 'GET', '/counts')).data.adr_kai).toBeUndefined();
    expect((await call(ADMIN, 'POST', '/send', compose({ address_id: 'adr_kai' }))).status).toBe(
      404
    );
  });

  test('a member sees shared mailboxes but not the admin’s', async () => {
    await receive({ to: 'support@bloom.com', subject: 'Help' });
    await receive({ to: 'alex@bloom.com', subject: 'Board' });
    expect((await list(KAI, 'folder=inbox')).map((r) => r.subject)).toEqual(['Help']);
  });

  test('the app email someone answered shows above the answer, to who may read it', async () => {
    const appMail = (id: string, from: string) =>
      I.DB.raw
        .exec(`INSERT INTO messages (id, thread_id, domain_id, api_key_id, from_email, to_json, subject, status, provider_message_id, attempts, created_at)
        VALUES ('${id}', '${id}', 'dom_1', 'key_1', '${from}', '["nora@example.com"]', 'Your receipt', 'sent', '<${id}@cf>', 1, 5);
        INSERT INTO message_recipients (message_id, address, kind, status, updated_at)
        VALUES ('${id}', 'nora@example.com', 'to', 'sent', 5)`);
    appMail('msg_a', 'support@bloom.com');
    appMail('msg_b', 'alex@bloom.com');
    const kinds = async (user: User, id: string) =>
      (await call(user, 'GET', `/threads/${id}`)).data?.messages.map((m: any) => [m.kind, m.app]);
    // Nobody answered yet: it belongs to the email log, not the mailbox.
    expect(await kinds(ADMIN, 'msg_a')).toBeUndefined();
    await receive({ to: 'support@bloom.com', subject: 'Re: Your receipt', refs: '<msg_a@cf>' });
    await receive({ to: 'support@bloom.com', subject: 'Re: Your receipt', refs: '<msg_b@cf>' });
    const both = [
      ['out', true],
      ['in', false],
    ];
    expect(await kinds(ADMIN, 'msg_a')).toEqual(both);
    expect(await kinds(KAI, 'msg_a')).toEqual(both);
    // Sent from the admin's address, which Kai can't open.
    expect(await kinds(KAI, 'msg_b')).toEqual([['in', false]]);
    expect((await call(KAI, 'GET', '/messages/msg_b')).status).toBe(404);
  });

  test("drafts, files and contacts are the writer's alone", async () => {
    const id = draftId();
    const { draft_id: _d, ...draft } = compose();
    await call(ADMIN, 'PUT', `/drafts/${id}`, draft);
    expect((await call(KAI, 'GET', `/drafts/${id}`)).status).toBe(404);
    expect((await call(KAI, 'PUT', `/drafts/${id}`, draft)).status).toBe(409);
    await call(KAI, 'DELETE', `/drafts/${id}`);
    expect(await list(ADMIN, 'folder=drafts')).toHaveLength(1);
    const up = (await call(ADMIN, 'POST', '/uploads?name=a.txt', new Uint8Array([1, 2]))).data;
    expect((await call(KAI, 'GET', `/uploads/${up.id}`)).status).toBe(404);
    const sent = await call(
      KAI,
      'POST',
      '/send',
      compose({ address_id: 'adr_kai', uploads: [up.id] })
    );
    expect(sent.status).toBe(409);
  });
});

describe('filing', () => {
  test('every action can be undone exactly', async () => {
    await receive({ id: '<a@x>' });
    const [t] = await list(ADMIN, 'folder=inbox');
    await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'star' });
    const until = Date.now() + 3_600_000;
    await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'snooze', until });
    expect(I.wakes).toContain(until);
    expect(await list(ADMIN, 'folder=inbox')).toHaveLength(0);
    const { before } = (await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'spam' })).data;
    expect((await call(ADMIN, 'GET', '/blocks')).data).toHaveLength(1);
    await call(ADMIN, 'POST', '/restore', { before, reported: true });
    const [back] = await list(ADMIN, 'folder=snoozed');
    expect(back).toMatchObject({ starred: true, snoozed_until: until });
    expect((await call(ADMIN, 'GET', '/blocks')).data).toHaveLength(0);
  });

  test('snoozed mail comes back on time, at the top', async () => {
    await receive({ subject: 'Old' });
    const [t] = await list(ADMIN, 'folder=inbox');
    await call(ADMIN, 'POST', '/update', {
      ids: [t.id],
      action: 'snooze',
      until: Date.now() + 60_000,
    });
    await receive({ subject: 'New' });
    await Bun.sleep(5);
    I.DB.raw.exec(`UPDATE mail_threads SET snoozed_until = ${Date.now()} WHERE id = '${t.id}'`);
    await Bun.sleep(2);
    const run = await runDue(I.env as never);
    expect(run.woke.map((w) => w.id)).toEqual([t.id]);
    expect((await list(ADMIN, 'folder=inbox')).map((r) => r.subject)).toEqual(['Old', 'New']);
  });

  test('read and unread keep the list and the messages in step', async () => {
    await receive({});
    const [t] = await list(ADMIN, 'folder=inbox');
    await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'read' });
    expect((await list(ADMIN, 'folder=inbox'))[0].unread).toBe(false);
    expect((await call(ADMIN, 'GET', `/threads/${t.id}`)).data.messages[0].unread).toBe(false);
    await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'unread' });
    expect((await call(ADMIN, 'GET', `/threads/${t.id}`)).data.messages[0].unread).toBe(true);
    expect(await list(ADMIN, 'folder=inbox&tab=unread')).toHaveLength(1);
  });

  test('deleting for good removes the mail, its files and its search entry', async () => {
    await receive({ subject: 'Secret plan', file: 'plan.pdf' });
    const [t] = await list(ADMIN, 'folder=inbox');
    // Not from the Inbox: only what is already in Trash or Spam.
    await call(ADMIN, 'POST', '/delete', { ids: [t.id] });
    expect(await list(ADMIN, 'folder=inbox')).toHaveLength(1);
    await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'trash' });
    await call(ADMIN, 'POST', '/delete', { empty: 'trash' });
    expect(await list(ADMIN, 'folder=trash')).toHaveLength(0);
    expect((await call(ADMIN, 'GET', `/threads/${t.id}`)).status).toBe(404);
    await runDue(I.env as never);
    expect(I.env.BODIES.files.size).toBe(0);
    for (const table of ['inbox_messages', 'mail_threads', 'mail_docs']) {
      expect(I.DB.raw.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  });

  test('Trash empties itself after 30 days', async () => {
    await receive({});
    const [t] = await list(ADMIN, 'folder=inbox');
    await call(ADMIN, 'POST', '/update', { ids: [t.id], action: 'trash' });
    await sweepMail(I.env as never);
    expect(await list(ADMIN, 'folder=trash')).toHaveLength(1);
    I.DB.raw.exec(`UPDATE mail_threads SET binned_at = ${Date.now() - 31 * 86_400_000}`);
    await sweepMail(I.env as never);
    expect(await list(ADMIN, 'folder=trash')).toHaveLength(0);
  });

  test('pages follow each other without gaps or repeats', async () => {
    for (let i = 0; i < 7; i++) await receive({ subject: `Mail ${i}` });
    I.DB.raw.exec('UPDATE mail_threads SET inbox_at = 1000'); // the hard case: all at once
    const got: string[] = [];
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const res = await call(ADMIN, 'GET', `/threads?folder=inbox&limit=3&cursor=${cursor}`);
      got.push(...res.data.map((r: any) => r.id));
      if (!res.next) break;
      cursor = res.next;
    }
    expect(got).toHaveLength(7);
    expect(new Set(got).size).toBe(7);
  });
});

describe('search', () => {
  test('finds words, people and operators in the whole text', async () => {
    await receive({ subject: 'Café invoice', text: 'please pay 1,284 by Friday' });
    await receive({ from: 'sam@studio.test', name: 'Sam', subject: 'Glaze', file: 'swatch.pdf' });
    const find = async (q: string) =>
      (await list(ADMIN, `q=${encodeURIComponent(q)}`)).map((r) => r.subject);
    expect(await find('cafe')).toEqual(['Café invoice']);
    expect(await find('frid')).toEqual(['Café invoice']);
    expect(await find('from:sam@studio')).toEqual(['Glaze']);
    expect(await find('from:nora invoice')).toEqual(['Café invoice']);
    expect(await find('has:attachment')).toEqual(['Glaze']);
    expect(await find('swatch')).toEqual(['Glaze']);
    expect(await find('subject:friday')).toEqual([]);
    expect(await find('to:alex -invoice')).toEqual(['Glaze']);
    expect(await find('is:unread')).toHaveLength(2);
    expect(await find('in:trash glaze')).toEqual([]);
    // Nothing people type may break the query.
    for (const odd of ['"', '***', 'a"b', 'NEAR(', 'from:', "it's", '-', 'x OR', '(', 'col:val']) {
      expect((await call(ADMIN, 'GET', `/threads?q=${encodeURIComponent(odd)}`)).status).toBe(200);
    }
  });
});

describe('sending', () => {
  test('goes out after the undo time, to everyone, with the right parts', async () => {
    const up = (await call(ADMIN, 'POST', '/uploads?name=menu.pdf', new Uint8Array([7, 7]))).data;
    await call(ADMIN, 'PUT', '/prefs', { name: 'Alex Rivera' });
    const res = await call(
      ADMIN,
      'POST',
      '/send',
      compose({ cc: ['sam@x.test'], bcc: ['hid@x.test', 'nora@example.com'], uploads: [up.id] })
    );
    expect(res.status).toBe(200);
    expect(res.data.undo_until).toBeGreaterThan(Date.now());
    expect(I.wakes).toContain(res.data.undo_until);
    expect(I.outbox).toHaveLength(0);
    expect((await list(ADMIN, 'folder=sent'))[0]).toMatchObject({ status: 'scheduled' });
    await clock();
    await clock(); // running twice must not send twice
    expect(I.outbox).toHaveLength(1);
    expect(I.outbox[0]).toMatchObject({
      to: ['nora@example.com'],
      cc: ['sam@x.test'],
      bcc: ['hid@x.test'],
      from: { email: 'alex@bloom.com', name: 'Alex Rivera' },
      subject: 'Plans',
    });
    expect(I.outbox[0].attachments![0].filename).toBe('menu.pdf');
    expect((await list(ADMIN, 'folder=sent'))[0]).toMatchObject({
      status: 'sent',
      files: [['menu.pdf', 2]],
    });
    expect(await list(ADMIN, 'folder=inbox')).toHaveLength(0);
    expect(await list(ADMIN, 'folder=drafts')).toHaveLength(0);
    expect((await call(ADMIN, 'GET', '/contacts')).data).toHaveLength(3);
  });

  test('undo brings back the draft and nothing is sent', async () => {
    const mail = compose();
    const { id } = (await call(ADMIN, 'POST', '/send', mail)).data;
    const undo = await call(ADMIN, 'POST', `/outbox/${id}/edit`);
    expect(undo.data.draft_id).toBe(mail.draft_id);
    await clock();
    expect(I.outbox).toHaveLength(0);
    expect(await list(ADMIN, 'folder=sent')).toHaveLength(0);
    expect((await call(ADMIN, 'GET', `/drafts/${mail.draft_id}`)).data.subject).toBe('Plans');
    // Sending it again works, and then it is too late.
    const again = (await call(ADMIN, 'POST', '/send', mail)).data;
    await clock();
    expect(I.outbox).toHaveLength(1);
    expect((await call(ADMIN, 'POST', `/outbox/${again.id}/edit`)).status).toBe(409);
  });

  test('a double click sends one email', async () => {
    const mail = compose();
    const [a, b] = await Promise.all([
      call(ADMIN, 'POST', '/send', mail),
      call(ADMIN, 'POST', '/send', mail),
    ]);
    expect(a.data.id).toBe(b.data.id);
    await clock();
    expect(I.outbox).toHaveLength(1);
  });

  test('scheduled mail waits in Scheduled and can be sent now', async () => {
    const at = Date.now() + 86_400_000;
    const { id } = (await call(ADMIN, 'POST', '/send', compose({ send_at: at }))).data;
    expect((await list(ADMIN, 'folder=scheduled'))[0]).toMatchObject({ id, at });
    expect(await list(ADMIN, 'folder=sent')).toHaveLength(0);
    expect((await runDue(I.env as never)).next).toBe(at);
    expect(I.outbox).toHaveLength(0);
    await call(ADMIN, 'POST', `/outbox/${id}/now`);
    expect(I.outbox).toHaveLength(1);
    expect(await list(ADMIN, 'folder=scheduled')).toHaveLength(0);
    expect(await list(ADMIN, 'folder=sent')).toHaveLength(1);
  });

  test('a refused send says why and can be edited and sent again', async () => {
    const { id } = (await call(ADMIN, 'POST', '/send', compose())).data;
    I.mail.refuse = 'E_DAILY_LIMIT_EXCEEDED';
    await clock();
    const [row] = await list(ADMIN, 'folder=sent');
    expect(row.status).toBe('failed');
    const m = (await call(ADMIN, 'GET', `/threads/${row.id}`)).data.messages[0];
    expect(m.error).toContain('daily sending limit');
    expect(I.events.some((e) => e.type === 'mail.failed')).toBe(true);
    expect((await call(ADMIN, 'POST', `/outbox/${id}/edit`)).status).toBe(200);
    expect(await list(ADMIN, 'folder=drafts')).toHaveLength(1);
  });

  test('a rate limit is retried, not failed', async () => {
    await call(ADMIN, 'POST', '/send', compose());
    I.mail.refuse = 'E_RATE_LIMIT_EXCEEDED';
    await clock();
    I.mail.refuse = null;
    await clock();
    expect(I.outbox).toHaveLength(1);
  });

  test('suppressed people are refused before anything is stored', async () => {
    I.DB.raw.exec(
      "INSERT INTO suppressions (id, address, reason, created_at) VALUES ('s', 'nora@example.com', 'manual', 1)"
    );
    const res = await call(ADMIN, 'POST', '/send', compose());
    expect(res.status).toBe(409);
    expect(res.error).toContain('nora@example.com');
    expect(I.env.BODIES.files.size).toBe(0);
  });

  test('replies join the conversation in every mail app', async () => {
    await receive({ id: '<a@x>', subject: 'Order 12', text: 'Where is it?' });
    const [t] = await list(ADMIN, 'folder=inbox');
    const source = (await call(ADMIN, 'GET', `/threads/${t.id}`)).data.messages[0].id;
    await call(
      ADMIN,
      'POST',
      '/send',
      compose({ mode: 'reply', source_id: source, subject: 'Re: Order 12' })
    );
    await clock();
    expect(I.outbox[0].headers).toEqual({ 'In-Reply-To': '<a@x>', References: '<a@x>' });
    expect(I.outbox[0].text).toContain('> Where is it?');
    // Someone answered becomes a contact under the name they write with.
    expect((await call(ADMIN, 'GET', '/contacts')).data[0].name).toBeTruthy();
    // Nora answers what Cloudflare sent; it lands in the same conversation.
    await receive({ refs: '<cf-1@cloudflare>', subject: 'Re: Order 12' });
    const [row] = await list(ADMIN, 'folder=inbox');
    expect(row).toMatchObject({ id: t.id, count: 3, unread: true });
  });

  test('forwarding starts a new conversation and carries the files', async () => {
    await receive({ subject: 'Contract', file: 'contract.pdf' });
    const [t] = await list(ADMIN, 'folder=inbox');
    const source = (await call(ADMIN, 'GET', `/threads/${t.id}`)).data.messages[0].id;
    const copy = (await call(ADMIN, 'POST', '/uploads/copy', { message_id: source })).data;
    await call(
      ADMIN,
      'POST',
      '/send',
      compose({
        mode: 'forward',
        source_id: source,
        to: ['lee@x.test'],
        uploads: copy.files.map((f: any) => f.id),
      })
    );
    await clock();
    expect(I.outbox[0].attachments![0].filename).toBe('contract.pdf');
    expect(I.outbox[0].text).toContain('Forwarded message');
    expect(I.outbox[0].headers).toBeUndefined();
    expect((await list(ADMIN, 'folder=sent'))[0].id).not.toBe(t.id);
  });
});

describe('auto-reply', () => {
  const on = (over = {}) =>
    call(ADMIN, 'PUT', '/autoreply/adr_alex', {
      enabled: true,
      starts_at: null,
      ends_at: null,
      message: 'Back on Monday.',
      ...over,
    });

  test('answers each person once, and never machines', async () => {
    await on();
    await receive({ id: '<a@x>' });
    await receive({ id: '<b@x>' });
    await receive({ from: 'bot@x.test', headers: { 'Auto-Submitted': 'auto-replied' } });
    await receive({ from: 'news@x.test', headers: { 'List-Id': 'x' } });
    await receive({ from: 'noreply@x.test' });
    await clock();
    expect(I.outbox).toHaveLength(1);
    expect(I.outbox[0]).toMatchObject({ to: ['nora@example.com'], text: 'Back on Monday.' });
    expect(I.outbox[0].headers).toMatchObject({
      'Auto-Submitted': 'auto-replied',
      'In-Reply-To': '<a@x>',
    });
    // Turned off and on again is a new absence.
    await on({ enabled: false });
    await on();
    await receive({ id: '<c@x>' });
    await clock();
    expect(I.outbox).toHaveLength(2);
  });

  test('keeps to its dates', async () => {
    await on({ ends_at: Date.now() - 1000 });
    await receive({});
    await clock();
    expect(I.outbox).toHaveLength(0);
  });
});

describe('updating an existing instance', () => {
  test('mail stored before this version is filed, listed and searchable', async () => {
    I = memoryInstance();
    migrate(I.DB, '0012');
    const at = Date.now() - 1000;
    await I.env.BODIES.put(
      'inbox/inb_1.json',
      JSON.stringify({
        html: null,
        text: 'the kiln quote',
        attachments: [
          {
            key: 'k',
            filename: 'quote.pdf',
            size: 5,
            type: 'application/pdf',
            disposition: 'attachment',
          },
        ],
      })
    );
    await I.env.BODIES.put(
      'bodies/msg_1.json',
      JSON.stringify({ html: null, text: 'Thanks a lot' })
    );
    I.DB.raw.exec(`
      INSERT INTO domains (id, name, status, created_at) VALUES ('dom_1', 'bloom.com', 'active', 1);
      INSERT INTO users (id, email, password_hash, role, status, created_at) VALUES ('usr_admin', 'alex@bloom.com', 'x', 'admin', 'active', 1);
      INSERT INTO inbox_addresses (id, domain_id, local_part, created_at) VALUES ('adr_alex', 'dom_1', 'alex', 1);
      INSERT INTO inbox_messages (id, thread_id, address_id, domain_id, from_email, from_name, to_email, subject, snippet, body_r2_key, created_at)
        VALUES ('inb_1', 'inb_1', 'adr_alex', 'dom_1', 'nora@example.com', 'Nora', 'alex@bloom.com', 'Kiln', 'the kiln', 'inbox/inb_1.json', ${at});
      INSERT INTO messages (id, thread_id, domain_id, from_email, to_json, subject, body_r2_key, status, in_reply_to_inbox_id, created_at)
        VALUES ('msg_1', 'inb_1', 'dom_1', 'alex@bloom.com', '["nora@example.com"]', 'Re: Kiln', 'bodies/msg_1.json', 'delivered', 'inb_1', ${at + 1}),
               ('msg_2', 'msg_2', 'dom_1', 'alex@bloom.com', '["sam@x.test"]', 'Hi Sam', NULL, 'sent', NULL, ${at + 2});
      INSERT INTO messages (id, thread_id, domain_id, api_key_id, from_email, to_json, subject, status, created_at)
        VALUES ('msg_3', 'msg_3', 'dom_1', 'key_1', 'alex@bloom.com', '["x@x.test"]', 'Receipt', 'sent', ${at + 3});
      INSERT INTO message_recipients (message_id, address, kind, status, updated_at) VALUES ('msg_1', 'nora@example.com', 'to', 'delivered', 1);`);
    migrate(I.DB);
    expect((await list(ADMIN, 'folder=inbox')).map((r) => [r.id, r.count])).toEqual([['inb_1', 2]]);
    // Sends made by an app stay in the email log, not in Sent.
    expect((await list(ADMIN, 'folder=sent')).map((r) => r.id)).toEqual(['msg_2', 'inb_1']);
    expect((await call(ADMIN, 'GET', '/contacts')).data).toMatchObject([
      { email: 'nora@example.com', name: 'Nora' },
    ]);
    await runDue(I.env as never);
    const [found] = await list(ADMIN, 'q=quote');
    expect(found).toMatchObject({ id: 'inb_1', files: [['quote.pdf', 5]] });
  });

  test('mail an older inbound worker stores during the update is not lost', async () => {
    I.DB.raw.exec(
      `INSERT INTO inbox_messages (id, thread_id, address_id, domain_id, from_email, to_email, subject, created_at)
       VALUES ('inb_9', 'inb_9', 'adr_alex', 'dom_1', 'n@x.test', 'alex@bloom.com', 'Late', ${Date.now()})`
    );
    const { catchUp } = await import('../apps/platform/api/src/lib/mail-jobs');
    expect(await catchUp(I.env as never)).toBe(1);
    expect((await list(ADMIN, 'folder=inbox')).map((r) => r.subject)).toEqual(['Late']);
    expect(await catchUp(I.env as never)).toBe(0);
  });
});
