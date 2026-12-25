/**
 * The dashboard's building blocks. Everything a page is drawn with is here:
 * buttons, fields, tables, dialogs, menus, toasts. Colours and sizes live in
 * styles/index.css as `k-*` classes over the tokens at its top.
 *
 * Anything that floats (dialog, drawer, menu, dropdown, toast) sits in the
 * browser's top layer, so no parent can clip it or cover it.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Copy,
  Eye,
  EyeOff,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react';
import { STATUS_COLORS } from './api';

/* ── Escape: the newest open layer gets it ───────────────────────────── */

const layers: { onEscape: () => void }[] = [];
let escapeBound = false;
function bindEscape(): void {
  if (escapeBound) return;
  escapeBound = true;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || layers.length === 0) return;
    e.preventDefault();
    layers[layers.length - 1].onEscape();
  });
}

/** Registers an Escape handler while `active`; the newest one wins. */
export function useEscapeLayer(active: boolean, onEscape: () => void): void {
  const handler = useRef(onEscape);
  handler.current = onEscape;
  useEffect(() => {
    if (!active) return;
    bindEscape();
    const layer = { onEscape: () => handler.current() };
    layers.push(layer);
    return () => {
      const i = layers.indexOf(layer);
      if (i >= 0) layers.splice(i, 1);
    };
  }, [active]);
}

/** True while a dialog, drawer, menu or dropdown is open. Page shortcuts
 *  should do nothing then. */
export const isLayerOpen = (): boolean => layers.length > 0;

/* ── leaving: a closed layer fades out after React has removed it ────── */

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

/** Copies `el` as it looks now and returns a function that plays the copy
 *  out. Called while React unmounts, so closing never waits for motion. */
function ghostOf(el: HTMLElement, kind: 'dialog' | 'drawer' | 'pop'): () => void {
  if (calm.matches || !HTMLElement.prototype.showPopover) return () => undefined;
  const box = el.getBoundingClientRect();
  const copy = el.cloneNode(true) as HTMLElement;
  copy.removeAttribute('popover');
  copy.querySelectorAll('[id],[name]').forEach((n) => {
    n.removeAttribute('id');
    n.removeAttribute('name');
  });
  // A copied frame would load its document again.
  copy.querySelectorAll('iframe').forEach((f) => f.removeAttribute('srcdoc'));
  const scrolled = el.querySelector('.k-dialog-body')?.scrollTop ?? el.scrollTop;
  Object.assign(copy.style, {
    position: 'fixed',
    margin: '0',
    inset: 'auto',
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    maxHeight: 'none',
    transition: 'none',
  });
  return () => {
    const wrap = document.createElement('div');
    wrap.className = 'k-ghost';
    wrap.popover = 'manual';
    wrap.inert = true;
    const scrim = document.createElement('div');
    scrim.style.cssText = 'position:absolute;inset:0;background:#0007';
    if (kind !== 'pop') wrap.append(scrim);
    wrap.append(copy);
    document.body.append(wrap);
    wrap.showPopover();
    (copy.querySelector('.k-dialog-body') ?? copy).scrollTop = scrolled;
    const out: PropertyIndexedKeyframes =
      kind === 'drawer'
        ? { transform: 'translateX(100%)' }
        : {
            opacity: 0,
            transform: kind === 'pop' ? 'scale(0.98)' : 'translateY(8px) scale(0.985)',
          };
    const timing = {
      duration: kind === 'pop' ? 120 : 160,
      easing: 'ease-in',
      fill: 'forwards',
    } as const;
    scrim.animate({ opacity: 0 }, timing);
    copy.animate(out, timing).onfinish = () => wrap.remove();
  };
}

/** Where focus goes back to when one layer closes as the next one opens. */
let handover: HTMLElement | null = null;

/** Opens `ref` while mounted, returns focus and plays it out after. */
function useTopLayer(
  ref: RefObject<HTMLElement | null>,
  kind: 'dialog' | 'drawer' | 'pop',
  open: (el: HTMLElement) => void
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const active = document.activeElement as HTMLElement | null;
    const before = active && active !== document.body ? active : handover;
    open(el);
    return () => {
      const play = ghostOf(el, kind);
      handover = before;
      queueMicrotask(() => {
        handover = null;
        if (el.isConnected) return; // StrictMode's rehearsal, not a real close
        play();
        const now = document.activeElement;
        if (before?.isConnected && (!now || now === document.body))
          before.focus({ preventScroll: true });
      });
    };
  }, []);
}

/** A floating part must live inside the open dialog it came from: the
 *  browser makes everything outside that dialog unreachable. */
const hostOf = (anchor: Element | null): Element =>
  anchor?.closest('dialog[open], [popover]') ?? document.body;

/* ── buttons ─────────────────────────────────────────────────────────── */

export type ButtonVariant = 'primary' | 'plain' | 'dark' | 'danger' | 'delete' | 'ghost';
interface ButtonLook {
  /** primary: Melon, one per view. plain: outlined. dark: on a Melon panel.
   *  danger: red text. delete: solid red, only to confirm. */
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
}

