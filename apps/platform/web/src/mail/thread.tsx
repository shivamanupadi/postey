/** One conversation: its messages, their files, delivery, and answering. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArrowLeft,
  Ban,
  Clock,
  EllipsisVertical,
  FileCode,
  FileText,
  Forward,
  Funnel,
  Image as ImageIcon,
  Inbox,
  List,
  Mail,
  MailX,
  OctagonAlert,
  Pencil,
  Printer,
  Reply,
  ReplyAll,
  Send,
  Star,
  Trash2,
} from 'lucide-react';
import { api, ApiError, fmtSize, fmtTime, fmtWhen } from '@/lib/api';
import { cleanSnippet, EmailBody } from '@/lib/email-view';
import { useMe } from '@/lib/me';
import {
  Avatar,
  Button,
  CodeBlock,
  Confirm,
  Dialog,
  Empty,
  ErrorNote,
  IconButton,
  Menu,
  Note,
  Seg,
  Skeleton,
  StatusTag,
  Tag,
  Tile,
  toast,
} from '@/lib/ui';
import { answer, hasOthers, takeBack, undoOffers, type Draft } from './compose-state';
import { Composer } from './composer';
import {
  addressOf,
  attachmentUrl,
  file as fileThreads,
  fmtMoment,
  nameOf,
  refreshMail,
  threadQuery,
  useMyBoxes,
  usePrefs,
  type Action,
  type Attachment,
  type Body,
  type Message,
  type Thread,
} from './model';
import { FileViewer, isPicture, type Viewable } from './viewer';

/** Answering, asked for from outside: a shortcut or a button. */
export type Ask = { mode: 'reply' | 'reply_all' | 'forward'; n: number };

