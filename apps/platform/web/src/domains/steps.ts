/**
 * The Cloudflare steps a domain still needs, worked out from its state.
 * Data only: which steps exist, where each stands and what its row says.
 * What a step tells the person to do is in step-bodies.tsx.
 */
import { fmtWhen } from '@/lib/api';
import {
  placeOf,
  refused,
  stopped,
  testInFlight,
  type AddressRow,
  type DomainRow,
  type SetupDetail,
} from './model';

export type StepKey = 'sending' | 'routing' | 'catch-all' | 'events';

/** done: proven. now: yours to do, or Postey is checking it. warn: it
 *  failed. wait: needs an earlier step first. */
export type StepState = 'done' | 'now' | 'warn' | 'wait';

export interface SetupStep {
  key: StepKey;
  lane: 'Sending' | 'Receiving';
  state: StepState;
  title: string;
  /** Postey's own check, short, on the row itself. */
  status: string;
  /** Postey is checking right now (the status dot pulses). */
  live: boolean;
  optional: boolean;
  /** There is something to read or do when the row is opened. */
  hasBody: boolean;
}

/** The address test emails go to: the domain's first inbox address. */
export const firstAddress = (d: DomainRow, addresses: AddressRow[]): string =>
  `${addresses[0]?.local_part ?? 'postey-probe'}@${d.name}`;

export function buildSteps(
  detail: SetupDetail,
  addresses: AddressRow[],
  me: string | undefined
): SetupStep[] {
  const d = detail.domain;
  if (d.status === 'archived') return [];
  const steps: SetupStep[] = [];
  const { zone, sub, label } = placeOf(d, detail.zone);
  const active = d.status === 'active';
  const r = d.receiving;
  const first = firstAddress(d, addresses);

  if (d.status === 'pending') {
    const dkim = d.dns_ready === true;
    const isRefused = refused(d);
    const found = detail.checks
      ? [detail.checks.spf, detail.checks.dkim, detail.checks.mx].filter(Boolean).length
      : null;
    const to = d.verify?.to ?? me ?? 'you';
    steps.push({
      key: 'sending',
      lane: 'Sending',
      state: isRefused || stopped(d) ? 'warn' : 'now',
      title: `Add ${d.name} to Email Sending`,
      status: isRefused
        ? 'Cloudflare refused the test email'
        : dkim
          ? `Sending a test email to ${to}`
          : stopped(d)
            ? 'Cloudflare stopped accepting email from this domain'
            : found !== null
              ? `Looking for DNS records, ${found} of 3 found`
              : 'Looking for DNS records',
      live: !isRefused,
      optional: false,
      hasBody: true,
    });
  }

  if (r.state === 'setup') {
    const mx = r.mx === true;
    steps.push({
      key: 'routing',
      lane: 'Receiving',
      state: mx ? 'done' : 'now',
      title: sub
        ? `Add ${label} to Email Routing in ${zone}`
        : `Turn on Email Routing for ${d.name}`,
      status: mx ? 'DNS records found' : 'Looking for DNS records',
      live: !mx,
      optional: false,
      hasBody: !mx,
    });
  }

  if (r.state === 'setup' || r.test_missing) {
    const mx = r.mx === true;
    const missing = r.test_missing;
    steps.push({
      key: 'catch-all',
      lane: 'Receiving',
      state: missing ? 'warn' : mx ? 'now' : 'wait',
      title:
        r.state === 'on'
          ? `Email to ${d.name} isn’t reaching Postey`
          : 'Send the catch-all to Postey',
      status: missing
        ? `The test email from ${fmtWhen(r.test.sent_at)} didn’t arrive`
        : testInFlight(d)
          ? 'Test email on its way'
          : !mx
            ? 'After Email Routing is on'
            : active
              ? `Waiting for email to ${first}`
              : 'The test email needs sending on first',
      live: testInFlight(d) || (mx && active && !missing),
      optional: false,
      hasBody: true,
    });
  }

  // Delivery tracking subscribes a queue to a sending domain, so it only
  // makes sense once sending is on. Until then it would be noise.
  if (active && d.events_seen !== true) {
    steps.push({
      key: 'events',
      lane: 'Sending',
      state: 'wait',
      title: 'Delivery tracking',
      status: 'No delivery events yet',
      live: false,
      optional: true,
      hasBody: true,
    });
  }

  return steps;
}

/** How far the required steps are, for the progress line. */
export function progress(steps: SetupStep[]): { done: number; total: number; left: number } {
  const required = steps.filter((s) => !s.optional);
  const done = required.filter((s) => s.state === 'done').length;
  return { done, total: required.length, left: required.length - done };
}
