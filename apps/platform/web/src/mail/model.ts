/**
 * The mailbox's data: what the API returns, the cached lists, and filing.
 * An action changes every cached list at once and is sent behind it, so
 * nothing on screen waits for the server; if the server refuses, the lists
 * are loaded again and the reason is shown.
 */
import { useMemo } from 'react';
import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { toast } from '@/lib/ui';

export type FileRef = [name: string, size: number];

export interface ThreadItem {
  kind: 'thread';
  id: string;
  boxes: string[];
  folder: string;
  subject: string;
  snippet: string;
  from: { email: string; name: string | null } | null;
  to: string[];
  files: FileRef[];
  count: number;
  received: number;
  unread: boolean;
  starred: boolean;
  snoozed_until: number | null;
  at: number;
  last_kind: 'in' | 'out';
  status: string | null;
  sent_by: string | null;
}
export interface DraftItem {
  kind: 'draft';
  id: string;
  boxes: string[];
  thread_id: string | null;
  subject: string;
  snippet: string;
  to: string[];
  file_count: number;
  at: number;
}
export interface ScheduledItem {
  kind: 'scheduled';
  id: string;
  boxes: string[];
  thread_id: string;
  subject: string;
  snippet: string;
  to: string[];
  files: FileRef[];
  sent_by: string | null;
  at: number;
}
export type Item = ThreadItem | DraftItem | ScheduledItem;

export interface Attachment {
  index: number;
  filename: string;
  type: string;
  size: number;
  disposition: string;
  content_id: string | null;
}
export interface Body {
  html: string | null;
  text: string | null;
  attachments: Attachment[];
}
export interface Message {
  kind: 'in' | 'out';
  id: string;
  box: string;
  from: { email: string; name: string | null };
  reply_to: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  delivered_to: string | null;
  subject: string;
  snippet: string;
  unread: boolean;
  status: string | null;
  error: string | null;
  /** Sent by an app through the API, not from a mailbox. */
  app: boolean;
  waiting: 'undo' | 'later' | 'auto' | null;
  scheduled_at: number | null;
  sent_by: string | null;
  at: number;
  body: Body | null;
  recipients: { address: string; kind: string; status: string; error: string | null }[];
}
export interface Thread {
  id: string;
  subject: string;
  boxes: string[];
  folder: string;
  starred: boolean;
  snoozed_until: number | null;
  draft_id: string | null;
  messages: Message[];
}

export interface Mailbox {
  id: string;
  local_part: string;
  domain_id: string;
  domain_name: string;
  /** 'active' domains can send. */
  domain_status?: string;
  /** Set when it is a member's own mailbox. */
  owner_email?: string | null;
  shared_with?: string[];
  /** For admins: a member's own mailbox, whose mail they can't open. */
  private?: boolean;
}

export interface Prefs {
  name: string;
  signature: string;
  signature_on: boolean;
  undo_seconds: 0 | 5 | 10 | 20 | 30;
  layout: 'split' | 'list';
  default_from: string;
}

export interface Contact {
  email: string;
  name: string | null;
  notes: string | null;
  emails: number;
  last_at: number | null;
}

/* ── mailboxes, settings, people ─────────────────────────────────── */

export const addressOf = (b: Mailbox): string => `${b.local_part}@${b.domain_name}`;

export function useBoxes(enabled = true) {
  return useQuery({
    queryKey: ['inbox-addresses'],
    queryFn: () => api.get<Mailbox[]>('/api/inbox/addresses'),
    enabled,
    staleTime: 60_000,
  });
}

/** The mailboxes whose mail this person can open. */
export function useMyBoxes(): Mailbox[] {
  const { data } = useBoxes();
  return useMemo(() => (data ?? []).filter((b) => !b.private), [data]);
}

export const prefsQuery = {
  queryKey: ['mail-prefs'] as const,
  queryFn: () => api.get<Prefs>('/api/mail/prefs'),
  staleTime: 5 * 60_000,
};
export const usePrefs = () => useQuery(prefsQuery);

