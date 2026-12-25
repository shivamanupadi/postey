/**
 * What each setup step tells the person to do: the click path in the
 * Cloudflare dashboard, or the command to paste, plus what Postey does once
 * it is done. One component per step; steps.ts decides which ones exist.
 */
import type { ReactElement } from 'react';
import { Button, ErrorNote, Note } from '@/lib/ui';
import { commands, type Cloudflare } from './cloudflare';
import {
  placeOf,
  refused,
  stopped,
  testInFlight,
  type AddressRow,
  type SetupDetail,
} from './model';
import { Alternative, Clicks, Command, OpenLink, Ui, Val, Ways, WorkerName } from './parts';
import { firstAddress, type StepKey } from './steps';

interface Action {
  run: () => void;
  busy: boolean;
  error: unknown;
}

export interface StepContext {
  detail: SetupDetail;
  cf: Cloudflare;
  /** The signed-in person's email: sending's test email goes to it. */
  me: string | undefined;
  /** This domain's inbox addresses. */
  addresses: AddressRow[];
  /** Try the sending test email again. */
  retry: Action;
  /** Send a receiving test email now. */
  test: Action;
}

export function StepBody({ step, ctx }: { step: StepKey; ctx: StepContext }): ReactElement {
  const Body = BODIES[step];
  return (
    <div className="grid gap-3.5">
      <Body {...ctx} />
    </div>
  );
}

/* ── Sending: add the domain to Email Sending ────────────────────────── */

function SendingBody({ detail, cf, me, retry }: StepContext): ReactElement {
  const d = detail.domain;
  const { zone, label } = placeOf(d, detail.zone);
  const dkim = d.dns_ready === true;
  const to = d.verify?.to ?? me ?? 'you';
  const isRefused = refused(d);
  return (
    <>
      {stopped(d) && !dkim && (
        <Note tone="bad">
          Sending worked until Cloudflare refused an email from {d.name}: it’s no longer in Email
          Sending for this account. Add it again and Postey turns sending back on by itself.
        </Note>
      )}
      {isRefused && (
        <Note tone="bad">
          The DNS records exist, but this Cloudflare account can’t send from {d.name}
          {d.verify?.error ? ` (${d.verify.error})` : ''}. It’s probably in Email Sending on a
          different account. Add it in this one, then try again.
        </Note>
      )}
      {(!dkim || isRefused) && (
        <Ways
          dashboard={
            <>
              <Clicks
                items={[
                  <>
                    Open <Ui>Email Sending</Ui> and choose <Ui>+ Onboard Domain</Ui>.
                  </>,
                  <>
                    <Ui>Zone</Ui>: <Val>{zone}</Val>.{' '}
                    {label ? (
                      <>
                        <Ui>Subdomain</Ui>: <Val>{label}</Val>.
                      </>
                    ) : (
                      <>
                        Leave <Ui>Subdomain</Ui> empty.
                      </>
                    )}
                  </>,
                  <>
                    Choose <Ui>Continue</Ui>, then <Ui>Verify and activate</Ui>.
                  </>,
                ]}
              />
              <OpenLink href={cf.sendingOnboard}>Open Email Sending</OpenLink>
            </>
          }
          terminal={<Command text={commands.sendingOnboard(zone, d.name)} />}
        />
      )}
      {isRefused ? (
        <>
          <Button variant="plain" className="w-fit" onClick={retry.run} disabled={retry.busy}>
            {retry.busy ? 'Sending…' : 'Try again'}
          </Button>
          <ErrorNote error={retry.error} />
        </>
      ) : (
        dkim && (
          <p className="text-mute">
            The DNS records are there. The test email to {to} proves the domain is in this account.
          </p>
        )
      )}
    </>
  );
}

/* ── Receiving: turn on Email Routing ────────────────────────────────── */

