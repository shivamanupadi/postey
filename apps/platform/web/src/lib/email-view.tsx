/**
 * Inline email rendering for the Inbox - sanitized HTML in the page flow
 * (no iframe), with quoted reply history split out behind a Gmail-style
 * "show quoted text" toggle.
 *
 * Security model: bodies are hostile input. DOMPurify does the heavy
 * lifting; on top of it:
 *  - Remote images (src, srcset, background=) are held back until the
 *    reader asks for them, so opening mail doesn't confirm it was read.
 *  - Same-origin image URLs pass only when they came from our own cid:
 *    rewrite; a sender can't make the dashboard fire /api/ requests.
 *  - Inline styles lose url()/import tricks, and position/z-index, so a
 *    message can't pin content over the dashboard. .email-body also sets
 *    contain: paint, which clips anything that still tries.
 */
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import DOMPurify from 'dompurify';

/* Per-call state for the hook below. sanitize() is synchronous, so a
 * module-level slot is safe. */
let pass: { allowRemote: boolean; local: Set<string>; blocked: number } = {
  allowRemote: false,
  local: new Set(),
  blocked: 0,
};

const REMOTE = /^https?:/i;

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  // <area href> navigates like a link, so it opens in a new tab too - never
  // in the dashboard's own tab.
  if ((node.tagName === 'A' || node.tagName === 'AREA') && node.hasAttribute('href')) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
  if (node.hasAttribute?.('srcset')) node.removeAttribute('srcset');
  const bg = node.getAttribute?.('background');
  if (bg !== null && bg !== undefined && !(pass.allowRemote && REMOTE.test(bg))) {
    if (REMOTE.test(bg)) pass.blocked++;
    node.removeAttribute('background');
  }
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src') ?? '';
    const local = pass.local.has(src);
    const remote = REMOTE.test(src);
    if (!local && !/^data:image\//i.test(src) && !(remote && pass.allowRemote)) {
      if (remote) pass.blocked++;
      node.remove();
      return;
    }
    node.setAttribute('loading', 'lazy');
    node.setAttribute('referrerpolicy', 'no-referrer');
  }
  const style = node.getAttribute?.('style');
  if (style) {
    /* Anything that can fetch a resource drops the whole style: url() and
     * its siblings image-set(), image(), cross-fade(), element(), any
     * absolute URL (image-set accepts bare strings), and backslash escapes
     * (u\72l( spells url( past a plain pattern). */
    if (
      /url\s*\(|image-set|image\s*\(|cross-fade|element\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding|\/\/|\\/i.test(
        style
      )
    ) {
      node.removeAttribute('style');
    } else if (/(^|;)\s*(position|z-index)\s*:/i.test(style)) {
      node.setAttribute(
        'style',
        style
          .split(';')
          .filter((d) => !/^\s*(position|z-index)\s*:/i.test(d))
          .join(';')
      );
    }
  }
});

export function sanitize(
  html: string,
  opts: { allowRemote: boolean; local: Set<string> }
): { html: string; blocked: number } {
  pass = { ...opts, blocked: 0 };
  const out = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'style',
      'link',
      'form',
      'input',
      'button',
      'select',
      'textarea',
      'video',
      'audio',
      'picture',
      'source',
    ],
    FORBID_ATTR: ['class', 'id'],
    ALLOW_DATA_ATTR: false,
  });
  return { html: out, blocked: pass.blocked };
}

/* ── quoted-history detection ────────────────────────────────────── */

// Wrappers the major clients put reply history in. Everything from the
// first match to the end of the body is treated as history (Outlook's
// divRplyFwdMsg header div is followed by sibling content).
const QUOTE_SELECTOR = [
  'div.gmail_quote',
  'blockquote[type="cite"]',
  'div.yahoo_quoted',
  'div[id^="divRplyFwdMsg"]',
  'div.moz-cite-prefix',
].join(', ');

export type QuoteKind = 'quoted' | 'forwarded';

interface Split {
  main: string;
  quoted: string | null;
  kind: QuoteKind;
}

const FWD_INTRO = /^(-{2,}\s*)?(Begin forwarded message|Forwarded message)\b/i;
const FWD_HEAD = /^From:/i;

/**
 * Forwards from Apple Mail / Outlook carry no wrapper class - just an <hr>
 * (sometimes) and a bold "From: / Date: / To: / Subject:" header block.
 * Find the element that starts that block, then climb to the outermost
 * ancestor that ALSO starts with it, so the split lands on a block boundary
 * rather than inside a <b>.
 */
