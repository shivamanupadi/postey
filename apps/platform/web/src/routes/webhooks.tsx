import { useState, type ReactElement } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Plus, Webhook } from 'lucide-react';
import { api, fmtTime } from '@/lib/api';
import {
  Button,
  Checkbox,
  CodeBlock,
  Confirm,
  CopyButton,
  Dialog,
  Drawer,
  Empty,
  ErrorNote,
  Field,
  Input,
  KV,
  Mono,
  Note,
  Page,
  PageHead,
  Seg,
  Skeleton,
  Table,
  TableSkeleton,
  Tag,
  TextButton,
  toast,
} from '@/lib/ui';

/* ── checking the signature, in code ─────────────────────────────────── */

type VerifyLang = 'node' | 'python';

const VERIFY_SNIPPETS: Record<VerifyLang, string> = {
  node: `import { createHmac, timingSafeEqual } from "node:crypto";

// Set POSTEY_WEBHOOK_SECRET to this endpoint's signing secret (above).
// Verify against the RAW body - parse JSON only after this passes.
// The signature covers the timestamp, so a replayed request fails once
// it is more than 5 minutes old.
function verifyPostey(rawBody, timestampHeader, signatureHeader) {
  const ts = Number(timestampHeader);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const expected =
    "sha256=" +
    createHmac("sha256", process.env.POSTEY_WEBHOOK_SECRET)
      .update(\`\${timestampHeader}.\${rawBody}\`, "utf8")
      .digest("hex");
  const got = Buffer.from(signatureHeader ?? "");
  const want = Buffer.from(expected);
  return got.length === want.length && timingSafeEqual(got, want);
}

// Express example:
// app.post("/webhooks/postey", express.raw({ type: "*/*" }), (req, res) => {
//   if (!verifyPostey(req.body, req.get("Postey-Timestamp"), req.get("Postey-Signature-V2")))
//     return res.sendStatus(401);
//   const event = JSON.parse(req.body);
//   // event.type: "email.delivered" | "email.bounced" | ...
//   // event.data: { message_id, subject, from, recipient?, tags? }
//   res.sendStatus(200);
// });`,
  python: `import hmac, hashlib, os, time

# Set POSTEY_WEBHOOK_SECRET to this endpoint's signing secret (above).
# Verify against the RAW body bytes - parse JSON only after this passes.
# The signature covers the timestamp, so a replayed request fails once
# it is more than 5 minutes old.
def verify_postey(raw_body: bytes, timestamp: str | None, signature: str | None) -> bool:
    if not timestamp or not timestamp.isdigit() or abs(time.time() - int(timestamp)) > 300:
        return False
    expected = "sha256=" + hmac.new(
        os.environ["POSTEY_WEBHOOK_SECRET"].encode(),
        timestamp.encode() + b"." + raw_body,
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(signature or "", expected)

# Flask example:
# @app.post("/webhooks/postey")
# def postey_webhook():
#     h = request.headers
#     if not verify_postey(request.get_data(), h.get("Postey-Timestamp"), h.get("Postey-Signature-V2")):
#         return "", 401
#     event = request.get_json()  # {"type": "email.bounced", "data": {...}}
#     return "", 200`,
};

function VerifySnippet(): ReactElement {
  const [lang, setLang] = useState<VerifyLang>('node');
  return (
    <>
      <Seg
        label="Language"
        options={[
          { value: 'node', label: 'Node' },
          { value: 'python', label: 'Python' },
        ]}
        value={lang}
        onChange={setLang}
      />
      <CodeBlock className="mt-3" height="380px" code={VERIFY_SNIPPETS[lang]} />
    </>
  );
}

/* ── data ────────────────────────────────────────────────────────────── */

export const Route = createFileRoute('/webhooks')({
  component: WebhooksPage,
});

interface WebhookRow {
  id: string;
  url: string;
  secret_prefix: string;
  events_json: string;
  enabled: number;
  created_at: number;
}

interface DeliveryRow {
  id: string;
  event_type: string | null;
  status: string;
  attempts: number;
  response_code: number | null;
  last_attempt_at: number | null;
}

const EVENTS: Record<string, string> = {
  'email.sent': 'Sent',
  'email.delivered': 'Delivered',
  'email.bounced': 'Bounced',
  'email.complained': 'Marked as spam',
  'email.failed': 'Failed',
  'email.suppressed': 'Suppressed',
  'email.reply.received': 'Reply received',
};
const ALL_EVENTS = Object.keys(EVENTS);
const eventName = (e: string | null): string => (e ? (EVENTS[e] ?? e) : 'Event');

