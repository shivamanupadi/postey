/** Starting an email from anywhere, and the mailbox last looked at. */
import type { QueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/ui';
import { api } from '@/lib/api';
import type { Me } from '@/lib/me';
import { blank, canSend, openDraft, startBox, startHtml } from './compose-state';
import { prefsQuery, type Mailbox, type Prefs } from './model';

let lastBox = '';
export const setBox = (box: string): void => {
  lastBox = box;
};
/** Kept while the person visits other pages, so Inbox goes back to it. */
export const getBox = (): string => lastBox;

export async function newEmail(qc: QueryClient, to: string[] = []): Promise<void> {
  const boxes = (
    await qc.ensureQueryData({
      queryKey: ['inbox-addresses'],
      queryFn: () => api.get<Mailbox[]>('/api/inbox/addresses'),
    })
  ).filter((b) => !b.private);
  if (!boxes.some(canSend)) {
    toast(
      boxes.length
        ? 'Your domain can’t send yet. Finish its setup on the Domains page.'
        : 'Create a mailbox first. Emails are sent from one.'
    );
    return;
  }
  const prefs: Prefs | undefined = await qc.ensureQueryData(prefsQuery).catch(() => undefined);
  openDraft(
    blank(startBox(boxes, lastBox, prefs, qc.getQueryData<Me>(['me'])?.email), startHtml(prefs), {
      to,
    })
  );
}
