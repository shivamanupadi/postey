/**
 * The Receiving tab of a domain's page. Receiving is on when the domain has
 * mailboxes: off shows the form that creates the first one, and after that
 * the card shows the steps that are left and what Postey knows.
 */
import { useState, type ReactElement } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Inbox } from 'lucide-react';
import { api, fmtTime, fmtWhen } from '@/lib/api';
import { Button, Card, Confirm, ErrorNote, KV, Mono, Note, Panel, Tile } from '@/lib/ui';
import {
  mailboxCount,
  placeOf,
  receivingLane,
  testInFlight,
  type AddressRow,
  type DomainRow,
  type ZoneInfo,
} from './model';
import { LaneBadge } from './parts';
import { useJustTurnedOn } from './Sending';
import type { StepContext } from './step-bodies';
import { StepList } from './StepList';
import { firstAddress, type SetupStep } from './steps';

/* ── off: create the first address ───────────────────────────────────── */

function SetUpReceiving({
  d,
  zone,
  onDone,
}: {
  d: DomainRow;
  zone: ZoneInfo | null;
  onDone: () => void;
}): ReactElement {
  const [local, setLocal] = useState('support');
  const create = useMutation({
    mutationFn: () =>
      api.post('/api/inbox/addresses', { domain_id: d.id, local_part: local.trim().toLowerCase() }),
    onSuccess: onDone,
  });
  const place = placeOf(d, zone);
  const ready = Boolean(local.trim()) && !create.isPending;
  return (
    <>
      <Panel>
        <h2 className="text-[30px] !leading-[1.05] !tracking-[-0.045em] [overflow-wrap:anywhere]">
          Receive email at {d.name}
        </h2>
        <p className="mt-2.5 max-w-[52ch] text-mute">
          Choose the first address. After that there are two steps in Cloudflare. Your apps can read
          the email too, through the API, a webhook or MCP.
        </p>
        <form
          className="mt-5 flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) create.mutate();
          }}
        >
          <label className="k-sheet flex h-11 min-w-0 max-w-full items-center rounded-[22px] px-[18px] font-medium">
            <input
              aria-label="First address"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={local}
              onChange={(e) => setLocal(e.target.value)}
              // As wide as what's typed, so the domain follows it.
              className="min-w-[3ch] bg-transparent outline-none [field-sizing:content] max-sm:text-base"
            />
            <span className="min-w-0 truncate text-mute">@{d.name}</span>
          </label>
          <Button type="submit" variant="dark" className="!h-11 !rounded-[22px]" disabled={!ready}>
            {create.isPending ? 'Setting up…' : 'Set up receiving'}
          </Button>
        </form>
      </Panel>
      <ErrorNote error={create.error} className="mt-3" />
      <p className="px-1.5 pt-3.5 text-mute">
        {place.sub
          ? `Email for ${place.zone} itself isn’t affected.`
          : `This moves email for ${d.name} to Cloudflare. If it gets email somewhere else today, use a subdomain like mail.${d.name} instead.`}
      </p>
    </>
  );
}

/* ── turning it off ──────────────────────────────────────────────────── */

function TurnOffReceiving({ d, onDone }: { d: DomainRow; onDone: () => void }): ReactElement {
  const [open, setOpen] = useState(false);
  const footprint = useQuery({
    queryKey: ['receiving-footprint', d.id],
    queryFn: () =>
      api.get<{ addresses: number; messages: number }>(`/api/domains/${d.id}/receiving`),
    enabled: open,
  });
  const off = useMutation({
    mutationFn: () => api.delete(`/api/domains/${d.id}/receiving`),
    onSuccess: () => {
      setOpen(false);
      onDone();
    },
  });
  const f = footprint.data;
  return (
    <>
      <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
        Turn off receiving
      </Button>
      {open && (
        <Confirm
          title={`Turn off receiving for ${d.name}?`}
          sub="This can’t be undone."
          confirmLabel="Turn off receiving"
          // Unknown footprint (the count failed): assume there is email to lose.
          confirmWord={(f && f.messages > 0) || footprint.error ? d.name : undefined}
          busy={off.isPending || (!f && !footprint.error)}
          onConfirm={() => off.mutate()}
          onCancel={() => {
            off.reset();
            setOpen(false);
          }}
        >
          <p>
            {f
              ? `This removes ${mailboxCount(f.addresses)}${
                  f.messages > 0
                    ? ` and ${f.messages} stored email${f.messages === 1 ? '' : 's'}`
                    : ''
                }. `
              : 'This removes its mailboxes and their stored email. '}
            Email to any address @{d.name} is rejected from now on.
          </p>
          <p className="text-mute">
            Nothing changes in Cloudflare. Remove Email Routing and the catch-all there if nothing
            else uses them.
          </p>
          <ErrorNote error={off.error ?? footprint.error} />
        </Confirm>
      )}
    </>
  );
}