const eventsOf = (h: WebhookRow): string[] => {
  try {
    return JSON.parse(h.events_json) as string[];
  } catch {
    return [];
  }
};

const useDeliveries = (hookId: string) =>
  useQuery({
    queryKey: ['wh-deliveries', hookId],
    queryFn: () => api.get<DeliveryRow[]>(`/api/webhooks/${hookId}/deliveries`),
    staleTime: 15_000,
  });

/** The last few deliveries as green or red marks, oldest on the left. */
function DeliveryTicks({ hookId }: { hookId: string }): ReactElement {
  const deliveries = useDeliveries(hookId);
  if (deliveries.isLoading) return <Skeleton className="h-[17px] w-20" />;
  const recent = (deliveries.data ?? []).slice(0, 8).reverse();
  if (!recent.length)
    return <span className="text-mute">{deliveries.error ? 'Couldn’t load' : 'None yet'}</span>;
  const good = recent.filter((d) => d.status === 'delivered').length;
  return (
    <span
      role="img"
      aria-label={`${good} of the last ${recent.length} arrived`}
      className="flex gap-[3px]"
    >
      {recent.map((d) => (
        <i
          key={d.id}
          title={`${eventName(d.event_type)}: ${d.response_code ?? 'no answer'}`}
          className={`k-grow h-[17px] w-[7px] rounded-[3px] ${d.status === 'delivered' ? 'bg-[#5cb585]' : 'bg-[#e0685c]'}`}
        />
      ))}
    </span>
  );
}

const StateTag = ({ on }: { on: boolean }): ReactElement => (
  <Tag tone={on ? 'ok' : 'plain'}>{on ? 'On' : 'Off'}</Tag>
);

/* ── one endpoint ────────────────────────────────────────────────────── */

/** The full secret is only fetched for Show or Copy, and forgotten when the
 *  drawer closes. The list carries just its first characters. */
function SecretRow({ id, prefix }: { id: string; prefix: string }): ReactElement {
  const [secret, setSecret] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async (): Promise<string | null> => {
    if (secret) return secret;
    try {
      const res = await api.get<{ secret: string }>(`/api/webhooks/${id}/secret`);
      setSecret(res.secret);
      setError(null);
      return res.secret;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the secret');
      return null;
    }
  };
  return (
    <>
      <div className="k-copyline">
        <code className="k-mono">
          {shown && secret ? secret : `${prefix.slice(0, 6)}${'•'.repeat(16)}`}
        </code>
        <Button
          variant="plain"
          size="sm"
          onClick={() => {
            if (shown) setShown(false);
            else void load().then((s) => s && setShown(true));
          }}
        >
          {shown ? 'Hide' : 'Show'}
        </Button>
        <CopyButton text={load} />
      </div>
      <ErrorNote error={error} className="mt-2" />
    </>
  );
}

interface TestResult {
  ok: boolean;
  event: string;
  response_code: number | null;
  duration_ms: number;
  error?: string;
}

