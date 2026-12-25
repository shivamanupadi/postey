import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronRight, List } from 'lucide-react';
import { api, fmtTime, fmtWhen } from '@/lib/api';
import {
  Button,
  Chip,
  Dropdown,
  Empty,
  Mono,
  Page,
  PageHead,
  SearchInput,
  StatusTag,
  Table,
  TableSkeleton,
  Tag,
  TextButton,
  buttonLook,
  statusWord,
} from '@/lib/ui';

/* Every filter lives in the URL, so opening an email and pressing Back
 * returns to the same filtered log, and a filtered view can be shared. The
 * default date range (30 days) stays out of the URL. */
interface EmailsSearch {
  status?: string;
  q?: string;
  date?: DateKey;
  domain?: string;
  template?: string;
}
const DATE_KEYS = ['today', '7d', '30d', 'all'] as const;
type DateKey = (typeof DATE_KEYS)[number];
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

export const Route = createFileRoute('/emails/')({
  component: EmailsPage,
  validateSearch: (s: Record<string, unknown>): EmailsSearch => {
    const date = DATE_KEYS.find((k) => k === s.date && k !== '30d');
    return {
      ...(str(s.status) ? { status: str(s.status) } : {}),
      ...(str(s.q) ? { q: str(s.q) } : {}),
      ...(date ? { date } : {}),
      ...(str(s.domain) ? { domain: str(s.domain) } : {}),
      ...(str(s.template) ? { template: str(s.template) } : {}),
    };
  },
});

interface MessageRow {
  id: string;
  from_email: string;
  from_name: string | null;
  to_json: string;
  subject: string;
  status: string;
  error_code: string | null;
  template_id: string | null;
  created_at: number;
  recipient_count: number;
  /** The person who sent it from the dashboard or an inbox key. */
  sent_by: string | null;
}

interface MessagePage {
  data: MessageRow[];
  nextBefore: number | null;
  nextBeforeId?: string | null;
}

const DATE_OPTIONS: { value: DateKey; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'all', label: 'All time' },
];

/** The window's start, computed once when the filter is picked (see the
 *  useMemo below): it's a lower bound, so new mail still shows, and the
 *  query keys - and the pages already loaded - stay put. */
function afterOf(key: DateKey): number {
  const now = Date.now();
  if (key === 'today') return new Date().setHours(0, 0, 0, 0);
  if (key === '7d') return now - 7 * 86_400_000;
  if (key === '30d') return now - 30 * 86_400_000;
  return 0;
}

/** Chip order mirrors the delivery lifecycle. */
const STATUS_ORDER = [
  'delivered',
  'sent',
  'queued',
  'scheduled',
  'sending',
  'deferred',
  'partial',
  'bounced',
  'complained',
  'rejected',
  'failed',
  'suppressed',
];

const PAGE_SIZE = 50;

/** Raw fetch that keeps the cursor - api.get unwraps `.data` and would lose it. */
const fetchMessages = (params: URLSearchParams): Promise<MessagePage> =>
  api.page<MessagePage>(`/api/messages?${params}`);