function findForwardStart(body: HTMLElement): Element | null {
  for (const el of Array.from(body.querySelectorAll('*'))) {
    if (el.tagName === 'BR' || el.tagName === 'HR') continue;
    const text = el.textContent?.trim() ?? '';
    const isIntro = FWD_INTRO.test(text);
    const isHead = FWD_HEAD.test(text) && /\bSubject:/i.test(text.slice(0, 600));
    if (!isIntro && !isHead) continue;
    // Skip huge wrappers: the whole message must not be just this block.
    let node: Element = el;
    while (
      node.parentElement &&
      node.parentElement !== body &&
      (node.parentElement.textContent?.trim() ?? '').startsWith(text.slice(0, 12))
    ) {
      node = node.parentElement;
    }
    return node;
  }
  return null;
}

function splitHtmlQuoted(html: string, cidMap?: Record<string, string>): Split {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // Inline images arrive as cid: references to MIME parts; point them at our
  // attachment route (the sanitizer would otherwise drop them).
  if (cidMap) {
    for (const img of Array.from(doc.querySelectorAll('img'))) {
      const src = img.getAttribute('src') ?? '';
      if (!src.toLowerCase().startsWith('cid:')) continue;
      const resolved = cidMap[src.slice(4).replace(/^<|>$/g, '')];
      if (resolved) img.setAttribute('src', resolved);
    }
  }
  let kind: QuoteKind = 'quoted';
  let hit: Element | null = doc.body.querySelector(QUOTE_SELECTOR);
  if (!hit) {
    hit = findForwardStart(doc.body);
    if (hit) kind = 'forwarded';
  }
  if (!hit) return { main: doc.body.innerHTML, quoted: null, kind };
  const full = doc.body.innerHTML; // cid-rewritten, pre-split
  const container = doc.createElement('div');
  // The <hr> Apple Mail draws above a forward belongs with the forward.
  if (hit.previousElementSibling?.tagName === 'HR') hit = hit.previousElementSibling;
  const parent = hit.parentNode;
  let node: Element | null = hit;
  while (node) {
    const next: Element | null = node.nextElementSibling;
    container.appendChild(node);
    node = next;
  }
  // The blank lines a client leaves above the history would otherwise sit
  // between the last real paragraph and the toggle.
  while (parent) {
    const tail = parent.lastChild;
    const blank =
      tail &&
      ((tail.nodeType === Node.TEXT_NODE && !tail.textContent?.trim()) || tail.nodeName === 'BR');
    if (!blank) break;
    tail.remove();
  }
  // A message that was nothing but history renders whole instead of empty.
  if (!doc.body.textContent?.trim() && !doc.body.querySelector('img')) {
    return { main: full, quoted: null, kind };
  }
  return { main: doc.body.innerHTML, quoted: container.innerHTML, kind };
}

const TEXT_MARKERS = [/^On\s.{4,160}\swrote:$/, /^-{2,}\s*Original Message\s*-{2,}$/i, /^_{8,}$/];

function splitTextQuoted(text: string): Split {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let kind: QuoteKind = 'quoted';
  let idx = lines.findIndex((l) => TEXT_MARKERS.some((re) => re.test(l.trim())));
  if (idx < 0) {
    // "Begin forwarded message:" / "---- Forwarded message ----", or a bare
    // From: header block with a Subject: line within the next few lines.
    idx = lines.findIndex(
      (l, i) =>
        FWD_INTRO.test(l.trim()) ||
        (FWD_HEAD.test(l.trim()) && lines.slice(i, i + 6).some((n) => /^Subject:/i.test(n.trim())))
    );
    if (idx >= 0) kind = 'forwarded';
  }
  if (idx < 0) idx = lines.findIndex((l) => l.startsWith('>'));
  if (idx < 0) return { main: text.trim(), quoted: null, kind };
  const main = lines.slice(0, idx).join('\n').trim();
  const quoted = lines
    .slice(idx)
    .map((l) => l.replace(/^\s*>\s?/, ''))
    .join('\n')
    .trim();
  return main ? { main, quoted: quoted || null, kind } : { main: text.trim(), quoted: null, kind };
}

/** Snippets stored before the inbound worker learned to strip history still
 *  carry "On … wrote:" tails; trim them client-side the same way. */