export async function savePrefs(qc: QueryClient, change: Partial<Prefs>): Promise<void> {
  const before = qc.getQueryData<Prefs>(prefsQuery.queryKey);
  if (before) qc.setQueryData(prefsQuery.queryKey, { ...before, ...change });
  try {
    qc.setQueryData(prefsQuery.queryKey, await api.put<Prefs>('/api/mail/prefs', change));
  } catch (err) {
    if (before) qc.setQueryData(prefsQuery.queryKey, before);
    throw err;
  }
}

export const contactsQuery = {
  queryKey: ['mail-contacts'] as const,
  queryFn: () => api.get<Contact[]>('/api/mail/contacts'),
  staleTime: 5 * 60_000,
};
export const useContacts = () => useQuery(contactsQuery);

/* ── folders and lists ───────────────────────────────────────────── */

export const FOLDER_NAMES: Record<string, string> = {
  inbox: 'Inbox',
  starred: 'Starred',
  snoozed: 'Snoozed',
  sent: 'Sent',
  drafts: 'Drafts',
  scheduled: 'Scheduled',
  all: 'All mail',
  archive: 'Archive',
  spam: 'Spam',
  trash: 'Trash',
};
export type Tab = 'all' | 'unread' | 'files';

export interface ListKey {
  folder: string;
  /** A mailbox id, "@domain", or '' for all of them. */
  box: string;
  q: string;
  tab: Tab;
}
interface ListPage {
  data: Item[];
  next: string | null;
}
type ListData = InfiniteData<ListPage>;

export const listQuery = (k: ListKey) => ({
  queryKey: ['mail-threads', k] as const,
  queryFn: ({ pageParam }: { pageParam: unknown }) => {
    const p = new URLSearchParams({ folder: k.folder });
    if (k.box) p.set('box', k.box);
    if (k.q) p.set('q', k.q);
    if (k.tab !== 'all') p.set('tab', k.tab);
    if (pageParam) p.set('cursor', String(pageParam));
    return api.page<ListPage>(`/api/mail/threads?${p.toString()}`);
  },
  initialPageParam: '',
  getNextPageParam: (last: ListPage) => last.next,
  staleTime: 30_000,
});
export const useList = (k: ListKey) => useInfiniteQuery(listQuery(k));

/** All loaded rows, once each: a page boundary can move while new mail
 *  comes in, and then two pages carry the same conversation. */
export function useItems(data: ListData | undefined): Item[] {
  return useMemo(() => {
    const seen = new Set<string>();
    return (data?.pages ?? []).flatMap((p) =>
      p.data.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
    );
  }, [data]);
}

export type Counts = Record<string, Record<string, number>>;
export const useCounts = (enabled = true) =>
  useQuery({
    queryKey: ['mail-counts'],
    queryFn: () => api.get<Counts>('/api/mail/counts'),
    enabled,
    staleTime: 30_000,
  });

/** One folder's number for the chosen mailbox, domain or everything. */
export function countOf(
  counts: Counts | undefined,
  boxes: Mailbox[],
  box: string,
  folder: string
): number {
  let n = 0;
  for (const b of boxes) {
    if (!box || box === b.id || box === `@${b.domain_name}`) n += counts?.[b.id]?.[folder] ?? 0;
  }
  return n;
}

export const threadQuery = (id: string) => ({
  queryKey: ['mail-thread', id] as const,
  queryFn: () => api.get<Thread>(`/api/mail/threads/${encodeURIComponent(id)}`),
  staleTime: 60_000,
  retry: (n: number, err: Error) => n < 1 && !(err instanceof ApiError && err.status === 404),
});

/** Loads everything again: after undo, sending, or a lost connection. */
export function refreshMail(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ['mail-threads'] });
  void qc.invalidateQueries({ queryKey: ['mail-thread'] });
  void qc.invalidateQueries({ queryKey: ['mail-counts'] });
}

/* ── filing ──────────────────────────────────────────────────────── */

export type Action =
  'archive' | 'inbox' | 'trash' | 'spam' | 'star' | 'unstar' | 'snooze' | 'read' | 'unread';

