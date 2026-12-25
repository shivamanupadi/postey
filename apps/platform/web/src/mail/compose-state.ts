/**
 * What is being written, outside React so any page can start an email and it
 * stays open while the person looks something up.
 */
import { useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { toast } from '@/lib/ui';
import { refreshMail, type Mailbox, type Message, type Prefs } from './model';

export interface Upload {
  id: string;
  filename: string;
  type: string;
  size: number;
}
export type Mode = 'new' | 'reply' | 'reply_all' | 'forward';
export interface Draft {
  id: string;
  address_id: string;
  mode: Mode;
  source_id: string | null;
  thread_id: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  /** Include the email it answers underneath. */
  quote: boolean;
  files: Upload[];
}

let open: { draft: Draft; key: number } | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const set = (next: typeof open): void => {
  open = next;
  listeners.forEach((l) => l());
};

/** The email open in the panel, if any. */
export const useDock = (): { draft: Draft; key: number } | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open
  );
export const openDraft = (draft: Draft): void => set({ draft, key: ++seq });
export const closeDock = (): void => set(null);

export const newDraftId = (): string =>
  `drf_${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')}`;

export const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const signatureHtml = (text: string): string =>
  `<div data-signature="">--<br>${escapeHtml(text.trim()).replace(/\r?\n/g, '<br>')}</div>`;

/** An empty body with the signature under it. */
export const startHtml = (prefs: Prefs | undefined): string =>
  `<div><br></div>${
    prefs?.signature_on && prefs.signature.trim()
      ? `<div><br></div>${signatureHtml(prefs.signature)}`
      : ''
  }`;

export const canSend = (b: Mailbox): boolean => !b.private && b.domain_status === 'active';

/** Which mailbox a new email starts from: the one being looked at, else the
 *  person's default, else the first that can send. */
/** The mailbox a new email starts from: the one being looked at, the one
 *  chosen in settings, the one this person signs in with, or any. */
export function startBox(
  boxes: Mailbox[],
  box: string,
  prefs: Prefs | undefined,
  me?: string
): string {
  const ok = boxes.filter(canSend);
  return (
    (
      ok.find((b) => b.id === box) ??
      ok.find((b) => `@${b.domain_name}` === box) ??
      ok.find((b) => b.id === prefs?.default_from) ??
      ok.find((b) => `${b.local_part}@${b.domain_name}` === me?.toLowerCase()) ??
      ok[0] ??
      boxes[0]
    )?.id ?? ''
  );
}

export const blank = (address_id: string, html: string, over: Partial<Draft> = {}): Draft => ({
  id: newDraftId(),
  address_id,
  mode: 'new',
  source_id: null,
  thread_id: null,
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  html,
  quote: true,
  files: [],
  ...over,
});

const prefixed = (prefix: 'Re' | 'Fwd', subject: string): string =>
  new RegExp(prefix === 'Re' ? '^re:' : '^fwd?:', 'i').test(subject.trim())
    ? subject
    : `${prefix}: ${subject}`;

/** The draft for answering or forwarding a message. */
export function answer(
  mode: Exclude<Mode, 'new'>,
  m: Message,
  thread: { id: string; subject: string },
  boxes: Mailbox[],
  prefs: Prefs | undefined
): Draft {
  const mine = new Set(boxes.map((b) => `${b.local_part}@${b.domain_name}`.toLowerCase()));
  const lower = (l: string[]): string[] => [...new Set(l.map((a) => a.toLowerCase()))];
  const primary = lower(m.kind === 'in' ? [m.reply_to ?? m.from.email] : m.to);
  const everyone = lower([...(m.kind === 'in' ? m.to : []), ...m.cc]).filter(
    (a) => !primary.includes(a) && !mine.has(a)
  );
  const box = boxes.find((b) => b.id === m.box);
  return blank(box && canSend(box) ? box.id : startBox(boxes, m.box, prefs), startHtml(prefs), {
    mode,
    source_id: m.id,
    thread_id: mode === 'forward' ? null : thread.id,
    to: mode === 'forward' ? [] : primary,
    cc: mode === 'reply_all' ? everyone : [],
    subject: prefixed(mode === 'forward' ? 'Fwd' : 'Re', m.subject || thread.subject),
  });
}

/** Is there anyone for Reply all to add? */
export const hasOthers = (m: Message, boxes: Mailbox[]): boolean => {
  const mine = new Set(boxes.map((b) => `${b.local_part}@${b.domain_name}`.toLowerCase()));
  const all = new Set(
    [...(m.kind === 'in' ? [m.reply_to ?? m.from.email] : []), ...m.to, ...m.cc]
      .map((a) => a.toLowerCase())
      .filter((a) => !mine.has(a))
  );
  return all.size > 1;
};

export async function openDraftById(id: string): Promise<void> {
  try {
    openDraft(await api.get<Draft>(`/api/mail/drafts/${id}`));
  } catch (err) {
    toast({ text: err instanceof Error ? err.message : String(err), tone: 'bad' });
  }
}

/** Takes an email back before it goes out and opens it again. */
/** Messages still offering Undo, by email: gone once it's used elsewhere. */
export const undoOffers = new Map<string, () => void>();

export async function takeBack(qc: QueryClient, messageId: string): Promise<void> {
  undoOffers.get(messageId)?.();
  undoOffers.delete(messageId);
  try {
    const { draft_id } = await api.post<{ draft_id: string }>(`/api/mail/outbox/${messageId}/edit`);
    await openDraftById(draft_id);
  } catch (err) {
    toast({ text: err instanceof Error ? err.message : String(err), tone: 'bad' });
  } finally {
    refreshMail(qc);
  }
}
