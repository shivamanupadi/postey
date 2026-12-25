/** Settings: each person's own, except "This instance" (admins). */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Funnel, Plus } from 'lucide-react';
import { api, fmtWhen } from '@/lib/api';
import {
  DestroyDialog,
  PasswordDialog,
  SignOutEverywhere,
  useSignOut,
  useUpdates,
} from '@/lib/account-menu';
import { changelogUrl } from '@/lib/instance';
import { useMe } from '@/lib/me';
import { useMode } from '@/lib/theme';
import {
  Button,
  buttonLook,
  Checkbox,
  Confirm,
  Dialog,
  Dropdown,
  Empty,
  ErrorNote,
  Field,
  Input,
  Page,
  PageHead,
  Seg,
  Skeleton,
  Switch,
  Table,
  TableSkeleton,
  Tag,
  Textarea,
  toast,
} from '@/lib/ui';
import { canSend, startBox } from '@/mail/compose-state';
import { addressOf, refreshMail, savePrefs, useMyBoxes, usePrefs, type Prefs } from '@/mail/model';

interface Search {
  /** On Filters: start a new one for this sender. */
  from?: string;
}
export const Route = createFileRoute('/settings/$page')({
  validateSearch: (s: Record<string, unknown>): Search =>
    typeof s.from === 'string' ? { from: s.from } : {},
  component: SettingsPage,
});

function SettingsPage(): ReactElement {
  const { page } = Route.useParams();
  const admin = useMe().data?.role === 'admin';
  const pages: Record<string, () => ReactElement> = {
    general: General,
    appearance: Appearance,
    signature: Signature,
    filters: Filters,
    'auto-reply': AutoReply,
    blocked: Blocked,
    account: Account,
    ...(admin ? { instance: Instance } : {}),
  };
  const View = pages[page] ?? General;
  return (
    <Page key={page}>
      <View />
    </Page>
  );
}

const Set = ({
  title,
  text,
  children,
}: {
  title: string;
  text: ReactNode;
  children: ReactNode;
}): ReactElement => (
  <div className="set">
    <div>
      <b>{title}</b>
      <p>{text}</p>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-2.5">{children}</div>
  </div>
);

const failed = (err: unknown): void => {
  toast({ text: err instanceof Error ? err.message : String(err), tone: 'bad' });
};

/* ── general, appearance, signature ──────────────────────────────── */

const UNDO = ['0', '5', '10', '20', '30'] as const;

function General(): ReactElement {
  const qc = useQueryClient();
  const { data, error, refetch } = usePrefs();
  const boxes = useMyBoxes().filter(canSend);
  const me = useMe().data;
  const [name, setName] = useState<string | null>(null);
  const save = (change: Partial<Prefs>): void =>
    void savePrefs(qc, change).then(() => toast('Saved'), failed);
  return (
    <>
      <PageHead title="General" sub="Only you see and change these." />
      {!data ? (
        error ? (
          <Empty error={error} onRetry={() => void refetch()} />
        ) : (
          <Skeleton className="h-80 rounded-[22px]" />
        )
      ) : (
        <div>
          <Set title="Your name" text="Shown to people as the sender.">
            <form
              className="flex w-full max-w-md gap-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (name !== null && name !== data.name) save({ name: name.trim() });
              }}
            >
              <Input
                aria-label="Your name"
                value={name ?? data.name}
                maxLength={100}
                placeholder="Alex Rivera"
                autoComplete="name"
                onChange={(e) => setName(e.target.value)}
              />
              <Button type="submit" variant="plain" disabled={name === null || name === data.name}>
                Save
              </Button>
            </form>
          </Set>
          {boxes.length > 1 && (
            <Set title="Write from" text="The mailbox new emails start from.">
              <Dropdown
                label="Write from"
                value={startBox(boxes, '', data, me?.email)}
                options={boxes.map((b) => ({ value: b.id, label: addressOf(b) }))}
                onChange={(default_from) => save({ default_from })}
              />
            </Set>
          )}
          <Set title="Undo send" text="How long you can take an email back.">
            <Seg
              label="Undo send"
              value={String(data.undo_seconds) as (typeof UNDO)[number]}
              options={UNDO.map((v) => ({ value: v, label: v === '0' ? 'Off' : `${v} s` }))}
              onChange={(v) => save({ undo_seconds: Number(v) as Prefs['undo_seconds'] })}
            />
          </Set>
          <Set title="Inbox layout" text="On a small screen it is always one at a time.">
            <Seg
              label="Inbox layout"
              value={data.layout}
              options={[
                { value: 'split', label: 'Side by side' },
                { value: 'list', label: 'Full list' },
              ]}
              onChange={(layout) => save({ layout })}
            />
          </Set>
        </div>
      )}
    </>
  );
}

