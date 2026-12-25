import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createRootRoute, Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Ban,
  CalendarOff,
  ChevronsUpDown,
  Clock,
  File,
  Funnel,
  Inbox,
  Keyboard,
  Mails,
  Menu as MenuIcon,
  OctagonAlert,
  Palette,
  Pencil,
  PenLine,
  Send,
  SendHorizontal,
  Server,
  Settings,
  Shield,
  Star,
  Trash2,
  UserRound,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { api, ApiError, loginUrl } from '@/lib/api';
import { AccountMenu } from '@/lib/account-menu';
import { Wordmark } from '@/lib/art';
import { updateUrl, useInstanceConfig, useLatestVersion } from '@/lib/instance';
import { useInboxLive } from '@/lib/live';
import { isAdminMe, MEMBER_PATHS, useMe } from '@/lib/me';
import { ICONS } from '@/lib/stickers';
import {
  Button,
  buttonLook,
  Dialog,
  Empty,
  IconButton,
  isLayerOpen,
  Tile,
  Toaster,
  useEscapeLayer,
} from '@/lib/ui';
import { getBox, newEmail } from '@/mail/actions';
import { BoxPicker, boxName } from '@/mail/box-picker';
import { useDock } from '@/mail/compose-state';
import { countOf, useCounts, useMyBoxes } from '@/mail/model';
import '@/mail/mail.css';

// The composer and what it needs load with the first email someone writes,
// and quietly ahead of time once the page is idle.
const loadDock = () => import('@/mail/composer');
const Dock = lazy(loadDock);

export const Route = createRootRoute({ component: RootLayout });

/* ── where things are ────────────────────────────────────────────── */

type Entry = [to: string, label: string, icon: LucideIcon];

const FOLDERS: [string, string, LucideIcon][] = [
  ['inbox', 'Inbox', Inbox],
  ['starred', 'Starred', Star],
  ['snoozed', 'Snoozed', Clock],
  ['sent', 'Sent', Send],
  ['drafts', 'Drafts', File],
  ['scheduled', 'Scheduled', SendHorizontal],
  ['all', 'All mail', Mails],
  ['spam', 'Spam', OctagonAlert],
  ['trash', 'Trash', Trash2],
];
/** Folders whose number is worth showing. */
const COUNTED = new Set(['inbox', 'snoozed', 'drafts', 'scheduled', 'spam']);

const APP: Entry[] = [
  ['/sending', 'Overview', ICONS.overview],
  ['/emails', 'Email log', ICONS.emails],
  ['/templates', 'Templates', ICONS.templates],
  ['/suppressions', 'Suppressions', ICONS.suppressions],
  ['/keys', 'API keys', ICONS.key],
  ['/webhooks', 'Webhooks', ICONS.webhooks],
  ['/mcp', 'MCP server', ICONS.mcp],
];
const MEMBER_APP: Entry[] = [
  ['/keys', 'AI keys', ICONS.key],
  ['/mcp', 'MCP server', ICONS.mcp],
];
const ADMIN: Entry[] = [
  ['/domains', 'Domains', ICONS.domains],
  ['/mailboxes', 'Mailboxes', ICONS.inbox],
  ['/members', 'Members', ICONS.members],
];
const SETTINGS: Entry[] = [
  ['/settings/general', 'General', Settings],
  ['/settings/appearance', 'Appearance', Palette],
  ['/settings/signature', 'Signature', PenLine],
  ['/settings/filters', 'Filters', Funnel],
  ['/settings/auto-reply', 'Auto-reply', CalendarOff],
  ['/settings/blocked', 'Blocked senders', Ban],
  ['/settings/account', 'Account', UserRound],
];
const ABOUT: Entry = ['/settings/instance', 'This instance', Server];

const under = (path: string, to: string): boolean => path === to || path.startsWith(`${to}/`);

/* ── sidebar ─────────────────────────────────────────────────────── */

