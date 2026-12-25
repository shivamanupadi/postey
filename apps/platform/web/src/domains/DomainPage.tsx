import { useEffect, useRef, type ReactElement } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Globe } from 'lucide-react';
import { api, ApiError, fmtTime, fmtWhen } from '@/lib/api';
import { useInstanceConfig } from '@/lib/instance';
import { Button, Empty, Note, Page, PageHead, Seg, Skeleton, buttonLook } from '@/lib/ui';
import { cloudflare } from '@/domains/cloudflare';
import { DomainActions } from '@/domains/DomainActions';
import { Mailboxes } from '@/domains/Mailboxes';
import {
  placeOf,
  progressSignature,
  testInFlight,
  type AddressRow,
  type SetupDetail,
} from '@/domains/model';
import { Receiving } from '@/domains/Receiving';
import { Sending } from '@/domains/Sending';
import type { StepContext } from '@/domains/step-bodies';
import { buildSteps, progress } from '@/domains/steps';

/* A domain's own page: tabs for its two capabilities and its mailboxes. The
 * server moves setup along by itself (api/lib/domain-setup.ts); this page
 * polls it while anything is unfinished. The open tab is in the path
 * (/domains/:id/receiving), so a refresh or a shared link lands on it. */

export type Tab = 'sending' | 'receiving' | 'mailboxes';
export const TABS: readonly Tab[] = ['sending', 'receiving', 'mailboxes'];

const back = (
  <Link to="/domains" {...buttonLook({ variant: 'plain', size: 'sm' })}>
    <ArrowLeft aria-hidden />
    Domains
  </Link>
);

