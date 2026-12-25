import { useState, type ReactElement, type ReactNode } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Download, List, Paperclip } from 'lucide-react';
import { api, ApiError, fmtTime, fmtSize } from '@/lib/api';
import {
  Card,
  CodeBlock,
  CopyButton,
  Empty,
  KV,
  Mono,
  Note,
  Page,
  PageHead,
  Seg,
  Skeleton,
  StatusTag,
  buttonLook,
  statusWord,
} from '@/lib/ui';

export const Route = createFileRoute('/emails/$id')({
  component: EmailDetail,
});

interface MessageDetail {
  id: string;
  from_email: string;
  from_name: string | null;
  to_json: string;
  cc_json: string | null;
  bcc_json: string | null;
  reply_to: string | null;
  subject: string;
  status: string;
  template_id: string | null;
  provider_message_id: string | null;
  error_code: string | null;
  error_message: string | null;
  attempts: number;
  created_at: number;
  sent_at: number | null;
  completed_at: number | null;
  recipients: { address: string; kind: string; status: string; error: string | null }[];
  events: { event: string; address: string | null; meta_json: string | null; created_at: number }[];
  body: {
    html: string | null;
    text: string | null;
    attachments?: { filename: string; type: string; size: number; disposition: string }[];
  } | null;
}

/** Compact one-liner out of an event's meta_json ({smtp, provider, reason, …}). */
const metaLine = (raw: string | null): string | null => {
  if (!raw) return null;
  try {
    const m = JSON.parse(raw) as Record<string, unknown>;
    const parts = Object.entries(m)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => (k === 'smtp' || k === 'reason' ? String(v) : `${k}: ${String(v)}`));
    return parts.length ? parts.join(', ').slice(0, 160) : null;
  } catch {
    return raw.slice(0, 160);
  }
};

/** The dot next to an event: green for good news, red for bad. */
const EVENT_DOT: Record<string, string> = {
  delivered: 'bg-ok',
  sent: 'bg-ok',
  queued: 'bg-warn',
  scheduled: 'bg-warn',
  deferred: 'bg-warn',
  rate_limited: 'bg-warn',
  bounced: 'bg-bad',
  complained: 'bg-bad',
  rejected: 'bg-bad',
  failed: 'bg-bad',
};

/** Statuses that still change as delivery events arrive. */
const IN_FLIGHT = new Set(['queued', 'sending', 'sent', 'deferred', 'partial']);

const KINDS: Record<string, string> = { to: 'To', cc: 'Cc', bcc: 'Bcc' };

const back = (
  <Link to="/emails" {...buttonLook({ variant: 'plain', size: 'sm' })}>
    <ArrowLeft aria-hidden />
    Email log
  </Link>
);

