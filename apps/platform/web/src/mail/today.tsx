/** What the reading side shows when no email is open: today at a glance, or
 *  what is left to set up on a new instance. */
import type { ReactElement } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Check, CircleAlert, Clock, Pencil } from 'lucide-react';
import { api, fmtWhen } from '@/lib/api';
import { EnvelopeArt } from '@/lib/art';
import { useMe } from '@/lib/me';
import { Avatar, Button, buttonLook, Tile } from '@/lib/ui';
import {
  countOf,
  fmtMoment,
  nameOf,
  useCounts,
  useItems,
  useList,
  useMyBoxes,
  usePrefs,
  type Item,
} from './model';

const greeting = (): string => {
  const h = new Date().getHours();
  return h < 5
    ? 'Good night'
    : h < 12
      ? 'Good morning'
      : h < 18
        ? 'Good afternoon'
        : 'Good evening';
};

export function Today({
  box,
  onOpen,
  onNew,
}: {
  box: string;
  onOpen: (r: Item, folder?: string) => void;
  onNew: () => void;
}): ReactElement {
  const me = useMe().data;
  const prefs = usePrefs().data;
  const boxes = useMyBoxes();
  const unread = useItems(useList({ folder: 'inbox', box, q: '', tab: 'unread' }).data);
  const scheduled = useItems(useList({ folder: 'scheduled', box, q: '', tab: 'all' }).data);
  const sent = useItems(useList({ folder: 'sent', box, q: '', tab: 'all' }).data);
  const n = countOf(useCounts().data, boxes, box, 'inbox');
  const first = (prefs?.name || me?.email.split('@')[0] || '').split(/[\s._-]/)[0] ?? '';
  const name = first.charAt(0).toUpperCase() + first.slice(1);
  const next = scheduled[0];
  const weekAgo = Date.now() - 7 * 864e5;
  const failed = sent.find(
    (r) =>
      r.kind === 'thread' && r.at > weekAgo && /^(bounced|failed|rejected)$/.test(r.status ?? '')
  );
  return (
    <section className="today">
      <div className="k-panel k-melon today-hero">
        <EnvelopeArt className="today-art" />
        <p className="font-[550]">
          {new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}
        </p>
        <h1>
          {greeting()}
          {name && (
            <>
              ,<br />
              {name}
            </>
          )}
        </h1>
        <p className="mb-7 text-lg">
          {n === 0
            ? 'You’ve read everything.'
            : n === 1
              ? 'You have 1 new email.'
              : `You have ${n} new emails.`}
        </p>
        {unread.length > 0 ? (
          <div className="k-sheet today-mail">
            {unread.slice(0, 3).map((r) =>
              r.kind === 'thread' ? (
                <button key={r.id} type="button" onClick={() => onOpen(r)}>
                  <Avatar name={nameOf(r.from)} seed={r.from?.email} size={38} />
                  <span className="min-w-0 flex-1">
                    <b className="block truncate">{nameOf(r.from)}</b>
                    <span className="block truncate">{r.subject || '(no subject)'}</span>
                  </span>
                  <span className="text-sm text-mute max-sm:hidden">{fmtWhen(r.at)}</span>
                </button>
              ) : null
            )}
          </div>
        ) : (
          <Button variant="dark" onClick={onNew}>
            <Pencil aria-hidden /> New email
          </Button>
        )}
      </div>
      {(next ?? failed) && (
        <div className="today-cards">
          {next && (
            <div>
              <Tile size={40}>
                <Clock />
              </Tile>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] text-mute">Sends {fmtMoment(next.at)}</span>
                <b className="block truncate">{next.subject}</b>
              </span>
              <Button variant="plain" size="sm" onClick={() => onOpen(next, 'scheduled')}>
                Open
              </Button>
            </div>
          )}
          {failed && (
            <div>
              <Tile size={40}>
                <CircleAlert />
              </Tile>
              <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] text-mute">Didn’t arrive</span>
                <b className="block truncate">{failed.subject}</b>
              </span>
              <Button variant="plain" size="sm" onClick={() => onOpen(failed, 'sent')}>
                See why
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/* ── a new instance ──────────────────────────────────────────────── */

/** What is left to set up, or null once mail can come and go. */
export function useSetup(): { domain?: string; mailbox?: string; sent: boolean } | null {
  const admin = useMe().data?.role === 'admin';
  const boxes = useMyBoxes();
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ id: string; name: string }[]>('/api/domains'),
    enabled: admin,
    staleTime: 60_000,
  });
  const sent = useList({ folder: 'sent', box: '', q: '', tab: 'all' });
  if (!admin || !domains.data || !sent.data) return null;
  const done = {
    domain: domains.data[0]?.name,
    mailbox: boxes[0] && `${boxes[0].local_part}@${boxes[0].domain_name}`,
    sent: Boolean(sent.data.pages[0]?.data.length),
  };
  return done.domain && done.mailbox && done.sent ? null : done;
}

export function Welcome({
  done,
  onNew,
}: {
  done: NonNullable<ReturnType<typeof useSetup>>;
  onNew: () => void;
}): ReactElement {
  const steps = [
    {
      title: 'Add your domain',
      text: done.domain ?? 'The part after the @ in your email address.',
      done: Boolean(done.domain),
      action: (
        <Link to="/domains" {...buttonLook({ size: 'sm' })}>
          Add domain
        </Link>
      ),
    },
    {
      title: 'Create a mailbox',
      text: done.mailbox ?? 'An address that receives email, like hello@.',
      done: Boolean(done.mailbox),
      action: (
        <Link to="/mailboxes" search={{ new: true }} {...buttonLook({ size: 'sm' })}>
          New mailbox
        </Link>
      ),
    },
    {
      title: 'Send your first email',
      text: 'To yourself, to see it arrive.',
      done: done.sent,
      action: (
        <Button size="sm" onClick={onNew}>
          New email
        </Button>
      ),
    },
  ];
  const now = steps.findIndex((s) => !s.done);
  return (
    <section className="today">
      <div className="k-panel k-melon today-hero">
        <EnvelopeArt className="today-art" />
        <p className="font-[550]">Welcome to Postey</p>
        <h1>
          Three steps
          <br />
          to your first email
        </h1>
        <ol className="k-sheet mt-7 rounded-[20px] px-5 py-1.5">
          {steps.map((s, i) => (
            <li key={s.title} className="k-step">
              <span className="k-dot" data-t={s.done ? 'done' : i === now ? 'now' : undefined}>
                {s.done ? <Check aria-hidden /> : i + 1}
              </span>
              <div className="min-w-0">
                <b>{s.title}</b>
                <p className="truncate text-sm text-mute">{s.text}</p>
              </div>
              {i === now && s.action}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
