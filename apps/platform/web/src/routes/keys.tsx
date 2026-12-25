import { useState, type ReactElement, type ReactNode } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CodeXml, KeyRound, Plus } from 'lucide-react';
import { api, fmtTime } from '@/lib/api';
import { useInstanceConfig } from '@/lib/instance';
import { useMe } from '@/lib/me';
import {
  Button,
  Chip,
  CodeBlock,
  Confirm,
  CopyButton,
  Dialog,
  Dropdown,
  Empty,
  ErrorNote,
  Field,
  Input,
  KV,
  Mono,
  Page,
  PageHead,
  Radio,
  Seg,
  Table,
  TableSkeleton,
  Tag,
  toast,
} from '@/lib/ui';

/* ── how to send, in code ────────────────────────────────────────────── */

type Lang = 'curl' | 'node' | 'python' | 'mcp';

function buildSnippet(lang: Lang, sendUrl: string, key: string, from: string): string {
  const url = `${sendUrl}/api/emails`;
  switch (lang) {
    case 'curl':
      return `curl -X POST ${url} \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "Acme <${from}>",
    "to": ["user@example.com"],
    "subject": "Hello from Postey",
    "html": "<h1>It works!</h1>"
  }'`;
    case 'node':
      return `const res = await fetch("${url}", {
  method: "POST",
  headers: {
    Authorization: "Bearer ${key}",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    from: "Acme <${from}>",
    to: ["user@example.com"],
    subject: "Hello from Postey",
    html: "<h1>It works!</h1>",
  }),
});
const { id } = await res.json();`;
    case 'python':
      return `import requests

res = requests.post(
    "${url}",
    headers={
        "Authorization": "Bearer ${key}",
        "User-Agent": "my-app/1.0",  # bot protection dislikes default UAs
    },
    json={
        "from": "Acme <${from}>",
        "to": ["user@example.com"],
        "subject": "Hello from Postey",
        "html": "<h1>It works!</h1>",
    },
)
print(res.json()["id"])`;
    case 'mcp':
      return `claude mcp add --transport http postey ${sendUrl}/api/mcp \\
  --header "Authorization: Bearer ${key}"`;
  }
}

const LANGS = [
  { value: 'curl', label: 'cURL' },
  { value: 'node', label: 'Node' },
  { value: 'python', label: 'Python' },
  { value: 'mcp', label: 'MCP' },
] as const;

interface DomainOption {
  id: string;
  name: string;
  status: string;
}

const useDomains = (): DomainOption[] | undefined =>
  useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<DomainOption[]>('/api/domains'),
  }).data;

function SendSnippets({ apiKey }: { apiKey: string | null }): ReactElement {
  const [lang, setLang] = useState<Lang>('curl');
  const config = useInstanceConfig();
  const domains = useDomains();
  const domain =
    domains?.find((d) => d.status === 'active')?.name ?? config?.sendingDomain ?? 'your-domain.com';
  return (
    <>
      <Seg label="Language" options={LANGS} value={lang} onChange={setLang} />
      <CodeBlock
        className="mt-3"
        code={buildSnippet(
          lang,
          config?.sendUrl ?? 'https://<your-send-worker>',
          apiKey ?? '<YOUR_API_KEY>',
          `hello@${domain}`
        )}
      />
    </>
  );
}

/* ── parts both kinds of keys share ──────────────────────────────────── */

export const Route = createFileRoute('/keys')({
  component: KeysPage,
});

interface KeyRow {
  id: string;
  name: string;
  key_prefix: string;
  domain_name: string | null;
  /** 'full' (admin keys: the whole API) or 'inbox' (a member's key). */
  scope: string;
  /** An inbox key pinned to one mailbox. */
  address: string | null;
  owner_email: string | null;
  last_used_at: number | null;
  created_at: number;
  revoked_at: number | null;
}

const lastUsed = (k: KeyRow): string => (k.last_used_at ? fmtTime(k.last_used_at) : 'Never');

/** What an admin's list says a key can reach. */
const reach = (k: KeyRow): ReactNode =>
  k.scope === 'full' ? (
    (k.domain_name ?? 'All domains')
  ) : k.address ? (
    <Mono>{k.address}</Mono>
  ) : (
    'All their mailboxes'
  );