function RoutingBody({ detail, cf }: StepContext): ReactElement {
  const d = detail.domain;
  const { zone, sub, label } = placeOf(d, detail.zone);
  // A subdomain can only be added once its zone is on Email Routing.
  const apexOff = sub && detail.zone !== null && !detail.zone.apex_routing;
  return (
    <>
      {apexOff && (
        <Note tone="warn">
          {zone} isn’t on Email Routing yet, so turn it on for {zone} first. That moves email for{' '}
          {zone} itself to Cloudflare. If {zone} gets email somewhere else today, check with whoever
          runs it.
        </Note>
      )}
      {!sub && (
        <Note tone="warn">
          This replaces where {d.name} gets its email (its MX records). If it already receives email
          somewhere else, that email moves to Cloudflare.
        </Note>
      )}
      <Ways
        dashboard={
          sub ? (
            <>
              <Clicks
                items={[
                  ...(apexOff
                    ? [
                        <>
                          <Ui>Email Routing</Ui>, <Ui>+ Onboard Domain</Ui>, <Val>{zone}</Val>, then{' '}
                          <Ui>Verify and activate</Ui>.
                        </>,
                      ]
                    : []),
                  <>
                    <Ui>Email Routing</Ui>, then <Val>{zone}</Val>, then <Ui>Settings</Ui>.
                  </>,
                  <>
                    Under <Ui>Subdomains</Ui>, type <Val>{label}</Val> before <Val>.{zone}</Val> and
                    choose <Ui>Add</Ui>.
                  </>,
                ]}
              />
              <p className="text-mute">
                Don’t use Onboard Domain for {d.name}: it only lists main domains.
              </p>
              <OpenLink href={cf.zone(d.zone_id, 'settings')}>
                Open {d.zone_id ? `${zone} settings` : 'Email Routing'}
              </OpenLink>
            </>
          ) : (
            <>
              <Clicks
                items={[
                  <>
                    Open <Ui>Email Routing</Ui> and choose <Ui>+ Onboard Domain</Ui>.
                  </>,
                  <>
                    <Ui>Zone</Ui>: <Val>{d.name}</Val>.
                  </>,
                  <>
                    Choose <Ui>Continue</Ui>, then <Ui>Verify and activate</Ui>.
                  </>,
                ]}
              />
              <OpenLink href={cf.routingOnboard}>Open Email Routing</OpenLink>
            </>
          )
        }
        terminal={
          <>
            {apexOff && <Command text={commands.routingEnable(zone)} />}
            <Command text={commands.routingEnable(zone, sub ? d.name : undefined)} />
          </>
        }
      />
    </>
  );
}

/* ── Receiving: send the zone's email to Postey ──────────────────────── */