export function ThreadView({
  id,
  ask,
  onBack,
  onAct,
}: {
  id: string;
  ask: Ask | null;
  onBack: () => void;
  onAct: (action: Action | 'delete', anchor?: HTMLElement) => void;
}): ReactElement {
  const qc = useQueryClient();
  const query = useQuery(threadQuery(id));
  const t = query.data;
  // It was here and now it isn't: taken back to edit, or deleted elsewhere.
  const gone = Boolean(t) && query.error instanceof ApiError && query.error.status === 404;
  const backRef = useRef(onBack);
  backRef.current = onBack;
  useEffect(() => {
    if (gone) backRef.current();
  }, [gone]);
  const boxes = useMyBoxes();
  const prefs = usePrefs().data;
  const scroller = useRef<HTMLDivElement>(null);
  const [writing, setWriting] = useState<{ draft: Draft; key: number } | null>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());

  // Unread when it was opened: those stay unfolded after they are read.
  const wasUnread = useRef<Set<string> | null>(null);
  if (t && !wasUnread.current) {
    wasUnread.current = new Set(t.messages.filter((m) => m.unread).map((m) => m.id));
  }
  const unread = t?.messages.some((m) => m.unread) ?? false;
  useEffect(() => {
    if (unread && document.visibilityState === 'visible') {
      void fileThreads(qc, [id], 'read', { quiet: true });
    }
  }, [qc, id, unread]);

  const last = t?.messages.at(-1);
  // Start at the first thing not read yet, else at the newest message.
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (!t || placed.current) return;
    placed.current = true;
    const first = t.messages.find((m) => wasUnread.current?.has(m.id)) ?? t.messages.at(-1);
    if (t.messages[0] === first) return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-message="${first?.id}"]`);
    const box = scroller.current;
    // Leave the subject in view when that message is near the top anyway.
    if (el && box && el.offsetTop > box.clientHeight / 2) box.scrollTop = el.offsetTop - 80;
  }, [t]);

  const write = (mode: Ask['mode'], m: Message | undefined): void => {
    if (!t || !m) return;
    setWriting({ draft: answer(mode, m, t, boxes, prefs), key: Date.now() });
  };
  const writeRef = useRef(write);
  writeRef.current = write;
  const answerable = t?.messages.filter((m) => !m.waiting).at(-1);
  const answerRef = useRef(answerable);
  answerRef.current = answerable;
  useEffect(() => {
    if (ask) writeRef.current(ask.mode, answerRef.current);
  }, [ask]);

  // An unfinished answer opens where it was left.
  const draftId = t?.draft_id ?? null;
  const resumed = useRef<string | null>(null);
  useEffect(() => {
    if (!draftId || writing || resumed.current === draftId) return;
    resumed.current = draftId;
    let gone = false;
    void api
      .get<Draft>(`/api/mail/drafts/${draftId}`)
      .then((draft) => !gone && setWriting((w) => w ?? { draft, key: Date.now() }))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [draftId, writing]);

  const reply = useRef<HTMLDivElement>(null);
  const writingKey = writing?.key;
  useEffect(() => {
    if (writingKey) reply.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [writingKey]);

  if (query.isPending) return <ThreadSkeleton onBack={onBack} />;
  if (!t) {
    const missing = query.error instanceof ApiError && query.error.status === 404;
    return (
      <section className="t">
        <div className="t-bar">
          <IconButton label="Back to list" className="t-back" onClick={onBack}>
            <ArrowLeft />
          </IconButton>
        </div>
        <div className="m-auto p-6">
          <Empty
            icon={<Mail />}
            title={missing ? 'This email isn’t here' : undefined}
            error={missing ? undefined : query.error}
            onRetry={() => void query.refetch()}
          >
            It may have been deleted, or it belongs to a mailbox you can’t open.
          </Empty>
        </div>
      </section>
    );
  }

  const shown = (m: Message, i: number): boolean =>
    i === t.messages.length - 1 || unfolded.has(m.id) || Boolean(wasUnread.current?.has(m.id));
  const waiting = last?.waiting === 'later' ? last : null;
  const received = t.messages.some((m) => m.kind === 'in');
  const boxNames = t.boxes
    .map((b) => boxes.find((x) => x.id === b))
    .filter((b) => b !== undefined)
    .map(addressOf);

  return (
    <section className="t" aria-label={t.subject || 'Email'}>
      <Toolbar t={t} received={received} onBack={onBack} onAct={onAct} />
      <div ref={scroller} className="t-scroll">
        <div className="t-inner">
          <header className="t-head">
            <h1>{t.subject || '(no subject)'}</h1>
            <div className="flex flex-wrap gap-[7px]">
              {boxNames.map((b) => (
                <Tag key={b}>
                  <Inbox aria-hidden />
                  {b}
                </Tag>
              ))}
              {t.snoozed_until && (
                <Tag>
                  <Clock aria-hidden />
                  Snoozed until {fmtMoment(t.snoozed_until)}
                </Tag>
              )}
              {waiting?.scheduled_at && (
                <Tag tone="warn">
                  <Clock aria-hidden />
                  Sends {fmtMoment(waiting.scheduled_at)}
                </Tag>
              )}
            </div>
          </header>
          {t.folder === 'spam' && (
            <Note tone="warn" className="mb-4">
              This is in Spam because you reported this sender.{' '}
              <button type="button" className="k-link" onClick={() => onAct('inbox')}>
                Not spam
              </button>
            </Note>
          )}
          <div>
            {t.messages.map((m, i) =>
              shown(m, i) ? (
                <MessageView
                  key={m.id}
                  m={m}
                  onAnswer={(mode) => write(mode, m)}
                  others={hasOthers(m, boxes)}
                  onFold={
                    i < t.messages.length - 1
                      ? () => {
                          wasUnread.current?.delete(m.id);
                          setUnfolded((s) => new Set([...s].filter((x) => x !== m.id)));
                        }
                      : undefined
                  }
                />
              ) : (
                <button
                  key={m.id}
                  type="button"
                  className="t-fold"
                  data-message={m.id}
                  onClick={() => setUnfolded((s) => new Set(s).add(m.id))}
                >
                  <Sender m={m} size={32} />
                  <span className="min-w-0 flex-1 truncate text-mute">
                    {cleanSnippet(m.snippet)}
                  </span>
                  <span className="text-mute">{fmtWhen(m.at)}</span>
                </button>
              )
            )}
          </div>
          <div ref={reply} className="t-reply">
            {writing ? (
              <Composer
                key={writing.key}
                draft={writing.draft}
                inline
                onClose={() => {
                  resumed.current = writing.draft.id;
                  setWriting(null);
                }}
              />
            ) : waiting ? (
              <Waiting m={waiting} />
            ) : (
              answerable && (
                <div className="t-answer">
                  <button type="button" onClick={() => write('reply', answerable)}>
                    Write back to{' '}
                    {answerable.kind === 'in'
                      ? nameOf(answerable.from).split(/[\s@]/)[0]
                      : (t.messages
                          .find((m) => m.from.email === answerable.to[0] && m.from.name)
                          ?.from.name?.split(/\s/)[0] ??
                        answerable.to[0] ??
                        '')}
                  </button>
                  {hasOthers(answerable, boxes) && (
                    <IconButton label="Reply all" onClick={() => write('reply_all', answerable)}>
                      <ReplyAll />
                    </IconButton>
                  )}
                  <IconButton label="Forward" onClick={() => write('forward', answerable)}>
                    <Forward />
                  </IconButton>
                  <Button onClick={() => write('reply', answerable)}>
                    <Reply aria-hidden /> Reply
                  </Button>
                </div>
              )
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── toolbar ─────────────────────────────────────────────────────── */

function Toolbar({
  t,
  received,
  onBack,
  onAct,
}: {
  t: Thread;
  received: boolean;
  onBack: () => void;
  onAct: (action: Action | 'delete', anchor?: HTMLElement) => void;
}): ReactElement {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const admin = useMe().data?.role === 'admin';
  const [original, setOriginal] = useState<string | null>(null);
  const [block, setBlock] = useState(false);
  const [suppress, setSuppress] = useState(false);
  const scheduled = t.folder === 'scheduled';
  const incoming = t.messages.filter((m) => m.kind === 'in').at(-1);
  const outgoing = t.messages.filter((m) => m.kind === 'out' && !m.waiting).at(-1);
  const newest = t.messages.at(-1)!;
  const person = incoming?.from.email ?? newest.to[0] ?? '';

  const run = async (work: () => Promise<unknown>, done: string): Promise<void> => {
    try {
      await work();
      toast(done);
      refreshMail(qc);
    } catch (err) {
      toast({ text: err instanceof Error ? err.message : String(err), tone: 'bad' });
    }
  };

  return (
    <div className="t-bar">
      <IconButton label="Back to list" className="t-back" onClick={onBack}>
        <ArrowLeft />
      </IconButton>
      {!scheduled && (
        <>
          {t.folder === 'inbox' && !t.snoozed_until ? (
            <Button variant="plain" size="sm" onClick={() => onAct('archive')} title="Archive (E)">
              <Archive aria-hidden /> <span>Archive</span>
            </Button>
          ) : (
            <Button variant="plain" size="sm" onClick={() => onAct('inbox')}>
              <Inbox aria-hidden />{' '}
              <span>{t.folder === 'spam' ? 'Not spam' : 'Move to Inbox'}</span>
            </Button>
          )}
          {received && (
            <Button
              variant="plain"
              size="sm"
              title="Snooze (B)"
              onClick={(e) => onAct('snooze', e.currentTarget)}
            >
              <Clock aria-hidden /> <span>Snooze</span>
            </Button>
          )}
        </>
      )}
      <span className="flex-1" />
      {!scheduled && (
        <>
          <IconButton
            label={t.starred ? 'Remove star' : 'Add star'}
            className="t-star"
            aria-pressed={t.starred}
            onClick={() => onAct(t.starred ? 'unstar' : 'star')}
          >
            <Star />
          </IconButton>
          {received && (
            <>
              <IconButton label="Mark as unread" onClick={() => onAct('unread')}>
                <Mail />
              </IconButton>
              {t.folder !== 'spam' && (
                <IconButton label="Report spam" onClick={() => onAct('spam')}>
                  <OctagonAlert />
                </IconButton>
              )}
            </>
          )}
          <IconButton
            label={t.folder === 'trash' ? 'Delete for good' : 'Delete'}
            onClick={() => onAct(t.folder === 'trash' ? 'delete' : 'trash')}
          >
            <Trash2 />
          </IconButton>
        </>
      )}
      <Menu
        label="More"
        align="end"
        trigger={(p) => (
          <IconButton {...p} label="More">
            <EllipsisVertical />
          </IconButton>
        )}
        items={[
          incoming && {
            label: 'Filter emails like this',
            icon: <Funnel aria-hidden />,
            onSelect: () =>
              void navigate({
                to: '/settings/$page',
                params: { page: 'filters' },
                search: { from: incoming.from.email },
              }),
          },
          incoming && {
            label: `Block ${nameOf(incoming.from)}`,
            icon: <Ban aria-hidden />,
            onSelect: () => setBlock(true),
          },
          admin &&
            outgoing && {
              label: 'See it in the email log',
              icon: <List aria-hidden />,
              onSelect: () => void navigate({ to: '/emails/$id', params: { id: outgoing.id } }),
            },
          admin &&
            person !== '' && {
              label: 'Stop sending to this address',
              icon: <MailX aria-hidden />,
              onSelect: () => setSuppress(true),
            },
          'line',
          {
            label: 'Show original',
            icon: <FileCode aria-hidden />,
            onSelect: () => setOriginal((incoming ?? newest).id),
          },
          { label: 'Print', icon: <Printer aria-hidden />, onSelect: () => window.print() },
        ]}
      />
      {original && <Original id={original} onClose={() => setOriginal(null)} />}
      {block && incoming && (
        <Confirm
          title={`Block ${incoming.from.email}?`}
          sub="Their email goes straight to Trash, and this one does too. You can unblock them in Settings."
          confirmLabel="Block"
          onCancel={() => setBlock(false)}
          onConfirm={() => {
            setBlock(false);
            void run(async () => {
              await api.post('/api/mail/blocks', { pattern: incoming.from.email });
              void qc.invalidateQueries({ queryKey: ['mail-blocks'] });
            }, `${incoming.from.email} is blocked`).then(() => onAct('trash'));
          }}
        />
      )}
      {suppress && (
        <Confirm
          title={`Stop sending to ${person}?`}
          sub="Nobody can email this address from Postey, and your apps can’t either. You can undo this in Suppressions."
          confirmLabel="Stop sending"
          onCancel={() => setSuppress(false)}
          onConfirm={() => {
            setSuppress(false);
            void run(async () => {
              await api.post('/api/suppressions', { address: person });
              void qc.invalidateQueries({ queryKey: ['suppressions'] });
              void qc.invalidateQueries({ queryKey: ['counts'] });
            }, `${person} is on the suppression list`);
          }}
        />
      )}
    </div>
  );
}

/* ── messages ────────────────────────────────────────────────────── */

function useWho(m: Message): string {
  const mine = useMe().data?.email.toLowerCase();
  if (m.kind === 'in' || m.app) return nameOf(m.from);
  // Sent before Postey kept who wrote it, or by this person: "You".
  return m.sent_by && m.sent_by.toLowerCase() !== mine ? m.sent_by : 'You';
}

function Sender({ m, size }: { m: Message; size: number }): ReactElement {
  const who = useWho(m);
  return (
    <>
      <Avatar name={who === 'You' ? m.from.email : who} seed={m.from.email} size={size} />
      <b className="max-w-[40%] flex-none truncate">{who}</b>
    </>
  );
}

function MessageView({
  m,
  others,
  onAnswer,
  onFold,
}: {
  m: Message;
  others: boolean;
  onAnswer: (mode: Ask['mode']) => void;
  onFold?: () => void;
}): ReactElement {
  const who = useWho(m);
  const [details, setDetails] = useState(false);
  const loaded = useQuery({
    queryKey: ['mail-message', m.id],
    queryFn: () => api.get<{ body: Body }>(`/api/mail/messages/${m.id}`),
    enabled: m.body === null,
    staleTime: Infinity,
  });
  const body = m.body ?? loaded.data?.body ?? null;
  const cids = useMemo(() => {
    const map: Record<string, string> = {};
    for (const a of body?.attachments ?? [])
      if (a.content_id) map[a.content_id] = attachmentUrl(m, a.index);
    return map;
  }, [body, m]);
  const files = useMemo(() => {
    const shownInText = (a: Attachment): boolean =>
      a.disposition === 'inline' &&
      Boolean(a.content_id && body?.html?.includes(`cid:${a.content_id}`));
    return (body?.attachments ?? []).filter((a) => !shownInText(a));
  }, [body]);
  const to = m.kind === 'in' && m.to.length === 0 ? [m.delivered_to ?? ''] : m.to;
  const list = [...to, ...m.cc];

  return (
    <article className="t-msg" data-mine={m.kind === 'out' ? '' : undefined} data-message={m.id}>
      <header>
        <Avatar name={who === 'You' ? m.from.email : who} seed={m.from.email} size={44} />
        <div className="min-w-0 flex-1" onClick={onFold} data-fold={onFold ? '' : undefined}>
          <b className="block truncate text-[17px] tracking-[-0.015em]">{who}</b>
          <button
            type="button"
            className="block max-w-full truncate text-left text-sm text-mute hover:text-ink"
            aria-expanded={details}
            onClick={(e) => {
              e.stopPropagation();
              setDetails((d) => !d);
            }}
          >
            {m.from.email} to {list.slice(0, 2).join(', ') || 'you'}
            {list.length > 2 && ` and ${list.length - 2} more`}
          </button>
        </div>
        {m.app && <Tag>Sent by your app</Tag>}
        <time className="flex-none text-sm text-mute" title={fmtTime(m.at)}>
          {fmtWhen(m.at)}
        </time>
        {!m.waiting && (
          <Menu
            label="Answer this email"
            align="end"
            trigger={(p) => (
              <IconButton {...p} label="Answer this email" className="t-more">
                <Reply />
              </IconButton>
            )}
            items={[
              { label: 'Reply', icon: <Reply aria-hidden />, onSelect: () => onAnswer('reply') },
              others && {
                label: 'Reply all',
                icon: <ReplyAll aria-hidden />,
                onSelect: () => onAnswer('reply_all'),
              },
              {
                label: 'Forward',
                icon: <Forward aria-hidden />,
                onSelect: () => onAnswer('forward'),
              },
            ]}
          />
        )}
      </header>
      {details && (
        <dl className="t-details">
          {(
            [
              ['From', m.from.name ? `${m.from.name} <${m.from.email}>` : m.from.email],
              ['Reply to', m.reply_to],
              ['To', to.join(', ')],
              ['Cc', m.cc.join(', ')],
              ['Bcc', m.bcc.join(', ')],
              ['Date', fmtTime(m.at)],
            ] as const
          )
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
        </dl>
      )}
      <div className="t-body">
        {body ? (
          <EmailBody html={body.html} text={body.text} cidMap={cids} />
        ) : loaded.isError ? (
          <ErrorNote error={loaded.error} />
        ) : (
          <div className="grid gap-2.5" aria-busy="true">
            <Skeleton className="h-3.5 w-4/5" />
            <Skeleton className="h-3.5 w-3/5" />
          </div>
        )}
        {files.length > 0 && <Files m={m} files={files} />}
        {m.kind === 'out' && <Delivery m={m} />}
      </div>
    </article>
  );
}

function Files({ m, files }: { m: Message; files: Attachment[] }): ReactElement {
  const [open, setOpen] = useState<number | null>(null);
  const viewable: Viewable[] = files.map((file) => ({ file, url: attachmentUrl(m, file.index) }));
  return (
    <div className="t-files">
      {viewable.map(({ file, url }, i) => (
        <button key={file.index} type="button" onClick={() => setOpen(i)}>
          {isPicture(file.type) && file.size < 6_000_000 ? (
            <img src={url} alt="" loading="lazy" />
          ) : (
            <Tile size={38}>{isPicture(file.type) ? <ImageIcon /> : <FileText />}</Tile>
          )}
          <span className="min-w-0">
            <b className="block max-w-[200px] truncate">{file.filename}</b>
            <span className="text-[13.5px] text-mute">{fmtSize(file.size)}</span>
          </span>
        </button>
      ))}
      {open !== null && <FileViewer files={viewable} start={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** How delivery went, per person. */
function Delivery({ m }: { m: Message }): ReactElement | null {
  const qc = useQueryClient();
  if (m.waiting === 'later') return null;
  if (m.waiting) {
    return (
      <div className="t-delivery">
        <StatusTag status="sending" />
        {m.waiting === 'undo' && (
          <button type="button" className="k-link" onClick={() => void takeBack(qc, m.id)}>
            Undo
          </button>
        )}
      </div>
    );
  }
  if (m.status === 'failed') {
    return (
      <Note tone="bad" className="mt-4">
        <b>This email wasn’t sent.</b> {m.error}{' '}
        <button type="button" className="k-link" onClick={() => void takeBack(qc, m.id)}>
          Edit and try again
        </button>
      </Note>
    );
  }
  const people = m.recipients;
  // Everything arrived: one quiet line instead of one per person.
  const same = people.length > 0 && people.every((p) => p.status === people[0]!.status && !p.error);
  return (
    <div className="t-delivery">
      {same ? (
        <>
          <StatusTag status={people[0]!.status} />
          {people.length > 1 && (
            <span className="text-sm text-mute">to {people.length} people</span>
          )}
        </>
      ) : (
        people.map((p) => (
          <div key={`${p.kind}${p.address}`}>
            <StatusTag status={p.status} />
            <b className="text-[14.5px]">{p.address}</b>
            {p.error && <span className="text-sm text-mute">{p.error}</span>}
          </div>
        ))
      )}
    </div>
  );
}

function Waiting({ m }: { m: Message }): ReactElement {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap gap-2.5">
      <Button
        disabled={busy}
        onClick={() => {
          setBusy(true);
          undoOffers.get(m.id)?.();
          void api
            .post(`/api/mail/outbox/${m.id}/now`)
            .then(() => toast('Email sent'))
            .catch((err: Error) => toast({ text: err.message, tone: 'bad' }))
            .finally(() => {
              setBusy(false);
              refreshMail(qc);
            });
        }}
      >
        <Send aria-hidden /> {busy ? 'Sending…' : 'Send now'}
      </Button>
      <Button variant="plain" disabled={busy} onClick={() => void takeBack(qc, m.id)}>
        <Pencil aria-hidden /> Edit
      </Button>
    </div>
  );
}

function Original({ id, onClose }: { id: string; onClose: () => void }): ReactElement {
  const [part, setPart] = useState<'Headers' | 'Text' | 'HTML'>('Headers');
  const { data, error } = useQuery({
    queryKey: ['mail-original', id],
    queryFn: () =>
      api.get<{
        headers: string | [string, string][] | null;
        text: string | null;
        html: string | null;
      }>(`/api/mail/messages/${id}/original`),
    staleTime: Infinity,
  });
  const headers = Array.isArray(data?.headers)
    ? data.headers.map(([k, v]) => `${k}: ${v}`).join('\n')
    : data?.headers;
  const code = part === 'Headers' ? headers : part === 'Text' ? data?.text : data?.html;
  return (
    <Dialog
      size="lg"
      title="Original email"
      sub="What arrived, before Postey tidied it up."
      onClose={onClose}
    >
      <Seg label="Part" options={['Headers', 'Text', 'HTML']} value={part} onChange={setPart} />
      <div className="mt-4">
        {error ? (
          <ErrorNote error={error} />
        ) : !data ? (
          <Skeleton className="h-60 rounded-2xl" />
        ) : code ? (
          <CodeBlock code={code} height="52vh" />
        ) : (
          <Note>
            {part === 'Headers'
              ? 'Postey has no headers for this email. It keeps them for mail received from now on.'
              : `This email has no ${part === 'Text' ? 'plain text' : 'HTML'} part.`}
          </Note>
        )}
      </div>
    </Dialog>
  );
}

function ThreadSkeleton({ onBack }: { onBack: () => void }): ReactElement {
  return (
    <section className="t" aria-busy="true" aria-label="Loading">
      <div className="t-bar">
        <IconButton label="Back to list" className="t-back" onClick={onBack}>
          <ArrowLeft />
        </IconButton>
      </div>
      <div className="t-scroll">
        <div className="t-inner grid gap-5">
          <Skeleton className="h-10 w-3/4 rounded-xl" />
          <div className="flex items-center gap-3.5 pt-4">
            <Skeleton className="h-11 w-11 rounded-full" />
            <Skeleton className="h-4 w-48" />
          </div>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
    </section>
  );
}
