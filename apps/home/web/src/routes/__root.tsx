import type { ReactElement } from 'react';
import { createRootRoute, Link, Outlet } from '@tanstack/react-router';
import { SiteChrome, usePageTitle } from '../site/chrome';

/** Routes own their chrome: site pages wrap themselves in SiteChrome; the
 *  deploy/update/destroy wizards render as full pages via WizardShell. */
export const Route = createRootRoute({
  component: Outlet,
  notFoundComponent: NotFound,
});

function NotFound(): ReactElement {
  usePageTitle('Page not found');
  return (
    <SiteChrome>
      <main className="shell py-28">
        <h1 className="text-5xl sm:text-7xl">Page not found</h1>
        <p className="mt-5 text-lg text-mute">Nothing lives at this address.</p>
        <Link to="/" className="btn d big mt-8">
          Go to the home page
        </Link>
      </main>
    </SiteChrome>
  );
}
