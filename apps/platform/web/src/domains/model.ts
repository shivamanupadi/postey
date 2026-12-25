/**
 * The domain as the API returns it, and everything the UI derives from it.
 * Pure data and functions: no React, no fetching. The list, the domain page
 * and the setup steps all read a domain's state through this file, so a
 * state has one meaning everywhere.
 */
import type { TagTone } from '@/lib/ui';

export interface DomainRow {
  id: string;
  name: string;
  status: 'pending' | 'active' | 'archived';
  zone_id: string | null;
  zone_name: string | null;
  default_from: string | null;
  onboarded_at: number | null;
  created_at: number;
  key_count: number;
  template_count: number;
  address_count: number;
  /** cf-bounce DKIM found. */
  dns_ready: boolean | null;
  /** Last sending test email (proves the domain is in this Cloudflare account). */
  verify: { at: number; ok: boolean; to: string; error?: string } | null;
  receiving: {
    /** off: no addresses. setup: addresses, no mail has reached Postey yet.
     *  on: mail for the domain has reached Postey. */
    state: 'off' | 'setup' | 'on';
    seen_at: number | null;
    mx: boolean | null;
    test: { sent_at: number | null; to: string | null; auto: number };
    test_missing: boolean;
  };
  events_seen: boolean | null;
  in_setup: boolean;
}

export interface ZoneInfo {
  zone: string;
  is_subdomain: boolean;
  cloudflare_dns: boolean;
  apex_routing: boolean;
}

/** GET /api/domains/:id/setup */
export interface SetupDetail {
  domain: DomainRow;
  checks: { spf: boolean; dkim: boolean; mx: boolean } | null;
  zone: ZoneInfo | null;
}

export interface AddressRow {
  id: string;
  local_part: string;
  domain_id: string;
  /** Someone signs in with this address: it's their own mailbox. */
  owner_email?: string | null;
  /** Members who can open it, when it's a shared inbox. */
  shared_with?: string[];
  private?: boolean;
}

/** A test email should land in seconds. */
export const TEST_WAIT_MS = 120_000;

/* ── the zone a domain lives in ────────────────────────────────────── */

export interface Place {
  /** The zone apex (acme.dev for mail.acme.dev). */
  zone: string;
  /** The domain is a subdomain of its zone. */
  sub: boolean;
  /** The part before the zone (mail), for a subdomain. */
  label: string | null;
}

export function placeOf(d: DomainRow, zone?: ZoneInfo | null): Place {
  const z = zone?.zone ?? d.zone_name ?? d.name;
  const sub = z !== d.name;
  return { zone: z, sub, label: sub ? d.name.slice(0, d.name.length - z.length - 1) : null };
}

/* ── where each capability stands ──────────────────────────────────── */

/** Where one capability stands, in words a first-time user reads right:
 *  On, Off, Needs setup, Checking, Not working, Archived. */
export interface Lane {
  tone: TagTone;
  label: string;
  /** Postey is waiting for an answer right now. */
  live?: boolean;
}

/** The DKIM record exists but this account's test send was refused. */
export const refused = (d: DomainRow): boolean =>
  d.status === 'pending' && d.dns_ready === true && d.verify !== null && !d.verify.ok;

/** Sending was on until Cloudflare refused a send (the send worker then
 *  moves the domain back to pending). */
export const stopped = (d: DomainRow): boolean => d.status === 'pending' && d.onboarded_at !== null;

export function sendingLane(d: DomainRow): Lane {
  if (d.status === 'archived') return { tone: 'plain', label: 'Archived' };
  if (d.status === 'active') return { tone: 'ok', label: 'On' };
  if (refused(d) || (stopped(d) && !d.dns_ready)) return { tone: 'bad', label: 'Not working' };
  if (d.dns_ready) return { tone: 'warn', label: 'Checking', live: true };
  return { tone: 'warn', label: 'Needs setup' };
}

/** A receiving test email is on its way right now. */
export const testInFlight = (d: DomainRow): boolean =>
  d.receiving.test.sent_at !== null &&
  !d.receiving.test_missing &&
  (d.receiving.seen_at ?? 0) < d.receiving.test.sent_at &&
  Date.now() - d.receiving.test.sent_at < TEST_WAIT_MS;

export const mailboxCount = (n: number): string => `${n} mailbox${n === 1 ? '' : 'es'}`;

export function receivingLane(d: DomainRow): Lane {
  const r = d.receiving;
  if (r.state === 'off') return { tone: 'plain', label: 'Off' };
  if (r.test_missing) return { tone: 'bad', label: 'Not working' };
  if (r.state === 'on') return { tone: 'ok', label: 'On' };
  if (r.mx === true && testInFlight(d)) return { tone: 'warn', label: 'Checking', live: true };
  return { tone: 'warn', label: 'Needs setup' };
}

/**
 * The one thing to do next for a domain, for the list: what is broken
 * first, then how much setup is left. Null when nothing needs you.
 */
export function nextStep(d: DomainRow): { bad: boolean; text: string } | null {
  if (d.status === 'archived') return null;
  if (refused(d))
    return { bad: true, text: 'Cloudflare won’t send from it. Check which account it’s in' };
  if (stopped(d) && !d.dns_ready)
    return { bad: true, text: 'Sending stopped. Add it to Email Sending in Cloudflare again' };
  if (d.receiving.test_missing)
    return { bad: true, text: 'Email isn’t reaching Postey. Check Cloudflare' };
  const r = d.receiving;
  const left = [
    d.status === 'pending' && !d.dns_ready && 'add it to Email Sending in Cloudflare',
    r.state === 'setup' && r.mx !== true && 'turn on Email Routing in Cloudflare',
    r.state === 'setup' && !testInFlight(d) && 'send its email to Postey in Cloudflare',
  ].filter((s): s is string => Boolean(s));
  if (left.length > 1) return { bad: false, text: `${left.length} steps left in Cloudflare` };
  if (left.length === 1) return { bad: false, text: `One step left: ${left[0]}` };
  return null;
}

/** What changes when setup moves forward, for the page poll's backoff. */
export const progressSignature = (d: DomainRow): string =>
  [
    d.status,
    d.dns_ready,
    d.verify?.at,
    d.receiving.state,
    d.receiving.mx,
    d.receiving.test.sent_at,
    d.receiving.seen_at,
    d.address_count,
    d.events_seen,
  ].join('|');