/** Changes made here come back over the live connection; these are ours, so
 *  the lists already show them. */
const ours = new Map<string, number>();
export const isOurs = (id: string): boolean => (ours.get(id) ?? 0) > Date.now();

const change: Record<Action, (until: number) => Partial<ThreadItem>> = {
  archive: () => ({ folder: 'archive', snoozed_until: null }),
  inbox: () => ({ folder: 'inbox', snoozed_until: null }),
  trash: () => ({ folder: 'trash', snoozed_until: null }),
  spam: () => ({ folder: 'spam', snoozed_until: null }),
  star: () => ({ starred: true }),
  unstar: () => ({ starred: false }),
  snooze: (until) => ({ folder: 'inbox', snoozed_until: until }),
  read: () => ({ unread: false }),
  unread: () => ({ unread: true }),
};

/** Does a conversation still belong in the list it is shown in? */
function belongs(t: ThreadItem, k: ListKey): boolean {
  const kept = t.folder === 'inbox' || t.folder === 'archive';
  if (k.q) return kept || k.q.includes(`in:${t.folder}`);
  switch (k.folder) {
    case 'inbox':
      return t.folder === 'inbox' && t.snoozed_until === null;
    case 'starred':
      return t.starred && kept;
    case 'snoozed':
      return t.snoozed_until !== null;
    case 'sent':
    case 'all':
      return kept;
    default:
      return t.folder === k.folder;
  }
}

const DONE: Partial<Record<Action, string>> = {
  archive: 'archived',
  inbox: 'moved to Inbox',
  trash: 'moved to Trash',
  spam: 'reported as spam',
};
const many = (n: number): string => (n === 1 ? 'Email' : `${n} emails`);

