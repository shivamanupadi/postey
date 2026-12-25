/** The list of conversations: search, tabs, picking several, and filing. */
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Archive,
  Check,
  ChevronDown,
  Clock,
  Columns2,
  Inbox,
  Mail,
  MailOpen,
  OctagonAlert,
  Paperclip,
  RefreshCw,
  Rows3,
  Search,
  SlidersHorizontal,
  SquareCheck,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { fmtTime, fmtWhen } from '@/lib/api';
import { cleanSnippet } from '@/lib/email-view';
import {
  Avatar,
  Button,
  Checkbox,
  Chip,
  Empty,
  Field,
  IconButton,
  Input,
  Popover,
  Skeleton,
  StatusTag,
  Tag,
} from '@/lib/ui';
import {
  dayGroup,
  fmtMoment,
  FOLDER_NAMES,
  nameOf,
  useContacts,
  type Action,
  type Item,
  type Tab,
} from './model';

/* ── one row ─────────────────────────────────────────────────────── */

export interface RowActions {
  open: (r: Item) => void;
  peek: (r: Item) => void;
  act: (ids: string[], action: Action | 'delete', anchor?: HTMLElement) => void;
  tick: (r: Item, on: boolean, range: boolean) => void;
}

type Names = Map<string, string>;
const people = (to: string[], names: Names): string =>
  to.map((a) => names.get(a.toLowerCase()) ?? a).join(', ');

function who(r: Item, names: Names): { text: string; seed: string } {
  if (r.kind === 'thread' && r.from) return { text: nameOf(r.from), seed: r.from.email };
  const to = r.to.length ? people(r.to, names) : 'nobody yet';
  return { text: `${r.kind === 'draft' ? 'Draft to' : 'To'} ${to}`, seed: r.to[0] ?? '' };
}

/** Deliveries worth a word in the list; "Delivered" everywhere is noise. */
const WORTH = new Set([
  'sending',
  'scheduled',
  'failed',
  'bounced',
  'complained',
  'partial',
  'rejected',
]);

const Row = memo(function Row({
  r,
  on,
  ticked,
  sent,
  names,
  actions,
}: {
  r: Item;
  on: boolean;
  ticked: boolean;
  /** In Sent, a row is about what went out. */
  sent: boolean;
  /** Contacts' names by address. */
  names: Names;
  actions: RowActions;
}): ReactElement {
  const t = r.kind === 'thread' ? r : null;
  const person =
    t && sent && t.to.length
      ? { text: `To ${people(t.to, names)}`, seed: t.to[0]! }
      : who(r, names);
  const files = r.kind === 'draft' ? [] : r.files;
  const quiet = (e: React.MouseEvent): void => e.stopPropagation();
  const act = (action: Action | 'delete') => (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    actions.act([r.id], action, e.currentTarget);
  };
  const filed = t && (t.folder !== 'inbox' || t.snoozed_until !== null);
  return (
    <div
      className="m-row"
      data-id={r.id}
      data-on={on ? '' : undefined}
      data-unread={t?.unread ? '' : undefined}
      data-ticked={ticked ? '' : undefined}
      onClick={() => actions.open(r)}
      onPointerEnter={() => actions.peek(r)}
    >
      <span className="m-pick" onClick={quiet}>
        <Avatar name={person.text.replace(/^(Draft to|To) /, '')} seed={person.seed} size={40} />
        {t && (
          <>
            <input
              type="checkbox"
              checked={ticked}
              aria-label={`Select ${r.subject || 'email'}`}
              onChange={() => undefined}
              onClick={(e) => actions.tick(r, !ticked, e.shiftKey)}
            />
            <span className="m-box" aria-hidden>
              <Check />
            </span>
          </>
        )}
      </span>
      <button type="button" className="m-who" aria-current={on || undefined}>
        <span className="truncate">{person.text}</span>
        {t && t.count > 1 && <span className="m-count">{t.count}</span>}
        {t?.unread && <span className="sr-only">, unread</span>}
      </button>
      <time title={fmtTime(r.at)}>{r.kind === 'scheduled' ? '' : fmtWhen(r.at)}</time>
      <span className="m-subject truncate">{r.subject || '(no subject)'}</span>
      <span className="m-snippet truncate">{cleanSnippet(r.snippet)}</span>
      {t ? (
        <button
          type="button"
          className="m-star"
          aria-pressed={t.starred}
          aria-label={t.starred ? 'Remove star' : 'Add star'}
          onClick={act(t.starred ? 'unstar' : 'star')}
        >
          <Star aria-hidden />
        </button>
      ) : (
        <span />
      )}
      <span className="m-meta">
        {t?.status && WORTH.has(t.status) && (
          // Waiting out its undo time, or its turn: on its way, to the reader.
          <StatusTag status={t.status === 'scheduled' ? 'sending' : t.status} />
        )}
        {t?.snoozed_until && (
          <Tag>
            <Clock aria-hidden />
            Until {fmtMoment(t.snoozed_until)}
          </Tag>
        )}
        {r.kind === 'scheduled' && (
          <Tag>
            <Clock aria-hidden />
            Sends {fmtMoment(r.at)}
          </Tag>
        )}
        {files[0] && (
          <Tag>
            <Paperclip aria-hidden />
            <span className="max-w-[150px] truncate">{files[0][0]}</span>
            {files.length > 1 && ` +${files.length - 1}`}
          </Tag>
        )}
        {r.kind === 'draft' && r.file_count > 0 && (
          <Tag>
            <Paperclip aria-hidden />
            {r.file_count === 1 ? '1 file' : `${r.file_count} files`}
          </Tag>
        )}
      </span>
      {t && (
        <span className="m-acts" onClick={quiet}>
          {filed ? (
            <IconButton label="Move to Inbox" onClick={act('inbox')}>
              <Inbox />
            </IconButton>
          ) : (
            <IconButton label="Archive" onClick={act('archive')}>
              <Archive />
            </IconButton>
          )}
          <IconButton
            label={t.folder === 'trash' ? 'Delete for good' : 'Delete'}
            onClick={act(t.folder === 'trash' ? 'delete' : 'trash')}
          >
            <Trash2 />
          </IconButton>
          {t.received > 0 && (
            <>
              <IconButton
                label={t.unread ? 'Mark as read' : 'Mark as unread'}
                onClick={act(t.unread ? 'read' : 'unread')}
              >
                {t.unread ? <MailOpen /> : <Mail />}
              </IconButton>
              <IconButton label="Snooze" onClick={act('snooze')}>
                <Clock />
              </IconButton>
            </>
          )}
        </span>
      )}
    </div>
  );
});

