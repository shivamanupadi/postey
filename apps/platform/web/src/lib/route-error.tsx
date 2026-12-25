import type { ReactElement } from 'react';
import { Link, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { Search, Sparkles, TriangleAlert, WifiOff } from 'lucide-react';
import { Button, Empty, Mono, Page, buttonLook } from './ui';

/** A lazy page file that's gone - the instance was updated while this tab
 *  was open, and the old build's chunks were replaced. */
export const isStaleChunk = (error: unknown): boolean =>
  error instanceof Error &&
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i.test(
    error.message
  );

const RELOAD_KEY = 'postey:stale-chunk-reload';

/** Reloads once to pick up the new build. A second failure within a
 *  minute is a real problem, so it surfaces instead of looping. */
export function reloadForNewBuild(): boolean {
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0;
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    /* storage blocked: still try once */
  }
  window.location.reload();
  return true;
}

/** Shown in place of a page that threw while rendering or loading. The
 *  sidebar stays, so the rest of Postey is one click away. */
export function RouteError({ error, reset }: ErrorComponentProps): ReactElement {
  const router = useRouter();
  const stale = isStaleChunk(error);
  const offline = !navigator.onLine;
  const home = (
    <Link to="/" {...buttonLook({ variant: 'plain' })}>
      Go to the start page
    </Link>
  );
  if (stale && !offline) {
    return (
      <Page>
        <Empty
          icon={<Sparkles />}
          title="Postey was updated"
          action={
            <span className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => window.location.reload()}>Reload</Button>
              {home}
            </span>
          }
        >
          Reload to get the new version.
        </Empty>
      </Page>
    );
  }
  return (
    <Page>
      <Empty
        icon={offline ? <WifiOff /> : <TriangleAlert />}
        title={offline ? 'You’re offline' : 'This page didn’t load'}
        action={
          <span className="flex flex-wrap justify-center gap-2">
            <Button
              onClick={() => {
                // A page file that failed to load is only asked for again
                // after a reload.
                if (stale) return window.location.reload();
                reset();
                void router.invalidate();
              }}
            >
              Try again
            </Button>
            {home}
          </span>
        }
      >
        {offline ? (
          'Check your connection, then try again.'
        ) : (
          <>
            The rest of Postey still works.
            <Mono className="mt-2 block">
              {error instanceof Error ? error.message : String(error)}
            </Mono>
          </>
        )}
      </Empty>
    </Page>
  );
}

export function RouteNotFound(): ReactElement {
  return (
    <Page>
      <Empty
        icon={<Search />}
        title="This page doesn’t exist"
        action={
          <Link to="/" {...buttonLook()}>
            Go to the start page
          </Link>
        }
      >
        The link may be old.
      </Empty>
    </Page>
  );
}
