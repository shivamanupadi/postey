/**
 * A person who can sign in, as the API returns them, and what the UI
 * derives from that. Pure data and functions: no React, no fetching.
 */
import type { TagTone } from '@/lib/ui';

export interface MemberRow {
  id: string;
  /** What they sign in with: their mailbox for a member, their own email
   *  for an admin. */
  email: string;
  role: 'admin' | 'member';
  status: 'invited' | 'active' | 'paused';
  /** Where invite and reset links go. Never used to sign in. */
  contact_email: string | null;
  created_at: number;
  mailbox: { id: string; address: string } | null;
  shared: { id: string; address: string }[];
  sent_7d: number;
  active_keys: number;
  invite_sent_at: number | null;
  invite_expired: boolean;
  is_you: boolean;
}

/** An invite or password-reset link, as returned when one is created. */
export interface LinkResult {
  link: string;
  emailed: boolean;
  expires_at: number;
}

/** Plain status words, as everywhere in Postey. */
export function statusOf(m: MemberRow): { label: string; tone: TagTone } {
  if (m.status === 'paused') return { label: 'Paused', tone: 'plain' };
  if (m.status === 'invited') {
    return m.invite_expired
      ? { label: 'Invite expired', tone: 'warn' }
      : { label: 'Invited', tone: 'warn' };
  }
  return { label: 'Active', tone: 'ok' };
}

/** What a person can reach, in a few words. */
export function accessOf(m: MemberRow): string {
  if (m.role === 'admin') return 'All shared mailboxes';
  return ['Own mailbox', ...m.shared.map((s) => `${s.address.split('@')[0]}@`)].join(', ');
}

/** The line under a person's sign-in email in the list. */
export function sublineOf(m: MemberRow, joined: string): string {
  if (m.is_you) return 'You';
  if (m.status === 'invited') return `Invite sent to ${m.contact_email ?? 'their email'}`;
  if (m.contact_email && m.contact_email !== m.email) return `Personal email ${m.contact_email}`;
  return `Joined ${joined}`;
}
