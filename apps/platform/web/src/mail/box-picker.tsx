/** Choosing whose mail to look at: everything, one domain, or one mailbox. */
import type { ReactElement, RefObject } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AtSign, Globe, Inbox, Plus } from 'lucide-react';
import { useMe } from '@/lib/me';
import { MenuList, Popover } from '@/lib/ui';
import { addressOf, countOf, useCounts, useMyBoxes, type Mailbox } from './model';

export const boxName = (box: string, boxes: Mailbox[]): string => {
  if (!box) return 'All mailboxes';
  if (box.startsWith('@')) return box.slice(1);
  const b = boxes.find((x) => x.id === box);
  return b ? addressOf(b) : 'All mailboxes';
};

export function BoxPicker({
  anchor,
  box,
  onPick,
  onClose,
}: {
  anchor: RefObject<HTMLElement | null>;
  box: string;
  onPick: (box: string) => void;
  onClose: () => void;
}): ReactElement {
  const boxes = useMyBoxes();
  const counts = useCounts().data;
  const navigate = useNavigate();
  const me = useMe().data;
  const admin = me?.role === 'admin';
  const unread = (k: string): string | undefined =>
    String(countOf(counts, boxes, k, 'inbox') || '') || undefined;
  const domains = [...new Set(boxes.map((b) => b.domain_name))];
  const item = (b: Mailbox, label: string) => ({
    label,
    icon: <AtSign aria-hidden />,
    hint: unread(b.id),
    checked: box === b.id,
    onSelect: () => onPick(b.id),
  });
  const own = boxes.filter((b) => b.owner_email && b.owner_email === me?.email.toLowerCase());
  const shared = boxes.filter((b) => !own.includes(b));
  return (
    <Popover anchor={anchor} onClose={onClose} aria-label="Choose a domain or mailbox">
      <MenuList
        label="Choose a domain or mailbox"
        onDone={onClose}
        items={[
          {
            label: 'All mailboxes',
            icon: <Inbox aria-hidden />,
            hint: unread(''),
            checked: !box,
            onSelect: () => onPick(''),
          },
          ...(admin
            ? domains.flatMap((d) => [
                'line' as const,
                {
                  label: <b>{d}</b>,
                  icon: <Globe aria-hidden />,
                  hint: unread(`@${d}`),
                  checked: box === `@${d}`,
                  onSelect: () => onPick(`@${d}`),
                },
                ...boxes.filter((b) => b.domain_name === d).map((b) => item(b, `${b.local_part}@`)),
              ])
            : [
                own.length > 0 && { heading: 'Yours' },
                ...own.map((b) => item(b, addressOf(b))),
                shared.length > 0 && { heading: 'Shared with you' },
                ...shared.map((b) => item(b, addressOf(b))),
              ]),
          admin && 'line',
          admin && {
            label: 'New mailbox',
            icon: <Plus aria-hidden />,
            onSelect: () => void navigate({ to: '/mailboxes', search: { new: true } }),
          },
        ]}
      />
    </Popover>
  );
}
