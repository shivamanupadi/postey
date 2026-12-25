/** Marketing-site chrome (sticky nav + footer) for content pages. Wizard
 *  routes render without this - they use WizardShell instead. */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import { Menu, X } from 'lucide-react';
import { track } from './track';

/** Sets the tab title for a page and puts the site's back when it leaves. */
export function usePageTitle(title: string): void {
  useEffect(() => {
    const previous = document.title;
    document.title = `${title} · Postey`;
    return () => {
      document.title = previous;
    };
  }, [title]);
}

export const GITHUB_URL = 'https://github.com/shivamanupadi/postey';

const NAV: { to: '/' | '/docs' | '/changelog'; hash?: string; label: string }[] = [
  { to: '/', hash: 'inbox', label: 'Mailbox' },
  { to: '/', hash: 'team', label: 'Team' },
  { to: '/', hash: 'send', label: 'Sending API' },
  { to: '/', hash: 'agents', label: 'AI agents' },
  { to: '/', hash: 'pricing', label: 'Pricing' },
  { to: '/docs', label: 'Docs' },
  { to: '/changelog', label: 'Changelog' },
];

export function Wordmark(): ReactElement {
  return (
    <span className="text-[21px] font-semibold tracking-tight">
      postey<span className="text-[#ff9a8a]">.</span>
    </span>
  );
}

/** The envelope: the one drawing the brand panels share. */
export function EnvelopeArt({ className = '' }: { className?: string }): ReactElement {
  return (
    <svg viewBox="0 0 260 210" aria-hidden="true" className={className}>
      <path
        d="M20 96 130 18l110 78v90a18 18 0 0 1-18 18H38a18 18 0 0 1-18-18Z"
        fill="color-mix(in oklab,var(--p) 62%,#141416)"
      />
      <g transform="rotate(-5 130 90)">
        <rect x="50" y="26" width="160" height="150" rx="14" fill="#fff" />
        <rect x="70" y="50" width="62" height="11" rx="5.5" fill="#141416" />
        <rect x="70" y="74" width="120" height="8" rx="4" fill="#dcdce0" />
        <rect x="70" y="91" width="104" height="8" rx="4" fill="#dcdce0" />
      </g>
      <path
        d="M20 100l98 66a22 22 0 0 0 24 0l98-66v86a18 18 0 0 1-18 18H38a18 18 0 0 1-18-18Z"
        fill="color-mix(in oklab,var(--p) 84%,#141416)"
      />
    </svg>
  );
}

export function SiteChrome({ children }: { children: ReactNode }): ReactElement {
  const [menuOpen, setMenuOpen] = useState(false);
  // A route change (Docs, Changelog) closes the menu
  const { pathname } = useLocation();
  useEffect(() => setMenuOpen(false), [pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const links = NAV.map((n) => (
    <Link
      key={n.label}
      to={n.to}
      hash={n.hash}
      activeOptions={{ includeHash: true }}
      onClick={() => setMenuOpen(false)}
    >
      {n.label}
    </Link>
  ));

  return (
    <>
      <a
        href="#content"
        className="btn d fixed left-3 top-3 z-[70] -translate-y-24 focus:translate-y-0"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-50 bg-paper">
        <div className="shell flex h-[72px] items-center gap-8">
          <Link to="/" className="flex items-center gap-2.5" aria-label="Postey home">
            <img src="/logo.svg" alt="" width="28" height="28" />
            <Wordmark />
          </Link>
          <nav aria-label="Main" className="site-nav hidden items-center gap-6 lg:flex">
            {links}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <a
              href={GITHUB_URL}
              onClick={() => track('github_click', { where: 'header' })}
              className="btn quiet !hidden sm:!inline-flex"
            >
              GitHub
            </a>
            <Link
              to="/deploy"
              onClick={() => track('cta_deploy_click', { where: 'header' })}
              className="btn d"
            >
              Set up Postey
            </Link>
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              className="btn quiet !w-11 !p-0 lg:!hidden"
            >
              {menuOpen ? <X /> : <Menu />}
            </button>
          </div>
        </div>
        {menuOpen && (
          <div className="absolute inset-x-0 top-full border-y border-line bg-paper lg:hidden">
            <nav
              id="mobile-nav"
              aria-label="Main"
              className="shell grid py-3 text-lg font-medium [&_a]:py-2.5"
            >
              {links}
              <a href={GITHUB_URL} onClick={() => track('github_click', { where: 'header' })}>
                GitHub
              </a>
            </nav>
          </div>
        )}
      </header>

      <div id="content">{children}</div>

      <footer className="px-3 pb-3 pt-24">
        <div className="dk rounded-[36px] px-6 pb-8 pt-14 sm:px-12 sm:pt-20">
          <div className="mx-auto max-w-[1240px]">
            <div className="flex flex-wrap items-end justify-between gap-8">
              <h2 className="max-w-[11em] text-[clamp(40px,6.4vw,88px)]">
                Set up Postey in five minutes.
              </h2>
              <Link
                to="/deploy"
                onClick={() => track('cta_deploy_click', { where: 'footer' })}
                className="btn p big"
              >
                Set up Postey
              </Link>
            </div>
            <div className="mt-20 flex flex-wrap items-center justify-between gap-x-10 gap-y-5 border-t border-line pt-7 text-[15px] text-mute">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="flex items-center gap-2.5 text-ink">
                  <img src="/logo-dark.svg" alt="" width="26" height="26" />
                  <Wordmark />
                </span>
                MIT licensed. Built on Cloudflare Email Service.
              </span>
              <span className="flex flex-wrap gap-x-6 gap-y-3 [&_a:hover]:text-ink [&_a]:transition-colors">
                <Link to="/docs">Docs</Link>
                <Link to="/docs" hash="api">
                  API
                </Link>
                <Link to="/changelog">Changelog</Link>
                <Link to="/docs" hash="security">
                  Security
                </Link>
                <a href={GITHUB_URL} onClick={() => track('github_click', { where: 'footer' })}>
                  GitHub
                </a>
                <a
                  href="mailto:hello@postey.app"
                  onClick={() => track('contact_click', { where: 'footer' })}
                >
                  hello@postey.app
                </a>
                <a href="https://traks.dev" target="_blank" rel="noreferrer">
                  Traks
                </a>
              </span>
            </div>
          </div>
        </div>
      </footer>
    </>
  );
}