/* ── rows that slide instead of jumping ──────────────────────────── */

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

/** When rows leave or arrive, the ones that stay glide to their new place. */
function useGlide(root: React.RefObject<HTMLElement | null>, key: string): void {
  const last = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const top = el.scrollTop;
    const next = new Map<string, number>();
    const near: [HTMLElement, number][] = [];
    for (const row of el.querySelectorAll<HTMLElement>('.m-row')) {
      const y = row.offsetTop;
      const id = row.dataset.id!;
      next.set(id, y);
      const was = last.current.get(id);
      if (was !== undefined && was !== y && Math.abs(y - top) < 1600) near.push([row, was - y]);
    }
    const animate = last.current.size > 0 && !calm.matches && near.length < 60;
    last.current = next;
    if (!animate) return;
    for (const [row, by] of near) {
      if (Math.abs(by) > 600) continue;
      row.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], {
        duration: 220,
        easing: 'cubic-bezier(.2,.8,.2,1)',
      });
    }
  }, [root, key]);
}

/* ── search ──────────────────────────────────────────────────────── */

const quoteWords = (v: string): string => (/\s/.test(v.trim()) ? `"${v.trim()}"` : v.trim());

function SearchOptions({
  anchor,
  onSearch,
  onClose,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  onSearch: (q: string) => void;
  onClose: () => void;
}): ReactElement {
  const [f, setF] = useState({ from: '', to: '', subject: '', words: '', after: '', before: '' });
  const [file, setFile] = useState(false);
  const [unread, setUnread] = useState(false);
  const field = (k: keyof typeof f, label: string, type = 'text'): ReactElement => (
    <Field label={label}>
      <Input type={type} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </Field>
  );
  const q = [
    f.words.trim(),
    ...(['from', 'to', 'subject', 'after', 'before'] as const).map((k) =>
      f[k].trim() ? `${k}:${quoteWords(f[k])}` : ''
    ),
    file ? 'has:attachment' : '',
    unread ? 'is:unread' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Popover anchor={anchor} onClose={onClose} align="end" aria-label="Search options">
      <form
        className="grid w-[min(400px,calc(100vw-40px))] gap-3 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (q) onSearch(q);
          onClose();
        }}
      >
        {field('from', 'From')}
        {field('to', 'To')}
        {field('subject', 'Subject')}
        {field('words', 'Has the words')}
        <div className="grid grid-cols-2 gap-3">
          {field('after', 'After', 'date')}
          {field('before', 'Before', 'date')}
        </div>
        <div className="flex flex-wrap gap-5">
          <label className="flex items-center gap-2.5 font-semibold">
            <Checkbox checked={file} onChange={setFile} /> Has a file
          </label>
          <label className="flex items-center gap-2.5 font-semibold">
            <Checkbox checked={unread} onChange={setUnread} /> Unread
          </label>
        </div>
        <Button type="submit" disabled={!q}>
          Search
        </Button>
      </form>
    </Popover>
  );
}

