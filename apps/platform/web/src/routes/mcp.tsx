import { useState, type ReactElement } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useInstanceConfig } from '@/lib/instance';
import { api } from '@/lib/api';
import { useMe } from '@/lib/me';
import {
  Button,
  Card,
  Chip,
  CodeBlock,
  CopyButton,
  Dialog,
  Dropdown,
  ErrorNote,
  Field,
  Input,
  KV,
  Mono,
  Page,
  PageHead,
  Tag,
} from '@/lib/ui';

export const Route = createFileRoute('/mcp')({
  component: McpPage,
});

/* ── clients ─────────────────────────────────────────────────────────── */

type ClientId = 'claude-code' | 'claude-desktop' | 'cursor' | 'vscode' | 'windsurf' | 'zed';

const CLIENTS: { id: ClientId; label: string; icon: string }[] = [
  { id: 'claude-code', label: 'Claude Code', icon: '/mcp-clients/claude.svg' },
  { id: 'claude-desktop', label: 'Claude Desktop', icon: '/mcp-clients/claude.svg' },
  { id: 'cursor', label: 'Cursor', icon: '/mcp-clients/cursor.svg' },
  { id: 'vscode', label: 'VS Code', icon: '/mcp-clients/vscode.svg' },
  { id: 'windsurf', label: 'Windsurf', icon: '/mcp-clients/windsurf.svg' },
  { id: 'zed', label: 'Zed', icon: '/mcp-clients/zed.svg' },
];

const TOOLS: [name: string, what: string][] = [
  ['send_email', 'Send from any domain'],
  ['list_emails', 'Recent sends'],
  ['get_email', 'Delivery status'],
  ['list_replies', 'Received email'],
  ['get_reply', 'One received email'],
  ['get_reply_attachment', 'An attachment'],
  ['get_conversation', 'A whole conversation'],
  ['reply_to', 'Reply as the mailbox'],
  ['list_templates', 'Templates'],
  ['create_template', 'Save a template'],
  ['suppress_address', 'Block an address'],
  ['list_suppressions', 'Search blocked addresses'],
];

/** The tools a member's inbox key is offered (the server enforces this). */
const INBOX_TOOLS = [
  'list_replies',
  'get_reply',
  'get_reply_attachment',
  'get_conversation',
  'reply_to',
];

/** JSON-based clients embed the URL/key in a config file; mcp-remote bridges
 *  clients that only launch stdio servers. */
function buildConfig(
  client: ClientId,
  mcpUrl: string,
  key: string
): { title: string; snippet: string; hint: string } {
  const jsonHeaders = `"headers": { "Authorization": "Bearer ${key}" }`;
  switch (client) {
    case 'claude-code':
      return {
        title: 'Add Postey to Claude Code',
        snippet: `claude mcp add --transport http postey ${mcpUrl} \\
  --header "Authorization: Bearer ${key}"`,
        hint: 'Run it once in any project. Then ask Claude Code to list your recent email.',
      };
    case 'claude-desktop':
      return {
        title: 'Add Postey to Claude Desktop',
        snippet: `{
  "mcpServers": {
    "postey": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "${mcpUrl}",
        "--header", "Authorization: Bearer ${key}"
      ]
    }
  }
}`,
        hint: 'Settings, Developer, Edit Config (claude_desktop_config.json). Then restart the app.',
      };
    case 'cursor':
      return {
        title: 'Add Postey to Cursor',
        snippet: `{
  "mcpServers": {
    "postey": {
      "url": "${mcpUrl}",
      ${jsonHeaders}
    }
  }
}`,
        hint: 'Put it in .cursor/mcp.json in your project, or ~/.cursor/mcp.json for every project. Then reload.',
      };
    case 'vscode':
      return {
        title: 'Add Postey to VS Code',
        snippet: `{
  "servers": {
    "postey": {
      "type": "http",
      "url": "${mcpUrl}",
      ${jsonHeaders}
    }
  }
}`,
        hint: 'Put it in .vscode/mcp.json, then start the server from Extensions, MCP Servers.',
      };
    case 'windsurf':
      return {
        title: 'Add Postey to Windsurf',
        snippet: `{
  "mcpServers": {
    "postey": {
      "serverUrl": "${mcpUrl}",
      ${jsonHeaders}
    }
  }
}`,
        hint: 'Put it in ~/.codeium/windsurf/mcp_config.json, then refresh plugins in Cascade.',
      };
    case 'zed':
      return {
        title: 'Add Postey to Zed',
        snippet: `{
  "context_servers": {
    "postey": {
      "command": {
        "path": "npx",
        "args": [
          "-y", "mcp-remote", "${mcpUrl}",
          "--header", "Authorization: Bearer ${key}"
        ]
      }
    }
  }
}`,
        hint: 'Add it to Zed’s settings.json, then check the server in the Agent Panel settings.',
      };
  }
}

/* ── the page ────────────────────────────────────────────────────────── */

interface KeyRow {
  id: string;
  name: string;
  key_prefix: string;
  domain_name: string | null;
  revoked_at: number | null;
}

