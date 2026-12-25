import type { ReactElement, ReactNode } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  ChartColumn,
  Clock,
  MailCheck,
  MailX,
  Send,
  type LucideIcon,
} from 'lucide-react';
import { api } from '@/lib/api';
import { Card, Empty, ErrorNote, Page, PageHead, Skeleton, StatusTag, buttonLook } from '@/lib/ui';

export const Route = createFileRoute('/sending')({
  component: Overview,
});

interface AttentionRow {
  id: string;
  to_json: string;
  status: string;
  error_code: string | null;
  error_message: string | null;
  created_at: number;
}

interface OverviewData {
  sentToday: number;
  rejectedToday: number;
  last7d: number;
  byStatus: Record<string, number>;
  suppressions: number;
  activeDomains: number;
  daily: { day: string; n: number }[];
  queuedNow: number;
  lastSendAt: number | null;
  attention: AttentionRow[];
  suppressed7d: number;
  lastBackupAt?: number | null;
  backupFailed?: string[];
}

interface RecentRow {
  id: string;
  to_json: string;
  subject: string;
  status: string;
  created_at: number;
}

const ago = (ms: number): string => {
  const mins = Math.floor((Date.now() - ms) / 60_000);
  if (!Number.isFinite(mins) || mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days > 1 ? 's' : ''} ago`;
};

const firstTo = (toJson: string): string => {
  try {
    return (JSON.parse(toJson) as string[])[0] ?? '?';
  } catch {
    return '?';
  }
};

function Stat({
  icon: Icon,
  label,
  value,
  hint,
  melon = false,
}: {
  icon: LucideIcon;
  label: string;
  /** Undefined while loading. */
  value: string | undefined;
  hint: string;
  melon?: boolean;
}): ReactElement {
  return (
    <div className={`rounded-[22px] p-5 ${melon ? 'k-melon' : 'border border-line bg-card'}`}>
      <span className="flex items-center gap-2">
        <Icon aria-hidden className="h-[18px] w-[18px]" />
        {label}
      </span>
      {value === undefined ? (
        <Skeleton className="mb-2 mt-4 h-8 w-24" />
      ) : (
        <b className="my-2 block text-[40px] !font-semibold leading-none tracking-[-0.05em] tabular-nums">
          {value}
        </b>
      )}
      <span className="text-mute">{value === undefined ? '\u00a0' : hint}</span>
    </div>
  );
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Emails per UTC day, the last 14 of them, today in Melon. */
function DailyChart({ daily }: { daily: OverviewData['daily'] }): ReactElement {
  const byDay = new Map(daily.map((d) => [d.day, d.n]));
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(Date.now() - (13 - i) * 86_400_000);
    const key = d.toISOString().slice(0, 10);
    return { key, label: WEEKDAY[d.getUTCDay()]!, n: byDay.get(key) ?? 0 };
  });
  const max = Math.max(1, ...days.map((d) => d.n));
  return (
    <ul aria-label="Emails per day, last 14 days" className="mt-4 flex gap-1.5 sm:gap-2">
      {days.map((d, i) => (
        <li
          key={d.key}
          title={`${d.key}: ${d.n} sent`}
          className="group min-w-0 flex-1 text-center"
        >
          <span className="sr-only">
            {d.key}: {d.n}
          </span>
          <span aria-hidden className="flex h-[210px] flex-col justify-end">
            <span
              className={`mb-1 text-xs tabular-nums ${d.n === max ? 'text-ink' : 'text-mute max-sm:hidden'}`}
            >
              {d.n > 0 && d.n.toLocaleString()}
            </span>
            <span
              className={`k-grow block rounded-[9px] ${i === 13 ? 'bg-accent' : 'bg-well group-hover:bg-edge'}`}
              style={{
                height: d.n ? Math.max(8, (d.n / max) * 185) : 3,
                animationDelay: `${i * 12}ms`,
              }}
            />
          </span>
          <span aria-hidden className="mt-2 block text-xs text-mute">
            <span className="sm:hidden">{d.label[0]}</span>
            <span className="max-sm:hidden">{d.label}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One email in a card's list. */
function EmailRow({
  id,
  title,
  detail,
  status,
}: {
  id: string;
  title: string;
  detail: ReactNode;
  status: string;
}): ReactElement {
  return (
    <Link
      to="/emails/$id"
      params={{ id }}
      className="-mx-2.5 flex items-center gap-3 rounded-[14px] px-2.5 py-2.5 transition-colors hover:bg-well"
    >
      <span className="min-w-0 flex-1">
        <b className="block truncate">{title}</b>
        <span className="block truncate text-mute">{detail}</span>
      </span>
      <StatusTag status={status} />
    </Link>
  );
}

function Overview(): ReactElement {
  const overview = useQuery({
    queryKey: ['overview'],
    queryFn: () => api.get<OverviewData>('/api/overview'),
    refetchInterval: 30_000,
  });
  const recent = useQuery({
    queryKey: ['recent-messages'],
    queryFn: () => api.get<RecentRow[]>('/api/messages?limit=5'),
    refetchInterval: 30_000,
  });
  const d = overview.data;

  const delivered = d?.byStatus.delivered ?? 0;
  const hardBounces = (d?.byStatus.bounced ?? 0) + (d?.byStatus.complained ?? 0);
  const deliveredRate = d && d.last7d > 0 ? (delivered / d.last7d) * 100 : null;
  const bounceRate = d && d.last7d > 0 ? (hardBounces / d.last7d) * 100 : null;
  const fmtRate = (r: number | null): string =>
    r === null ? '-' : `${r.toFixed(r >= 10 ? 0 : 1)}%`;

  const count = (n: number): string => n.toLocaleString();
  const never = d && !d.lastSendAt && d.daily.length === 0;

  return (
    <Page>
      <PageHead
        title="Overview"
        sub="Email your apps and people sent, and how it went."
        action={
          <Link to="/emails" {...buttonLook({ variant: 'plain' })}>
            Email log
            <ArrowRight aria-hidden />
          </Link>
        }
      />
      {overview.error && !d ? (
        <Empty error={overview.error} onRetry={() => void overview.refetch()} />
      ) : (
        <div className="grid gap-3">
          <div className="grid gap-3 sm:grid-cols-2 min-[1100px]:grid-cols-4">
            <Stat
              icon={Send}
              // Cloudflare's daily cap resets at midnight UTC, so this day does too.
              label="Sent today (UTC)"
              value={d && count(d.sentToday)}
              hint={d?.lastSendAt ? `Last one ${ago(d.lastSendAt)}` : 'Nothing sent yet'}
            />
            <Stat
              icon={MailCheck}
              melon
              label="Delivered, 7 days"
              value={d && fmtRate(deliveredRate)}
              hint={
                d && d.last7d > 0
                  ? `${count(delivered)} of ${count(d.last7d)}`
                  : 'Nothing sent this week'
              }
            />
            <Stat
              icon={MailX}
              label="Bounced, 7 days"
              value={d && fmtRate(bounceRate)}
              hint={hardBounces > 0 ? `${count(hardBounces)}, now suppressed` : 'No bounces'}
            />
            <Stat
              icon={Clock}
              label="Waiting now"
              value={d && count(d.queuedNow)}
              hint={d && d.queuedNow > 0 ? 'Sending shortly' : 'Nothing waiting'}
            />
          </div>

          {never ? (
            <Empty
              icon={<ChartColumn />}
              title="Nothing sent yet"
              action={
                <Link to="/keys" {...buttonLook()}>
                  Create an API key
                </Link>
              }
            >
              Create an API key to send from your app, or write an email from the inbox.
            </Empty>
          ) : (
            <>
              <Card title="Emails per day" sub="Last 14 days">
                {!d ? (
                  <Skeleton className="mt-4 h-[236px]" />
                ) : d.daily.length ? (
                  <DailyChart daily={d.daily} />
                ) : (
                  <p className="mt-4 text-mute">Nothing was sent in the last 14 days.</p>
                )}
              </Card>
              <div className="grid items-start gap-3 min-[1180px]:grid-cols-[1.65fr_1fr]">
                <Card
                  className="min-w-0"
                  title="Recent"
                  action={
                    <Link to="/emails" {...buttonLook({ variant: 'plain', size: 'sm' })}>
                      See all
                    </Link>
                  }
                >
                  <div className="mt-2">
                    {recent.data?.map((m) => (
                      <EmailRow
                        key={m.id}
                        id={m.id}
                        title={m.subject || '(no subject)'}
                        detail={`${firstTo(m.to_json)}, ${ago(m.created_at)}`}
                        status={m.status}
                      />
                    ))}
                    {recent.isLoading && <Skeleton className="h-40" />}
                    {recent.data?.length === 0 && <p className="text-mute">No emails sent yet.</p>}
                    {!recent.data && <ErrorNote error={recent.error} />}
                  </div>
                </Card>
                <Card
                  className="min-w-0"
                  title="Needs attention"
                  sub="Bounced or failed in the last 7 days"
                >
                  <div className="mt-2">
                    {d?.attention.map((a) => (
                      <EmailRow
                        key={a.id}
                        id={a.id}
                        title={firstTo(a.to_json)}
                        detail={
                          [a.error_code, a.error_message].filter(Boolean).join(': ') ||
                          ago(a.created_at)
                        }
                        status={a.status}
                      />
                    ))}
                    {!d && <Skeleton className="h-24" />}
                    {d?.attention.length === 0 && (
                      <p className="text-mute">Nothing needs attention.</p>
                    )}
                  </div>
                  {d && d.suppressed7d > 0 && (
                    <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-2">
                      <Link to="/suppressions" {...buttonLook({ variant: 'plain', size: 'sm' })}>
                        Review suppressions
                      </Link>
                      <span className="text-sm text-mute">{count(d.suppressed7d)} this week</span>
                    </div>
                  )}
                </Card>
              </div>
            </>
          )}

          {/* The nightly export lands in the instance's own bucket; there is
              nothing to configure. */}
          {d && (
            <p className={`px-1.5 pt-1.5 ${d.backupFailed?.length ? 'text-bad' : 'text-mute'}`}>
              {d.lastBackupAt && d.backupFailed?.length
                ? `The last database backup (${ago(d.lastBackupAt)}) is incomplete: ${d.backupFailed.join(', ')} couldn’t be saved. It runs again tonight at 02:00 UTC.`
                : d.lastBackupAt
                  ? `Database backed up ${ago(d.lastBackupAt)}. It runs every night, and the last 14 days are kept.`
                  : 'The database backs up every night. The first backup is at 02:00 UTC.'}
            </p>
          )}
        </div>
      )}
    </Page>
  );
}