function NavLink({
  to,
  params,
  search,
  label,
  icon: Icon,
  on,
  count,
  hot,
}: {
  to: string;
  params?: Record<string, string>;
  search?: Record<string, string>;
  label: string;
  icon: LucideIcon;
  on: boolean;
  count?: number;
  /** Unread mail, in Melon. */
  hot?: boolean;
}): ReactElement {
  return (
    <Link
      to={to}
      params={params as never}
      search={(search ?? {}) as never}
      className="s-link"
      aria-current={on ? 'page' : undefined}
    >
      <Icon aria-hidden />
      <span className="truncate">{label}</span>
      {Boolean(count) && (
        <span className="s-count" data-hot={hot ? '' : undefined}>
          {count! > 999 ? '999+' : count}
        </span>
      )}
    </Link>
  );
}

function UpdateCard(): ReactElement | null {
  const config = useInstanceConfig();
  const latest = useLatestVersion();
  if (!config?.version || !config.deployInstanceId || !latest || latest === config.version)
    return null;
  return (
    <div className="k-melon mx-2.5 mb-2 flex items-center gap-2 rounded-2xl px-3.5 py-2.5">
      <span className="min-w-0 flex-1 text-sm leading-tight">
        <b className="block">Version {latest}</b>
        is out
      </span>
      <a
        href={updateUrl(config)}
        target="_blank"
        rel="noreferrer"
        {...buttonLook({ variant: 'dark', size: 'sm' })}
      >
        Update
      </a>
    </div>
  );
}

function BoxButton({ box }: { box: string }): ReactElement {
  const boxes = useMyBoxes();
  const navigate = useNavigate();
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const domains = new Set(boxes.map((b) => b.domain_name)).size;
  const plural = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;
  const one = boxes.find((b) => b.id === box);
  const sub = !boxes.length
    ? 'None yet'
    : one
      ? one.shared_with?.length
        ? 'Shared mailbox'
        : 'Mailbox'
      : box
        ? plural(boxes.filter((b) => `@${b.domain_name}` === box).length, 'mailbox', 'mailboxes')
        : `${domains > 1 ? `${domains} domains, ` : ''}${plural(boxes.length, 'mailbox', 'mailboxes')}`;
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="s-box"
        aria-label={`Mailbox: ${boxName(box, boxes)}. Choose another`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Tile size={34} className="bg-card">
          <Inbox />
        </Tile>
        <span className="min-w-0 flex-1">
          <b className="block truncate">{boxName(box, boxes)}</b>
          <span className="block truncate text-[13px] text-mute">{sub}</span>
        </span>
        <ChevronsUpDown aria-hidden className="h-4 w-4 text-mute" />
      </button>
      {open && (
        <BoxPicker
          anchor={ref}
          box={box}
          onClose={() => setOpen(false)}
          onPick={(b) =>
            void navigate({
              to: '/mail/$folder',
              params: { folder: 'inbox' },
              search: b ? { box: b } : {},
            })
          }
        />
      )}
    </>
  );
}