function McpPage(): ReactElement {
  const config = useInstanceConfig();
  const me = useMe();
  const admin = me.data?.role === 'admin';
  const keys = useQuery({ queryKey: ['keys'], queryFn: () => api.get<KeyRow[]>('/api/keys') });
  // A member's keys are inbox keys: they get the inbox tools only.
  const tools = admin ? TOOLS : TOOLS.filter(([name]) => INBOX_TOOLS.includes(name));

  const [client, setClient] = useState<ClientId>('claude-code');
  const [keyId, setKeyId] = useState('');
  /** A key made on this page. Only this one can be filled in: stored keys
   *  are hashed, so all that's left of them is the first characters. */
  const [minted, setMinted] = useState<{ id: string; key: string; name: string } | null>(null);
  const [creating, setCreating] = useState(false);

  const mcpUrl = `${config?.sendUrl ?? 'https://<your-send-worker>'}/api/mcp`;
  const active = keys.data?.filter((k) => !k.revoked_at) ?? [];
  const selected = active.find((k) => k.id === keyId);
  const cfg = buildConfig(
    client,
    mcpUrl,
    minted
      ? minted.key
      : selected
        ? `${selected.key_prefix}…  ⟵ paste the full key`
        : '<YOUR_API_KEY>'
  );
  const options = active.map((k) => ({ value: k.id, label: `${k.name} (${k.key_prefix}…)` }));
  // Until the list has reloaded with the new key in it.
  if (minted && !active.some((k) => k.id === minted.id))
    options.unshift({ value: minted.id, label: minted.name });

  return (
    <Page>
      <PageHead
        title="MCP server"
        sub={
          admin
            ? 'Connect Claude, Cursor or another AI client to this instance.'
            : 'Connect an AI client to your mailboxes. It can read email and reply.'
        }
      />
      <Card className="mb-3 !py-[18px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2>Address</h2>
          <code className="k-mono min-w-0 flex-1 basis-60 [overflow-wrap:anywhere]">{mcpUrl}</code>
          <CopyButton text={mcpUrl} />
        </div>
      </Card>
      <div className="grid items-start gap-3 min-[1180px]:grid-cols-[1.65fr_1fr]">
        <Card className="min-w-0">
          <h2>1. Choose your client</h2>
          <div className="mb-6 mt-3.5 flex flex-wrap gap-2">
            {CLIENTS.map((c) => (
              <Chip
                key={c.id}
                active={client === c.id}
                onClick={() => setClient(c.id)}
                icon={
                  <img
                    src={c.icon}
                    alt=""
                    // Black logos: white on the dark theme, except on the chosen (Melon) chip.
                    className={`h-4 w-4 ${
                      (c.id === 'cursor' || c.id === 'windsurf') && c.id !== client
                        ? 'dark:invert'
                        : ''
                    }`}
                  />
                }
                label={c.label}
              />
            ))}
          </div>

          <h2>2. Pick a key</h2>
          <div className="mb-2 mt-3.5 flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 basis-56">
              <Dropdown
                full
                label="Key"
                value={keyId}
                onChange={(id) => {
                  setKeyId(id);
                  if (minted && id !== minted.id) setMinted(null);
                }}
                options={[{ value: '', label: 'Choose a key' }, ...options]}
              />
            </span>
            <Button variant="plain" onClick={() => setCreating(true)}>
              <Plus />
              New key
            </Button>
          </div>
          <p className="mb-6 text-mute">
            {minted
              ? 'Your new key is filled in below. It’s only shown until you leave this page.'
              : 'Existing keys can’t be shown again, so paste yours in. Or make a new one here and it’s filled in for you.'}
          </p>
          <ErrorNote error={keys.error} className="-mt-3 mb-6" />

          <h2>3. {cfg.title}</h2>
          <p className="mb-3 mt-1 text-mute">{cfg.hint}</p>
          <CodeBlock code={cfg.snippet} />
        </Card>
        <Card title="What it can do" action={<Tag>{tools.length} tools</Tag>} className="min-w-0">
          <KV
            className="mt-1"
            rows={tools.map(([name, what]) => [
              <Mono key={name} className="text-ink">
                {name}
              </Mono>,
              <span key="w" className="font-normal text-mute">
                {what}
              </span>,
            ])}
          />
        </Card>
      </div>

      {creating && (
        <NewKey
          admin={admin}
          placeholder={CLIENTS.find((c) => c.id === client)!.label}
          onClose={() => setCreating(false)}
          onCreated={(key) => {
            setMinted(key);
            setKeyId(key.id);
            setCreating(false);
          }}
        />
      )}
    </Page>
  );
}

function NewKey({
  admin,
  placeholder,
  onClose,
  onCreated,
}: {
  admin: boolean;
  placeholder: string;
  onClose: () => void;
  onCreated: (key: { id: string; key: string; name: string }) => void;
}): ReactElement {
  const qc = useQueryClient();
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ id: string; name: string; status: string }[]>('/api/domains'),
    enabled: admin,
  });
  const [name, setName] = useState('');
  const [domainId, setDomainId] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api.post<{ id: string; key: string }>('/api/keys', {
        name,
        ...(domainId ? { domain_id: domainId } : {}),
      }),
    onSuccess: (data) => {
      onCreated({ ...data, name });
      qc.invalidateQueries({ queryKey: ['keys'] });
    },
  });
  const ready = Boolean(name) && !create.isPending;
  return (
    <Dialog
      title={admin ? 'New API key' : 'New AI key'}
      sub="It’s filled into the setup below, and shown only until you leave the page."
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
          <Input placeholder={placeholder} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {admin ? (
          <Field
            label="Can send from"
            hint="A key for one domain also sees only that domain’s emails, templates and suppressions."
          >
            <Dropdown
              full
              value={domainId}
              onChange={setDomainId}
              options={[
                { value: '', label: 'All domains' },
                ...(domains.data ?? [])
                  .filter((d) => d.status === 'active')
                  .map((d) => ({ value: d.id, label: d.name })),
              ]}
            />
          </Field>
        ) : (
          <p className="text-mute">
            It can open all your mailboxes. For just one, make the key on the AI keys page.
          </p>
        )}
        <ErrorNote error={create.error} />
      </div>
    </Dialog>
  );
}