function Appearance(): ReactElement {
  const [mode, setMode] = useMode();
  return (
    <>
      <PageHead title="Appearance" sub="Only for you, in this browser." />
      <div>
        <Set title="Light or dark" text="Auto follows your computer.">
          <Seg
            label="Light or dark"
            value={mode}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
            onChange={setMode}
          />
        </Set>
      </div>
    </>
  );
}

function Signature(): ReactElement {
  const qc = useQueryClient();
  const { data, error, refetch } = usePrefs();
  const [text, setText] = useState<string | null>(null);
  if (!data) {
    return error ? (
      <Empty error={error} onRetry={() => void refetch()} />
    ) : (
      <Skeleton className="h-80 rounded-[22px]" />
    );
  }
  const value = text ?? data.signature;
  return (
    <>
      <PageHead title="Signature" sub="Added under the emails you write." />
      <div>
        <Set title="Add it to new emails" text="You can still add or remove it while writing.">
          <Switch
            label="Add my signature to new emails"
            checked={data.signature_on}
            onChange={(signature_on) => void savePrefs(qc, { signature_on }).catch(failed)}
          />
        </Set>
        <Set title="Signature" text="Your name, what you do, a phone number.">
          <Textarea
            rows={5}
            aria-label="Signature"
            maxLength={4000}
            value={value}
            placeholder={'Alex Rivera\nBloom, handmade ceramics'}
            onChange={(e) => setText(e.target.value)}
          />
          <Button
            disabled={value === data.signature}
            onClick={() =>
              void savePrefs(qc, { signature: value }).then(() => {
                setText(null);
                toast('Signature saved');
              }, failed)
            }
          >
            Save signature
          </Button>
        </Set>
      </div>
    </>
  );
}

/* ── filters ─────────────────────────────────────────────────────── */

type FilterAction = 'archive' | 'star' | 'read' | 'not_spam' | 'trash';
interface Filter {
  id: string;
  from_has: string | null;
  to_has: string | null;
  subject_has: string | null;
  has_file: boolean;
  action: FilterAction;
  enabled: boolean;
}
const DOES: Record<FilterAction, string> = {
  archive: 'Skip the inbox and archive it',
  star: 'Star it',
  read: 'Mark it as read',
  not_spam: 'Never send it to Spam',
  trash: 'Move it to Trash',
};
const describe = (f: Filter): string =>
  [
    f.from_has && `From has “${f.from_has}”`,
    f.to_has && `To has “${f.to_has}”`,
    f.subject_has && `Subject has “${f.subject_has}”`,
    f.has_file && 'Has a file',
  ]
    .filter(Boolean)
    .join(', ');