function EndpointDrawer({
  h,
  onClose,
  onEdit,
  onToggle,
  onDelete,
  toggling,
  toggleError,
}: {
  h: WebhookRow;
  onClose: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  toggling: boolean;
  toggleError: unknown;
}): ReactElement {
  const qc = useQueryClient();
  const deliveries = useDeliveries(h.id);
  const test = useMutation({
    mutationFn: () => api.post<TestResult>(`/api/webhooks/${h.id}/test`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['wh-deliveries', h.id] }),
  });
  const t = test.data;
  return (
    <Drawer
      title={<Mono className="!text-[15px] !tracking-normal">{h.url}</Mono>}
      sub={`Added ${fmtTime(h.created_at)}`}
      onClose={onClose}
    >
      <div className="flex flex-wrap items-center gap-[7px]">
        <StateTag on={Boolean(h.enabled)} />
        <span className="flex-1" />
        <Button variant="plain" size="sm" onClick={onEdit}>
          Edit
        </Button>
        <Button variant="plain" size="sm" onClick={() => test.mutate()} disabled={test.isPending}>
          {test.isPending ? 'Sending…' : 'Send test'}
        </Button>
        <Button variant="plain" size="sm" onClick={onToggle} disabled={toggling}>
          {h.enabled ? 'Turn off' : 'Turn on'}
        </Button>
        <Button variant="danger" size="sm" onClick={onDelete}>
          Delete
        </Button>
      </div>
      {t && !test.isPending && (
        <Note tone={t.ok ? 'good' : 'bad'} className="mt-3.5">
          {t.response_code
            ? `It answered ${t.response_code} in ${t.duration_ms} ms.`
            : `No answer after ${t.duration_ms} ms${t.error ? `: ${t.error}` : '.'}`}{' '}
          The test event was <Mono>{t.event}</Mono>.
        </Note>
      )}
      <ErrorNote error={test.error ?? toggleError} className="mt-3.5" />

      <h2 className="mt-6">Signing secret</h2>
      <p className="mb-2.5 text-mute">Use it to check that a call really came from Postey.</p>
      <SecretRow id={h.id} prefix={h.secret_prefix} />

      <h2 className="mb-2.5 mt-6">Check the signature</h2>
      <VerifySnippet />
      <p className="mt-3 text-sm text-mute">
        Each call has <Mono>Postey-Timestamp</Mono> (Unix seconds) and{' '}
        <Mono>Postey-Signature-V2</Mono>: <Mono>sha256=</Mono> and the hex HMAC-SHA256 of{' '}
        <Mono>timestamp.body</Mono>, made with this secret. Turn away anything more than 5 minutes
        old. The older <Mono>Postey-Signature</Mono>, over the body only, is still sent.
      </p>

      <h2 className="mb-2.5 mt-6">Events</h2>
      <div className="flex flex-wrap gap-1.5">
        {eventsOf(h).map((e) => (
          <span key={e} title={e}>
            <Tag>{eventName(e)}</Tag>
          </span>
        ))}
      </div>

      <h2 className="mb-1 mt-6">Recent deliveries</h2>
      {deliveries.data?.length ? (
        <KV
          rows={deliveries.data.slice(0, 20).map((d) => [
            <span key="e" className="text-ink">
              {eventName(d.event_type)}
            </span>,
            <span key="r" className="flex items-center gap-2.5">
              <Tag tone={d.status === 'delivered' ? 'ok' : 'bad'}>
                {d.response_code ?? 'No answer'}
                {d.attempts > 1 ? `, tried ${d.attempts} times` : ''}
              </Tag>
              <span className="text-sm font-normal text-mute">
                {d.last_attempt_at ? fmtTime(d.last_attempt_at) : 'Not tried yet'}
              </span>
            </span>,
          ])}
        />
      ) : deliveries.isLoading ? (
        <Skeleton className="h-20" />
      ) : deliveries.error ? (
        <ErrorNote error={deliveries.error} />
      ) : (
        <p className="text-mute">None yet.</p>
      )}
    </Drawer>
  );
}

/* ── add and edit ────────────────────────────────────────────────────── */

