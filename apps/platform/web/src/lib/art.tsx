import type { ReactElement } from 'react';

/** The logo with "postey." after it. The logo has its own dark version. */
export function Wordmark({ size = 31 }: { size?: number }): ReactElement {
  return (
    <span
      className="inline-flex items-center gap-[9px] font-extrabold leading-none tracking-[-0.05em] text-ink"
      style={{ fontSize: size * 0.68 }}
    >
      <img src="/logo.svg" alt="" width={size} height={size} className="dark:hidden" />
      <img src="/logo-dark.svg" alt="" width={size} height={size} className="hidden dark:block" />
      <span>
        postey<span className="text-[#ff9a8a]">.</span>
      </span>
    </span>
  );
}

/** The open envelope on a Melon panel. Size and place it with `className`. */
export function EnvelopeArt({ className = '' }: { className?: string }): ReactElement {
  return (
    <svg viewBox="0 0 260 210" aria-hidden="true" className={`rotate-[4deg] ${className}`}>
      <path
        d="M20 96 130 18l110 78v90a18 18 0 0 1-18 18H38a18 18 0 0 1-18-18Z"
        fill="color-mix(in oklab,var(--p) 62%,#141416)"
      />
      <g transform="rotate(-5 130 90)">
        <g className="k-letter">
          <rect x="50" y="26" width="160" height="150" rx="14" fill="#fff" />
          <rect x="70" y="50" width="62" height="11" rx="5.5" fill="#141416" />
          <rect x="70" y="74" width="120" height="8" rx="4" fill="#dcdce0" />
          <rect x="70" y="91" width="104" height="8" rx="4" fill="#dcdce0" />
        </g>
      </g>
      <path
        d="M20 100l98 66a22 22 0 0 0 24 0l98-66v86a18 18 0 0 1-18 18H38a18 18 0 0 1-18-18Z"
        fill="color-mix(in oklab,var(--p) 84%,#141416)"
      />
    </svg>
  );
}