/* ── the tab ─────────────────────────────────────────────────────────── */

export function Receiving({
  d,
  zone,
  addresses,
  steps,
  ctx,
  onMailboxes,
  onChanged,
}: {
  d: DomainRow;
  zone: ZoneInfo | null;
  addresses: AddressRow[];
  /** The Receiving steps this domain still has. */
  steps: SetupStep[];
  ctx: StepContext;
  /** Go to the Mailboxes tab. */
  onMailboxes: () => void;
  onChanged: () => void;
}): ReactElement {
  const r = d.receiving;
  const test = ctx.test;
  const justOn = useJustTurnedOn(r.state === 'on');
  const archived = d.status === 'archived';
  const left = steps.filter((s) => s.state !== 'done').length;

  if (r.state === 'off') {
    // The setup steps only run for a domain that isn't archived.
    return archived ? (
      <Card title="Receiving" action={<LaneBadge lane={receivingLane(d)} />}>
        <p className="mt-0.5 text-mute">Unarchive {d.name} to set up receiving.</p>
      </Card>
    ) : (
      <SetUpReceiving d={d} zone={zone} onDone={onChanged} />
    );
  }
  return (
    <Card title="Receiving" action={<LaneBadge lane={receivingLane(d)} />}>
      <p className="mt-0.5 text-mute">
        {r.test_missing
          ? `New email to @${d.name} may not be arriving. Fix the step below.`
          : r.state === 'on'
            ? `Email to these addresses lands in the inbox. Email to any other address @${d.name} is rejected.`
            : archived
              ? `Receiving isn’t finished. Unarchive ${d.name} to see the steps that are left.`
              : `${left === 1 ? 'One step' : 'Two steps'} in Cloudflare, then email to ${
                  addresses.length > 1 ? 'these addresses' : firstAddress(d, addresses)
                } arrives here.`}
      </p>
      {justOn && (
        <Note tone="good" className="mt-3.5">
          <b>Receiving is on.</b> Email for {d.name} just reached Postey.
        </Note>
      )}
      {steps.length > 0 && (
        <StepList
          steps={steps}
          ctx={ctx}
          then={
            r.state === 'setup'
              ? [{ title: 'Receiving turns on', text: 'As soon as any email arrives' }]
              : []
          }
        />
      )}
      {r.state === 'on' && (
        <>
          <KV
            className="mt-2"
            rows={[
              ['Last email received', <span title={fmtTime(r.seen_at)}>{fmtWhen(r.seen_at)}</span>],
              [
                'Check it still works',
                testInFlight(d) ? (
                  `Test email on its way, sent ${fmtWhen(r.test.sent_at)}`
                ) : d.status === 'active' ? (
                  <Button variant="plain" size="sm" onClick={test.run} disabled={test.busy}>
                    {test.busy ? 'Sending…' : 'Send a test email'}
                  </Button>
                ) : (
                  // The test email is sent from the domain itself.
                  <span className="font-normal text-mute">Needs sending on</span>
                ),
              ],
            ]}
          />
          {/* While the step to fix it is showing, it carries the error. */}
          {steps.length === 0 && <ErrorNote error={test.error} className="mt-2" />}
        </>
      )}
      <button
        type="button"
        onClick={onMailboxes}
        className="my-3.5 flex w-full items-center gap-3.5 rounded-[22px] border border-line px-[18px] py-4 text-left transition-colors hover:border-edge"
      >
        <Tile>
          <Inbox />
        </Tile>
        <span className="min-w-0 flex-1">
          <b className="block">{mailboxCount(addresses.length)}</b>
          <Mono className="block truncate text-mute">
            {addresses.map((a) => `${a.local_part}@`).join('  ')}
          </Mono>
        </span>
        <ArrowRight aria-hidden className="h-[18px] w-[18px] text-mute" />
      </button>
      <TurnOffReceiving d={d} onDone={onChanged} />
    </Card>
  );
}