export const fmtMoment = (ms: number): string => {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = Math.round(
    (new Date(ms).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5
  );
  if (days === 0) return `today, ${time}`;
  if (days === 1) return `tomorrow, ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString([], { weekday: 'long' })}, ${time}`;
  return `${d.toLocaleDateString([], {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  })}, ${time}`;
};

const problem = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Files conversations. `quiet` leaves out the message and Undo. */
export async function file(
  qc: QueryClient,
  ids: string[],
  action: Action,
  opts: { until?: number; quiet?: boolean } = {}
): Promise<void> {
  if (ids.length === 0) return;
  const set = new Set(ids);
  const patch = change[action](opts.until ?? 0);
  for (const id of ids) ours.set(id, Date.now() + 8000);
  // A list that is loading right now would bring the old state back.
  /* A reload in flight would undo the change below. A first load is left to
   * finish, as cancelling it leaves the list empty; it loads again after. */
  const first = new Set(
    qc
      .getQueryCache()
      .findAll({ queryKey: ['mail-threads'], predicate: (l) => l.state.data === undefined })
      .map((l) => l.queryHash)
  );
  await qc.cancelQueries({
    queryKey: ['mail-threads'],
    predicate: (l) => !first.has(l.queryHash),
  });

  const counted = new Set<string>();
  const counts = structuredClone(qc.getQueryData<Counts>(['mail-counts']) ?? {});
  for (const [key, data] of qc.getQueriesData<ListData>({ queryKey: ['mail-threads'] })) {
    if (!data) continue;
    const k = key[1] as ListKey;
    qc.setQueryData<ListData>(key, {
      ...data,
      pages: data.pages.map((p) => ({
        ...p,
        data: p.data.flatMap((r) => {
          if (r.kind !== 'thread' || !set.has(r.id)) return [r];
          const next = { ...r, ...patch };
          if (action === 'unread' && r.received === 0) next.unread = false;
          if (!counted.has(r.id)) {
            counted.add(r.id);
            const inInbox = (t: ThreadItem): number =>
              t.unread && t.folder === 'inbox' && t.snoozed_until === null ? 1 : 0;
            for (const b of r.boxes) {
              const box = (counts[b] ??= {});
              box.inbox = Math.max(0, (box.inbox ?? 0) + inInbox(next) - inInbox(r));
            }
          }
          return belongs(next, k) ? [next] : [];
        }),
      })),
    });
  }
  if (counted.size) qc.setQueryData(['mail-counts'], counts);
  for (const id of ids) {
    qc.setQueryData<Thread>(['mail-thread', id], (t) =>
      t
        ? {
            ...t,
            ...(patch.folder ? { folder: patch.folder } : {}),
            ...(patch.starred === undefined ? {} : { starred: patch.starred }),
            ...(patch.snoozed_until === undefined ? {} : { snoozed_until: patch.snoozed_until }),
            ...(action === 'read'
              ? { messages: t.messages.map((m) => ({ ...m, unread: false })) }
              : {}),
          }
        : t
    );
  }

  try {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
    const before = (
      await Promise.all(
        chunks.map((c) =>
          api.post<{ before: unknown[] }>('/api/mail/update', { ids: c, action, until: opts.until })
        )
      )
    ).map((r) => r.before);
    void qc.invalidateQueries({ queryKey: ['mail-counts'] });
    // Other folders load again when they are opened; the one on screen is right.
    void qc.invalidateQueries({ queryKey: ['mail-threads'], refetchType: 'none' });
    if (first.size) {
      void qc.refetchQueries({ type: 'active', predicate: (l) => first.has(l.queryHash) });
    }
    const said =
      action === 'snooze' ? `snoozed until ${fmtMoment(opts.until!)}` : (DONE[action] ?? null);
    if (!said || opts.quiet) return;
    toast({
      text: `${many(ids.length)} ${said}`,
      undo: () => {
        void Promise.all(
          before
            .filter((b) => b.length)
            .map((b) => api.post('/api/mail/restore', { before: b, reported: action === 'spam' }))
        )
          .catch((err) => toast({ text: `Couldn’t undo: ${problem(err)}`, tone: 'bad' }))
          .finally(() => refreshMail(qc));
      },
    });
  } catch (err) {
    refreshMail(qc);
    toast({ text: `That didn’t work: ${problem(err)}`, tone: 'bad' });
  }
}

/** Deletes for good: some conversations, or a whole Trash or Spam. */
export async function deleteForGood(
  qc: QueryClient,
  what: { ids: string[] } | { empty: 'trash' | 'spam'; box?: string }
): Promise<void> {
  const { deleted } = await api.post<{ deleted: number }>('/api/mail/delete', what);
  if ('ids' in what) for (const id of what.ids) qc.removeQueries({ queryKey: ['mail-thread', id] });
  refreshMail(qc);
  toast(deleted === 1 ? 'Deleted for good' : `${deleted} emails deleted for good`);
}

/* ── small helpers ───────────────────────────────────────────────── */

export const nameOf = (p: { email: string; name: string | null } | null): string =>
  p?.name?.trim() || p?.email || 'Unknown sender';

export const attachmentUrl = (m: { kind: 'in' | 'out'; id: string }, index: number): string =>
  m.kind === 'in'
    ? `/api/inbox/messages/${m.id}/attachments/${index}`
    : `/api/messages/${m.id}/attachments/${index}`;

/** "Today", "Yesterday", "Monday", "This month", "October". */
export function dayGroup(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const days = Math.round((now.setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'Earlier this week';
  if (d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear())
    return 'Earlier this month';
  return d.toLocaleDateString([], {
    month: 'long',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

const EMAIL = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\]+\.[^\s@<>(),;:"[\]\\.]{2,}$/;
export const isEmail = (s: string): boolean => EMAIL.test(s);

/** Addresses out of typed or pasted text: `Kai <kai@x.com>, sam@y.com`. */
export function readAddresses(text: string): string[] {
  return text
    .split(/[,;\n\t]+/)
    .map((p) => (/<([^<>]+)>/.exec(p)?.[1] ?? p).trim().toLowerCase())
    .filter(Boolean)
    .flatMap((p) => (p.includes(' ') && p.split(/\s+/).every(isEmail) ? p.split(/\s+/) : [p]));
}