/** The one time a key is visible. Only Done closes it: a stray click must
 *  not throw the key away. */
function KeyReady({
  name,
  sub,
  value,
  onDone,
  children,
}: {
  name: string;
  sub: ReactNode;
  value: string;
  onDone: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Dialog
      size="lg"
      title={`${name} is ready`}
      sub={sub}
      onClose={onDone}
      dismissible={false}
      foot={<Button onClick={onDone}>Done</Button>}
    >
      <div className="k-melon rounded-[22px] p-[18px]">
        <b>Copy this key now. It’s shown only once.</b>
        <div className="k-sheet my-3 flex items-center gap-2 rounded-2xl py-2 pl-4 pr-2">
          <code className="k-mono min-w-0 flex-1 select-all break-all">{value}</code>
          <CopyButton text={value} variant="dark" />
        </div>
        <p className="text-mute">If you lose it, revoke it and make a new one.</p>
      </div>
      {children}
    </Dialog>
  );
}

function RevokeKey({
  row,
  reaches,
  onClose,
}: {
  row: KeyRow;
  reaches: ReactNode;
  onClose: () => void;
}): ReactElement {
  const qc = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.delete(`/api/keys/${row.id}`),
    onSuccess: () => {
      onClose();
      toast(`${row.name} revoked`);
      qc.invalidateQueries({ queryKey: ['keys'] });
    },
  });
  return (
    <Confirm
      title={`Revoke ${row.name}?`}
      sub="This can’t be undone."
      confirmLabel="Revoke key"
      busy={revoke.isPending}
      onConfirm={() => revoke.mutate()}
      onCancel={onClose}
    >
      <KV
        rows={[
          ['Key', <Mono>{row.key_prefix}…</Mono>],
          ['Reaches', reaches],
          ['Last used', lastUsed(row)],
        ]}
      />
      <p>
        Anything using this key stops working right away.
        {row.scope === 'full' && ' Emails it already sent are kept.'}
      </p>
      <ErrorNote error={revoke.error} />
    </Confirm>
  );
}

function KeysPage(): ReactElement {
  const me = useMe();
  if (me.data && me.data.role !== 'admin') return <MemberKeysPage />;
  return <AdminKeysPage />;
}

/* ── an admin's keys ─────────────────────────────────────────────────── */

const FILTERS = ['active', 'revoked', 'all'] as const;
type Filter = (typeof FILTERS)[number];