function EmailsPage(): ReactElement {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const status = search.status ?? '';
  const dateKey: DateKey = search.date ?? '30d';
  const domainId = search.domain ?? '';
  const templateId = search.template ?? '';
  const qDebounced = search.q ?? '';
  const setSearch = (patch: Partial<EmailsSearch>): void =>
    void navigate({
      search: (prev) => {
        const next: EmailsSearch = { ...prev, ...patch };
        for (const k of Object.keys(next) as (keyof EmailsSearch)[]) {
          if (!next[k] || (k === 'date' && next[k] === '30d')) delete next[k];
        }
        return next;
      },
      replace: true,
    });

  // The box is local while typing; the URL gets the value once typing pauses.
  const [q, setQ] = useState(qDebounced);
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (q.trim() !== qDebounced) setSearch({ q: q.trim() });
    }, 350);
    return () => window.clearTimeout(t);
  }, [q]);
  // Back/forward changed the URL: show its search text.
  useEffect(() => {
    if (q.trim() !== qDebounced) setQ(qDebounced);
  }, [qDebounced]);

  const after = useMemo(() => afterOf(dateKey), [dateKey]);
  const filterParams = useMemo(() => {
    const p = new URLSearchParams();
    if (after > 0) p.set('after', String(after));
    if (domainId) p.set('domain_id', domainId);
    if (templateId) p.set('template_id', templateId);
    if (qDebounced) p.set('q', qDebounced);
    return p;
  }, [after, domainId, templateId, qDebounced]);

  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ id: string; name: string }[]>('/api/domains'),
  });
  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: () => api.get<{ id: string; slug: string; version: number }[]>('/api/templates'),
  });
  const counts = useQuery({
    queryKey: ['msg-counts', filterParams.toString()],
    queryFn: () => api.get<Record<string, number>>(`/api/messages/status-counts?${filterParams}`),
    refetchInterval: 30_000,
    placeholderData: keepPreviousData,
  });

  const messages = useInfiniteQuery({
    queryKey: ['messages', filterParams.toString(), status],
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams(filterParams);
      p.set('limit', String(PAGE_SIZE));
      if (status) p.set('status', status);
      if (pageParam) {
        p.set('before', String(pageParam.at));
        if (pageParam.id) p.set('before_id', pageParam.id);
      }
      return fetchMessages(p);
    },
    initialPageParam: null as { at: number; id: string | null } | null,
    getNextPageParam: (last) =>
      last.nextBefore === null ? null : { at: last.nextBefore, id: last.nextBeforeId ?? null },
    // Live while only the first page is loaded; once someone pages back
    // through history, refetching every loaded page each 15 s is waste.
    refetchInterval: (q) => ((q.state.data?.pages.length ?? 1) > 1 ? false : 15_000),
  });

  const rows = messages.data?.pages.flatMap((p) => p.data) ?? [];
  const total = Object.values(counts.data ?? {}).reduce((a, b) => a + b, 0);
  const chipStatuses = STATUS_ORDER.filter((s) => (counts.data?.[s] ?? 0) > 0);
  const templateSlug = (id: string | null): string | null =>
    id ? (templates.data?.find((t) => t.id === id)?.slug ?? null) : null;
  const setStatus = (s: string): void => setSearch({ status: s });

  const filtersActive = Boolean(q || domainId || templateId || status || dateKey !== '30d');
  const resetFilters = (): void => {
    setQ('');
    void navigate({ search: {}, replace: true });
  };

  return (
    <Page>
      <PageHead
        title="Email log"
        sub="Every email this instance has sent, from people and from apps."
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput
          value={q}
          onChange={setQ}
          placeholder="Search subject or person"
          className="min-w-[220px] flex-1"
        />
        <Dropdown
          label="Dates"
          value={dateKey}
          options={DATE_OPTIONS}
          onChange={(v) => setSearch({ date: v })}
        />
        <Dropdown
          label="Domain"
          value={domainId}
          onChange={(v) => setSearch({ domain: v })}
          options={[
            { value: '', label: 'All domains' },
            ...(domains.data ?? []).map((d) => ({ value: d.id, label: d.name })),
          ]}
        />
        <Dropdown
          label="Template"
          value={templateId}
          onChange={(v) => setSearch({ template: v })}
          options={[
            { value: '', label: 'Any template' },
            ...(templates.data ?? []).map((t) => ({ value: t.id, label: t.slug })),
          ]}
        />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Chip active={status === ''} onClick={() => setStatus('')} label="All" count={total} />
        {chipStatuses.map((s) => (
          <Chip
            key={s}
            active={status === s}
            onClick={() => setStatus(s)}
            label={statusWord(s)}
            count={counts.data?.[s] ?? 0}
          />
        ))}
        {filtersActive && (
          <TextButton className="ml-auto text-sm" onClick={resetFilters}>
            Reset filters
          </TextButton>
        )}
      </div>

      {rows.length > 0 ? (
        <Table
          head={['Status', 'To', 'Subject', 'Sent by', 'When', '']}
          foot={
            <>
              <span className="tabular-nums">Showing {rows.length}, newest first</span>
              {messages.hasNextPage ? (
                <Button
                  variant="plain"
                  size="sm"
                  onClick={() => void messages.fetchNextPage()}
                  disabled={messages.isFetchingNextPage}
                >
                  {messages.isFetchingNextPage ? 'Loading…' : `Load ${PAGE_SIZE} more`}
                </Button>
              ) : (
                <span>That’s all of them</span>
              )}
            </>
          }
        >
          {rows.map((m) => (
            <tr
              key={m.id}
              data-click=""
              onClick={(e) => {
                // The link in the row handles its own clicks (and ⌘-clicks).
                if ((e.target as Element).closest('a')) return;
                void navigate({ to: '/emails/$id', params: { id: m.id } });
              }}
            >
              <td>
                <StatusTag status={m.status} />
                {m.error_code && (
                  <Mono className="mt-1.5 block !text-xs font-normal text-bad">{m.error_code}</Mono>
                )}
              </td>
              <td>
                <Mono className="block max-w-[250px] truncate">
                  {(JSON.parse(m.to_json) as string[])[0]}
                </Mono>
                {m.recipient_count > 1 && (
                  <span className="text-sm text-mute">and {m.recipient_count - 1} more</span>
                )}
              </td>
              <td>
                <span className="block max-w-[240px] truncate">{m.subject}</span>
              </td>
              <td>
                <span className="flex items-center gap-2">
                  <span className="max-w-[180px] truncate">{m.sent_by ?? 'API'}</span>
                  {templateSlug(m.template_id) && <Tag>{templateSlug(m.template_id)}</Tag>}
                </span>
              </td>
              <td title={fmtTime(m.created_at)}>{fmtWhen(m.created_at)}</td>
              <td className="!text-right">
                <Link
                  to="/emails/$id"
                  params={{ id: m.id }}
                  aria-label={`Open ${m.subject}`}
                  {...buttonLook({ variant: 'plain', size: 'sm' })}
                >
                  Open
                  <ChevronRight className="-mr-1.5" />
                </Link>
              </td>
            </tr>
          ))}
        </Table>
      ) : messages.isLoading ? (
        <TableSkeleton rows={6} />
      ) : messages.error ? (
        <Empty error={messages.error} onRetry={() => void messages.refetch()} />
      ) : filtersActive ? (
        <Empty
          icon={<List />}
          title="No emails match"
          action={
            <Button variant="plain" onClick={resetFilters}>
              Reset filters
            </Button>
          }
        >
          Try a wider date range, another filter, or clear the search.
        </Empty>
      ) : (
        <Empty
          icon={<List />}
          title="No emails in the last 30 days"
          action={
            <Link to="/keys" {...buttonLook()}>
              Create an API key
            </Link>
          }
        >
          Every email you or your apps send is listed here. The API keys page has code to send the
          first one.
        </Empty>
      )}
    </Page>
  );
}