function CatchAllBody({ detail, cf, addresses, test }: StepContext): ReactElement {
  const d = detail.domain;
  const { zone, sub } = placeOf(d, detail.zone);
  const r = d.receiving;
  const active = d.status === 'active';
  const missing = r.test_missing;
  const working = r.state === 'on';
  const first = firstAddress(d, addresses);
  const locals = addresses.length ? addresses.map((a) => a.local_part) : ['support'];
  return (
    <>
      {missing && (
        <Note tone="bad">
          The test email to {r.test.to ?? first} never reached{' '}
          {cf.inbound ?? 'Postey’s inbound Worker'}. In the routing rules of {zone}, the catch-all
          is off, set to Drop or to forward to an email, or points at another Worker.
        </Note>
      )}
      {sub && !working && (
        <p className="text-mute">
          The catch-all covers every address in {zone}. Email to an address there without a rule of
          its own also comes to Postey and is rejected. Rules you already have, like one for hi@
          {zone}, keep working.
        </p>
      )}
      <Ways
        dashboard={
          <>
            <Clicks
              items={[
                <>
                  <Ui>Email Routing</Ui>, <Val>{zone}</Val>, <Ui>Routing rules</Ui>,{' '}
                  <Ui>Catch-all</Ui>, <Ui>⋯</Ui>, <Ui>Edit</Ui>.
                </>,
                <>
                  <Ui>Send to a Worker</Ui>, choose <WorkerName name={cf.inbound} />, <Ui>Save</Ui>.
                  Check the row says <Ui>Active</Ui>.
                </>,
              ]}
            />
            <OpenLink href={cf.zone(d.zone_id, 'catch-all')}>
              Open {d.zone_id ? 'the catch-all rule' : 'Email Routing'}
            </OpenLink>
          </>
        }
        terminal={
          <>
            {missing && (
              <Command
                about="See where the catch-all goes now:"
                text={commands.catchAllGet(zone)}
              />
            )}
            <Command
              about={missing ? 'Then send it to Postey:' : undefined}
              text={commands.catchAllToWorker(zone, cf.inbound)}
            />
          </>
        }
      />
      {r.mx === true && active && !testInFlight(d) && (
        <Button variant="plain" className="w-fit" onClick={test.run} disabled={test.busy}>
          {test.busy ? 'Sending…' : missing ? 'I fixed it, send another test' : 'Send a test email'}
        </Button>
      )}
      <ErrorNote error={test.error} />
      {!working && !active && (
        <p className="text-mute">Or send any email to {first} yourself. It counts the same.</p>
      )}
      <Alternative label="Already using the catch-all? Add one rule per address instead">
        <Ways
          dashboard={
            <>
              <Clicks
                items={[
                  <>
                    <Ui>Routing rules</Ui>, then <Ui>+ Create routing rule</Ui>.
                  </>,
                  <>
                    <Ui>Email pattern</Ui>: <Val>{locals[0]}</Val> @ <Val>{d.name}</Val>.{' '}
                    <Ui>Send to a Worker</Ui>, <WorkerName name={cf.inbound} />, <Ui>Save</Ui>.
                  </>,
                ]}
              />
              <OpenLink href={cf.zone(d.zone_id, 'new-rule')}>Create a routing rule</OpenLink>
            </>
          }
          terminal={locals.map((lp) => (
            <Command key={lp} text={commands.ruleToWorker(zone, `${lp}@${d.name}`, cf.inbound)} />
          ))}
        />
        <p className="text-mute">
          You need one rule for each address, including ones you add later. Postey’s test email goes
          to {first}, so that rule is enough to prove receiving.
        </p>
      </Alternative>
    </>
  );
}

/* ── Sending: delivery tracking (optional) ───────────────────────────── */

function EventsBody({ detail, cf }: StepContext): ReactElement {
  const d = detail.domain;
  const { zone } = placeOf(d, detail.zone);
  const queue = cf.queue ?? 'your …-events-queue';
  return (
    <Ways
      dashboard={
        <>
          <Clicks
            items={[
              <>
                <Ui>Queues</Ui>, then <Val>{queue}</Val>, <Ui>Subscriptions</Ui>,{' '}
                <Ui>Subscribe to events</Ui>.
              </>,
              <>
                <Ui>Name</Ui>: anything, like <Val>postey-{d.name.replace(/\./g, '-')}</Val>.
              </>,
              <>
                <Ui>Source</Ui>: Email Service. <Ui>Email Service</Ui>: <Val>{d.name}</Val>.
              </>,
              <>
                <Ui>Events</Ui>: select all six, then <Ui>Create</Ui>.
              </>,
            ]}
          />
          <OpenLink href={cf.queues}>Open Queues</OpenLink>
        </>
      }
      terminal={
        <>
          <Command
            about={
              <>
                First, find the ID of <Val>{queue}</Val>:
              </>
            }
            text={commands.queuesList}
          />
          {!d.zone_id && (
            <Command about={<>And the ID of the zone {zone}:</>} text={commands.zoneId(zone)} />
          )}
          <Command
            about={
              <>
                Then subscribe the queue. Replace <Val>QUEUE_ID</Val>
                {!d.zone_id && (
                  <>
                    {' '}
                    and <Val>ZONE_ID</Val>
                  </>
                )}{' '}
                first:
              </>
            }
            text={commands.deliveryEvents(d.name, d.zone_id)}
          />
        </>
      }
    />
  );
}

const BODIES: Record<StepKey, (ctx: StepContext) => ReactElement> = {
  sending: SendingBody,
  routing: RoutingBody,
  'catch-all': CatchAllBody,
  events: EventsBody,
};
