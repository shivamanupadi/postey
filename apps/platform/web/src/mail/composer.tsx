/**
 * Writing an email: a new one in a panel over the reading side, or an answer
 * inside its conversation. Every change is saved as a draft a moment later;
 * closing never loses anything.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactElement,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import DOMPurify from 'dompurify';
import {
  Bold,
  ChevronDown,
  Italic,
  LayoutTemplate,
  Link2,
  List,
  ListOrdered,
  Maximize2,
  Minus,
  Paperclip,
  PenLine,
  RemoveFormatting,
  Send,
  Strikethrough,
  TextQuote,
  Trash2,
  Underline,
  X,
} from 'lucide-react';
import { api, ApiError, fmtSize } from '@/lib/api';
import { useMe } from '@/lib/me';
import {
  Button,
  Confirm,
  Dropdown,
  ErrorNote,
  IconButton,
  Input,
  Menu,
  Popover,
  toast,
} from '@/lib/ui';
import {
  canSend,
  closeDock,
  escapeHtml,
  openDraft,
  signatureHtml,
  takeBack,
  undoOffers,
  type Draft,
  type Upload,
} from './compose-state';
import {
  addressOf,
  contactsQuery,
  fmtMoment,
  isEmail,
  refreshMail,
  useMyBoxes,
  usePrefs,
} from './model';
import { PeopleInput } from './people-input';
import { WhenMenu } from './when';

const MAX_BYTES = 15 * 1024 * 1024;
const MAX_FILES = 20;
const TITLES = { new: 'New email', reply: 'Reply', reply_all: 'Reply all', forward: 'Forward' };

interface Template {
  id: string;
  name: string;
  subject: string;
  html: string | null;
  text: string | null;
}
interface Pending {
  key: number;
  name: string;
  abort: AbortController;
}

/** Pasted or inserted HTML, down to what belongs in an email someone writes. */
const clean = (html: string): string =>
  DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      ...['a', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'br', 'p', 'div', 'span', 'ul', 'ol'],
      ...['li', 'blockquote', 'h1', 'h2', 'h3', 'pre', 'code', 'table', 'thead', 'tbody', 'tr'],
      ...['td', 'th', 'hr', 'img'],
    ],
    ALLOWED_ATTR: ['href', 'src', 'alt', 'width', 'height', 'colspan', 'rowspan', 'data-signature'],
  });

const FORMATS = [
  ['bold', 'Bold', Bold],
  ['italic', 'Italic', Italic],
  ['underline', 'Underline', Underline],
  ['strikeThrough', 'Strikethrough', Strikethrough],
  ['insertUnorderedList', 'Bulleted list', List],
  ['insertOrderedList', 'Numbered list', ListOrdered],
] as const;

