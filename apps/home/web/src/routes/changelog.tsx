import type { ReactElement } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { SiteChrome, usePageTitle } from '../site/chrome';
import { formatDate, ReleaseSections, useChangelog, type ReleaseEntry } from '../changelog/shared';

export const Route = createFileRoute('/changelog')({
  component: ChangelogPage,
});

/**
 * Every published platform release, newest first: version and date pinned on
 * the left, what changed on the right. Same data as the notes on /update; this
 * is the shareable, linkable version.
 */
function ChangelogPage(): ReactElement {
  usePageTitle('Changelog');
  const entries = useChangelog();
  return (
    <SiteChrome>
      <main className="shell min-h-[70vh] pt-10 sm:pt-16">
        <h1 className="text-[clamp(52px,8vw,112px)] !tracking-[-0.055em]">Changelog</h1>
        <p className="mt-6 max-w-[36em] text-[19px] leading-relaxed text-mute">
          What your Postey gets when it updates. Install the newest version from the{' '}
          <Link to="/update" className="lnk">
            update wizard
          </Link>
          .
        </p>

        {entries === null && <p className="mt-14 text-mute">Loading release notes…</p>}
        {entries?.length === 0 && (
          <p className="mt-14 rounded-[22px] bg-well px-6 py-5 text-mute">
            The release notes couldn’t be loaded, or none are published yet.
          </p>
        )}
        {entries && entries.length > 0 && (
          <ol className="mt-14">
            {entries.map((entry, i) => (
              <Release key={entry.version} entry={entry} latest={i === 0} />
            ))}
          </ol>
        )}
      </main>
    </SiteChrome>
  );
}

function Release({ entry, latest }: { entry: ReleaseEntry; latest: boolean }): ReactElement {
  return (
    <li
      id={`v${entry.version}`}
      className="release grid gap-x-14 gap-y-6 border-t border-line py-10 md:grid-cols-[230px_minmax(0,1fr)]"
    >
      <div className="self-start md:sticky md:top-24">
        <h2 className="flex items-center gap-3 text-[32px]">
          <a href={`#v${entry.version}`} className="hover:underline hover:underline-offset-4">
            v{entry.version}
          </a>
          {latest && <span className="tag p !tracking-normal">Newest</span>}
        </h2>
        <time dateTime={entry.date} className="mt-2 block text-mute">
          {formatDate(entry.date)}
        </time>
      </div>
      <div className="max-w-[720px]">
        <ReleaseSections entry={entry} />
      </div>
    </li>
  );
}
