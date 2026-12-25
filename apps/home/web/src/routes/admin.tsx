import { useEffect, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { Loader2, RefreshCw } from 'lucide-react';
import { Wordmark } from '../site/chrome';

export const Route = createFileRoute('/admin')({
  component: AdminPage,
});

/**
 * Operator-only registry stats, the UI over GET /api/admin/instances. Hidden
 * like the endpoint itself: nothing links here, and a wrong key looks exactly
 * like a 404. The key is sent as a Bearer header (never a query param) and
 * kept only in sessionStorage - closing the tab forgets it.
 */

interface AdminInstance {
  instanceName: string | null;
  apiUrl: string | null;
  sendUrl: string | null;
  domain: string | null;
  version: string | null;
  createdAt: number;
  updatedAt: number;
}

interface AdminFailure {
  instanceName: string | null;
  step: string | null;
  detail: string | null;
  error: string | null;
  updatedAt: number;
}

interface AdminStats {
  generatedAt: number;
  live: number;
  accounts: number;
  newLast7d: number;
  newLast30d: number;
  byStatus: Record<string, number>;
  byVersion: Record<string, number>;
  instances?: AdminInstance[];
  failed?: AdminFailure[];
}

const STORAGE_KEY = 'postey:admin-key';
const BAD_KEY = 'bad-key';

const readStoredKey = (): string => {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
};

const storeKey = (key: string): void => {
  try {
    if (key) sessionStorage.setItem(STORAGE_KEY, key);
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Private-mode storage failures just mean re-entering the key next visit.
  }
};

async function fetchStats(key: string): Promise<AdminStats> {
  const res = await fetch('/api/admin/instances?detail=1', {
    headers: { Authorization: `Bearer ${key}` },
  });
  if (res.status === 404) throw new Error(BAD_KEY);
  if (!res.ok) throw new Error(`stats fetch failed (${res.status})`);
  return (await res.json()) as AdminStats;
}

/** Descending semver-ish sort; non-numeric versions ("unknown") sink last. */
const byVersionDesc = (a: string, b: string): number => {
  const parse = (v: string): number[] | null => {
    const parts = v.split('.').map(Number);
    return parts.length && parts.every((n) => Number.isFinite(n)) ? parts : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return pa ? -1 : pb ? 1 : a.localeCompare(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

const ago = (ms: number): string => {
  const delta = Date.now() - ms;
  if (!Number.isFinite(delta) || delta < 0) return '';
  const mins = Math.floor(delta / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 45) return `${days}d ago`;
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

function AdminPage(): ReactElement {
  const [key, setKey] = useState(readStoredKey);
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'bad-key' | 'error'>(
    key ? 'loading' : 'idle'
  );
  const load = (useKey: string): void => {
    setState('loading');
    fetchStats(useKey)
      .then((s) => {
        setStats(s);
        setState('idle');
      })
      .catch((err) => {
        setStats(null);
        setState(err instanceof Error && err.message === BAD_KEY ? 'bad-key' : 'error');
      });
  };

  // A remembered key (same tab) signs back in automatically.
  useEffect(() => {
    if (readStoredKey()) load(readStoredKey());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signIn = (entered: string): void => {
    storeKey(entered);
    setKey(entered);
    load(entered);
  };
  const signOut = (): void => {
    storeKey('');
    setKey('');
    setStats(null);
    setState('idle');
  };

  return (
    <div className="auto-dark min-h-screen">
      <div className="mx-auto max-w-[1080px] px-4 pb-16 sm:px-8">
        <header className="flex h-[76px] items-center gap-2">
          <a href="/" aria-label="Back to postey.app" className="mr-auto flex items-center gap-2.5">
            <img src="/logo.svg" alt="" width="28" height="28" />
            <Wordmark />
          </a>
          {stats && (
            <>
              <button type="button" onClick={() => load(key)} className="btn sm">
                <RefreshCw className={state === 'loading' ? 'spin' : ''} />
                Refresh
              </button>
              <button type="button" onClick={signOut} className="btn sm">
                Sign out
              </button>
            </>
          )}
        </header>
        <main>
          {stats ? (
            <Dashboard stats={stats} />
          ) : (
            <KeyGate
              onSubmit={signIn}
              checking={state === 'loading'}
              error={
                state === 'bad-key'
                  ? 'That key was not accepted.'
                  : state === 'error'
                    ? 'Could not reach the server. Check your connection and try again.'
                    : undefined
              }
            />
          )}
        </main>
      </div>
    </div>
  );
}

function KeyGate({
  onSubmit,
  checking,
  error,
}: {
  onSubmit: (key: string) => void;
  checking: boolean;
  error?: string;
}): ReactElement {
  const [entered, setEntered] = useState('');
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const key = entered.trim();
    if (key) onSubmit(key);
  };
  return (
    <form onSubmit={submit} className="mx-auto mt-[14vh] max-w-[400px]">
      <h1 className="text-[44px]">Operator</h1>
      <p className="mt-2 text-mute">Every Postey set up from postey.app.</p>
      <label htmlFor="admin-key" className="mb-2 mt-8 block text-[15px] font-semibold">
        Admin key
      </label>
      <input
        id="admin-key"
        type="password"
        autoFocus
        autoComplete="off"
        value={entered}
        onChange={(e) => setEntered(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'admin-error' : undefined}
        className="h-[50px] w-full rounded-2xl border border-edge bg-card px-4 focus-visible:border-ink focus-visible:outline-1 focus-visible:outline-offset-0"
      />
      {error && (
        <p id="admin-error" role="alert" className="mt-2 text-[15px] text-bad">
          {error}
        </p>
      )}
      <button type="submit" disabled={!entered.trim() || checking} className="btn p mt-5">
        {checking && <Loader2 className="spin" />}
        Sign in
      </button>
    </form>
  );
}

function Dashboard({ stats }: { stats: AdminStats }): ReactElement {
  const versions = Object.entries(stats.byVersion).sort(([a], [b]) => byVersionDesc(a, b));
  const latest = versions.find(([v]) => v !== 'unknown')?.[0];
  const maxVersionCount = Math.max(1, ...versions.map(([, n]) => n));
  const instances = stats.instances ?? [];
  const failed = stats.failed ?? [];

  return (
    <>
      <h1 className="mt-6 text-[clamp(36px,4.8vw,56px)]">Installs</h1>
      <p className="mt-2 text-mute">Updated {ago(stats.generatedAt)}</p>

      <dl className="col mt-8 grid grid-cols-2 gap-x-6 gap-y-7 rounded-[28px] p-7 sm:grid-cols-4">
        {(
          [
            ['Running', stats.live],
            ['Accounts', stats.accounts],
            ['New in 7 days', stats.newLast7d],
            ['New in 30 days', stats.newLast30d],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse">
            <dt className="mt-1 text-mute">{label}</dt>
            <dd className="text-[46px] font-semibold tabular-nums leading-none tracking-[-0.05em]">
              {value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <Panel title="Versions">
          {versions.length === 0 ? (
            <Empty>Nothing is running yet.</Empty>
          ) : (
            <ul className="grid gap-1.5">
              {versions.map(([version, n]) => (
                <li
                  key={version}
                  className="relative flex h-10 items-center justify-between overflow-hidden rounded-xl px-3.5"
                >
                  <span
                    aria-hidden
                    className="absolute inset-0 origin-left bg-well"
                    style={{ transform: `scaleX(${n / maxVersionCount})` }}
                  />
                  <span className="relative flex items-center gap-2.5">
                    {version === 'unknown' ? 'Unknown' : `v${version}`}
                    {version === latest && <span className="tag p">Newest</span>}
                  </span>
                  <b className="relative tabular-nums">{n}</b>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Setups by status">
          <ul className="grid gap-1.5">
            {Object.entries(stats.byStatus)
              .sort(([, a], [, b]) => b - a)
              .map(([status, n]) => (
                <li key={status} className="flex h-10 items-center justify-between">
                  <span className={`tag ${STATUS_TONE[status] ?? ''}`}>
                    {STATUS_LABEL[status] ?? status}
                  </span>
                  <b className="tabular-nums">{n}</b>
                </li>
              ))}
          </ul>
          <p className="mt-3 text-[14px] text-mute">Unfinished setups are cleared every night.</p>
        </Panel>
      </div>

      <Panel title={`Running installs (${instances.length})`} className="mt-3">
        {instances.length === 0 ? (
          <Empty>Nothing is running yet.</Empty>
        ) : (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Running installs">
            <table className="w-full whitespace-nowrap text-left text-[15px]">
              <thead className="text-[14px] text-mute">
                <tr>
                  {['Name', 'Version', 'Domain', 'Dashboard', 'Set up'].map((h) => (
                    <th key={h} className="py-2.5 pr-6 font-semibold last:pr-0 last:text-right">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {instances.map((inst, i) => (
                  <tr
                    key={`${inst.instanceName ?? 'unnamed'}-${i}`}
                    className="border-t border-line"
                  >
                    <td className="py-3.5 pr-6 font-semibold">{inst.instanceName ?? 'No name'}</td>
                    <td className={`py-3.5 pr-6 ${inst.version === latest ? '' : 'text-mute'}`}>
                      {inst.version ? `v${inst.version}` : 'Unknown'}
                    </td>
                    <td className="max-w-[220px] truncate py-3.5 pr-6">{inst.domain ?? 'None'}</td>
                    <td className="max-w-[260px] truncate py-3.5 pr-6">
                      {inst.apiUrl ? (
                        <a
                          href={inst.apiUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="lnk"
                        >
                          {inst.apiUrl.replace('https://', '')}
                        </a>
                      ) : (
                        'None'
                      )}
                    </td>
                    <td className="py-3.5 text-right tabular-nums text-mute">
                      {ago(inst.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {failed.length > 0 && (
        <Panel title={`Failed setups (${failed.length})`} className="mt-3">
          <ul>
            {failed.map((f, i) => (
              <li
                key={`${f.instanceName ?? 'unnamed'}-${i}`}
                className="border-t border-line py-3.5 first:border-t-0"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <b>{f.instanceName ?? 'No name yet'}</b>
                  <span className="shrink-0 text-[14px] text-mute">{ago(f.updatedAt)}</span>
                </div>
                <p className="mt-1 text-[15px] text-mute [overflow-wrap:anywhere]">
                  {f.step && <span className="font-semibold text-ink">{f.step}: </span>}
                  {f.detail ?? f.error ?? 'No detail recorded.'}
                </p>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}

const STATUS_LABEL: Record<string, string> = {
  ready: 'Running',
  failed: 'Failed',
  destroyed: 'Destroyed',
  new: 'Not finished',
  deploying: 'Setting up',
};

const STATUS_TONE: Record<string, string> = {
  ready: 'ok',
  failed: 'bad',
  new: 'warn',
  deploying: 'p',
};

function Panel({
  title,
  children,
  className = '',
}: {
  title: string;
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <section className={`min-w-0 rounded-[28px] border border-line bg-card p-6 ${className}`}>
      <h2 className="mb-4 text-[20px]">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }): ReactElement {
  return <p className="text-mute">{children}</p>;
}
