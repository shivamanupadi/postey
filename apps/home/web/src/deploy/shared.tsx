/**
 * Shared pieces of the three wizard flows - /deploy (install), /update, and
 * /destroy. Each flow is its own full-page route (no marketing chrome); what
 * lives here is the look (shell, panels, buttons, fields, plan), the wizard
 * session/connect logic, and the SSE plumbing they share.
 */
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Cloud,
  ExternalLink,
  Loader2,
  X,
  type LucideIcon,
} from 'lucide-react';
import { EnvelopeArt, Wordmark } from '../site/chrome';
import './wizard.css';

/* ── pre-filled Cloudflare token URL ────────────────────────────── */

/** Opens the dashboard's token builder with most permissions pre-selected.
 *  "Email Sending: Edit" has no stable permission-group key while the product
 *  is in beta - the UI tells users to add that one by hand. */
export const INSTALLER_TOKEN_URL = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(
  JSON.stringify([
    { key: 'workers_scripts', type: 'edit' },
    { key: 'd1', type: 'edit' },
    { key: 'workers_r2', type: 'edit' },
    { key: 'queues', type: 'edit' },
    { key: 'zone', type: 'read' },
    { key: 'dns_records', type: 'read' },
    { key: 'account_settings', type: 'read' },
    { key: 'user_details', type: 'read' },
  ])
)}&name=${encodeURIComponent('Postey Installer')}`;

export const TOKEN_PERMISSIONS = [
  'Workers Scripts: Edit',
  'D1: Edit',
  'Workers R2 Storage: Edit',
  'Queues: Edit',
  'Email Sending: Edit',
  'Zone: Read',
  'DNS: Read',
  'Account Settings: Read',
  'User Details: Read',
];

/* ── types ──────────────────────────────────────────────────────── */

export type Flow = 'deploy' | 'update' | 'destroy';

export interface StepEvent {
  stepId: string;
  label: string;
  status: 'start' | 'ok' | 'fail' | 'retry';
  detail?: string;
}

export interface ResumeState {
  status: 'new' | 'deploying' | 'ready' | 'failed' | 'destroyed';
  /** A deploy or destroy running on this instance right now. */
  running?: 'deploy' | 'destroy' | null;
  instanceName: string | null;
  apiUrl: string | null;
  sendUrl: string | null;
  sendingDomain: { zoneId: string; zoneName: string; subdomain: string } | null;
  deployedVersion: string | null;
  error: string | null;
  steps: StepEvent[];
  updatedAt: number;
}

export interface Account {
  id: string;
  name: string;
}

export interface Install {
  id: string;
  account_id: string;
  instance_name: string;
  api_url: string | null;
  deployed_version: string | null;
}

/** Mirrors RUN_STALE_MS server-side: a quieter 'deploying' row is dead. */
export const RUN_STALE_MS = 3 * 60_000;

export const runIsFresh = (state: ResumeState): boolean =>
  Date.now() - state.updatedAt < RUN_STALE_MS;

/**
 * Watches a run through the registry when its stream is gone (refresh,
 * proxy timeout, another tab owns it). Calls `onState` every 3 s with the
 * row; stop it from there once the run is over.
 */
export function useRunPoller(
  sessionId: string | undefined,
  onState: (state: ResumeState, stop: () => void) => void
): { start: () => void; stop: () => void } {
  const timer = useRef<number | undefined>(undefined);
  const handler = useRef(onState);
  handler.current = onState;
  const stop = (): void => {
    window.clearInterval(timer.current);
    timer.current = undefined;
  };
  useEffect(() => stop, []);
  const start = (): void => {
    stop();
    if (!sessionId) return;
    timer.current = window.setInterval(() => {
      void wizardApi<ResumeState>(`/instance/${sessionId}`)
        .then((state) => handler.current(state, stop))
        .catch(() => undefined);
    }, 3000);
  };
  return { start, stop };
}

/** The provision plan, in engine order, shown up-front so people see every
 *  step before it starts. Rows match the engine's events by stepId; the wording
 *  here is ours, in plain words. */
export const PROVISION_PLAN: { stepId: string; label: string }[] = [
  { stepId: 'preflight', label: 'Check your account' },
  { stepId: 'd1', label: 'Create the database' },
  { stepId: 'db-migrations', label: 'Prepare the database' },
  { stepId: 'seed-domain', label: 'Add your sending domain' },
  { stepId: 'bucket', label: 'Create the storage bucket' },
  { stepId: 'events-queue', label: 'Create the events queue' },
  { stepId: 'send-worker', label: 'Deploy the send Worker' },
  { stepId: 'event-subscription', label: 'Turn on delivery updates' },
  { stepId: 'assets', label: 'Upload the dashboard' },
  { stepId: 'api-worker', label: 'Deploy the dashboard Worker' },
  { stepId: 'inbound-worker', label: 'Deploy the inbound Worker' },
  { stepId: 'smoke', label: 'Check everything works' },
  { stepId: 'claim', label: 'Make your sign-up code' },
];

export const DESTROY_PLAN: { stepId: string; label: string }[] = [
  { stepId: 'workers', label: 'Delete the Workers' },
  { stepId: 'subscription-teardown', label: 'Delete delivery updates' },
  { stepId: 'queue-teardown', label: 'Delete the queues' },
  { stepId: 'bucket-teardown', label: 'Empty and delete the bucket' },
  { stepId: 'storage-teardown', label: 'Delete the database' },
];

/* ── plumbing ───────────────────────────────────────────────────── */

export async function wizardApi<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/deploy${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => null)) as { data?: T; error?: string } | null;
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data?.data as T;
}

/** Create a fresh wizard session row; returns its id. */
export async function createSession(): Promise<string> {
  return (await wizardApi<{ id: string }>('/instance', {})).id;
}

/** Keep one row per stepId, latest status wins (streams re-emit on retry). */
export function collapseSteps(events: StepEvent[]): StepEvent[] {
  const rows: StepEvent[] = [];
  for (const ev of events) {
    const existing = rows.findIndex((s) => s.stepId === ev.stepId);
    if (existing >= 0) rows[existing] = ev;
    else rows.push(ev);
  }
  return rows;
}

/** Read an SSE response stream, invoking onEvent per data: payload. Resolves
 *  true if a terminal done/error event arrived, false if the stream just ended. */
export async function readSse(
  res: Response,
  onEvent: (payload: Record<string, unknown>) => void
): Promise<boolean> {
  if (!res.body) return false;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let terminal = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';
    for (const raw of events) {
      const line = raw.split('\n').find((l) => l.startsWith('data: '));
      if (!line) continue;
      const payload = JSON.parse(line.slice(6)) as Record<string, unknown>;
      if (payload.type === 'done' || payload.type === 'error') terminal = true;
      onEvent(payload);
    }
  }
  return terminal;
}

/* ── shell ──────────────────────────────────────────────────────── */

/** The page around every wizard phase. `progress` hides on the intro and on
 *  screens that are not a step. */
export function WizardShell({
  title,
  subtitle,
  link,
  progress,
  heading = true,
  children,
}: {
  title: string;
  subtitle: string;
  /** Optional quiet link in the header (e.g. release notes). */
  link?: { href: string; label: string };
  progress?: { current: number; total: number };
  /** False when the phase draws its own page heading. */
  heading?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="wz auto-dark">
      <header>
        <a href="/" aria-label="Back to postey.app" className="flex items-center gap-2.5">
          <img src="/logo.svg" alt="" width="28" height="28" />
          <Wordmark />
        </a>
        <span className="flex-1" />
        {link && (
          <a href={link.href} className="wz-link">
            {link.label}
          </a>
        )}
        {progress && (
          <>
            <span className="whitespace-nowrap text-[15px] text-mute">
              Step {progress.current + 1} of {progress.total}
            </span>
            <span className="wz-dots" aria-hidden="true">
              {Array.from({ length: progress.total }, (_, i) => (
                <i key={i} className={i <= progress.current ? 'on' : ''} />
              ))}
            </span>
          </>
        )}
      </header>
      <main>
        {heading && (
          <div className="wz-title">
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}

/** The Melon panel: page start, and the finish line. */
export function Hero({
  title,
  body,
  big = false,
  children,
}: {
  title: string;
  body: ReactNode;
  /** The intro: carries the page's h1 and the larger drawing. */
  big?: boolean;
  children?: ReactNode;
}): ReactElement {
  const Title = big ? 'h1' : 'h2';
  return (
    <div className={`wz-hero col ${big ? 'big' : ''}`}>
      <EnvelopeArt className="wz-env" />
      <Title>{title}</Title>
      <p>{body}</p>
      {children && <div className="mt-7 flex flex-wrap gap-2.5">{children}</div>}
    </div>
  );
}

/** One narrow panel, for messages outside the steps. */
export function Card({
  children,
  footer,
}: {
  children: ReactNode;
  footer?: ReactNode;
}): ReactElement {
  return (
    <div className="wz-card">
      <div className="wz-main">{children}</div>
      {footer && <div className="wz-foot">{footer}</div>}
    </div>
  );
}

/** Rail on the left (what is being installed, and the plan), the phase on the
 *  right with its buttons along the bottom. */
export function SplitShell({
  rail,
  footer,
  children,
}: {
  rail: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="wz-card split">
      <aside>{rail}</aside>
      <section>
        <div className="wz-main">{children}</div>
        {footer && <div className="wz-foot">{footer}</div>}
      </section>
    </div>
  );
}

export function PhaseTitle({ title, sub }: { title: ReactNode; sub?: ReactNode }): ReactElement {
  return (
    <div className="mb-6">
      <h2 className="text-[28px]">{title}</h2>
      {sub && <p className="mt-2 text-mute">{sub}</p>}
    </div>
  );
}

/** What a running or finished phase shows: a symbol, a line, a sentence. */
export function Centered({
  icon: Icon,
  title,
  busy = false,
  children,
}: {
  icon: LucideIcon;
  title: string;
  busy?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="wz-mid">
      <span className={`wz-orb ${busy ? 'busy' : ''}`}>
        <Icon strokeWidth={1.8} />
      </span>
      {/* Announced as the steps change. */}
      <h2 key={title} aria-live="polite" className="wz-swap text-[28px]">
        {title}
      </h2>
      <div className="mt-2.5 text-mute">{children}</div>
    </div>
  );
}

/** Two short lists side by side. */
export function TwoLists({
  lists,
}: {
  lists: { icon: LucideIcon; title: string; items: string[] }[];
}): ReactElement {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {lists.map(({ icon: Icon, title, items }) => (
        <div key={title} className="rounded-[22px] border border-line p-5">
          <Icon className="h-[22px] w-[22px]" strokeWidth={1.8} />
          <h3 className="mt-3 text-[17px] !tracking-tight">{title}</h3>
          <ul className="mt-2 grid gap-1.5 text-[15px] text-mute">
            {items.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/* ── buttons ────────────────────────────────────────────────────── */

type ButtonProps = {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
};

export function PrimaryButton({ children, onClick, disabled, busy }: ButtonProps): ReactElement {
  return (
    <button type="button" onClick={onClick} disabled={disabled || busy} className="btn p">
      {busy && <Loader2 className="spin" />}
      {children}
    </button>
  );
}

export function DangerButton({ children, onClick, disabled, busy }: ButtonProps): ReactElement {
  return (
    <button type="button" onClick={onClick} disabled={disabled || busy} className="btn del">
      {busy && <Loader2 className="spin" />}
      {children}
    </button>
  );
}

export function BackButton({
  onClick,
  disabled,
  label = 'Back',
}: {
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}): ReactElement {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="btn mr-auto">
      <ArrowLeft />
      {label}
    </button>
  );
}

/* ── notes & fields ─────────────────────────────────────────────── */

export function Note({
  tone = 'plain',
  children,
}: {
  tone?: 'plain' | 'warn' | 'bad';
  children: ReactNode;
}): ReactElement {
  return <div className={`wz-note ${tone}`}>{children}</div>;
}

export function ErrorBox({ children }: { children: ReactNode }): ReactElement {
  return (
    <div role="alert" className="wz-note bad">
      {children}
    </div>
  );
}

export function TextField({
  id,
  label,
  help,
  invalid = false,
  ...props
}: {
  id: string;
  label: ReactNode;
  help?: ReactNode;
  invalid?: boolean;
} & React.InputHTMLAttributes<HTMLInputElement>): ReactElement {
  return (
    <div>
      <label htmlFor={id} className="wz-label">
        {label}
      </label>
      <input
        id={id}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid || undefined}
        aria-describedby={help ? `${id}-help` : undefined}
        {...props}
        className="wz-input"
      />
      {help && (
        <p id={`${id}-help`} className={`mt-2 text-[14px] ${invalid ? 'text-bad' : 'text-mute'}`}>
          {help}
        </p>
      )}
    </div>
  );
}

/** A listbox in our own look: arrow keys, Home/End, type to jump, Escape. */
export function SelectField({
  id,
  label,
  value,
  options,
  onChange,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  /** Shown while there is nothing to pick. */
  placeholder: string;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', time: 0 });
  const listId = useId();
  const current = options.findIndex((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, listId]);

  const show = (): void => {
    if (!options.length) return;
    setActive(Math.max(current, 0));
    setOpen(true);
  };
  const pick = (i: number): void => {
    if (options[i]) onChange(options[i].value);
    setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const last = options.length - 1;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === 'Escape' || e.key === 'Tab') return setOpen(false);
    const to = {
      ArrowDown: Math.min(active + 1, last),
      ArrowUp: Math.max(active - 1, 0),
      Home: 0,
      End: last,
    }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      setActive(to);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(active);
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      const t = typed.current;
      t.text = (e.timeStamp - t.time < 700 ? t.text : '') + e.key.toLowerCase();
      t.time = e.timeStamp;
      const hit = options.findIndex((o) => o.label.toLowerCase().startsWith(t.text));
      if (hit >= 0) setActive(hit);
    }
  };

  return (
    <div ref={root} className="relative">
      <label id={`${id}-label`} htmlFor={id} className="wz-label">
        {label}
      </label>
      <button
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={`${id}-label ${id}`}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        disabled={!options.length}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        className="wz-input flex items-center justify-between gap-3 text-left"
      >
        <span className="truncate">{options[current]?.label ?? placeholder}</span>
        <ChevronDown
          className={`h-[18px] w-[18px] shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <ul id={listId} role="listbox" aria-labelledby={`${id}-label`} className="wz-list">
          {options.map((o, i) => (
            <li
              key={o.value}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={o.value === value}
              className={i === active ? 'on' : ''}
              onPointerEnter={() => setActive(i)}
              onClick={() => pick(i)}
            >
              <span className="truncate">{o.label}</span>
              {o.value === value && <Check className="h-[18px] w-[18px] shrink-0" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A value with a copy button; optionally rendered as a link. */
export function CopyField({
  label,
  value,
  href,
  hint,
}: {
  label: string;
  value: string;
  href?: string;
  hint?: string;
}): ReactElement {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };
  return (
    <div>
      <p className="wz-label">{label}</p>
      <div className="flex items-center gap-2 rounded-[18px] bg-well p-1.5 pl-4">
        {href ? (
          <a
            className="lnk min-w-0 flex-1 truncate font-mono text-[14px]"
            href={href}
            target="_blank"
            rel="noreferrer"
          >
            {value}
          </a>
        ) : (
          <code className="min-w-0 flex-1 truncate font-mono text-[14px]">{value}</code>
        )}
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? 'Copied' : `Copy ${label.toLowerCase()}`}
          className="btn sm"
        >
          {copied && <Check />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {hint && <p className="mt-2 text-[14px] text-mute">{hint}</p>}
    </div>
  );
}

/* ── rail: what is being installed, and the plan ────────────────── */

export const seconds = (n: number): string => (n === 1 ? '1 second' : `${n} seconds`);

type RailRow = { stepId: string; label: string; status: StepEvent['status'] | 'pending' };

function railRows(steps: StepEvent[], plan: { stepId: string; label: string }[]): RailRow[] {
  const seen = collapseSteps(steps);
  const byId = new Map(seen.map((s) => [s.stepId, s]));
  const rows: RailRow[] = plan.map((p) => ({
    ...p,
    status: byId.get(p.stepId)?.status ?? 'pending',
  }));
  for (const ev of seen) {
    if (!plan.some((p) => p.stepId === ev.stepId)) rows.push(ev);
  }
  return rows;
}

function StepMark({ status }: { status: RailRow['status'] }): ReactElement {
  const done = status === 'ok';
  return (
    <span className={`wz-mark ${status}`}>
      {done && <Check strokeWidth={3} />}
      {status === 'fail' && <X strokeWidth={3} />}
      {(status === 'start' || status === 'retry') && <Loader2 className="spin" strokeWidth={2.6} />}
    </span>
  );
}

/** Before a run every step waits; during it they tick off in place under a
 *  progress bar. On a phone only the bar and the count remain. */
export function WizardRail({
  name,
  sub,
  meta,
  plan,
  steps,
  running,
  finished,
  elapsed = 0,
}: {
  name: string;
  sub?: string;
  meta?: ReactNode;
  plan: { stepId: string; label: string }[];
  steps: StepEvent[];
  running: boolean;
  finished: boolean;
  elapsed?: number;
}): ReactElement {
  const rows = railRows(steps, plan);
  // A finished run is finished, even if this tab missed some of its events.
  const done = finished ? rows.length : rows.filter((r) => r.status === 'ok').length;
  const started = running || finished;
  return (
    <>
      <p className="truncate text-[19px] font-semibold tracking-tight">{name}</p>
      {sub && <p className="truncate text-[15px] text-mute">{sub}</p>}
      {meta && <div className="mt-2.5 text-[14px] text-mute">{meta}</div>}
      <p className={`mt-5 text-[14px] text-mute ${started ? '' : 'max-[900px]:hidden'}`}>
        {started ? `${done} of ${rows.length} steps done` : `${rows.length} steps`}
        {started && elapsed > 0 && `, ${seconds(elapsed)}`}
      </p>
      {started && (
        <div
          className="wz-bar"
          role="progressbar"
          aria-label="Progress"
          aria-valuemin={0}
          aria-valuemax={rows.length}
          aria-valuenow={done}
        >
          <i style={{ transform: `scaleX(${done / Math.max(rows.length, 1)})` }} />
        </div>
      )}
      <ol className="wz-plan">
        {rows.map((r) => {
          const status = finished ? 'ok' : r.status;
          return (
            <li key={r.stepId} className={status}>
              <StepMark status={status} />
              {r.label}
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** The step running now (or the last one seen), named as in the plan. */
export function currentStep(
  steps: StepEvent[],
  plan: { stepId: string; label: string }[]
): { label: string; detail?: string } {
  const rows = collapseSteps(steps);
  const step =
    [...rows].reverse().find((r) => r.status === 'start' || r.status === 'retry') ??
    rows[rows.length - 1];
  if (!step) return { label: 'Starting' };
  return {
    label: plan.find((p) => p.stepId === step.stepId)?.label ?? step.label,
    // A retry says what it is waiting for; other details are only for failures.
    detail: step.status === 'retry' ? step.detail : undefined,
  };
}

/* ── connect logic shared by every flow ─────────────────────────── */

export interface Connect {
  oauthEnabled: boolean;
  oauthSignedIn: boolean;
  cfEmail: string;
  token: string;
  setToken: (v: string) => void;
  tokenStatus: 'checking' | 'ok' | 'bad' | undefined;
  setTokenStatus: (v: 'checking' | 'ok' | 'bad' | undefined) => void;
  tokenDetail: string | undefined;
  accounts: Account[];
  accountId: string;
  setAccountId: (v: string) => void;
  installs: Install[];
  signInWithCloudflare: () => void;
  oauthError: string;
}

/**
 * Account connection: "Sign in with Cloudflare" (flow-aware return URL) or a
 * pasted API token, auto-verified into accounts + existing installs shortly
 * after typing stops - no extra clicks.
 */
export function useConnect(flow: Flow, sessionId: string | undefined): Connect {
  const [oauthEnabled, setOauthEnabled] = useState(false);
  const [oauthSignedIn, setOauthSignedIn] = useState(false);
  const [cfEmail, setCfEmail] = useState('');
  const [token, setToken] = useState('');
  const [tokenStatus, setTokenStatus] = useState<'checking' | 'ok' | 'bad' | undefined>();
  const [tokenDetail, setTokenDetail] = useState<string | undefined>();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [accountId, setAccountId] = useState('');
  const [installs, setInstalls] = useState<Install[]>([]);
  const [oauthError, setOauthError] = useState('');

  useEffect(() => {
    void fetch('/api/config')
      .then((r) => r.json() as Promise<{ oauthEnabled?: boolean }>)
      .then((cfg) => setOauthEnabled(Boolean(cfg.oauthEnabled)))
      .catch(() => undefined);
  }, []);

  const checkToken = async (t: string, session = sessionId): Promise<void> => {
    if (t.trim().length < 20 || !session) return;
    setTokenStatus('checking');
    try {
      const res = await fetch(`/api/deploy/instance/${session}/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiToken: t.trim() }),
      });
      const body = (await res.json()) as {
        data?: Account[];
        email?: string;
        installs?: Install[];
        error?: string;
      };
      if (res.ok && body.data && body.data.length > 0) {
        setAccounts(body.data);
        setAccountId((prev) => (body.data!.some((a) => a.id === prev) ? prev : body.data![0].id));
        setInstalls(body.installs ?? []);
        if (body.email) setCfEmail(body.email);
        setTokenStatus('ok');
        setTokenDetail(
          body.data.length === 1
            ? `Account: ${body.data[0].name}`
            : `${body.data.length} accounts available`
        );
      } else {
        setTokenStatus('bad');
        setTokenDetail(body.error ?? 'Token check failed');
      }
    } catch {
      setTokenStatus('bad');
      setTokenDetail('Could not reach the server. Check your connection and try again.');
    }
  };

  // Returning from the Cloudflare consent screen: the access token arrives in
  // the URL fragment (never sent to our server); an aborted sign-in arrives as
  // ?oauth_error=. Either way, scrub the URL immediately.
  useEffect(() => {
    if (!sessionId) return;
    const hashToken = new URLSearchParams(window.location.hash.slice(1)).get('cf_token');
    const err = new URLSearchParams(window.location.search).get('oauth_error');
    if (!hashToken && !err) return;
    window.history.replaceState(null, '', `/${flow}?instance=${encodeURIComponent(sessionId)}`);
    if (hashToken) {
      setToken(hashToken);
      setOauthSignedIn(true);
      void checkToken(hashToken, sessionId);
    } else {
      setOauthError(
        err === 'access_denied'
          ? 'Cloudflare sign-in was cancelled. Try again, or use a token instead.'
          : 'Cloudflare sign-in failed. Try again, or use a token instead.'
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Auto-verify a pasted token shortly after typing stops - no extra clicks.
  useEffect(() => {
    if (oauthSignedIn || tokenStatus !== undefined || token.trim().length < 20) return;
    const t = window.setTimeout(() => void checkToken(token), 600);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, tokenStatus, oauthSignedIn]);

  return {
    oauthEnabled,
    oauthSignedIn,
    cfEmail,
    token,
    setToken,
    tokenStatus,
    setTokenStatus,
    tokenDetail,
    accounts,
    accountId,
    setAccountId,
    installs,
    signInWithCloudflare: () => {
      window.location.href = `/api/deploy/oauth/start?instance=${encodeURIComponent(
        sessionId ?? ''
      )}&flow=${flow}`;
    },
    oauthError,
  };
}

/** Shared connect screen body: sign-in button / signed-in row / token field,
 *  and the account picker. Flow screens put it inside their own panel. */
export function ConnectSection({
  connect,
  onAccountChange,
}: {
  connect: Connect;
  onAccountChange?: (accountId: string) => void;
}): ReactElement {
  const c = connect;
  const [tokenOpen, setTokenOpen] = useState(false);
  const showToken = !c.oauthSignedIn && (!c.oauthEnabled || tokenOpen || c.token !== '');
  return (
    <div className="grid gap-6">
      {c.oauthSignedIn ? (
        <div className="flex items-center gap-4 rounded-[22px] border border-line p-4">
          <span className="wz-mark ok !h-10 !w-10">
            {c.tokenStatus === 'checking' ? (
              <Loader2 className="spin" />
            ) : (
              <Check strokeWidth={2.6} />
            )}
          </span>
          <p className="min-w-0 leading-snug" aria-live="polite">
            <b className="block break-words">
              {c.cfEmail ? `Signed in as ${c.cfEmail}` : 'Signed in to Cloudflare'}
            </b>
            <span className={`text-[15px] ${c.tokenStatus === 'bad' ? 'text-bad' : 'text-mute'}`}>
              {c.tokenStatus === 'checking' ? 'Checking access…' : c.tokenDetail}
            </span>
          </p>
        </div>
      ) : c.oauthEnabled ? (
        <div>
          <button type="button" onClick={c.signInWithCloudflare} className="btn d big">
            <Cloud />
            Sign in with Cloudflare
          </button>
          <p className="mt-3 text-[15px] text-mute">
            Cloudflare lists every permission. Approve once and you’re back here.{' '}
            {!showToken && (
              <button type="button" onClick={() => setTokenOpen(true)} className="lnk">
                Use a token instead
              </button>
            )}
          </p>
        </div>
      ) : null}
      {showToken && (
        <div>
          <TextField
            id="installer-token"
            label="Cloudflare API token"
            type="password"
            value={c.token}
            onChange={(e) => {
              c.setToken(e.target.value);
              c.setTokenStatus(undefined);
            }}
            placeholder="Paste the token here"
            invalid={c.tokenStatus === 'bad'}
            help={
              <span aria-live="polite">
                {c.tokenStatus === 'checking' ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="spin h-3.5 w-3.5" /> Checking access…
                  </span>
                ) : c.tokenStatus === 'ok' ? (
                  <span className="inline-flex items-center gap-1.5 font-semibold text-ok">
                    <Check className="h-4 w-4" /> {c.tokenDetail}
                  </span>
                ) : c.tokenStatus === 'bad' ? (
                  <>
                    {c.tokenDetail}
                    <span className="mt-1 block text-mute">
                      Make it again with the button below. Keep the permissions that are already
                      picked, add Email Sending: Edit, then copy the whole value.
                    </span>
                  </>
                ) : (
                  <>
                    The button below fills in most permissions. Add{' '}
                    <b className="text-ink">Email Sending: Edit</b> by hand before you create it.
                  </>
                )}
              </span>
            }
          />
          <a
            href={INSTALLER_TOKEN_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn sm mt-4"
          >
            Create a token
            <ExternalLink />
          </a>
        </div>
      )}
      {c.accounts.length > 1 && (
        <SelectField
          id="wizard-account"
          label="Cloudflare account"
          placeholder="No accounts"
          value={c.accountId}
          options={c.accounts.map((a) => ({ value: a.id, label: a.name }))}
          onChange={(v) => {
            c.setAccountId(v);
            onAccountChange?.(v);
          }}
        />
      )}
    </div>
  );
}