function EmailDetail(): ReactElement {
  const { id } = Route.useParams();
  const query = useQuery({
    queryKey: ['message', id],
    queryFn: () => api.get<MessageDetail>(`/api/messages/${id}`),
    // Delivery events keep arriving after the send: keep the page current
    // until the email settles - or for its first 10 minutes, since without
    // delivery tracking a status stays 'sent' for good.
    refetchInterval: (q) => {
      const d = q.state.data;
      return d && IN_FLIGHT.has(d.status) && Date.now() - d.created_at < 10 * 60_000 ? 5000 : false;
    },
  });
  const m = query.data;
  if (!m) {
    const gone = query.error instanceof ApiError && query.error.status === 404;
    return (
      <Page>
        <div className="mb-4">{back}</div>
        {query.isLoading ? (
          <div aria-busy className="grid gap-3">
            <Skeleton className="mb-4 h-11 w-3/5" />
            <Skeleton className="h-80 !rounded-[22px]" />
          </div>
        ) : gone ? (
          <Empty icon={<List />} title="No email with this ID">
            It may be older than the log keeps, or the link was cut short.
          </Empty>
        ) : (
          <Empty
            error={query.error ?? 'Something went wrong.'}
            onRetry={() => void query.refetch()}
          />
        )}
      </Page>
    );
  }

  const events = [...m.events].reverse();
  const latestMetaFor = (address: string): string | null =>
    metaLine(
      events.find((e) => e.address?.toLowerCase() === address.toLowerCase())?.meta_json ?? null
    );
  const list = (json: string): ReactNode => (JSON.parse(json) as string[]).join(', ');
  const attachments = m.body?.attachments ?? [];

  return (
    <Page>
      <PageHead
        back={back}
        title={m.subject || '(no subject)'}
        sub={
          <span className="flex flex-wrap items-center gap-2.5">
            <Mono className="[overflow-wrap:anywhere]">{m.id}</Mono>
            <CopyButton text={m.id} label="Copy ID" />
          </span>
        }
        action={<StatusTag status={m.status} />}
      />
      <div className="grid items-start gap-3 min-[1180px]:grid-cols-[1.65fr_1fr]">
        <div className="grid min-w-0 gap-3">
          <Body m={m} />
          <Card title="People">
            <KV
              className="mt-1"
              rows={m.recipients.map((r) => {
                const detail = r.error ?? latestMetaFor(r.address);
                return [
                  <span key="a">
                    <Mono className="text-ink">{r.address}</Mono>{' '}
                    <span className="text-sm">{KINDS[r.kind] ?? r.kind}</span>
                  </span>,
                  <span key="s" className="grid justify-items-end gap-1">
                    <StatusTag status={r.status} />
                    {detail && <span className="text-sm font-normal text-mute">{detail}</span>}
                  </span>,
                ];
              })}
            />
          </Card>
        </div>
        <div className="grid min-w-0 gap-3">
          <Card title="What happened">
            {events.length ? (
              <ol className="mt-3.5">
                {events.map((e, i) => (
                  <li
                    // From the oldest, so a new event is the only new row.
                    key={events.length - i}
                    className="k-rise relative pb-[18px] pl-6 last:pb-0"
                  >
                    {i < events.length - 1 && (
                      <span className="absolute bottom-0 left-[5px] top-4 w-px bg-line" />
                    )}
                    <span
                      className={`absolute left-0 top-[5px] h-[11px] w-[11px] rounded-full ${EVENT_DOT[e.event] ?? 'bg-edge'}`}
                    />
                    <b className="block">{statusWord(e.event)}</b>
                    {metaLine(e.meta_json) && (
                      <span className="block text-mute [overflow-wrap:anywhere]">
                        {metaLine(e.meta_json)}
                      </span>
                    )}
                    <span className="text-sm text-mute">{fmtTime(e.created_at)}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-1 text-mute">Nothing recorded yet.</p>
            )}
          </Card>
          <Card title="Details">
            <KV
              className="mt-1"
              rows={[
                ['From', m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email],
                ['To', list(m.to_json)],
                m.cc_json ? ['Cc', list(m.cc_json)] : null,
                m.reply_to ? ['Reply-To', m.reply_to] : null,
                ['Template', m.template_id ? <Mono>{m.template_id}</Mono> : 'None'],
                m.provider_message_id
                  ? ['Cloudflare ID', <Mono>{m.provider_message_id}</Mono>]
                  : null,
                ['Attempts', m.attempts],
                ['Created', fmtTime(m.created_at)],
                m.sent_at ? ['Sent', fmtTime(m.sent_at)] : null,
                m.completed_at ? ['Finished', fmtTime(m.completed_at)] : null,
              ]}
            />
          </Card>
          {attachments.length > 0 && (
            <Card title="Attachments">
              <div className="mt-3 grid gap-2">
                {attachments.map((a, i) => (
                  <a
                    key={i}
                    href={`/api/messages/${m.id}/attachments/${i}`}
                    download={a.filename}
                    className="flex items-center gap-2.5 rounded-2xl border border-line px-3.5 py-2.5 transition-colors hover:bg-well"
                  >
                    <Paperclip aria-hidden className="h-4 w-4 text-mute" />
                    <span className="min-w-0 flex-1 truncate font-semibold">{a.filename}</span>
                    <span className="text-sm text-mute">
                      {fmtSize(a.size)}
                      {a.disposition === 'inline' ? ', in the text' : ''}
                    </span>
                    <Download aria-hidden className="h-4 w-4 text-mute" />
                  </a>
                ))}
              </div>
            </Card>
          )}
        </div>
      </div>
    </Page>
  );
}

/** What was sent, as it looks and as it's written. */
function Body({ m }: { m: MessageDetail }): ReactElement {
  const [view, setView] = useState<'preview' | 'html' | 'text'>('preview');
  const body = m.body;
  return (
    <Card
      title="Email"
      action={
        body && (
          <Seg
            label="Show as"
            size="sm"
            options={[
              { value: 'preview', label: 'Preview' },
              { value: 'html', label: 'HTML' },
              { value: 'text', label: 'Text' },
            ]}
            value={view}
            onChange={setView}
          />
        )
      }
    >
      <div className="mt-4">
        {!body ? (
          <p className="text-mute">The text of this email wasn’t kept.</p>
        ) : view === 'preview' ? (
          body.html ? (
            <iframe
              title="Preview"
              sandbox=""
              srcDoc={body.html}
              className="h-[440px] w-full rounded-2xl border border-line bg-white"
            />
          ) : (
            <pre className="max-h-[440px] overflow-auto whitespace-pre-wrap rounded-2xl border border-line p-[18px] font-sans">
              {body.text ?? 'This email has no text.'}
            </pre>
          )
        ) : body[view] ? (
          <CodeBlock code={body[view]} height="440px" />
        ) : (
          <p className="text-mute">
            This email was sent without {view === 'html' ? 'HTML' : 'a plain text version'}.
          </p>
        )}
      </div>
      {m.error_code && (
        <Note tone="bad" className="mt-3.5">
          <Mono>{m.error_code}</Mono>
          {m.error_message && `: ${m.error_message}`}
        </Note>
      )}
    </Card>
  );
}