function Sidebar({
  path,
  box,
  admin,
  email,
  onKeys,
}: {
  path: string;
  box: string;
  admin: boolean;
  email: string | undefined;
  onKeys: () => void;
}): ReactElement {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const boxes = useMyBoxes();
  const mailCounts = useCounts().data;
  const app = admin ? APP : MEMBER_APP;
  const inApp = app.some(([to]) => under(path, to));
  const inAdmin = admin && ADMIN.some(([to]) => under(path, to));
  const inSettings = under(path, '/settings');
  // Small counts over small tables, for the number next to each page.
  const counts = useQuery({
    queryKey: ['counts'],
    queryFn: () =>
      api.get<{ domains: number; suppressions: number; webhooks: number }>('/api/counts'),
    enabled: admin && (inApp || inAdmin),
    staleTime: 60_000,
    retry: false,
  }).data;
  const number: Record<string, number | undefined> = {
    '/domains': counts?.domains,
    '/suppressions': counts?.suppressions,
    '/webhooks': counts?.webhooks,
  };
  const section = inApp
    ? { title: admin ? 'Email your apps send' : 'Connect an AI client', entries: app }
    : inAdmin
      ? { title: 'Admin', entries: ADMIN }
      : inSettings
        ? { title: 'Settings', entries: admin ? [...SETTINGS, ABOUT] : SETTINGS }
        : null;
  const search: Record<string, string> = box ? { box } : {};

  return (
    <>
      <Link to="/mail/$folder" params={{ folder: 'inbox' }} className="s-brand" aria-label="Postey">
        <Wordmark />
      </Link>
      {!section && (
        <>
          <BoxButton box={box} />
          <Button className="s-new" onClick={() => void newEmail(qc)}>
            <Pencil aria-hidden /> New email
          </Button>
        </>
      )}
      <nav key={section?.title ?? 'mail'} className="s-nav" aria-label={section?.title ?? 'Mail'}>
        {section ? (
          <>
            <NavLink
              to="/mail/$folder"
              params={{ folder: 'inbox' }}
              search={search}
              label="Back to mail"
              icon={ArrowLeft}
              on={false}
            />
            <h2>{section.title}</h2>
            {section.entries.map(([to, label, icon]) => (
              <NavLink
                key={to}
                to={to}
                label={label}
                icon={icon}
                on={under(path, to)}
                count={number[to]}
              />
            ))}
          </>
        ) : (
          <>
            {FOLDERS.map(([folder, label, icon]) => (
              <NavLink
                key={folder}
                to="/mail/$folder"
                params={{ folder }}
                search={search}
                label={label}
                icon={icon}
                on={path === `/mail/${folder}`}
                count={COUNTED.has(folder) ? countOf(mailCounts, boxes, box, folder) : 0}
                hot={folder === 'inbox'}
              />
            ))}
            <NavLink
              to="/contacts"
              label="Contacts"
              icon={UsersRound}
              on={under(path, '/contacts')}
            />
          </>
        )}
      </nav>
      <div className="s-end">
        <NavLink
          to={app[0]![0]}
          label={admin ? 'App email' : 'AI keys'}
          icon={admin ? ICONS.templates : ICONS.key}
          on={inApp}
        />
        {admin && <NavLink to="/domains" label="Admin" icon={Shield} on={inAdmin} />}
        <NavLink to="/settings/general" label="Settings" icon={Settings} on={inSettings} />
      </div>
      {admin && <UpdateCard />}
      <AccountMenu
        email={email}
        admin={admin}
        extra={[
          {
            label: 'Appearance',
            icon: <Palette aria-hidden />,
            onSelect: () =>
              void navigate({ to: '/settings/$page', params: { page: 'appearance' } }),
          },
          {
            label: 'Keyboard shortcuts',
            icon: <Keyboard aria-hidden />,
            hint: '?',
            onSelect: onKeys,
          },
          'line',
        ]}
      />
    </>
  );
}

const KEYS: [string, string][] = [
  ['New email', 'C'],
  ['Search', '/'],
  ['Next email', 'J'],
  ['Previous email', 'K'],
  ['Reply', 'R'],
  ['Reply all', 'A'],
  ['Forward', 'F'],
  ['Archive', 'E'],
  ['Delete', '#'],
  ['Star', 'S'],
  ['Mark as unread', 'U'],
  ['Snooze', 'B'],
  ['Report spam', '!'],
  ['Select', 'X'],
  ['Send', /Mac|iP/.test(navigator.platform) ? '⌘ Enter' : 'Ctrl Enter'],
  ['This list', '?'],
];
const Shortcuts = ({ onClose }: { onClose: () => void }): ReactElement => (
  <Dialog title="Keyboard shortcuts" onClose={onClose} size="lg">
    <dl className="s-keys">
      {KEYS.map(([what, key]) => (
        <div key={what}>
          <dt>{what}</dt>
          <dd>
            <kbd>{key}</kbd>
          </dd>
        </div>
      ))}
    </dl>
  </Dialog>
);

/* ── layout ──────────────────────────────────────────────────────── */

const Bare = ({ children }: { children: ReactNode }): ReactElement => (
  <div className="grid min-h-dvh place-items-center p-6">{children}</div>
);