export function cleanSnippet(snippet: string | null): string | null {
  if (!snippet) return snippet;
  // Stored snippets are whitespace-collapsed, so the line markers have to be
  // found mid-string rather than at line starts.
  // Snippets are capped at 160 chars, so the "wrote:" tail may already be
  // gone: the "On <weekday>," / "On <day> <month>" opener is enough.
  const cut = snippet.search(
    /\s(On\s(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s|\d{1,2}\s[A-Z][a-z]{2})|-{2,}\s*Original Message|Begin forwarded message|-{2,}\s*Forwarded message|From:\s.{1,120}?\sSubject:)/i
  );
  if (cut <= 0) return snippet;
  return snippet.slice(0, cut).trim() || snippet;
}

/** Plain text with its web and email addresses made clickable. */
function linked(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let from = 0;
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>"]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi)) {
    // Punctuation after an address ends the sentence, not the address.
    const url = m[0].replace(/[.,;:!?'")\]]+$/, '');
    const web = /^https?:/i.test(url);
    out.push(
      text.slice(from, m.index),
      <a key={m.index} href={web ? url : `mailto:${url}`} target="_blank" rel="noopener noreferrer">
        {url}
      </a>
    );
    from = m.index + url.length;
  }
  out.push(text.slice(from));
  return out;
}

/* ── component ───────────────────────────────────────────────────── */

type Prepared =
  | { kind: 'html'; main: string; quoted: string | null; quoteKind: QuoteKind; blocked: number }
  | { kind: 'text'; main: string; quoted: string | null; quoteKind: QuoteKind }
  | { kind: 'empty' };

function prepare(
  html: string | null,
  text: string | null,
  cidMap: Record<string, string> | undefined,
  allowRemote: boolean
): Prepared {
  if (html) {
    const { main, quoted, kind } = splitHtmlQuoted(html, cidMap);
    const opts = { allowRemote, local: new Set(Object.values(cidMap ?? {})) };
    const m = sanitize(main, opts);
    const q = quoted ? sanitize(quoted, opts) : null;
    return {
      kind: 'html',
      main: m.html,
      quoted: q?.html ?? null,
      quoteKind: kind,
      blocked: m.blocked + (q?.blocked ?? 0),
    };
  }
  if (text?.trim()) {
    const { main, quoted, kind } = splitTextQuoted(text);
    return { kind: 'text', main, quoted, quoteKind: kind };
  }
  return { kind: 'empty' };
}

export function EmailBody({
  html,
  text,
  cidMap,
}: {
  html: string | null;
  text: string | null;
  /** contentId → same-origin attachment URL, for inline (cid:) images. */
  cidMap?: Record<string, string>;
}): ReactElement {
  const [showQuoted, setShowQuoted] = useState(false);
  const [showImages, setShowImages] = useState(false);
  const body = useMemo(
    () => prepare(html, text, cidMap, showImages),
    [html, text, cidMap, showImages]
  );

  if (body.kind === 'empty') {
    return <p className="text-mute">This email has no text.</p>;
  }

  return (
    <div>
      {body.kind === 'html' && body.blocked > 0 && !showImages && (
        <p className="mb-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[14px] bg-well px-4 py-2.5 text-sm text-mute">
          Pictures are hidden, so the sender can’t tell you opened this.
          <button type="button" onClick={() => setShowImages(true)} className="k-link text-ink">
            Show pictures
          </button>
        </p>
      )}
      <div className={`overflow-x-auto ${body.kind === 'html' ? 'email-sheet' : ''}`}>
        {body.kind === 'html' ? (
          <div className="email-body" dangerouslySetInnerHTML={{ __html: body.main }} />
        ) : (
          <pre className="email-body whitespace-pre-wrap font-sans">{linked(body.main)}</pre>
        )}
      </div>

      {body.quoted && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowQuoted((s) => !s)}
            aria-expanded={showQuoted}
            className="k-chip"
          >
            {showQuoted ? 'Hide' : 'Show'}{' '}
            {body.quoteKind === 'forwarded' ? 'forwarded email' : 'earlier email'}
          </button>
          {showQuoted && (
            <div className="mt-3 overflow-x-auto border-l-[3px] border-line pl-4">
              {body.kind === 'html' ? (
                <div className="email-body" dangerouslySetInnerHTML={{ __html: body.quoted }} />
              ) : (
                <pre className="email-body whitespace-pre-wrap font-sans text-mute">
                  {linked(body.quoted)}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