export function SearchBar({
  q,
  onSearch,
}: {
  q: string;
  onSearch: (q: string) => void;
}): ReactElement {
  const [text, setText] = useState(q);
  const [options, setOptions] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const asked = useRef(q);
  // Changed from outside (a folder was opened): show that, not the old words.
  useEffect(() => {
    if (q !== asked.current) {
      asked.current = q;
      setText(q);
    }
  }, [q]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const go = (v: string): void => {
    window.clearTimeout(timer.current);
    asked.current = v.trim();
    onSearch(v.trim());
  };
  return (
    <form
      ref={box}
      role="search"
      className="m-search"
      onSubmit={(e) => {
        e.preventDefault();
        go(text);
        input.current?.blur();
      }}
    >
      <Search aria-hidden className="h-[18px] w-[18px] text-mute" />
      <input
        ref={input}
        id="mail-search"
        value={text}
        placeholder="Search mail"
        aria-label="Search mail"
        autoComplete="off"
        spellCheck={false}
        enterKeyHint="search"
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          window.clearTimeout(timer.current);
          // Results follow the typing, once it pauses.
          timer.current = window.setTimeout(() => go(v), v.trim() ? 220 : 0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && text) {
            e.preventDefault();
            setText('');
            go('');
          }
        }}
      />
      {text && (
        <IconButton
          label="Clear search"
          onClick={() => {
            setText('');
            go('');
            input.current?.focus();
          }}
        >
          <X />
        </IconButton>
      )}
      <IconButton
        label="Search options"
        aria-expanded={options}
        onClick={() => setOptions((o) => !o)}
      >
        <SlidersHorizontal />
      </IconButton>
      {options && (
        <SearchOptions
          anchor={box}
          onClose={() => setOptions(false)}
          onSearch={(v) => {
            setText(v);
            go(v);
          }}
        />
      )}
    </form>
  );
}

/* ── the list ────────────────────────────────────────────────────── */

const NOTHING: Record<string, string> = {
  snoozed: 'Snoozed email comes back to your inbox at the time you pick.',
  scheduled: 'Emails you schedule wait here until they send.',
  drafts: 'Unfinished emails are saved here by themselves.',
  starred: 'Star an email to find it here again.',
};

