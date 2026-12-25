import type { ReactElement, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { EnvelopeArt, Wordmark } from '@/lib/art';
import { changelogUrl } from '@/lib/instance';

/* The pages before sign-in (sign in, first-time setup, invite and reset
 * links) share one layout: the form on the left, and on the right a Melon
 * panel that says what this is or what comes next. */

export interface PanelItem {
  /** An icon, or a step number. */
  mark: LucideIcon | number;
  title: string;
  text: string;
}

export function AuthShell({
  title,
  sub,
  foot,
  panel,
  children,
}: {
  title: string;
  sub?: ReactNode;
  /** A line before the links at the bottom. */
  foot?: ReactNode;
  panel: { title: string; items: PanelItem[] };
  children?: ReactNode;
}): ReactElement {
  return (
    <div className="min-h-dvh bg-paper text-ink min-[901px]:grid min-[901px]:grid-cols-2">
      <main className="flex flex-col px-6 pb-6 pt-4 max-[900px]:min-h-[560px]">
        <div className="px-3 py-2">
          <Wordmark />
        </div>
        <div className="k-page m-auto w-full !max-w-[400px] py-8">
          <h1 className="text-balance text-[38px] !tracking-[-0.05em] sm:text-[44px]">{title}</h1>
          {sub && <div className="mt-2.5 text-mute [overflow-wrap:anywhere]">{sub}</div>}
          {children && <div className="mt-6">{children}</div>}
        </div>
        {/* No version here: before sign-in it would tell anyone which release
            this instance runs. */}
        <footer className="flex flex-wrap items-center gap-x-5 gap-y-1 px-3 text-sm text-mute">
          {foot && <span className="mr-auto">{foot}</span>}
          <a
            href="https://postey.app/docs"
            target="_blank"
            rel="noreferrer"
            className="hover:text-ink"
          >
            Docs
          </a>
          <a href={changelogUrl} target="_blank" rel="noreferrer" className="hover:text-ink">
            Release notes
          </a>
        </footer>
      </main>
      <aside className="k-melon relative m-4 flex flex-col justify-end overflow-hidden rounded-[32px] p-7 max-[900px]:mt-0 min-[901px]:min-h-[560px] min-[901px]:p-11">
        <EnvelopeArt className="absolute right-11 top-11 w-[min(46%,270px)] max-[900px]:hidden" />
        <h2 className="mb-7 max-w-[11em] text-balance text-[clamp(32px,3.6vw,52px)] !font-semibold !leading-[1.02] !tracking-[-0.05em]">
          {panel.title}
        </h2>
        <ul>
          {panel.items.map(({ mark: Mark, title: name, text }) => (
            <li key={name} className="flex gap-[15px] border-t border-line py-[13px]">
              {typeof Mark === 'number' ? (
                <span className="grid h-7 w-7 flex-none place-items-center rounded-full bg-ink text-sm font-[650] text-inv">
                  {Mark}
                </span>
              ) : (
                <Mark aria-hidden className="mt-0.5 h-[21px] w-[21px]" />
              )}
              <div>
                <b>{name}</b>
                <p className="text-mute">{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

/** The size fields and the button have on these pages. */
export const authField = '!h-12 !rounded-2xl';
