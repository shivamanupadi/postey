/**
 * The small pieces of a domain's setup instructions: click paths, values,
 * and the box that shows a step as clicks or as commands.
 */
import { useSyncExternalStore, type ReactElement, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { CodeBlock, Mono, Seg, Tag, buttonLook } from '@/lib/ui';
import { cfLogin } from './cloudflare';
import type { Lane } from './model';

export const LaneBadge = ({ lane }: { lane: Lane }): ReactElement => (
  <Tag tone={lane.tone} live={lane.live}>
    {lane.label}
  </Tag>
);

/* ── pieces of an instruction ────────────────────────────────────────── */

/** A button or field name as Cloudflare labels it. */
export const Ui = ({ children }: { children: ReactNode }): ReactElement => <b>{children}</b>;

/** A value to pick or type. */
export const Val = ({ children }: { children: ReactNode }): ReactElement => (
  <Mono className="rounded-[7px] bg-card px-1.5 py-0.5 [overflow-wrap:anywhere]">{children}</Mono>
);

export const WorkerName = ({ name }: { name: string | null }): ReactElement => (
  <Val>{name ?? 'your …-inbound Worker'}</Val>
);

/** What to click, in order. */
export const Clicks = ({ items }: { items: ReactNode[] }): ReactElement => (
  <ol className="grid list-decimal gap-1.5 pl-5">
    {items.map((item, i) => (
      <li key={i}>{item}</li>
    ))}
  </ol>
);

/** One command, with a line about it above. */
export const Command = ({ text, about }: { text: string; about?: ReactNode }): ReactElement => (
  <div className="min-w-0">
    {about && <p className="mb-2">{about}</p>}
    <CodeBlock code={text} />
  </div>
);

/** A page in the Cloudflare dashboard, in a new tab. */
export const OpenLink = ({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}): ReactElement => (
  <a
    href={href}
    target="_blank"
    rel="noreferrer"
    {...buttonLook({ variant: 'plain' })}
    className="k-btn w-fit max-w-full"
  >
    <span className="truncate">{children}</span>
    <ExternalLink aria-hidden />
  </a>
);

/** A second way to do the same step, folded away. */
export const Alternative = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement => (
  <details className="group">
    <summary className="w-fit text-mute transition-colors hover:text-ink">{label}</summary>
    <div className="k-rise mt-3 grid grid-cols-[minmax(0,1fr)] gap-3">{children}</div>
  </details>
);

/* ── dashboard or terminal ───────────────────────────────────────────────
 * Every Cloudflare step can be done by clicking through the dashboard or by
 * pasting a command. The choice is one per browser, shared by every step,
 * so picking Terminal once shows commands everywhere. */

type Via = 'dashboard' | 'terminal';

const VIA_KEY = 'postey.setup-via';
const viaListeners = new Set<() => void>();

function readVia(): Via {
  try {
    return localStorage.getItem(VIA_KEY) === 'terminal' ? 'terminal' : 'dashboard';
  } catch {
    return 'dashboard';
  }
}

let via: Via = readVia();

function setVia(next: Via): void {
  via = next;
  try {
    localStorage.setItem(VIA_KEY, next);
  } catch {
    // Private windows: the choice lasts until reload.
  }
  viaListeners.forEach((l) => l());
}

function useVia(): Via {
  return useSyncExternalStore(
    (l) => {
      viaListeners.add(l);
      return () => viaListeners.delete(l);
    },
    () => via
  );
}

/** One step, as clicks or as commands. */
export function Ways({
  dashboard,
  terminal,
}: {
  dashboard: ReactNode;
  terminal: ReactNode;
}): ReactElement {
  const current = useVia();
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3.5 rounded-[20px] bg-well p-4">
      <Seg
        label="Show steps for"
        size="sm"
        options={[
          { value: 'dashboard', label: 'Dashboard' },
          { value: 'terminal', label: 'Terminal' },
        ]}
        value={current}
        onChange={setVia}
      />
      <div key={current} className="k-rise grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3.5">
        {current === 'terminal' ? (
          <>
            {terminal}
            <p className="text-mute">
              First time? Sign in once with <Val>{cfLogin}</Val>. This is Cloudflare’s own CLI, in
              beta.
            </p>
          </>
        ) : (
          dashboard
        )}
      </div>
    </div>
  );
}