export function MailList({
  folder,
  q,
  tab,
  boxName,
  items,
  loading,
  error,
  more,
  loadingMore,
  onMore,
  onRetry,
  refreshing,
  selected,
  split,
  narrow,
  ticked,
  actions,
  onSearch,
  onTab,
  onTickAll,
  onLayout,
  onPickBox,
  onEmptyBin,
  welcome,
}: {
  folder: string;
  q: string;
  tab: Tab;
  boxName: string;
  items: Item[];
  loading: boolean;
  error: unknown;
  more: boolean;
  loadingMore: boolean;
  onMore: () => void;
  onRetry: () => void;
  refreshing: boolean;
  selected: string | undefined;
  split: boolean;
  narrow: boolean;
  ticked: ReadonlySet<string>;
  actions: RowActions;
  onSearch: (q: string) => void;
  onTab: (t: Tab) => void;
  onTickAll: (on: boolean) => void;
  onLayout: () => void;
  onPickBox: (anchor: HTMLElement) => void;
  onEmptyBin: () => void;
  /** Instead of "Nothing here", on an instance that isn't set up yet. */
  welcome?: ReactNode;
}): ReactElement {
  const contacts = useContacts().data;
  const names = useMemo(
    () => new Map(contacts?.flatMap((c) => (c.name ? [[c.email, c.name] as const] : []))),
    [contacts]
  );
  const rows = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useGlide(rows, items.map((r) => r.id).join());

  const onMoreRef = useRef(onMore);
  onMoreRef.current = onMore;
  useEffect(() => {
    if (!more || !end.current) return;
    const seen = new IntersectionObserver((e) => e[0]?.isIntersecting && onMoreRef.current(), {
      root: rows.current,
      rootMargin: '900px',
    });
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [more, items.length]);

  // Keep the open one in view while stepping with J and K.
  useEffect(() => {
    if (!selected) return;
    rows.current
      ?.querySelector(`[data-id="${CSS.escape(selected)}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const bin = !q && (folder === 'trash' || folder === 'spam');
  const picks = [...ticked];
  const bulk = useCallback(
    (action: Action | 'delete', anchor?: HTMLElement) => actions.act([...ticked], action, anchor),
    [actions, ticked]
  );
  const files = !['drafts', 'scheduled'].includes(folder) || Boolean(q);
  let day = '';
  const grouped = folder !== 'snoozed' && folder !== 'scheduled';

  return (
    <section
      className="m-list"
      data-full={split ? undefined : ''}
      data-picking={ticked.size ? '' : undefined}
      aria-label={FOLDER_NAMES[folder]}
    >
      <div className="m-head">
        <SearchBar q={q} onSearch={onSearch} />
        {ticked.size > 0 ? (
          <div className="m-bulk">
            <IconButton label="Clear selection" onClick={() => onTickAll(false)}>
              <X />
            </IconButton>
            <b className="min-w-0 flex-1 truncate" role="status">
              {picks.length} selected
            </b>
            {folder === 'inbox' || folder === 'starred' || folder === 'all' || q ? (
              <IconButton label="Archive" onClick={() => bulk('archive')}>
                <Archive />
              </IconButton>
            ) : (
              <IconButton label="Move to Inbox" onClick={() => bulk('inbox')}>
                <Inbox />
              </IconButton>
            )}
            <IconButton
              label={bin ? 'Delete for good' : 'Delete'}
              onClick={() => bulk(bin ? 'delete' : 'trash')}
            >
              <Trash2 />
            </IconButton>
            <IconButton label="Mark as read" onClick={() => bulk('read')}>
              <MailOpen />
            </IconButton>
            <IconButton label="Snooze" onClick={(e) => bulk('snooze', e.currentTarget)}>
              <Clock />
            </IconButton>
            {folder !== 'spam' && (
              <IconButton label="Report spam" onClick={() => bulk('spam')}>
                <OctagonAlert />
              </IconButton>
            )}
          </div>
        ) : (
          <div className="m-title">
            <h1 className="truncate">{q ? 'Search results' : FOLDER_NAMES[folder]}</h1>
            <span className="flex-1" />
            {files && (
              <IconButton
                label="Select all"
                disabled={!items.length}
                onClick={() => onTickAll(true)}
              >
                <SquareCheck />
              </IconButton>
            )}
            {!narrow && (
              <IconButton
                label={split ? 'Show as a full list' : 'Show list and email side by side'}
                onClick={onLayout}
              >
                {split ? <Rows3 /> : <Columns2 />}
              </IconButton>
            )}
            <IconButton label="Refresh" onClick={onRetry}>
              <RefreshCw className={refreshing ? 'm-spin' : undefined} />
            </IconButton>
          </div>
        )}
      </div>
      <div className="m-tabs">
        <button
          type="button"
          className="k-chip text-ink"
          onClick={(e) => onPickBox(e.currentTarget)}
        >
          <span className="max-w-[190px] truncate">{boxName}</span>
          <ChevronDown aria-hidden className="h-[15px] w-[15px]" />
        </button>
        {files &&
          (['all', 'unread', 'files'] as const).map((t) => (
            <Chip
              key={t}
              active={tab === t}
              onClick={() => onTab(t)}
              label={{ all: 'All', unread: 'Unread', files: 'Files' }[t]}
            />
          ))}
        {bin && items.length > 0 && (
          <button type="button" className="k-chip ml-auto" onClick={onEmptyBin}>
            {folder === 'trash' ? 'Empty Trash' : 'Delete all'}
          </button>
        )}
      </div>
      <div ref={rows} className="m-rows">
        {bin && items.length > 0 && (
          <p className="px-3 pt-2 text-[13px] text-mute">Deleted for good after 30 days.</p>
        )}
        {loading ? (
          <div aria-busy="true" aria-label="Loading">
            {Array.from({ length: 9 }, (_, i) => (
              <div key={i} className="flex gap-[13px] px-3 py-[13px]">
                <Skeleton className="h-10 w-10 rounded-full" />
                <span className="grid flex-1 content-start gap-2 pt-1">
                  <Skeleton className="h-3 w-2/5" />
                  <Skeleton className="h-3 w-4/5" />
                </span>
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          (welcome ?? (
            <div className="px-4 pt-16">
              <Empty
                icon={q ? <Search /> : <Inbox />}
                title={error ? undefined : q ? 'No emails match' : 'Nothing here'}
                error={error}
                onRetry={onRetry}
              >
                {q
                  ? 'Try fewer words, or open the search options.'
                  : (NOTHING[folder] ?? 'Email that belongs here will show up in this list.')}
              </Empty>
            </div>
          ))
        ) : (
          items.map((r) => {
            const group = grouped ? dayGroup(r.at) : '';
            const head = group !== day;
            day = group;
            return (
              <div key={r.id} className="contents">
                {head && <h2 className="m-day">{group}</h2>}
                <Row
                  r={r}
                  on={
                    selected !== undefined &&
                    selected === (r.kind === 'scheduled' ? r.thread_id : r.id)
                  }
                  ticked={ticked.has(r.id)}
                  sent={folder === 'sent' && !q}
                  names={names}
                  actions={actions}
                />
              </div>
            );
          })
        )}
        {more && (
          <div ref={end} className="flex justify-center py-6">
            <Button variant="ghost" size="sm" disabled={loadingMore} onClick={onMore}>
              {loadingMore ? 'Loading…' : 'Show more'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
