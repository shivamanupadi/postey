/** The To, Cc and Bcc fields: addresses as chips, with contacts filling in. */
import {
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react';
import { X } from 'lucide-react';
import { Avatar } from '@/lib/ui';
import { isEmail, readAddresses, useContacts, type Contact } from './model';

export function PeopleInput({
  label,
  value,
  onChange,
  inputRef,
  autoFocus,
  children,
}: {
  label: string;
  value: string[];
  onChange: (next: string[]) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  autoFocus?: boolean;
  /** At the end of the row. */
  children?: ReactNode;
}): ReactElement {
  const id = useId();
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const [focused, setFocused] = useState(false);
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  const contacts = useContacts();

  const add = (raw: string): void => {
    const found = readAddresses(raw).filter((a) => !value.includes(a));
    if (found.length) onChange([...value, ...new Set(found)]);
    setText('');
    setAt(0);
  };

  const matches = useMemo((): Contact[] => {
    const q = text.trim().toLowerCase();
    if (!q) return [];
    const words = (c: Contact): boolean =>
      c.email.startsWith(q) ||
      (c.name ?? '')
        .toLowerCase()
        .split(/\s+/)
        .some((w) => w.startsWith(q)) ||
      (c.name ?? '').toLowerCase().startsWith(q) ||
      c.email.split('@')[1]!.startsWith(q);
    const out: Contact[] = [];
    for (const c of contacts.data ?? []) {
      if (out.length === 6) break;
      if (!value.includes(c.email) && words(c)) out.push(c);
    }
    return out;
  }, [text, contacts.data, value]);
  const shown = focused && matches.length > 0;

  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey) return;
    if (shown && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setAt((n) => (n + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
    } else if (e.key === 'Enter' || (e.key === 'Tab' && text.trim() && !e.shiftKey)) {
      if (!text.trim()) return;
      e.preventDefault();
      add(shown && !isEmail(text.trim()) ? matches[Math.min(at, matches.length - 1)]!.email : text);
    } else if (e.key === ',' || e.key === ';' || (e.key === ' ' && isEmail(text.trim()))) {
      e.preventDefault();
      add(text);
    } else if (e.key === 'Backspace' && !text && value.length) {
      onChange(value.slice(0, -1));
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault();
      e.stopPropagation();
      setText('');
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLInputElement>): void => {
    const pasted = e.clipboardData.getData('text');
    if (!/[,;\n<]/.test(pasted) && !isEmail(pasted.trim())) return;
    e.preventDefault();
    add(text + pasted);
  };
  const nameFor = (email: string): string | null =>
    contacts.data?.find((c) => c.email === email)?.name ?? null;

  return (
    <div className="c-field">
      <label htmlFor={id}>{label}</label>
      <div className="c-people">
        {value.map((a) => (
          <span key={a} className="c-chip" data-bad={isEmail(a) ? undefined : ''} title={a}>
            <span className="truncate">{nameFor(a) ?? a}</span>
            <button
              type="button"
              aria-label={`Remove ${a}`}
              onClick={() => {
                onChange(value.filter((v) => v !== a));
                input.current?.focus();
              }}
            >
              <X aria-hidden />
            </button>
          </span>
        ))}
        <input
          id={id}
          ref={input}
          value={text}
          autoFocus={autoFocus}
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          role="combobox"
          aria-expanded={shown}
          aria-controls={`${id}-list`}
          aria-activedescendant={shown ? `${id}-${at}` : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setAt(0);
          }}
          onKeyDown={onKey}
          onPaste={onPaste}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            if (text.trim()) add(text);
          }}
        />
        {shown && (
          <ul id={`${id}-list`} role="listbox" className="c-suggest">
            {matches.map((c, i) => (
              <li
                key={c.email}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === at}
                onPointerEnter={() => setAt(i)}
                // Before the field loses focus and adds the half-typed text.
                onPointerDown={(e) => {
                  e.preventDefault();
                  add(c.email);
                }}
              >
                <Avatar name={c.name ?? c.email} seed={c.email} size={32} />
                <span className="min-w-0">
                  <b className="block truncate">{c.name ?? c.email}</b>
                  {c.name && <span className="block truncate text-sm text-mute">{c.email}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {children}
    </div>
  );
}