function AdminKeysPage(): ReactElement {
  const keys = useQuery({ queryKey: ['keys'], queryFn: () => api.get<KeyRow[]>('/api/keys') });
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<KeyRow | null>(null);
  const [howto, setHowto] = useState(false);
  const [filter, setFilter] = useState<Filter>('active');

  const all = keys.data ?? [];
  const pick = (f: Filter): KeyRow[] =>
    f === 'all' ? all : all.filter((k) => Boolean(k.revoked_at) === (f === 'revoked'));
  const visible = pick(filter);
  const add = (
    <Button onClick={() => setCreating(true)}>
      <Plus />
      New key
    </Button>
  );

  return (
    <Page>
      <PageHead
        title="API keys"
        sub="Your apps send email with these. Each key is shown once."
        action={
          <>
            <Button variant="plain" onClick={() => setHowto(true)}>
              <CodeXml />
              How to send
            </Button>
            {add}
          </>
        }
      />
      {keys.isLoading ? (
        <TableSkeleton />
      ) : !keys.data ? (
        <Empty error={keys.error} onRetry={() => void keys.refetch()} />
      ) : all.length === 0 ? (
        <Empty icon={<KeyRound />} title="No keys yet" action={add}>
          Your app needs a key to send email.
        </Empty>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <Chip
                key={f}
                active={filter === f}
                onClick={() => setFilter(f)}
                label={f[0]!.toUpperCase() + f.slice(1)}
                count={pick(f).length}
              />
            ))}
          </div>
          {visible.length ? (
            <Table head={['Name', 'Key', 'Reaches', 'Owner', 'Last used', '']}>
              {visible.map((k) => (
                <tr key={k.id} className={k.revoked_at ? 'text-mute' : ''}>
                  <td>{k.name}</td>
                  <td>
                    <Mono>{k.key_prefix}…</Mono>
                  </td>
                  <td>{reach(k)}</td>
                  <td>
                    <span className="flex items-center gap-2">
                      <Tag>{k.scope === 'full' ? 'Admin' : 'Inbox only'}</Tag>
                      <span className="text-mute">{k.owner_email}</span>
                    </span>
                  </td>
                  <td>{k.revoked_at ? `Revoked ${fmtTime(k.revoked_at)}` : lastUsed(k)}</td>
                  <td className="!text-right">
                    {!k.revoked_at && (
                      <Button variant="danger" size="sm" onClick={() => setRevoking(k)}>
                        Revoke
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty icon={<KeyRound />} title={`No ${filter} keys`}>
              Try another filter.
            </Empty>
          )}
        </>
      )}

      {creating && <NewKey onClose={() => setCreating(false)} />}
      {revoking && (
        <RevokeKey row={revoking} reaches={reach(revoking)} onClose={() => setRevoking(null)} />
      )}
      {howto && (
        <Dialog
          size="lg"
          title="How to send email"
          sub="From your app, with any API key."
          onClose={() => setHowto(false)}
          foot={<Button onClick={() => setHowto(false)}>Done</Button>}
        >
          <p className="mb-4 text-mute">
            The request has the same shape as Resend’s. You can also send a template (
            <Mono>template_id</Mono> and <Mono>variables</Mono>), attachments in base64, and an
            idempotency key so a retry never sends twice.
          </p>
          <SendSnippets apiKey={null} />
        </Dialog>
      )}
    </Page>
  );
}

function NewKey({ onClose }: { onClose: () => void }): ReactElement {
  const qc = useQueryClient();
  const scopable = useDomains()?.filter((d) => d.status === 'active');
  const [name, setName] = useState('');
  const [domainId, setDomainId] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api.post<{ id: string; key: string }>('/api/keys', {
        name,
        ...(domainId ? { domain_id: domainId } : {}),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['keys'] }),
  });

  if (create.data) {
    const domain = scopable?.find((d) => d.id === domainId)?.name;
    return (
      <KeyReady
        key="ready"
        name={name}
        sub={domain ? `Works on ${domain}` : 'Works on all domains'}
        value={create.data.key}
        onDone={onClose}
      >
        <h2 className="mb-2.5 mt-6">Send your first email</h2>
        <SendSnippets apiKey={create.data.key} />
      </KeyReady>
    );
  }
  return (
    <Dialog
      key="form"
      title="New API key"
      sub="Shown once."
      onClose={onClose}
      onSubmit={() => name && !create.isPending && create.mutate()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={create.isPending || !name}>
            {create.isPending ? 'Creating…' : 'Create key'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[18px]">
        <Field label="Name">
          <Input
            placeholder="Shop backend"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field
          label="Can send from"
          hint="A key for one domain also sees only that domain’s emails, templates and suppressions. Use one of those inside an app."
        >
          <Dropdown
            full
            value={domainId}
            onChange={setDomainId}
            options={[
              { value: '', label: 'All domains' },
              ...(scopable ?? []).map((d) => ({ value: d.id, label: d.name })),
            ]}
          />
        </Field>
        <ErrorNote error={create.error} />
      </div>
    </Dialog>
  );
}

/* ── a member's keys: their mailboxes only ───────────────────────────── */

const memberReach = (k: KeyRow): ReactNode =>
  k.address ? <Mono>{k.address}</Mono> : 'All my mailboxes';

function MemberKeysPage(): ReactElement {
  const keys = useQuery({ queryKey: ['keys'], queryFn: () => api.get<KeyRow[]>('/api/keys') });
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<KeyRow | null>(null);
  const active = keys.data?.filter((k) => !k.revoked_at) ?? [];
  const add = (
    <Button onClick={() => setCreating(true)}>
      <Plus />
      New key
    </Button>
  );
  return (
    <Page>
      <PageHead
        title="AI keys"
        sub="Let an AI client read and answer email in your mailboxes. These keys can’t start new emails or reach anything else."
        action={add}
      />
      {keys.isLoading ? (
        <TableSkeleton />
      ) : !keys.data ? (
        <Empty error={keys.error} onRetry={() => void keys.refetch()} />
      ) : active.length ? (
        <Table head={['Name', 'Key', 'Can open', 'Last used', '']}>
          {active.map((k) => (
            <tr key={k.id}>
              <td>{k.name}</td>
              <td>
                <Mono>{k.key_prefix}…</Mono>
              </td>
              <td>{memberReach(k)}</td>
              <td>{lastUsed(k)}</td>
              <td className="!text-right">
                <Button variant="danger" size="sm" onClick={() => setRevoking(k)}>
                  Revoke
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty icon={<KeyRound />} title="No keys yet" action={add}>
          Create one to connect Claude or another AI client.
        </Empty>
      )}
      {creating && <NewMemberKey onClose={() => setCreating(false)} />}
      {revoking && (
        <RevokeKey
          row={revoking}
          reaches={memberReach(revoking)}
          onClose={() => setRevoking(null)}
        />
      )}
    </Page>
  );
}

function NewMemberKey({ onClose }: { onClose: () => void }): ReactElement {
  const qc = useQueryClient();
  const config = useInstanceConfig();
  const addresses = useQuery({
    queryKey: ['inbox-addresses'],
    queryFn: () =>
      api.get<{ id: string; local_part: string; domain_name: string }[]>('/api/inbox/addresses'),
  });
  const mailboxes = (addresses.data ?? []).map((a) => ({
    value: a.id,
    label: `${a.local_part}@${a.domain_name}`,
  }));
  const [name, setName] = useState('');
  const [one, setOne] = useState(false);
  const [picked, setPicked] = useState('');
  const addressId = picked || (mailboxes[0]?.value ?? '');
  const create = useMutation({
    mutationFn: () =>
      api.post<{ id: string; key: string }>('/api/keys', {
        name,
        ...(one && addressId ? { address_id: addressId } : {}),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['keys'] }),
  });
  const ready = Boolean(name) && !create.isPending && (!one || Boolean(addressId));

  if (create.data) {
    return (
      <KeyReady
        key="ready"
        name={name}
        sub={one ? mailboxes.find((m) => m.value === addressId)?.label : 'All my mailboxes'}
        value={create.data.key}
        onDone={onClose}
      >
        <h2 className="mb-2.5 mt-6">Connect Claude Code</h2>
        <CodeBlock
          code={buildSnippet(
            'mcp',
            config?.sendUrl ?? 'https://<your-send-worker>',
            create.data.key,
            ''
          )}
        />
      </KeyReady>
    );
  }
  const choice = 'flex cursor-pointer items-start gap-3 px-4 py-3.5';
  return (
    <Dialog
      key="form"
      title="New AI key"
      sub="Shown once."
      onClose={onClose}
      onSubmit={() => ready && create.mutate()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready}>
            {create.isPending ? 'Creating…' : 'Create key'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[18px]">
        <Field label="Name">
          <Input placeholder="Claude" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <fieldset>
          <legend className="mb-[7px] font-semibold">Can open</legend>
          <div className="rounded-[18px] border border-line">
            <label className={choice}>
              <Radio name="reach" checked={!one} onChange={() => setOne(false)} />
              <span>
                <b>All my mailboxes</b>
                <span className="block text-mute">
                  If a shared mailbox is taken away from you, this key loses it too.
                </span>
              </span>
            </label>
            <div className="border-t border-line">
              <label className={choice}>
                <Radio name="reach" checked={one} onChange={() => setOne(true)} />
                <b>Just one</b>
              </label>
              {one && (
                <div className="k-rise px-4 pb-4 pl-[49px]">
                  <Dropdown
                    full
                    label="Mailbox"
                    value={addressId}
                    onChange={setPicked}
                    options={mailboxes}
                  />
                </div>
              )}
            </div>
          </div>
        </fieldset>
        <p className="text-mute">
          It can read email and attachments, and reply. It can’t start new emails.
        </p>
        <ErrorNote error={create.error} />
      </div>
    </Dialog>
  );
}