export function DomainPage({
  id,
  tab: tabInUrl,
}: {
  id: string;
  /** The tab in the URL; none on /domains/:id, which then moves to one. */
  tab: Tab | undefined;
}): ReactElement {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const cf = cloudflare(useInstanceConfig());
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<{ email: string }>('/api/me'),
    retry: false,
  });
  const allAddresses = useQuery({
    queryKey: ['inbox-addresses'],
    queryFn: () => api.get<AddressRow[]>('/api/inbox/addresses'),
  });
  const lastProgress = useRef({ sig: '', at: Date.now() });
  const detail = useQuery({
    queryKey: ['domain-setup', id],
    queryFn: () => api.get<SetupDetail>(`/api/domains/${id}/setup`),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
    /* Fast while something is moving, then back off: a setup nobody is
     * working on shouldn't cost DNS lookups every 5 s forever. Coming back
     * to the tab refetches at once (see onVisible below). */
    refetchInterval: (q) => {
      if (q.state.error) return false;
      const v = q.state.data?.domain;
      if (!v) return 5000;
      if (testInFlight(v)) return 5000;
      if (!v.in_setup) return false;
      const sig = progressSignature(v);
      if (sig !== lastProgress.current.sig) lastProgress.current = { sig, at: Date.now() };
      const quiet = Date.now() - lastProgress.current.at;
      return quiet < 2 * 60_000 ? 5000 : quiet < 10 * 60_000 ? 15_000 : 60_000;
    },
  });
  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: ['domain-setup', id] });
    void qc.invalidateQueries({ queryKey: ['domains'] });
    void qc.invalidateQueries({ queryKey: ['inbox-addresses'] });
  };
  const probe = useMutation({
    mutationFn: () => api.post(`/api/domains/${id}/receiving/test`),
    onSettled: refresh,
  });
  const retry = useMutation({
    mutationFn: () => api.post(`/api/domains/${id}/activate`),
    onSettled: refresh,
  });

  const d = detail.data?.domain;

  // /domains/:id has no tab: once the domain is loaded, move to the tab that
  // needs the person, so the path always names a tab and a refresh stays on it.
  const landing = ((): Tab | null => {
    if (tabInUrl || !detail.data) return null;
    const s = buildSteps(detail.data, [], undefined);
    const open = (lane: 'Sending' | 'Receiving'): boolean =>
      s.some((x) => x.lane === lane && !x.optional && x.state !== 'done');
    return open('Sending') ? 'sending' : open('Receiving') ? 'receiving' : 'sending';
  })();
  useEffect(() => {
    if (landing)
      void navigate({ to: '/domains/$id/$tab', params: { id, tab: landing }, replace: true });
  }, [landing, id, navigate]);

  // Coming back from the Cloudflare tab with receiving unproven: send a
  // test email right away instead of waiting for the next scheduled one.
  const lastReturnProbe = useRef(0);
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState !== 'visible' || !d) return;
      const due =
        d.status === 'active' &&
        d.receiving.state === 'setup' &&
        d.receiving.mx === true &&
        !testInFlight(d) &&
        Date.now() - (d.receiving.test.sent_at ?? 0) > 60_000 &&
        Date.now() - lastReturnProbe.current > 60_000;
      if (due && !probe.isPending) {
        lastReturnProbe.current = Date.now();
        probe.mutate();
      } else {
        void detail.refetch();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [d, probe, detail]);

  if (!d || !detail.data) {
    const gone = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <Page>
        <div className="mb-4">{back}</div>
        {gone ? (
          <Empty
            icon={<Globe />}
            title="This domain isn’t here any more"
            action={
              <Button onClick={() => void navigate({ to: '/domains' })}>Back to Domains</Button>
            }
          >
            It may have been deleted. Your other domains are on the Domains page.
          </Empty>
        ) : detail.error ? (
          <Empty error={detail.error} onRetry={() => void detail.refetch()} />
        ) : (
          <div aria-busy className="grid gap-3">
            <Skeleton className="mb-4 h-11 w-3/5" />
            <Skeleton className="h-64 !rounded-[22px]" />
          </div>
        )}
      </Page>
    );
  }

  const zone = detail.data.zone;
  const place = placeOf(d, zone);
  const addresses = (allAddresses.data ?? []).filter((a) => a.domain_id === d.id);
  const steps = buildSteps(detail.data, addresses, me.data?.email);
  const { left } = progress(steps);
  const ctx: StepContext = {
    detail: detail.data,
    cf,
    me: me.data?.email,
    addresses,
    retry: { run: () => retry.mutate(), busy: retry.isPending, error: retry.error },
    test: { run: () => probe.mutate(), busy: probe.isPending, error: probe.error },
  };

  const sendingSteps = steps.filter((s) => s.lane === 'Sending');
  const receivingSteps = steps.filter((s) => s.lane === 'Receiving');
  // With no tab in the URL, open the one that needs the person: sending
  // first (receiving's test email waits for it), then receiving.
  const needs = (list: typeof steps): boolean =>
    list.some((s) => !s.optional && s.state !== 'done');
  const tab: Tab =
    tabInUrl ?? (needs(sendingSteps) ? 'sending' : needs(receivingSteps) ? 'receiving' : 'sending');
  const setTab = (next: Tab): void =>
    void navigate({ to: '/domains/$id/$tab', params: { id, tab: next } });

  return (
    <Page>
      <PageHead
        back={back}
        title={d.name}
        sub={
          <>
            {place.sub ? `Subdomain of ${place.zone}` : 'Main domain'},{' '}
            <span title={fmtTime(d.created_at)}>added {fmtWhen(d.created_at)}</span>
            {left > 0 && (
              <>
                .{' '}
                <b className="text-ink">
                  {left} step{left === 1 ? '' : 's'} left in Cloudflare
                </b>
              </>
            )}
          </>
        }
        action={
          <DomainActions
            d={d}
            onDone={(status) => {
              if (status === 'deleted') void navigate({ to: '/domains' });
              else refresh();
            }}
          />
        }
      />
      <div className="mb-3.5">
        <Seg
          label={`Parts of ${d.name}`}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'sending', label: 'Sending' },
            { value: 'receiving', label: 'Receiving' },
            { value: 'mailboxes', label: 'Mailboxes', count: addresses.length },
          ]}
        />
      </div>
      {zone && !zone.cloudflare_dns && d.status !== 'archived' && (
        <Note tone="bad" className="mb-3">
          {zone.zone} isn’t on Cloudflare DNS. Sending and receiving only work for domains whose DNS
          is on Cloudflare, so the steps below can’t finish until it moves.
        </Note>
      )}
      <div key={tab} className="k-rise">
        {tab === 'sending' && <Sending d={d} steps={sendingSteps} ctx={ctx} onChanged={refresh} />}
        {tab === 'receiving' && (
          <Receiving
            d={d}
            zone={zone}
            addresses={addresses}
            steps={receivingSteps}
            ctx={ctx}
            onMailboxes={() => setTab('mailboxes')}
            onChanged={refresh}
          />
        )}
        {tab === 'mailboxes' && (
          <Mailboxes
            d={d}
            addresses={addresses}
            loading={allAddresses.isLoading}
            error={allAddresses.data ? null : allAddresses.error}
            onRetry={() => void allAddresses.refetch()}
            onSetUp={() => setTab('receiving')}
            onChanged={refresh}
          />
        )}
      </div>
    </Page>
  );
}