function EndpointDialog({
  hook,
  onClose,
  onSaved,
}: {
  /** Null when adding. */
  hook: WebhookRow | null;
  onClose: () => void;
  /** Called with the new endpoint's id after adding. */
  onSaved: (createdId: string | null) => void;
}): ReactElement {
  const [url, setUrl] = useState(hook?.url ?? '');
  const [events, setEvents] = useState<string[]>(hook ? eventsOf(hook) : ALL_EVENTS);
  const save = useMutation({
    mutationFn: async () => {
      if (hook) await api.put(`/api/webhooks/${hook.id}`, { url, events });
      else return (await api.post<{ id: string }>('/api/webhooks', { url, events })).id;
      return null;
    },
    onSuccess: onSaved,
  });
  const all = events.length === ALL_EVENTS.length;
  const ready = Boolean(url) && events.length > 0 && !save.isPending;
  return (
    <Dialog
      title={hook ? 'Edit endpoint' : 'Add an endpoint'}
      sub="Postey sends the events you choose to this address."
      onClose={onClose}
      onSubmit={() => ready && save.mutate()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready}>
            {save.isPending ? 'Saving…' : hook ? 'Save' : 'Add endpoint'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[18px]">
        <Field label="Address">
          <Input
            type="url"
            required
            placeholder="https://api.yourapp.com/postey"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </Field>
        <fieldset>
          <legend className="sr-only">Events</legend>
          <div className="mb-[7px] flex items-center justify-between">
            <span aria-hidden className="font-semibold">
              Events
            </span>
            <TextButton className="text-sm" onClick={() => setEvents(all ? [] : ALL_EVENTS)}>
              {all ? 'Clear all' : 'Select all'}
            </TextButton>
          </div>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {ALL_EVENTS.map((ev) => (
              <Checkbox
                key={ev}
                checked={events.includes(ev)}
                onChange={(on) =>
                  setEvents(ALL_EVENTS.filter((x) => (x === ev ? on : events.includes(x))))
                }
                className="py-2"
              >
                <span className="min-w-0">
                  <b className="block">{EVENTS[ev]}</b>
                  <Mono className="text-mute">{ev}</Mono>
                </span>
              </Checkbox>
            ))}
          </div>
        </fieldset>
        {!hook && (
          <p className="text-mute">Postey makes a signing secret for it. You’ll see it next.</p>
        )}
        <ErrorNote error={save.error} />
      </div>
    </Dialog>
  );
}

/* ── the page ────────────────────────────────────────────────────────── */

function WebhooksPage(): ReactElement {
  const qc = useQueryClient();
  const hooks = useQuery({
    queryKey: ['webhooks'],
    queryFn: () => api.get<WebhookRow[]>('/api/webhooks'),
  });
  const [editing, setEditing] = useState<WebhookRow | 'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<WebhookRow | null>(null);
  const open = hooks.data?.find((h) => h.id === openId) ?? null;

  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: ['webhooks'] });
    void qc.invalidateQueries({ queryKey: ['counts'] });
  };
  const toggle = useMutation({
    mutationFn: (h: WebhookRow) => api.put(`/api/webhooks/${h.id}`, { enabled: !h.enabled }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/webhooks/${id}`),
    onSuccess: () => {
      setDeleting(null);
      setOpenId(null);
      toast('Endpoint deleted');
      refresh();
    },
  });
  const show = (id: string): void => {
    toggle.reset();
    setOpenId(id);
  };
  const add = (
    <Button onClick={() => setEditing('new')}>
      <Plus />
      Add endpoint
    </Button>
  );

  return (
    <Page>
      <PageHead
        title="Webhooks"
        sub="Postey calls these addresses when something happens to an email."
        action={add}
      />
      {hooks.isLoading ? (
        <TableSkeleton rows={3} />
      ) : !hooks.data ? (
        <Empty error={hooks.error} onRetry={() => void hooks.refetch()} />
      ) : hooks.data.length ? (
        <Table head={['Endpoint', 'Events', 'Last deliveries', 'Status', '']}>
          {hooks.data.map((h) => (
            <tr key={h.id} data-click="" onClick={() => show(h.id)}>
              <td>
                <Mono className="block max-w-[340px] truncate">{h.url}</Mono>
              </td>
              <td>
                {eventsOf(h).length} event{eventsOf(h).length === 1 ? '' : 's'}
              </td>
              <td>
                <DeliveryTicks hookId={h.id} />
              </td>
              <td>
                <StateTag on={Boolean(h.enabled)} />
              </td>
              <td className="!text-right">
                <Button
                  variant="plain"
                  size="sm"
                  aria-label={`Open ${h.url}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    show(h.id);
                  }}
                >
                  Open
                  <ChevronRight className="-mr-1.5" />
                </Button>
              </td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty icon={<Webhook />} title="No webhooks yet" action={add}>
          Add an address and Postey tells it when email is delivered, bounces or gets a reply.
        </Empty>
      )}

      {open && (
        <EndpointDrawer
          key={open.id}
          h={open}
          onClose={() => setOpenId(null)}
          onEdit={() => setEditing(open)}
          onToggle={() => toggle.mutate(open)}
          onDelete={() => {
            remove.reset();
            setDeleting(open);
          }}
          toggling={toggle.isPending}
          toggleError={toggle.error}
        />
      )}
      {editing && (
        <EndpointDialog
          hook={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(createdId) => {
            // A new endpoint opens right away: its signing secret is there.
            if (createdId) setOpenId(createdId);
            setEditing(null);
            refresh();
          }}
        />
      )}
      {deleting && (
        <Confirm
          title="Delete this endpoint?"
          sub="This can’t be undone."
          confirmLabel="Delete endpoint"
          busy={remove.isPending}
          onConfirm={() => remove.mutate(deleting.id)}
          onCancel={() => setDeleting(null)}
        >
          <KV
            rows={[
              ['Address', <Mono>{deleting.url}</Mono>],
              ['Events', eventsOf(deleting).length],
              ['Added', fmtTime(deleting.created_at)],
            ]}
          />
          <p>
            Postey stops calling it and its history is removed.
            {Boolean(deleting.enabled) && (
              <>
                {' '}
                To pause it and keep both,{' '}
                <TextButton
                  onClick={() => {
                    toggle.mutate(deleting);
                    setDeleting(null);
                  }}
                >
                  turn it off instead
                </TextButton>
                .
              </>
            )}
          </p>
          <ErrorNote error={remove.error} />
        </Confirm>
      )}
    </Page>
  );
}