/** The same look for something that isn't a <button>:
 *  `<Link {...buttonLook({ variant: 'primary' })}>`. */
export const buttonLook = ({ variant = 'primary', size = 'md' }: ButtonLook = {}): {
  className: string;
  'data-v': string;
  'data-s': string;
} => ({ className: 'k-btn', 'data-v': variant, 'data-s': size });

/** A pill button. Icons inside size themselves. */
export function Button({
  variant,
  size,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> &
  ButtonLook & { ref?: RefObject<HTMLButtonElement | null> }): ReactElement {
  const look = buttonLook({ variant, size });
  return <button type="button" {...props} {...look} className={`k-btn ${className}`} />;
}

/** A round button with only an icon; `label` is its name and tooltip. */
export function IconButton({
  label,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  ref?: RefObject<HTMLButtonElement | null>;
}): ReactElement {
  return (
    <button
      type="button"
      title={label}
      {...props}
      aria-label={label}
      className={`k-icon ${className}`}
    />
  );
}

/** An underlined button in a line of text. */
export function TextButton({
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>): ReactElement {
  return <button type="button" {...props} className={`k-link ${className}`} />;
}

/* ── chips, segments, tags ───────────────────────────────────────────── */

/** A filter that is on or off, with an optional count. */
export function Chip({
  active,
  onClick,
  label,
  count,
  icon,
}: {
  active: boolean;
  onClick: () => void;
  label: ReactNode;
  count?: number;
  icon?: ReactNode;
}): ReactElement {
  return (
    <button type="button" className="k-chip" aria-pressed={active} onClick={onClick}>
      {icon}
      {label}
      {count !== undefined && <span className="tabular-nums opacity-65">{count}</span>}
    </button>
  );
}

export interface SegOption<T extends string> {
  value: T;
  label: ReactNode;
  count?: number;
}

/** One of a few, side by side; the marker slides to the choice. */
export function Seg<T extends string>({
  options,
  value,
  onChange,
  label,
  size = 'md',
}: {
  options: readonly (T | SegOption<T>)[];
  value: T;
  onChange: (v: T) => void;
  /** What is being chosen, for screen readers. */
  label?: string;
  size?: 'sm' | 'md';
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const last = useRef<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const thumb = root.current?.querySelector<HTMLElement>('.k-thumb');
    const button = thumb?.parentElement;
    if (!thumb || !button) return;
    const now = { left: button.offsetLeft, width: button.offsetWidth };
    const from = last.current;
    last.current = now;
    if (!from || calm.matches || from.left === now.left) return;
    thumb.animate(
      {
        transform: [
          `translateX(${from.left - now.left}px) scaleX(${from.width / now.width})`,
          'none',
        ],
      },
      { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    );
  }, [value]);
  return (
    <div ref={root} role="group" aria-label={label} className="k-seg relative" data-s={size}>
      {options.map((o) => {
        const opt: SegOption<T> = typeof o === 'string' ? { value: o, label: o } : o;
        const on = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(opt.value)}
          >
            {on && <span className="k-thumb" />}
            {opt.label}
            {opt.count !== undefined && (
              <span className="font-medium tabular-nums opacity-65">{opt.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export type TagTone = 'ok' | 'warn' | 'bad' | 'plain';

/** A small pill with a word in it. `live` adds a pulsing dot. */
export function Tag({
  tone = 'plain',
  live,
  children,
}: {
  tone?: TagTone;
  live?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <span className="k-tag" data-t={tone}>
      {live && <span className="k-pulse" />}
      {children}
    </span>
  );
}

const STATUS_WORDS: Record<string, string> = {
  deferred: 'Delayed',
  partial: 'Partly delivered',
  canceled: 'Cancelled',
};

/** An email status as people read it: "Delivered", "Partly delivered". */
export const statusWord = (status: string): string => {
  const word = STATUS_WORDS[status] ?? status.replaceAll('_', ' ');
  return word.charAt(0).toUpperCase() + word.slice(1);
};

/** The status of an email or a delivery, in its colour. */
export function StatusTag({ status }: { status: string }): ReactElement {
  const look = STATUS_COLORS[status] ?? '';
  const tone = /ok/.test(look)
    ? 'ok'
    : /warn/.test(look)
      ? 'warn'
      : /bad/.test(look)
        ? 'bad'
        : 'plain';
  return <Tag tone={tone}>{statusWord(status)}</Tag>;
}

/* ── page parts ──────────────────────────────────────────────────────── */

/** A page's column. The shell around it gives the padding. */
export const Page = ({ children }: { children: ReactNode }): ReactElement => (
  <div className="k-page">{children}</div>
);

/** A page's title, one line about it, and its buttons on the right. */
export function PageHead({
  back,
  title,
  sub,
  action,
}: {
  /** A small button above the title that goes up a level. */
  back?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  action?: ReactNode;
}): ReactElement {
  return (
    <header className="mb-7">
      {back && <div className="mb-4">{back}</div>}
      <div className="flex flex-wrap items-end gap-x-5 gap-y-4">
        <div className="min-w-0 flex-[1_1_300px]">
          <h1 className="text-[clamp(34px,3.6vw,46px)] [overflow-wrap:anywhere]">{title}</h1>
          {sub && <div className="mt-[9px] max-w-[58ch] text-[16.5px] text-mute">{sub}</div>}
        </div>
        {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
      </div>
    </header>
  );
}

/** An outlined box, with an optional title row. */
export function Card({
  title,
  sub,
  action,
  className = '',
  children,
}: {
  title?: ReactNode;
  sub?: ReactNode;
  action?: ReactNode;
  className?: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <section className={`k-card ${className}`}>
      {(title || action) && (
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="min-w-0 flex-1">{title}</h2>
          {action}
        </div>
      )}
      {sub && <p className="mt-0.5 text-mute">{sub}</p>}
      {children}
    </section>
  );
}

/** The full Melon panel. At most one per view. */
export const Panel = ({
  className = '',
  children,
}: {
  className?: string;
  children: ReactNode;
}): ReactElement => <section className={`k-melon k-panel ${className}`}>{children}</section>;

/** A table in a card. It scrolls sideways when it doesn't fit. */
export function Table({
  head,
  children,
  foot,
}: {
  head: ReactNode[];
  children: ReactNode;
  /** A row under the table: counts, "Load more". */
  foot?: ReactNode;
}): ReactElement {
  return (
    <div className="k-table">
      <table>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
      {foot && <div className="k-foot">{foot}</div>}
    </div>
  );
}

/** A table that hasn't loaded yet. */
export const TableSkeleton = ({ rows = 4 }: { rows?: number }): ReactElement => (
  <div className="k-table" aria-busy="true" aria-label="Loading">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="flex items-center gap-4 px-[22px] py-[17px]">
        <Skeleton className="h-3.5" style={{ width: `${[34, 26, 31, 22, 28][i % 5]}%` }} />
        <span className="flex-1" />
        <Skeleton className="h-3.5 w-16" />
        <Skeleton className="h-3.5 w-20 max-sm:hidden" />
      </div>
    ))}
  </div>
);

/** Nothing here, and what to do about it. With `error` it says what failed
 *  instead: a request that failed must never look like an empty list. */
export function Empty({
  icon,
  title,
  children,
  action,
  error,
  onRetry,
}: {
  icon?: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  error?: unknown;
  onRetry?: () => void;
}): ReactElement {
  const failed = Boolean(error);
  const sign = failed ? <TriangleAlert /> : icon;
  const act = failed ? onRetry && <Button onClick={onRetry}>Try again</Button> : action;
  return (
    <div
      role={failed ? 'alert' : undefined}
      className="k-rise flex flex-col items-center rounded-[26px] border border-line bg-card px-6 py-14 text-center"
    >
      {sign && (
        <Tile size={64} className="mb-4">
          {sign}
        </Tile>
      )}
      {(failed || title) && <h2>{failed ? 'This didn’t load' : title}</h2>}
      <div className="mt-1.5 max-w-[44ch] text-mute [overflow-wrap:anywhere]">
        {failed ? errorText(error) : children}
      </div>
      {act && <div className="mt-[18px]">{act}</div>}
    </div>
  );
}

/** A grey bar where something is loading; size it with classes. */
export const Skeleton = ({
  className = '',
  style,
}: {
  className?: string;
  style?: CSSProperties;
}): ReactElement => <span aria-hidden style={style} className={`k-skeleton ${className}`} />;

const NOTE_ICON = { bad: CircleAlert, warn: TriangleAlert, good: CircleCheck } as const;

/** A sentence that matters, on its own tint. Without a tone it's just grey. */
export function Note({
  tone,
  className = '',
  children,
}: {
  tone?: keyof typeof NOTE_ICON;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const Icon = tone && NOTE_ICON[tone];
  return (
    <div
      role={tone === 'bad' ? 'alert' : tone === 'good' ? 'status' : undefined}
      className={`k-note ${className}`}
      data-t={tone}
    >
      {Icon && <Icon aria-hidden />}
      <div>{children}</div>
    </div>
  );
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Whatever a request failed with, or nothing. */
export const ErrorNote = ({
  error,
  className,
}: {
  error: unknown;
  className?: string;
}): ReactElement | null =>
  error ? (
    <Note tone="bad" className={className}>
      {errorText(error)}
    </Note>
  ) : null;

/** Facts, one per line: name on the left, value on the right. */
export const KV = ({
  rows,
  className = '',
}: {
  rows: (readonly [ReactNode, ReactNode] | null | false)[];
  className?: string;
}): ReactElement => (
  <dl className={`k-kv ${className}`}>
    {rows.map(
      (row, i) =>
        row && (
          <div key={i}>
            <dt>{row[0]}</dt>
            <dd>{row[1]}</dd>
          </div>
        )
    )}
  </dl>
);

/** Something you can do, what it does, and its button on the right. */
export const ActionRow = ({
  title,
  text,
  children,
}: {
  title: ReactNode;
  text?: ReactNode;
  children: ReactNode;
}): ReactElement => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line py-3.5 last:border-b-0">
    <div className="min-w-0 flex-[1_1_220px]">
      <b>{title}</b>
      {text && <p className="text-mute">{text}</p>}
    </div>
    {children}
  </div>
);

/** One of a few big choices, with an icon and a sentence. Put them in a
 *  `role="radiogroup"`. */
export const ChoiceCard = ({
  icon,
  title,
  text,
  selected,
  onSelect,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  selected: boolean;
  onSelect: () => void;
}): ReactElement => (
  <button
    type="button"
    role="radio"
    aria-checked={selected}
    onClick={onSelect}
    className={`flex items-start gap-3 rounded-[18px] border-[1.5px] p-3.5 text-left transition-colors ${
      selected ? 'border-ink' : 'border-line hover:border-edge'
    }`}
  >
    <Tile>{icon}</Tile>
    <span>
      <b className="block">{title}</b>
      <span className="text-sm text-mute">{text}</span>
    </span>
  </button>
);

/** Addresses, keys, names of things: text to read letter by letter. */
export const Mono = ({
  className = '',
  children,
}: {
  className?: string;
  children: ReactNode;
}): ReactElement => <span className={`k-mono ${className}`}>{children}</span>;

/* ── copying ─────────────────────────────────────────────────────────── */

/** Copy to the clipboard with a short "copied" state. If the browser
 *  refuses, the state doesn't change, so nothing claims a copy that didn't
 *  happen. */
export function useCopy(): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = (text: string): void => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };
  return { copied, copy };
}

/** A button that copies `text`, or what `text()` resolves to. */
export function CopyButton({
  text,
  label = 'Copy',
  variant = 'plain',
  size = 'sm',
}: {
  text: string | (() => Promise<string | null>);
  label?: string;
} & ButtonLook): ReactElement {
  const { copied, copy } = useCopy();
  const run = async (): Promise<void> => {
    const value = typeof text === 'string' ? text : await text();
    if (value) copy(value);
  };
  return (
    <Button variant={variant} size={size} onClick={() => void run()}>
      {copied ? <Check /> : <Copy />}
      {copied ? 'Copied' : label}
    </Button>
  );
}

/** One value with its Copy button. `children` adds buttons before it. */
export const CopyLine = ({
  text,
  shown = text,
  children,
  className = '',
}: {
  text: string;
  /** What to show when it isn't the text itself. */
  shown?: ReactNode;
  children?: ReactNode;
  className?: string;
}): ReactElement => (
  <div className={`k-copyline ${className}`}>
    <code className="k-mono">{shown}</code>
    {children}
    <CopyButton text={text} />
  </div>
);

/** Code or a command, with Copy on a row of its own. Long lines scroll. */
export function CodeBlock({
  code,
  title,
  className = '',
  height,
}: {
  code: string;
  /** A few words on the left of the Copy row. */
  title?: ReactNode;
  className?: string;
  /** Scrolls past this, e.g. "440px". */
  height?: string;
}): ReactElement {
  const { copied, copy } = useCopy();
  return (
    <div className={`k-code ${className}`}>
      <div>
        <span>{title}</span>
        <button type="button" onClick={() => copy(code)}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre tabIndex={0} style={{ maxHeight: height }}>
        {code}
      </pre>
    </div>
  );
}

/* ── people and things ───────────────────────────────────────────────── */

const PASTELS = [
  '#ffd0c7',
  '#ffd9b3',
  '#f6e3a1',
  '#cfe3bd',
  '#b9e4d3',
  '#c3def0',
  '#d2d8fb',
  '#ddd3f7',
  '#f8d0e0',
];

/** Someone's initials on a colour that is always theirs. Give the address
 *  as `seed` so a changed name keeps its colour. */
export function Avatar({
  name,
  seed = name,
  size = 40,
}: {
  name: string;
  seed?: string;
  size?: number;
}): ReactElement {
  let h = 5381;
  for (const c of seed.toLowerCase()) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  // An address goes by the part before the @.
  const words = (name.includes('@') ? name.split('@')[0]! : name)
    .split(/[\s._+-]+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
  const initials = words
    .slice(0, 2)
    .map((w) => [...w.replace(/^[^\p{L}\p{N}]+/u, '')][0] ?? '')
    .join('')
    .toUpperCase();
  const style = { '--s': `${size}px`, background: PASTELS[h % PASTELS.length] } as CSSProperties;
  return (
    <span aria-hidden className="k-avatar" style={style}>
      {initials || '?'}
    </span>
  );
}

/** An icon on a rounded grey square. */
export const Tile = ({
  size = 40,
  className = '',
  children,
}: {
  size?: number;
  className?: string;
  children: ReactNode;
}): ReactElement => (
  <span
    aria-hidden
    className={`k-tile ${className}`}
    style={{ '--s': `${size}px` } as CSSProperties}
  >
    {children}
  </span>
);

/* ── form fields ─────────────────────────────────────────────────────── */

interface FieldInfo {
  id: string;
  hint: string | undefined;
  invalid: boolean;
}
const FieldContext = createContext<FieldInfo | null>(null);

/** A label, one control, and a hint or an error under it. The Input,
 *  Textarea, PasswordInput or Dropdown inside picks up the label by itself. */
export function Field({
  label,
  hint,
  error,
  className = '',
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}): ReactElement {
  const id = useId();
  const under = error || hint;
  return (
    <div className={className}>
      <label id={`${id}-label`} htmlFor={id} className="mb-[7px] block w-fit font-semibold">
        {label}
      </label>
      <FieldContext.Provider
        value={{ id, hint: under ? `${id}-hint` : undefined, invalid: Boolean(error) }}
      >
        {children}
      </FieldContext.Provider>
      {under && (
        <div
          id={`${id}-hint`}
          role={error ? 'alert' : undefined}
          className={`mt-[7px] text-sm ${error ? 'font-medium text-bad' : 'text-mute'}`}
        >
          {under}
        </div>
      )}
    </div>
  );
}

const useFieldProps = (): {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
} => {
  const f = useContext(FieldContext);
  return f ? { id: f.id, 'aria-describedby': f.hint, 'aria-invalid': f.invalid || undefined } : {};
};

/** A text field. */
export function Input({
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  ref?: RefObject<HTMLInputElement | null>;
}): ReactElement {
  return <input {...useFieldProps()} {...props} className={`k-input ${className}`} />;
}

/** A text field of several lines. */
export function Textarea({
  className = '',
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  ref?: RefObject<HTMLTextAreaElement | null>;
}): ReactElement {
  return <textarea {...useFieldProps()} {...props} className={`k-input ${className}`} />;
}

/** A password with a button to show it. */
export function PasswordInput({
  className = '',
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>): ReactElement {
  const [shown, setShown] = useState(false);
  return (
    <span className="relative block">
      <Input {...props} type={shown ? 'text' : 'password'} className={`pr-12 ${className}`} />
      <IconButton
        label={shown ? 'Hide password' : 'Show password'}
        onClick={() => setShown((s) => !s)}
        className="absolute right-1.5 top-1/2 -mt-[18px]"
      >
        {shown ? <EyeOff /> : <Eye />}
      </IconButton>
    </span>
  );
}

/** A rounded search box. `value` is what is typed; wait for a pause before
 *  searching. */
export function SearchInput({
  value,
  onChange,
  placeholder,
  className = '',
}: {
  value: string;
  onChange: (v: string) => void;
  /** Also its name for screen readers. */
  placeholder: string;
  className?: string;
}): ReactElement {
  return (
    <span className={`relative block ${className}`}>
      <Search
        aria-hidden
        className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-mute"
      />
      <input
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="k-input !h-[38px] !rounded-[19px] !pl-10 pointer-fine:!text-sm [&::-webkit-search-cancel-button]:hidden"
      />
    </span>
  );
}

type CheckProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'type'> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
};

/** A tick box. With `children` the whole line is the label. */
export function Checkbox({
  checked,
  onChange,
  indeterminate = false,
  children,
  className = '',
  ...props
}: CheckProps & { indeterminate?: boolean }): ReactElement {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  const box = (
    <input
      {...props}
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className={`k-check ${children ? '' : className}`}
    />
  );
  if (!children) return box;
  return (
    <label className={`flex cursor-pointer items-center gap-[11px] font-medium ${className}`}>
      {box}
      {children}
    </label>
  );
}

/** One of several; give the group one `name`. */
export const Radio = ({
  checked,
  onChange,
  className = '',
  ...props
}: CheckProps): ReactElement => (
  <input
    {...props}
    type="radio"
    checked={checked}
    onChange={(e) => onChange(e.target.checked)}
    className={`k-check ${className}`}
  />
);

/** On or off, right away. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label: string;
  disabled?: boolean;
}): ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="k-switch"
    />
  );
}

/* ── popover, dropdown, menu ─────────────────────────────────────────── */

/** A box next to `anchor`: below it, or above when there's no room. Closes
 *  on Escape, a click elsewhere, or when the page scrolls. */
export function Popover({
  anchor,
  onClose,
  align = 'start',
  matchWidth = false,
  className = '',
  children,
  ...aria
}: {
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Which edge of the anchor it lines up with. */
  align?: 'start' | 'end';
  matchWidth?: boolean;
  className?: string;
  children: ReactNode;
  role?: string;
  'aria-label'?: string;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEscapeLayer(true, onClose);

  useTopLayer(ref, 'pop', (el) => {
    const a = anchor.current?.getBoundingClientRect();
    if (!a) return;
    if (matchWidth) el.style.minWidth = `${a.width}px`;
    el.showPopover?.();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const below = vh - a.bottom - 16;
    const above = a.top - 16;
    const up = el.scrollHeight > below && above > below;
    el.toggleAttribute('data-up', up);
    el.style.maxHeight = `${Math.min(up ? above : below, 460)}px`;
    if (up) el.style.bottom = `${vh - a.top + 6}px`;
    else el.style.top = `${a.bottom + 6}px`;
    const want = align === 'end' ? a.right - el.offsetWidth : a.left;
    el.style.left = `${Math.max(10, Math.min(want, vw - el.offsetWidth - 10))}px`;
  });

  useEffect(() => {
    const inside = (e: Event): boolean => {
      const t = e.target as Node;
      return Boolean(ref.current?.contains(t) || anchor.current?.contains(t));
    };
    const onDown = (e: Event): void => {
      if (!inside(e)) close.current();
    };
    const onMove = (e: Event): void => {
      // Its own list scrolling is fine; so is a scroll that can't move the anchor.
      if (e.target instanceof Element && !e.target.contains(anchor.current)) return;
      close.current();
    };
    const onResize = (): void => close.current();
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor]);

  return createPortal(
    <div
      {...aria}
      ref={ref}
      popover="manual"
      tabIndex={-1}
      className={`k-pop ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    hostOf(anchor.current)
  );
}

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  /** A few words on the right: a count, a domain. */
  hint?: string;
}

/** Choose one from a list. Arrow keys, Home, End and typing the first
 *  letters all work, like the system control it stands in for. */
export function Dropdown<T extends string>({
  label,
  value,
  options,
  onChange,
  full = false,
  disabled,
  placeholder = 'Choose',
}: {
  /** What it chooses, when no Field names it. */
  label?: string;
  value: T;
  options: DropdownOption<T>[];
  onChange: (v: T) => void;
  /** As wide as its container, for forms. Without it, a small pill. */
  full?: boolean;
  disabled?: boolean;
  placeholder?: string;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const uid = useId();
  const field = useFieldProps();
  const chosen = options.findIndex((o) => o.value === value);
  const close = useCallback(() => setOpen(false), []);

  const show = (): void => {
    setAt(Math.max(0, chosen));
    setOpen(true);
  };
  const pick = (i: number): void => {
    const o = options[i];
    setOpen(false);
    trigger.current?.focus();
    if (o && o.value !== value) onChange(o.value);
  };
  useEffect(() => {
    if (open) list.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (open) document.getElementById(`${uid}-${at}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, at, uid]);

  const onKey = (e: React.KeyboardEvent): void => {
    const last = options.length - 1;
    const move: Record<string, number> = {
      ArrowDown: Math.min(at + 1, last),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: last,
    };
    const now = Date.now();
    if (e.key in move) setAt(move[e.key]!);
    else if (e.key === 'Enter' || (e.key === ' ' && now - typed.current.at > 700)) pick(at);
    else if (e.key === 'Tab') close();
    else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const text = (now - typed.current.at > 700 ? '' : typed.current.text) + e.key.toLowerCase();
      typed.current = { text, at: now };
      // The same letter again steps through its matches.
      const again = [...text].every((c) => c === text[0]);
      const from = again ? at + 1 : at;
      const find = again ? text[0]! : text;
      const hit = options
        .map((_, i) => (from + i) % options.length)
        .find((i) => options[i]!.label.toLowerCase().startsWith(find));
      if (hit !== undefined) setAt(hit);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <button
        {...field}
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={field.id ? `${field.id}-label ${uid}-value` : undefined}
        aria-label={field.id ? undefined : label && `${label}: ${options[chosen]?.label ?? ''}`}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          show();
        }}
        className="k-input k-dropdown"
        data-pill={full ? undefined : ''}
      >
        <span id={`${uid}-value`} className="min-w-0 flex-1 truncate">
          {options[chosen]?.label ?? <span className="text-mute">{placeholder}</span>}
        </span>
        <ChevronDown aria-hidden />
      </button>
      {open && (
        <Popover anchor={trigger} onClose={close} matchWidth>
          <div
            ref={list}
            role="listbox"
            tabIndex={-1}
            aria-label={label ?? 'Options'}
            aria-activedescendant={`${uid}-${at}`}
            onKeyDown={onKey}
            className="outline-none"
          >
            {options.map((o, i) => (
              <div
                key={o.value}
                id={`${uid}-${i}`}
                role="option"
                aria-selected={i === chosen}
                data-active={i === at ? '' : undefined}
                onPointerMove={() => i !== at && setAt(i)}
                onClick={() => pick(i)}
                className="k-option"
              >
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {o.hint && <span className="text-[13.5px] font-medium text-mute">{o.hint}</span>}
                {i === chosen && <Check aria-hidden />}
              </div>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}

export type MenuItem =
  | {
      label: ReactNode;
      icon?: ReactNode;
      /** On the right: a shortcut, a date. */
      hint?: ReactNode;
      onSelect?: () => void;
      /** Opens in a new tab instead of calling onSelect. */
      href?: string;
      tone?: 'bad';
      checked?: boolean;
      disabled?: boolean;
    }
  | 'line'
  | { heading: ReactNode };

/** A button that opens a list of actions. `trigger` gets the props to put on
 *  the button. Falsy items are left out. */
export function Menu({
  label,
  trigger,
  items,
  align,
}: {
  label: string;
  trigger: (props: {
    ref: RefObject<HTMLButtonElement | null>;
    onClick: () => void;
    'aria-haspopup': 'menu';
    'aria-expanded': boolean;
  }) => ReactNode;
  items: (MenuItem | false | null | undefined)[];
  align?: 'start' | 'end';
}): ReactElement {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      {trigger({
        ref,
        onClick: () => setOpen((o) => !o),
        'aria-haspopup': 'menu',
        'aria-expanded': open,
      })}
      {open && (
        <Popover anchor={ref} onClose={close} align={align}>
          <MenuList label={label} items={items} onDone={close} />
        </Popover>
      )}
    </>
  );
}

/** The list inside a Menu, for a Popover that needs more around it. */
export function MenuList({
  label,
  items,
  onDone,
}: {
  label: string;
  items: (MenuItem | false | null | undefined)[];
  onDone: () => void;
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  const rows = (): HTMLElement[] => [
    ...(root.current?.querySelectorAll<HTMLElement>('.k-option:not([aria-disabled="true"])') ?? []),
  ];
  useEffect(() => rows()[0]?.focus({ preventScroll: true }), []);
  const onKey = (e: React.KeyboardEvent): void => {
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go: Record<string, number> = {
      ArrowDown: (at + 1) % all.length,
      ArrowUp: (at - 1 + all.length) % all.length,
      Home: 0,
      End: all.length - 1,
    };
    if (e.key in go) all[go[e.key]!]?.focus();
    else if (e.key === 'Tab') onDone();
    else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const k = e.key.toLowerCase();
      [...all.slice(at + 1), ...all.slice(0, at + 1)]
        .find((n) => n.textContent?.trim().toLowerCase().startsWith(k))
        ?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div ref={root} role="menu" aria-label={label} onKeyDown={onKey}>
      {items.map((item, i) => {
        if (!item) return null;
        if (item === 'line') return <hr key={i} className="mx-1 my-1.5 border-line" />;
        if ('heading' in item)
          return (
            <div key={i} className="px-3 py-1.5 text-[13px] font-medium text-mute">
              {item.heading}
            </div>
          );
        const props = {
          role: item.checked === undefined ? 'menuitem' : 'menuitemradio',
          'aria-checked': item.checked,
          'aria-disabled': item.disabled || undefined,
          'data-t': item.tone,
          className: 'k-option',
          tabIndex: -1,
          onClick: () => {
            if (item.disabled) return;
            onDone();
            item.onSelect?.();
          },
        };
        const inner = (
          <>
            {item.icon}
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.hint && <span className="text-[13.5px] font-medium text-mute">{item.hint}</span>}
            {item.checked && <Check aria-hidden />}
          </>
        );
        return item.href ? (
          <a key={i} {...props} href={item.href} target="_blank" rel="noreferrer">
            {inner}
          </a>
        ) : (
          <button key={i} type="button" {...props}>
            {inner}
          </button>
        );
      })}
    </div>
  );
}

/* ── dialogs ─────────────────────────────────────────────────────────── */

export interface DialogProps {
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
  /** Buttons along the bottom, the main one last. */
  foot?: ReactNode;
  onClose: () => void;
  /** Makes the dialog a form; a submit button in `foot` sends it. */
  onSubmit?: () => void;
  size?: 'sm' | 'md' | 'lg' | 'full' | 'drawer';
  /** False when closing by accident would lose something: no X, and Escape
   *  and clicks outside do nothing. */
  dismissible?: boolean;
  role?: 'dialog' | 'alertdialog';
}

/** A dialog over the page. Render it while it should be open. The first
 *  text field gets focus, and focus goes back when it closes. To ask before
 *  closing, let `onClose` decide. */
export function Dialog({
  title,
  sub,
  children,
  foot,
  onClose,
  onSubmit,
  size = 'md',
  dismissible = true,
  role,
}: DialogProps): ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const request = (): void => {
    if (dismissible) onClose();
  };
  useEscapeLayer(true, request);
  useTopLayer(ref, size === 'drawer' ? 'drawer' : 'dialog', (el) => {
    const d = el as HTMLDialogElement;
    if (!d.open) d.showModal();
    const field = d.querySelector<HTMLElement>(
      '.k-dialog-body :is(input:not([type=checkbox],[type=radio],[readonly],[hidden]),textarea)'
    );
    // On a phone the keyboard would cover half the dialog before it's read.
    if (field && window.innerWidth > 860) field.focus();
    else d.focus();
  });

  const body = (
    <>
      <header className="k-dialog-head">
        <div className="min-w-0 flex-1">
          <h2 id={titleId}>{title}</h2>
          {sub && <div className="mt-[5px] text-mute">{sub}</div>}
        </div>
        {dismissible && (
          <IconButton label="Close" onClick={onClose}>
            <X />
          </IconButton>
        )}
      </header>
      <div className="k-dialog-body">{children}</div>
      {foot && <footer className="k-dialog-foot">{foot}</footer>}
    </>
  );
  return createPortal(
    <dialog
      ref={ref}
      role={role}
      aria-labelledby={titleId}
      tabIndex={-1}
      data-size={size}
      className="k-dialog"
      // A dialog is its own page: clicks and submits in it aren't its opener's.
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) request();
      }}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        request();
      }}
      onClose={(e) => {
        // The browser closed it by itself (a phone's Back, twice).
        if (e.target !== e.currentTarget || !e.currentTarget.isConnected) return;
        if (dismissible) onClose();
        else e.currentTarget.showModal();
      }}
    >
      {onSubmit ? (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            e.stopPropagation();
            onSubmit();
          }}
        >
          {body}
        </form>
      ) : (
        body
      )}
    </dialog>,
    document.body
  );
}

/** A panel from the right, for one thing's details. */
export const Drawer = (props: Omit<DialogProps, 'size'>): ReactElement => (
  <Dialog {...props} size="drawer" />
);

/** "Are you sure?" With `confirmWord` the button waits for the word. */
export function Confirm({
  title,
  sub,
  children,
  confirmLabel,
  confirmWord,
  danger = true,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
  confirmLabel: ReactNode;
  confirmWord?: string;
  /** False for something that can be undone. */
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): ReactElement {
  const [typed, setTyped] = useState('');
  const armed = !busy && (!confirmWord || typed.trim() === confirmWord);
  return (
    <Dialog
      role="alertdialog"
      size="sm"
      title={title}
      sub={sub}
      onClose={onCancel}
      onSubmit={() => armed && onConfirm()}
      foot={
        <>
          <Button variant="plain" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant={danger ? 'delete' : 'primary'} disabled={!armed}>
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </>
      }
    >
      {(children || confirmWord) && (
        <div className="grid gap-3">
          {children}
          {confirmWord && (
            <Field
              className="mt-1"
              label={
                <>
                  Type <Mono>{confirmWord}</Mono> to confirm
                </>
              }
            >
              <Input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={confirmWord}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            </Field>
          )}
        </div>
      )}
    </Dialog>
  );
}

/* ── toasts ──────────────────────────────────────────────────────────── */

export interface ToastOptions {
  text: ReactNode;
  /** Shows an Undo button that runs this. */
  undo?: () => void;
  /** Another button instead of Undo. */
  action?: { label: string; run: () => void };
  tone?: 'bad';
  /** How long it stays; 5 s, or 8 s with a button. */
  ms?: number;
}
interface ToastRow extends ToastOptions {
  id: number;
  leaving?: boolean;
}

let toasts: ToastRow[] = [];
let toastId = 0;
const toastListeners = new Set<() => void>();
const setToasts = (next: ToastRow[]): void => {
  toasts = next;
  toastListeners.forEach((l) => l());
};
const dropToast = (id: number): void => {
  if (!toasts.some((t) => t.id === id && !t.leaving)) return;
  setToasts(toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
  window.setTimeout(() => setToasts(toasts.filter((t) => t.id !== id)), 200);
};

/** Says what just happened at the bottom of the screen. Works anywhere, also
 *  outside React. Returns a function that takes it away early. */
export function toast(options: ToastOptions | string): () => void {
  const id = ++toastId;
  const row = typeof options === 'string' ? { text: options, id } : { ...options, id };
  setToasts([...toasts.slice(-2), row]);
  return () => dropToast(id);
}

function ToastView({ row }: { row: ToastRow }): ReactElement {
  const [held, setHeld] = useState(false);
  const action = row.undo ? { label: 'Undo', run: row.undo } : row.action;
  const ms = row.ms ?? (action ? 8000 : 5000);
  // Someone reading it, or reaching for the button, keeps it there.
  useEffect(() => {
    if (held) return;
    const t = window.setTimeout(() => dropToast(row.id), ms);
    return () => window.clearTimeout(t);
  }, [held, ms, row.id]);
  return (
    <div
      role={row.tone === 'bad' ? 'alert' : undefined}
      data-leaving={row.leaving ? '' : undefined}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className="k-toast"
    >
      {row.tone === 'bad' && <CircleAlert aria-hidden className="-mr-2 h-5 w-5 text-[#ff9f95]" />}
      <span className="min-w-0 [overflow-wrap:anywhere]">{row.text}</span>
      {action && (
        <button
          type="button"
          onClick={() => {
            dropToast(row.id);
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

/** Where toasts appear. Render it once, in the root layout. */
export function Toaster(): ReactElement {
  const rows = useSyncExternalStore(
    (l) => {
      toastListeners.add(l);
      return () => toastListeners.delete(l);
    },
    () => toasts
  );
  const ref = useRef<HTMLDivElement>(null);
  const newest = rows.at(-1)?.id;
  // Shown again for each new one, to be above a dialog opened since.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el?.showPopover) return;
    if (el.matches(':popover-open')) el.hidePopover();
    if (newest !== undefined) el.showPopover();
  }, [newest]);
  return (
    <div ref={ref} popover="manual" aria-live="polite" className="k-toasts">
      {rows.map((r) => (
        <ToastView key={r.id} row={r} />
      ))}
    </div>
  );
}

/* ── older names, until nothing uses them ────────────────────────────── */