function RootLayout(): ReactElement {
  const path = useRouterState({ select: (s) => s.location.pathname });
  // Sign-in and invite links have no shell and no session to ask for: a 401
  // there would send them back to /login, forever.
  const inside = path !== '/login' && !path.startsWith('/invite/');
  return (
    <>
      {inside ? <Shell path={path} /> : <Outlet />}
      <Toaster />
    </>
  );
}

function Shell({ path }: { path: string }): ReactElement | null {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const urlBox = useRouterState({ select: (s) => (s.location.search as { box?: string }).box });
  const onMail = path.startsWith('/mail/');
  const box = onMail ? (urlBox ?? '') : getBox();
  const [navOpen, setNavOpen] = useState(false);
  const [keys, setKeys] = useState(false);
  useEffect(() => setNavOpen(false), [path, urlBox]);
  useEscapeLayer(navOpen, () => setNavOpen(false));
  const me = useMe();
  const admin = isAdminMe(me.data);
  // A member on an admin page (an old link, a typed URL) goes to their
  // inbox. The server refuses those pages' requests either way.
  const offLimits = Boolean(me.data) && !admin && !MEMBER_PATHS.some((p) => under(path, p));
  useEffect(() => {
    if (offLimits)
      void navigate({ to: '/mail/$folder', params: { folder: 'inbox' }, replace: true });
  }, [offLimits, navigate]);
  // Only a missing or expired session means signing in again; any other
  // failure (a 500, the network) keeps you here with a way to retry.
  const needsSignIn = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (needsSignIn) window.location.assign(loginUrl());
  }, [needsSignIn]);

  useInboxLive(Boolean(me.data));
  const dock = useDock();
  useEffect(() => {
    if (!me.data) return;
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1500));
    idle(() => void loadDock());
  }, [me.data]);

  // "See why" on a message about an email that wasn't sent.
  useEffect(() => {
    const onOpen = (e: Event): void =>
      void navigate({
        to: '/mail/$folder',
        params: { folder: 'sent' },
        search: { open: String((e as CustomEvent).detail) },
      });
    window.addEventListener('postey:open', onOpen);
    return () => window.removeEventListener('postey:open', onOpen);
  }, [navigate]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isLayerOpen()) return;
      if (el.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === '?') setKeys(true);
      else if (e.key.toLowerCase() === 'c') void newEmail(qc);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [qc]);

  if (me.isLoading || needsSignIn || offLimits) {
    return (
      <Bare>
        <span role="status" aria-label="Loading">
          <Wordmark size={40} />
        </span>
      </Bare>
    );
  }
  if (me.isError) {
    return (
      <Bare>
        <Empty error={me.error} onRetry={() => void me.refetch()} />
      </Bare>
    );
  }

  return (
    <div className="shell" data-nav={navOpen ? '' : undefined}>
      <aside className="s-side" id="sidebar">
        <Sidebar
          path={path}
          box={box}
          admin={admin}
          email={me.data?.email}
          onKeys={() => setKeys(true)}
        />
      </aside>
      <div className="s-veil" onClick={() => setNavOpen(false)} aria-hidden />
      <main className="s-main" data-split={onMail ? '' : undefined}>
        <div className="s-top">
          <IconButton
            label="Open menu"
            aria-expanded={navOpen}
            aria-controls="sidebar"
            onClick={() => setNavOpen(true)}
          >
            <MenuIcon />
          </IconButton>
          <Wordmark size={27} />
          <span className="flex-1" />
          <button
            type="button"
            className="k-btn s-write"
            data-v="primary"
            aria-label="New email"
            onClick={() => void newEmail(qc)}
          >
            <Pencil aria-hidden />
          </button>
        </div>
        {onMail ? (
          <Outlet />
        ) : (
          <div className="s-page" key={path.split('/')[1]}>
            <Outlet />
          </div>
        )}
        {dock && (
          <Suspense>
            <Dock draft={dock.draft} id={dock.key} />
          </Suspense>
        )}
      </main>
      {keys && <Shortcuts onClose={() => setKeys(false)} />}
    </div>
  );
}