function Filters(): ReactElement {
  const qc = useQueryClient();
  const { from } = Route.useSearch();
  const navigate = useNavigate();
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['mail-filters'],
    queryFn: () => api.get<Filter[]>('/api/mail/filters'),
  });
  const [editing, setEditing] = useState<Partial<Filter> | null>(from ? { from_has: from } : null);
  const [removing, setRemoving] = useState<Filter | null>(null);
  const reload = (): void => void qc.invalidateQueries({ queryKey: ['mail-filters'] });
  const close = (): void => {
    setEditing(null);
    if (from) void navigate({ to: '/settings/$page', params: { page: 'filters' }, replace: true });
  };
  const add = (
    <Button onClick={() => setEditing({})}>
      <Plus aria-hidden /> New filter
    </Button>
  );
  return (
    <>
      <PageHead title="Filters" sub="Sort email as it arrives." action={add} />
      {isPending ? (
        <TableSkeleton rows={3} />
      ) : error || !data?.length ? (
        <Empty
          icon={<Funnel />}
          title={error ? undefined : 'No filters yet'}
          error={error}
          onRetry={() => void refetch()}
          action={add}
        >
          A filter can archive, star or mark email as read when it arrives.
        </Empty>
      ) : (
        <Table head={['When', 'Do this', 'On', '']}>
          {data.map((f) => (
            <tr key={f.id}>
              <td className="max-w-[340px] !whitespace-normal [overflow-wrap:anywhere]">
                {describe(f)}
              </td>
              <td>{DOES[f.action]}</td>
              <td>
                <Switch
                  label={`Use this filter: ${describe(f)}`}
                  checked={f.enabled}
                  onChange={(enabled) => {
                    qc.setQueryData<Filter[]>(['mail-filters'], (all) =>
                      all?.map((x) => (x.id === f.id ? { ...x, enabled } : x))
                    );
                    api.put(`/api/mail/filters/${f.id}`, { ...f, enabled }).catch((err) => {
                      failed(err);
                      reload();
                    });
                  }}
                />
              </td>
              <td>
                <span className="flex justify-end gap-2">
                  <Button variant="plain" size="sm" onClick={() => setEditing(f)}>
                    Edit
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => setRemoving(f)}>
                    Delete
                  </Button>
                </span>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {editing && (
        <FilterDialog
          filter={editing}
          onClose={close}
          onSaved={() => {
            reload();
            close();
          }}
        />
      )}
      {removing && (
        <Confirm
          title="Delete this filter?"
          sub={`${describe(removing)}. Email it already sorted stays where it is.`}
          confirmLabel="Delete filter"
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            api
              .delete(`/api/mail/filters/${removing.id}`)
              .then(() => toast('Filter deleted'))
              .catch(failed)
              .finally(reload);
            setRemoving(null);
          }}
        />
      )}
    </>
  );
}

function FilterDialog({
  filter,
  onClose,
  onSaved,
}: {
  filter: Partial<Filter>;
  onClose: () => void;
  onSaved: () => void;
}): ReactElement {
  const qc = useQueryClient();
  const [f, setF] = useState({
    from_has: filter.from_has ?? '',
    to_has: filter.to_has ?? '',
    subject_has: filter.subject_has ?? '',
    has_file: filter.has_file ?? false,
    action: filter.action ?? ('archive' as FilterAction),
    enabled: filter.enabled ?? true,
  });
  const [existing, setExisting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const text = (k: 'from_has' | 'to_has' | 'subject_has', label: string, hint: string) => (
    <Field label={label}>
      <Input
        value={f[k]}
        placeholder={hint}
        maxLength={200}
        autoComplete="off"
        onChange={(e) => setF({ ...f, [k]: e.target.value })}
      />
    </Field>
  );
  const ready = Boolean(f.from_has.trim() || f.to_has.trim() || f.subject_has.trim() || f.has_file);
  const save = async (): Promise<void> => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const body = { ...f, existing };
      const { applied } = filter.id
        ? await api.put<{ applied: number }>(`/api/mail/filters/${filter.id}`, body)
        : await api.post<{ applied: number }>('/api/mail/filters', body);
      if (existing) refreshMail(qc);
      toast(
        existing
          ? `Filter saved. ${applied === 1 ? '1 email' : `${applied} emails`} sorted.`
          : 'Filter saved'
      );
      onSaved();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={filter.id ? 'Edit filter' : 'New filter'}
      sub="Email has to match everything you fill in."
      onClose={onClose}
      onSubmit={() => void save()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready || busy}>
            {busy ? 'Saving…' : filter.id ? 'Save' : 'Create filter'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {text('from_has', 'From has', 'news@example.com')}
        {text('to_has', 'To has', 'support@')}
        {text('subject_has', 'Subject has', 'invoice')}
        <label className="flex w-fit items-center gap-2.5 font-semibold">
          <Checkbox checked={f.has_file} onChange={(has_file) => setF({ ...f, has_file })} /> Has a
          file
        </label>
        <Field label="Do this">
          <Dropdown
            full
            value={f.action}
            options={(Object.keys(DOES) as FilterAction[]).map((value) => ({
              value,
              label: DOES[value],
            }))}
            onChange={(action) => setF({ ...f, action })}
          />
        </Field>
        <label className="flex w-fit items-center gap-2.5 font-semibold">
          <Checkbox checked={existing} onChange={setExisting} /> Also for email that already arrived
        </label>
        <ErrorNote error={error} />
      </div>
    </Dialog>
  );
}

/* ── auto-reply ──────────────────────────────────────────────────── */

interface Away {
  enabled: boolean;
  starts_at: number | null;
  ends_at: number | null;
  message: string;
  updated_by: string | null;
}
const dayField = (ms: number | null): string => {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const DEFAULT_AWAY = 'Thanks for your email. I’m away and will answer when I’m back.';

function AutoReply(): ReactElement {
  const boxes = useMyBoxes();
  const [chosen, setChosen] = useState('');
  const me = useMe().data;
  const box = boxes.find((b) => b.id === (chosen || startBox(boxes, '', undefined, me?.email)));
  return (
    <>
      <PageHead title="Auto-reply" sub="Answers people while you’re away, once per person." />
      {box ? (
        <AwayForm
          key={box.id}
          boxId={box.id}
          picker={
            boxes.length > 1 && (
              <Set
                title="Mailbox"
                text={
                  box.shared_with?.length
                    ? 'Shared, so everyone in it sees this.'
                    : 'Each has its own.'
                }
              >
                <Dropdown
                  label="Mailbox"
                  value={box.id}
                  options={boxes.map((b) => ({ value: b.id, label: addressOf(b) }))}
                  onChange={setChosen}
                />
              </Set>
            )
          }
        />
      ) : (
        <Empty title="No mailboxes yet">Auto-reply answers email sent to a mailbox.</Empty>
      )}
    </>
  );
}

function AwayForm({ boxId, picker }: { boxId: string; picker: ReactNode }): ReactElement {
  const qc = useQueryClient();
  const { data, error, refetch } = useQuery({
    queryKey: ['mail-autoreply', boxId],
    queryFn: () => api.get<Away>(`/api/mail/autoreply/${boxId}`),
  });
  const [f, setF] = useState<{ on: boolean; first: string; last: string; message: string } | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (data && !f) {
      setF({
        on: data.enabled,
        first: dayField(data.starts_at),
        last: dayField(data.ends_at),
        message: data.message || DEFAULT_AWAY,
      });
    }
  }, [data, f]);
  if (!f) {
    return error ? (
      <Empty error={error} onRetry={() => void refetch()} />
    ) : (
      <Skeleton className="h-80 rounded-[22px]" />
    );
  }
  const starts = f.first ? new Date(`${f.first}T00:00:00`).getTime() : null;
  const ends = f.last ? new Date(`${f.last}T23:59:59`).getTime() : null;
  const over = f.on && ends !== null && ends < Date.now();
  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      await api.put(`/api/mail/autoreply/${boxId}`, {
        enabled: f.on,
        starts_at: starts,
        ends_at: ends,
        message: f.message,
      });
      void qc.invalidateQueries({ queryKey: ['mail-autoreply', boxId] });
      toast(f.on ? 'Auto-reply is on' : 'Auto-reply is off');
    } catch (err) {
      failed(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div>
        {picker}
        <Set title="Auto-reply" text="Turn this on when you leave.">
          <Switch label="Auto-reply" checked={f.on} onChange={(on) => setF({ ...f, on })} />
          {over && <Tag tone="warn">The last day has passed</Tag>}
        </Set>
        <Set title="Dates" text="Leave them empty to start now and stop when you turn it off.">
          <Input
            type="date"
            aria-label="First day"
            className="!w-[170px]"
            value={f.first}
            onChange={(e) => setF({ ...f, first: e.target.value })}
          />
          <span className="text-mute">to</span>
          <Input
            type="date"
            aria-label="Last day"
            className="!w-[170px]"
            min={f.first}
            value={f.last}
            onChange={(e) => setF({ ...f, last: e.target.value })}
          />
        </Set>
        <Set title="Message" text="Newsletters and other automatic email don’t get it.">
          <Textarea
            rows={4}
            aria-label="Message"
            maxLength={5000}
            value={f.message}
            onChange={(e) => setF({ ...f, message: e.target.value })}
          />
        </Set>
      </div>
      <Button
        className="mt-4"
        disabled={busy || (f.on && !f.message.trim())}
        onClick={() => void save()}
      >
        {busy ? 'Saving…' : 'Save'}
      </Button>
    </>
  );
}

/* ── blocked senders ─────────────────────────────────────────────── */

interface Block {
  pattern: string;
  kind: 'block' | 'spam';
  created_at: number;
}

function Blocked(): ReactElement {
  const qc = useQueryClient();
  const { data, isPending, error, refetch } = useQuery({
    queryKey: ['mail-blocks'],
    queryFn: () => api.get<Block[]>('/api/mail/blocks'),
  });
  const [adding, setAdding] = useState(false);
  const reload = (): void => void qc.invalidateQueries({ queryKey: ['mail-blocks'] });
  const add = (
    <Button onClick={() => setAdding(true)}>
      <Plus aria-hidden /> Block an address
    </Button>
  );
  return (
    <>
      <PageHead
        title="Blocked senders"
        sub="Email from people you block goes to Trash. Email from people you reported goes to Spam."
        action={add}
      />
      {isPending ? (
        <TableSkeleton rows={3} />
      ) : error || !data?.length ? (
        <Empty
          icon={<Ban />}
          title={error ? undefined : 'Nobody is blocked'}
          error={error}
          onRetry={() => void refetch()}
          action={add}
        >
          Block someone from the menu on any email, or add an address here.
        </Empty>
      ) : (
        <Table head={['Address', 'Goes to', 'Since', '']}>
          {data.map((b) => (
            <tr key={b.pattern}>
              <td>{b.pattern.includes('@') ? b.pattern : `Everyone @${b.pattern}`}</td>
              <td>{b.kind === 'block' ? 'Trash' : 'Spam'}</td>
              <td>{fmtWhen(b.created_at)}</td>
              <td className="text-right">
                <Button
                  variant="plain"
                  size="sm"
                  onClick={() => {
                    api
                      .delete(`/api/mail/blocks/${encodeURIComponent(b.pattern)}`)
                      .then(() => toast(`${b.pattern} is unblocked`))
                      .catch(failed)
                      .finally(reload);
                  }}
                >
                  {b.kind === 'block' ? 'Unblock' : 'Not spam'}
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {adding && (
        <BlockDialog
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            reload();
          }}
        />
      )}
    </>
  );
}

function BlockDialog({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => void;
}): ReactElement {
  const [pattern, setPattern] = useState('');
  const [error, setError] = useState<unknown>(null);
  return (
    <Dialog
      size="sm"
      title="Block an address"
      sub="Their email goes straight to Trash."
      onClose={onClose}
      onSubmit={() => {
        if (!pattern.trim()) return;
        api
          .post('/api/mail/blocks', { pattern: pattern.trim() })
          .then(() => {
            toast(`${pattern.trim()} is blocked`);
            onSaved();
          })
          .catch(setError);
      }}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!pattern.trim()}>
            Block
          </Button>
        </>
      }
    >
      <Field label="Address or domain" hint="example.com blocks everyone there.">
        <Input
          value={pattern}
          placeholder="someone@example.com"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setPattern(e.target.value)}
        />
      </Field>
      <ErrorNote error={error} className="mt-4" />
    </Dialog>
  );
}

/* ── account and instance ────────────────────────────────────────── */

function Account(): ReactElement {
  const me = useMe().data;
  const signOut = useSignOut();
  const [dialog, setDialog] = useState<'password' | 'everywhere' | null>(null);
  return (
    <>
      <PageHead title="Account" sub="How you sign in to Postey." />
      <div>
        <Set title="Email" text="You sign in with this.">
          <span className="min-w-0 truncate">{me?.email}</span>
          <Tag>{me?.role === 'admin' ? 'Admin' : 'Member'}</Tag>
        </Set>
        <Set title="Password" text="Changing it signs out your other devices.">
          <Button variant="plain" size="sm" onClick={() => setDialog('password')}>
            Change password
          </Button>
        </Set>
        <Set title="Sign out" text="Here, or on every device.">
          <Button variant="plain" size="sm" onClick={() => void signOut()}>
            Sign out
          </Button>
          <Button variant="plain" size="sm" onClick={() => setDialog('everywhere')}>
            Sign out everywhere
          </Button>
        </Set>
      </div>
      {dialog === 'password' && <PasswordDialog onClose={() => setDialog(null)} />}
      {dialog === 'everywhere' && <SignOutEverywhere onClose={() => setDialog(null)} />}
    </>
  );
}

function Instance(): ReactElement {
  const updates = useUpdates();
  const [destroy, setDestroy] = useState(false);
  const [state, setState] = useState<
    Awaited<ReturnType<typeof updates.check>> | 'idle' | 'checking'
  >('idle');
  const version = updates.version ? `v${updates.version}` : 'Local build';
  return (
    <>
      <PageHead title="This instance" sub="Postey runs in your own Cloudflare account." />
      <div>
        <Set
          title="Version"
          text={
            updates.available
              ? `${version}. Version ${updates.available} is out.`
              : state === 'current'
                ? `${version}. This is the newest version.`
                : state === 'failed'
                  ? `${version}. Couldn’t reach postey.app. Try again later.`
                  : version
          }
        >
          {updates.managed &&
            (updates.available ? (
              <a
                href={updates.href}
                target="_blank"
                rel="noreferrer"
                {...buttonLook({ size: 'sm' })}
              >
                Update to v{updates.available}
              </a>
            ) : (
              <Button
                variant="plain"
                size="sm"
                disabled={state === 'checking'}
                onClick={() => {
                  setState('checking');
                  void updates.check().then(setState);
                }}
              >
                {state === 'checking' ? 'Checking…' : 'Check for updates'}
              </Button>
            ))}
          <a
            href={changelogUrl}
            target="_blank"
            rel="noreferrer"
            {...buttonLook({ variant: 'plain', size: 'sm' })}
          >
            Release notes
          </a>
        </Set>
        <Set title="Backup" text="A copy of the database every night, kept for 14 days.">
          <Tag tone="ok">On</Tag>
        </Set>
        {updates.managed && (
          <Set
            title="Destroy this instance"
            text="Removes the Workers, the database and all stored email."
          >
            <Button variant="danger" size="sm" onClick={() => setDestroy(true)}>
              Destroy…
            </Button>
          </Set>
        )}
      </div>
      {destroy && <DestroyDialog onClose={() => setDestroy(false)} />}
    </>
  );
}
