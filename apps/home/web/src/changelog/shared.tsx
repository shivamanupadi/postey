import { useEffect, useState, type ReactElement } from 'react';

/**
 * Release notes as published by installer/upload-release.mjs from
 * CHANGELOG.md (see installer/changelog.mjs for the shape). Bullets are plain
 * text with `code` spans; nothing else is rendered as markup.
 */
export interface ReleaseEntry {
  version: string;
  date: string;
  sections: Record<'added' | 'changed' | 'fixed' | 'breaking', string[]>;
}

export const SECTION_ORDER: {
  key: keyof ReleaseEntry['sections'];
  label: string;
  tone: string;
}[] = [
  { key: 'breaking', label: 'Breaking', tone: 'bad' },
  { key: 'added', label: 'Added', tone: 'ok' },
  { key: 'changed', label: 'Changed', tone: '' },
  { key: 'fixed', label: 'Fixed', tone: 'p' },
];

/** Fetches the published changelog once; `null` while loading, `[]` when none is published.
 *  Cache-busted: the endpoint is edge-cached for five minutes, and a release
 *  page that lags a release by five minutes reads as broken. */
export function useChangelog(): ReleaseEntry[] | null {
  const [entries, setEntries] = useState<ReleaseEntry[] | null>(null);
  useEffect(() => {
    void fetch(`/api/deploy/changelog?bust=${Date.now()}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ data: ReleaseEntry[] }>) : { data: [] }))
      .then(({ data }) => setEntries(Array.isArray(data) ? data : []))
      .catch(() => setEntries([]));
  }, []);
  return entries;
}

/** Numeric semver compare: negative when a < b. Non-numeric parts sort as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number(n) || 0);
  const pb = b.split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Entries newer than `from` (exclusive) up to and including `to`. */
export function entriesBetween(
  entries: ReleaseEntry[],
  from: string | undefined,
  to: string | undefined
): ReleaseEntry[] {
  return entries.filter(
    (e) =>
      (!from || compareVersions(e.version, from) > 0) &&
      (!to || compareVersions(e.version, to) <= 0)
  );
}

export function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });
}

/** Renders a bullet's `code` spans as <code>; everything else is text. */
export function Bullet({ text }: { text: string }): ReactElement {
  const parts = text.split(/(`[^`]+`)/g).filter(Boolean);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith('`') && part.endsWith('`') ? (
          <code
            key={i}
            className="rounded-md bg-well px-1.5 py-0.5 font-mono text-[0.88em] text-ink [overflow-wrap:anywhere]"
          >
            {part.slice(1, -1)}
          </code>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

/** What changed in one version: a labelled list per section. */
export function ReleaseSections({ entry }: { entry: ReleaseEntry }): ReactElement {
  return (
    <div className="grid gap-5">
      {SECTION_ORDER.filter((s) => entry.sections[s.key]?.length).map((s) => (
        <div key={s.key}>
          <span className={`tag ${s.tone}`}>{s.label}</span>
          <ul className="mt-3 grid list-disc gap-2 pl-5 leading-relaxed text-mute marker:text-edge">
            {entry.sections[s.key].map((b, i) => (
              <li key={i}>
                <Bullet text={b} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** One version's notes, for the update wizard. */
export function ReleaseNotes({ entry }: { entry: ReleaseEntry }): ReactElement {
  return (
    <article className="text-[15px]">
      <p className="mb-3 flex items-baseline gap-3">
        <b>v{entry.version}</b>
        <time dateTime={entry.date} className="text-mute">
          {formatDate(entry.date)}
        </time>
      </p>
      <ReleaseSections entry={entry} />
    </article>
  );
}