export function Composer({
  draft,
  inline = false,
  onClose,
}: {
  draft: Draft;
  /** Inside a conversation instead of in the panel. */
  inline?: boolean;
  onClose: () => void;
}): ReactElement {
  const qc = useQueryClient();
  const boxes = useMyBoxes();
  const prefs = usePrefs().data;
  const admin = useMe().data?.role === 'admin';
  const [from, setFrom] = useState(draft.address_id);
  const [to, setTo] = useState(draft.to);
  const [cc, setCc] = useState(draft.cc);
  const [bcc, setBcc] = useState(draft.bcc);
  const [showCc, setShowCc] = useState(draft.cc.length + draft.bcc.length > 0);
  const [subject, setSubject] = useState(draft.subject);
  const [quote, setQuote] = useState(draft.quote);
  const [files, setFiles] = useState<Upload[]>(draft.files);
  const [pending, setPending] = useState<Pending[]>([]);
  const [saved, setSaved] = useState<'' | 'Saving…' | 'Saved' | 'Not saved'>('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [min, setMin] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [active, setActive] = useState<ReadonlySet<string>>(new Set());
  const [when, setWhen] = useState(false);
  const [linking, setLinking] = useState<Range | null>(null);
  const [asking, setAsking] = useState<{ sendAt: number | null } | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const toInput = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const laterBtn = useRef<HTMLButtonElement>(null);
  const linkBtn = useRef<HTMLButtonElement>(null);

  /* ── saving ── */

  const now = useRef({ from, to, cc, bcc, subject, quote, files });
  now.current = { from, to, cc, bcc, subject, quote, files };
  const dirty = useRef(false);
  const ended = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  /** Saves run one after another, so an older one can't land last. */
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const html = useRef(draft.html);
  const text = useRef('');

  const payload = useCallback(() => {
    const s = now.current;
    return {
      address_id: s.from,
      mode: draft.mode,
      source_id: draft.source_id,
      to: s.to,
      cc: s.cc,
      bcc: s.bcc,
      subject: s.subject,
      html: html.current,
      text: text.current,
      quote: s.quote,
      uploads: s.files.map((f) => f.id),
    };
  }, [draft.mode, draft.source_id]);

  const save = useCallback((): Promise<unknown> => {
    window.clearTimeout(timer.current);
    if (!dirty.current || ended.current) return chain.current;
    dirty.current = false;
    const body = payload();
    setSaved('Saving…');
    chain.current = chain.current
      .then(() => api.put(`/api/mail/drafts/${draft.id}`, body))
      .then(
        () => setSaved((s) => (s === 'Saving…' ? 'Saved' : s)),
        (err) => {
          // Already sent or thrown away: nothing left to save.
          if (ended.current || (err instanceof ApiError && err.status === 409)) return;
          dirty.current = true;
          setSaved('Not saved');
          timer.current = window.setTimeout(() => void save(), 5000);
        }
      );
    return chain.current;
  }, [draft.id, payload]);

  const touch = useCallback((): void => {
    dirty.current = true;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(), 900);
  }, [save]);

  const readEditor = useCallback((): void => {
    const el = editor.current;
    if (!el) return;
    html.current = el.innerHTML;
    text.current = el.innerText
      .replace(/\u00a0/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }, []);

  useEffect(() => {
    const el = editor.current!;
    el.innerHTML = clean(draft.html);
    readEditor();
    document.execCommand('defaultParagraphSeparator', false, 'div');
    if (draft.to.length || draft.mode === 'reply' || draft.mode === 'reply_all') {
      el.focus({ preventScroll: true });
      const range = document.createRange();
      range.setStart(el, 0);
      range.collapse(true);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } else toInput.current?.focus({ preventScroll: true });
    // Leaving the page or the conversation keeps what was written.
    const leave = (): void => {
      if (!dirty.current || ended.current) return;
      const body = JSON.stringify(payload());
      dirty.current = false;
      void fetch(`/api/mail/drafts/${draft.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
        // The browser finishes small requests after the page is gone.
        keepalive: body.length < 60_000,
      });
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.clearTimeout(timer.current);
      if (!ended.current && dirty.current) {
        void save().then(() => {
          void qc.invalidateQueries({ queryKey: ['mail-threads'] });
          void qc.invalidateQueries({ queryKey: ['mail-counts'] });
        });
      }
    };
    // Set up once per draft; the parent remounts it for another one.
  }, []);

  // Forwarding brings the original's files along.
  useEffect(() => {
    if (draft.mode !== 'forward' || !draft.source_id || draft.files.length || draft.subject === '')
      return;
    if (forwarded.has(draft.id)) return;
    forwarded.add(draft.id);
    void api
      .post<{ files: Upload[]; skipped: number }>('/api/mail/uploads/copy', {
        message_id: draft.source_id,
      })
      .then((r) => {
        if (r.files.length) {
          setFiles((f) => [...f, ...r.files]);
          touch();
        }
        if (r.skipped) toast({ text: 'Some files were too big to forward.', tone: 'bad' });
      })
      .catch((err) => setError(err));
  }, [draft, touch]);

  /* ── files ── */

  const attach = (list: FileList | File[]): void => {
    const picked = [...list];
    let total = files.reduce((n, f) => n + f.size, 0);
    let count = files.length + pending.length;
    for (const f of picked) {
      if (count >= MAX_FILES) {
        setError(new Error(`An email can carry ${MAX_FILES} files.`));
        break;
      }
      if (total + f.size > MAX_BYTES) {
        setError(new Error(`${f.name} doesn’t fit. Files can be 15 MB in total.`));
        continue;
      }
      total += f.size;
      count++;
      const row: Pending = { key: Math.random(), name: f.name, abort: new AbortController() };
      setPending((p) => [...p, row]);
      void fetch(`/api/mail/uploads?name=${encodeURIComponent(f.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': f.type || 'application/octet-stream' },
        body: f,
        signal: row.abort.signal,
      })
        .then(async (res) => {
          const body = (await res.json().catch(() => null)) as {
            data?: Upload;
            error?: string;
          } | null;
          if (!res.ok || !body?.data) throw new Error(body?.error ?? `${f.name} didn’t upload.`);
          setFiles((all) => [...all, body.data!]);
          touch();
        })
        .catch((err: unknown) => {
          if (!row.abort.signal.aborted) setError(err);
        })
        .finally(() => setPending((p) => p.filter((x) => x.key !== row.key)));
    }
  };
  const onDrop = (e: DragEvent): void => {
    setDropping(false);
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    attach(e.dataTransfer.files);
  };
  const onPaste = (e: ClipboardEvent<HTMLDivElement>): void => {
    if (e.clipboardData.files.length && !e.clipboardData.getData('text/html')) {
      e.preventDefault();
      attach(e.clipboardData.files);
      return;
    }
    const rich = e.clipboardData.getData('text/html');
    if (!rich) return; // plain text pastes by itself
    e.preventDefault();
    document.execCommand('insertHTML', false, clean(rich).replace(/<img\b[^<>]*>/gi, ''));
  };

  /* ── formatting ── */

  const run = (command: string, value?: string): void => {
    editor.current?.focus();
    document.execCommand(command, false, value);
    readEditor();
    touch();
  };
  useEffect(() => {
    const look = (): void => {
      const sel = document.getSelection();
      if (!sel?.anchorNode || !editor.current?.contains(sel.anchorNode)) return;
      const on = new Set<string>(
        FORMATS.map(([c]) => c as string).filter((c) => document.queryCommandState(c))
      );
      const node = sel.anchorNode;
      const el = node instanceof Element ? node : node.parentElement;
      if (el?.closest('blockquote')) on.add('quote');
      setActive((was) => (was.size === on.size && [...on].every((c) => was.has(c)) ? was : on));
    };
    document.addEventListener('selectionchange', look);
    return () => document.removeEventListener('selectionchange', look);
  }, []);

  const toggleSignature = (): void => {
    const el = editor.current!;
    const old = el.querySelector('[data-signature]');
    if (old) old.remove();
    else if (prefs?.signature.trim())
      el.insertAdjacentHTML('beforeend', signatureHtml(prefs.signature));
    else {
      toast({
        text: 'You don’t have a signature yet',
        action: { label: 'Write one', run: () => window.open('/settings/signature', '_blank') },
      });
      return;
    }
    readEditor();
    touch();
  };

  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: () => api.get<Template[]>('/api/templates'),
    enabled: admin,
    staleTime: 60_000,
  });
  const insertTemplate = (t: Template): void => {
    if (!subject.trim()) setSubject(t.subject);
    const el = editor.current!;
    const body = t.html
      ? clean(/<body[^<>]*>([\s\S]*?)(?:<\/body|$)/i.exec(t.html)?.[1] ?? t.html)
      : escapeHtml(t.text ?? '').replace(/\n/g, '<br>');
    const sel = window.getSelection();
    if (sel?.anchorNode && el.contains(sel.anchorNode)) run('insertHTML', body);
    else {
      el.insertAdjacentHTML('afterbegin', `<div>${body}</div>`);
      readEditor();
      touch();
    }
  };

  /* ── sending ── */

  const send = async (sendAt: number | null, sure = false): Promise<void> => {
    if (busy) return;
    // Text still in a To field becomes a chip when the field loses focus.
    if (document.activeElement instanceof HTMLInputElement) {
      document.activeElement.blur();
      await new Promise((r) => setTimeout(r, 0));
    }
    readEditor();
    const s = now.current;
    setError(null);
    const wrong = [...s.to, ...s.cc, ...s.bcc].find((a) => !isEmail(a));
    if (wrong) return setError(new Error(`“${wrong}” is not a complete email address.`));
    if (s.to.length === 0) {
      setError(new Error('Add at least one person in To.'));
      toInput.current?.focus();
      return;
    }
    if (pending.length) return setError(new Error('Wait until your files have uploaded.'));
    if (!s.subject.trim() && !sure) return setAsking({ sendAt });
    setBusy(true);
    window.clearTimeout(timer.current);
    try {
      await chain.current;
      const res = await api.post<{
        id: string;
        thread_id?: string;
        undo_until?: number | null;
        send_at?: number | null;
      }>('/api/mail/send', {
        ...payload(),
        draft_id: draft.id,
        ...(sendAt ? { send_at: sendAt } : {}),
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      ended.current = true;
      onClose();
      refreshMail(qc);
      void qc.invalidateQueries({ queryKey: contactsQuery.queryKey });
      const undo = (): void => void takeBack(qc, res.id);
      if (res.send_at) {
        undoOffers.set(res.id, toast({ text: `Sends ${fmtMoment(res.send_at)}`, undo }));
      } else if (res.undo_until) {
        const ms = Math.max(1000, res.undo_until - Date.now() - 400);
        undoOffers.set(res.id, toast({ text: 'Email sent', undo, ms }));
      } else toast('Email sent');
    } catch (err) {
      setError(err);
      dirty.current = true;
    } finally {
      setBusy(false);
    }
  };

  const discard = (): void => {
    ended.current = true;
    window.clearTimeout(timer.current);
    pending.forEach((p) => p.abort.abort());
    readEditor();
    const last = payload();
    const empty = !text.current && !last.subject && !last.uploads.length;
    onClose();
    void chain.current
      .then(() => api.delete(`/api/mail/drafts/${draft.id}`))
      .catch(() => undefined)
      .then(() => refreshMail(qc));
    if (empty) return;
    toast({
      text: 'Draft discarded',
      undo: () => {
        void api.put(`/api/mail/drafts/${draft.id}`, last).then(
          () => {
            openDraft({ ...draft, ...last, files: now.current.files });
            refreshMail(qc);
          },
          (err: Error) => toast({ text: err.message, tone: 'bad' })
        );
      },
    });
  };
  const close = (): void => {
    readEditor();
    const kept = dirty.current || saved === 'Saved' || saved === 'Saving…';
    void save().then(() => refreshMail(qc));
    if (kept) toast('Saved in Drafts');
    onClose();
  };

  const onKey = (e: KeyboardEvent): void => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void send(null);
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.shiftKey) {
      if (!editor.current?.contains(document.activeElement)) return;
      e.preventDefault();
      openLink();
    } else if (e.key === 'Escape' && !e.defaultPrevented && !inline) {
      e.preventDefault();
      close();
    }
    // The mailbox's one-letter shortcuts don't apply while writing.
    e.stopPropagation();
  };
  const openLink = (): void => {
    const sel = window.getSelection();
    if (sel?.rangeCount && editor.current?.contains(sel.anchorNode)) {
      setLinking(sel.getRangeAt(0).cloneRange());
    } else {
      const end = document.createRange();
      end.selectNodeContents(editor.current!);
      end.collapse(true);
      setLinking(end);
    }
  };

  const senders = boxes.filter(canSend);
  const title = draft.mode === 'new' && draft.subject ? draft.subject : TITLES[draft.mode];

  return (
    <section
      className="c"
      data-inline={inline ? '' : undefined}
      data-min={min ? '' : undefined}
      data-drop={dropping ? '' : undefined}
      aria-label={title}
      onKeyDown={onKey}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={onDrop}
    >
      <div className={`c-top ${inline ? '' : 'k-melon'}`}>
        <header>
          <span className="min-w-0 flex-1 truncate">{min ? subject || title : title}</span>
          {!inline && (
            <IconButton label={min ? 'Open' : 'Minimise'} onClick={() => setMin((m) => !m)}>
              {min ? <Maximize2 /> : <Minus />}
            </IconButton>
          )}
          <IconButton label="Save and close" onClick={close}>
            <X />
          </IconButton>
        </header>
        <PeopleInput
          label="To"
          value={to}
          inputRef={toInput}
          onChange={(v) => {
            setTo(v);
            touch();
          }}
        >
          {!showCc && (
            <button type="button" className="c-cc" onClick={() => setShowCc(true)}>
              Cc Bcc
            </button>
          )}
        </PeopleInput>
        {showCc && (
          <>
            <PeopleInput
              label="Cc"
              value={cc}
              autoFocus={draft.cc.length === 0}
              onChange={(v) => {
                setCc(v);
                touch();
              }}
            />
            <PeopleInput
              label="Bcc"
              value={bcc}
              onChange={(v) => {
                setBcc(v);
                touch();
              }}
            />
          </>
        )}
        {(!inline || draft.mode === 'forward') && (
          <div className="c-field c-subject">
            <input
              value={subject}
              placeholder="Subject"
              aria-label="Subject"
              maxLength={990}
              onChange={(e) => {
                setSubject(e.target.value);
                touch();
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                editor.current?.focus();
              }}
            />
          </div>
        )}
        {(senders.length > 1 || !senders.some((b) => b.id === from)) && (
          <div className="c-field">
            <span className="c-label">From</span>
            <Dropdown
              label="From"
              value={from}
              options={senders.map((b) => ({ value: b.id, label: addressOf(b) }))}
              placeholder="Pick a mailbox"
              onChange={(v) => {
                setFrom(v);
                touch();
              }}
            />
          </div>
        )}
      </div>

      <div
        ref={editor}
        className="c-body email-body"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Email text"
        onInput={() => {
          readEditor();
          touch();
        }}
        onPaste={onPaste}
      />

      {draft.source_id && draft.mode !== 'forward' && quote && (
        <p className="c-quote">
          The email you’re answering is included below yours.
          <button
            type="button"
            className="k-link"
            onClick={() => {
              setQuote(false);
              touch();
            }}
          >
            Leave it out
          </button>
        </p>
      )}
      {draft.mode === 'forward' && (
        <p className="c-quote">The forwarded email is added below your text.</p>
      )}
      {(files.length > 0 || pending.length > 0) && (
        <ul className="c-files">
          {files.map((f) => (
            <li key={f.id} className="k-tag">
              <Paperclip aria-hidden />
              <a href={`/api/mail/uploads/${f.id}`} target="_blank" rel="noreferrer">
                {f.filename}
              </a>
              <span className="text-mute">{fmtSize(f.size)}</span>
              <button
                type="button"
                aria-label={`Remove ${f.filename}`}
                onClick={() => {
                  setFiles((all) => all.filter((x) => x.id !== f.id));
                  touch();
                }}
              >
                <X aria-hidden />
              </button>
            </li>
          ))}
          {pending.map((p) => (
            <li key={p.key} className="k-tag c-uploading">
              <Paperclip aria-hidden />
              {p.name}
              <button type="button" aria-label={`Stop ${p.name}`} onClick={() => p.abort.abort()}>
                <X aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {error !== null && <ErrorNote error={error} className="c-error" />}

      <div className="c-format" role="toolbar" aria-label="Formatting">
        {FORMATS.map(([command, label, Icon]) => (
          <IconButton
            key={command}
            label={label}
            aria-pressed={active.has(command)}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => run(command)}
          >
            <Icon />
          </IconButton>
        ))}
        <IconButton
          label="Quote"
          aria-pressed={active.has('quote')}
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => run('formatBlock', active.has('quote') ? 'div' : 'blockquote')}
        >
          <TextQuote />
        </IconButton>
        <IconButton
          ref={linkBtn}
          label="Link"
          onPointerDown={(e) => e.preventDefault()}
          onClick={openLink}
        >
          <Link2 />
        </IconButton>
        <IconButton
          label="Clear formatting"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            run('removeFormat');
            run('unlink');
          }}
        >
          <RemoveFormatting />
        </IconButton>
      </div>

      <footer className="c-foot">
        <span className="c-send">
          <Button disabled={busy} onClick={() => void send(null)}>
            <Send aria-hidden />
            {busy ? 'Sending…' : 'Send'}
          </Button>
          <button
            ref={laterBtn}
            type="button"
            className="k-btn"
            data-v="primary"
            aria-label="Schedule send"
            title="Schedule send"
            disabled={busy}
            onClick={() => setWhen((w) => !w)}
          >
            <ChevronDown aria-hidden />
          </button>
        </span>
        <IconButton label="Attach files" onClick={() => picker.current?.click()}>
          <Paperclip />
        </IconButton>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) attach(e.target.files);
            e.target.value = '';
          }}
        />
        {admin && Boolean(templates.data?.length) && (
          <Menu
            label="Templates"
            trigger={(p) => (
              <IconButton {...p} label="Insert a template">
                <LayoutTemplate />
              </IconButton>
            )}
            items={[
              { heading: 'Insert a template' },
              ...templates.data!.slice(0, 30).map((t) => ({
                label: t.name,
                icon: <LayoutTemplate aria-hidden />,
                onSelect: () => insertTemplate(t),
              })),
            ]}
          />
        )}
        <IconButton label="Add or remove your signature" onClick={toggleSignature}>
          <PenLine />
        </IconButton>
        <span className="min-w-0 flex-1" />
        <span className="c-saved" role="status">
          {saved}
        </span>
        <IconButton label="Discard draft" onClick={discard}>
          <Trash2 />
        </IconButton>
      </footer>

      {dropping && <div className="c-drop">Drop files to attach them</div>}
      {when && (
        <WhenMenu
          anchor={laterBtn}
          title="Send later"
          onClose={() => setWhen(false)}
          onPick={(ms) => void send(ms)}
        />
      )}
      {linking && (
        <LinkForm
          anchor={linkBtn}
          onClose={() => setLinking(null)}
          onSave={(url) => {
            const sel = window.getSelection();
            editor.current?.focus();
            sel?.removeAllRanges();
            sel?.addRange(linking);
            if (linking.collapsed)
              run('insertHTML', `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`);
            else run('createLink', url);
            setLinking(null);
          }}
        />
      )}
      {asking && (
        <Confirm
          title="Send without a subject?"
          sub="This email doesn’t have one."
          confirmLabel="Send anyway"
          danger={false}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            void send(asking.sendAt, true);
          }}
        />
      )}
    </section>
  );
}
/** Forwards whose files were already copied (effects run twice in dev). */
const forwarded = new Set<string>();

function LinkForm({
  anchor,
  onSave,
  onClose,
}: {
  anchor: React.RefObject<HTMLButtonElement | null>;
  onSave: (url: string) => void;
  onClose: () => void;
}): ReactElement {
  const [url, setUrl] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const full = /^(https?:|mailto:|tel:)/i.test(url.trim())
    ? url.trim()
    : isEmail(url.trim())
      ? `mailto:${url.trim()}`
      : `https://${url.trim()}`;
  return (
    <Popover anchor={anchor} onClose={onClose} aria-label="Add a link">
      <form
        className="flex gap-2 p-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (url.trim()) onSave(full);
        }}
      >
        <Input
          ref={field}
          value={url}
          placeholder="example.com"
          aria-label="Link address"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button type="submit" size="sm" disabled={!url.trim()}>
          Add link
        </Button>
      </form>
    </Popover>
  );
}

/** The panel new emails are written in, over whatever page is open. */
export default function Dock({ draft, id }: { draft: Draft; id: number }): ReactElement {
  return (
    <div className="c-dock">
      <Composer key={id} draft={draft} onClose={closeDock} />
    </div>
  );
}
