import { useState, type ReactElement } from 'react';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Globe, Plus, RefreshCw } from 'lucide-react';
import { api, fmtWhen } from '@/lib/api';
import { Button, Chip, Empty, Page, PageHead, Table, TableSkeleton, buttonLook } from '@/lib/ui';
import { AddDomain } from '@/domains/AddDomain';
import { nextStep, placeOf, receivingLane, sendingLane, type DomainRow } from '@/domains/model';
import { LaneBadge } from '@/domains/parts';

/* `?setup=<id>` was the old checklist URL; a domain has its own page now. */
export const Route = createFileRoute('/domains/')({
  validateSearch: (s: Record<string, unknown>): { setup?: string } =>
    typeof s.setup === 'string' ? { setup: s.setup } : {},
  beforeLoad: ({ search }) => {
    if (search.setup && search.setup !== 'new') {
      throw redirect({ to: '/domains/$id', params: { id: search.setup } });
    }
  },
  component: DomainsPage,
});

/** Under a domain's name: what's left to do, or where it belongs. */
function Subline({ d }: { d: DomainRow }): ReactElement {
  const next = nextStep(d);
  const place = placeOf(d);
  return (
    <span
      className={`block font-normal max-sm:w-[190px] max-sm:whitespace-normal ${next?.bad ? 'text-bad' : next ? 'text-warn' : 'text-mute'}`}
    >
      {next?.text ??
        `${place.sub ? `Subdomain of ${place.zone}` : 'Main domain'}, added ${fmtWhen(d.created_at)}`}
    </span>
  );
}

function DomainsPage(): ReactElement {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const domains = useQuery({
    // Only this page asks the server to advance setup (DNS checks, the
    // verification and test emails); dropdowns elsewhere read ['domains'].
    // Keep loading it while any domain is in setup.
    queryKey: ['domains', 'advance'],
    queryFn: () => api.get<DomainRow[]>('/api/domains?advance=1'),
    refetchInterval: (q) => (q.state.data?.some((d) => d.in_setup) ? 30_000 : false),
  });
  /* Active and pending share one tab: a freshly added domain is pending,
   * and splitting them made it look like it vanished after "Add". Archive,
   * unarchive and delete live on the domain's own page. */
  const [filter, setFilter] = useState<'current' | 'archived'>('current');
  const [adding, setAdding] = useState(search.setup === 'new');

  const all = domains.data ?? [];
  const current = all.filter((d) => d.status !== 'archived');
  const archived = all.filter((d) => d.status === 'archived');
  const visible = filter === 'archived' ? archived : current;
  const open = (id: string): void => void navigate({ to: '/domains/$id', params: { id } });

  const add = (
    <Button onClick={() => setAdding(true)}>
      <Plus />
      Add domain
    </Button>
  );

  return (
    <Page>
      <PageHead
        title="Domains"
        sub="Each domain can send, receive, or both."
        action={
          <>
            {all.length > 0 && (
              // Refetching with ?advance=1 also re-runs the DNS checks now.
              <Button
                variant="plain"
                onClick={() => void domains.refetch()}
                disabled={domains.isFetching}
              >
                <RefreshCw
                  className={domains.isFetching ? 'animate-spin motion-reduce:animate-none' : ''}
                />
                Check again
              </Button>
            )}
            {add}
          </>
        }
      />
      {domains.isLoading ? (
        <TableSkeleton rows={3} />
      ) : !domains.data ? (
        <Empty error={domains.error} onRetry={() => void domains.refetch()} />
      ) : all.length === 0 ? (
        <Empty icon={<Globe />} title="Add your first domain" action={add}>
          Email is sent from and received on a domain you own. It needs to be on Cloudflare. A
          subdomain like mail.yourcompany.com works too.
        </Empty>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            <Chip
              active={filter === 'current'}
              onClick={() => setFilter('current')}
              label="Active"
              count={current.length}
            />
            <Chip
              active={filter === 'archived'}
              onClick={() => setFilter('archived')}
              label="Archived"
              count={archived.length}
            />
          </div>
          {visible.length ? (
            <Table head={['Domain', 'Sending', 'Receiving', 'Mailboxes', '']}>
              {visible.map((d) => (
                <tr
                  key={d.id}
                  data-click=""
                  onClick={(e) => {
                    // The link in the row handles its own clicks (and ⌘-clicks).
                    if (!(e.target as Element).closest('a')) open(d.id);
                  }}
                >
                  <td>
                    {d.name}
                    <Subline d={d} />
                  </td>
                  <td>
                    <LaneBadge lane={sendingLane(d)} />
                  </td>
                  <td>
                    <LaneBadge lane={receivingLane(d)} />
                  </td>
                  <td>{d.address_count}</td>
                  <td className="!text-right">
                    <Link
                      to="/domains/$id"
                      params={{ id: d.id }}
                      aria-label={`Open ${d.name}`}
                      {...buttonLook({ variant: 'plain', size: 'sm' })}
                    >
                      Open
                      <ChevronRight className="-mr-1.5" />
                    </Link>
                  </td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty
              icon={<Globe />}
              title={filter === 'archived' ? 'No archived domains' : 'No active domains'}
            >
              {filter === 'archived'
                ? 'Archiving a domain stops its sending and keeps its history.'
                : 'Every domain here is archived. Unarchive one from its page, or add a new one.'}
            </Empty>
          )}
          {current.some((d) => d.in_setup) && filter === 'current' && (
            <p className="px-1.5 pt-3.5 text-mute">
              Postey checks domains in setup every 30 seconds while this page is open.
            </p>
          )}
        </>
      )}

      {adding && (
        <AddDomain
          onAdded={open}
          onClose={() => {
            setAdding(false);
            if (search.setup) void navigate({ to: '/domains', search: {} });
          }}
        />
      )}
    </Page>
  );
}
