/**
 * One person, in a side panel: who they are and what they can reach, the
 * links you can send them, and pausing or removing them.
 */
import { useState, type ReactElement } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, fmtTime, fmtWhen } from '@/lib/api';
import {
  ActionRow,
  Avatar,
  Button,
  Confirm,
  Drawer,
  ErrorNote,
  KV,
  Mono,
  Tag,
  toast,
} from '@/lib/ui';
import type { LinkResult, MemberRow } from './model';
import { MemberStatus, RoleTag } from './parts';

type Asking = 'remove' | 'pause' | 'admin';

const ASK: Record<Asking, { title: (email: string) => string; label: string; text: string }> = {
  remove: {
    title: (email) => `Remove ${email}?`,
    label: 'Remove',
    text: 'They’re signed out everywhere and their keys are revoked. Their mailbox and its email stay, and admins can open it from then on.',
  },
  pause: {
    title: (email) => `Pause ${email}?`,
    label: 'Pause',
    text: 'They’re signed out everywhere and their keys stop working until you resume them. Nothing is deleted.',
  },
  admin: {
    title: (email) => `Make ${email} an admin?`,
    label: 'Make admin',
    text: 'Admins manage every domain, key and member, and open every mailbox except members’ own. Their own mailbox stops being private: other admins can open it. This can’t be turned back.',
  },
};

export function MemberPanel({
  member: m,
  onClose,
  onLink,
}: {
  member: MemberRow;
  onClose: () => void;
  onLink: (r: LinkResult, kind: 'invite' | 'reset') => void;
}): ReactElement {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<Asking | null>(null);
  const done = (): void => {
    setConfirm(null);
    void qc.invalidateQueries({ queryKey: ['members'] });
    void qc.invalidateQueries({ queryKey: ['keys'] });
  };
  const resend = useMutation({
    mutationFn: () => api.post<LinkResult>(`/api/members/${m.id}/invite`),
    onSuccess: (r) => {
      done();
      onLink(r, 'invite');
    },
  });
  const reset = useMutation({
    mutationFn: () => api.post<LinkResult>(`/api/members/${m.id}/reset`),
    onSuccess: (r) => onLink(r, 'reset'),
  });
  const action = useMutation({
    mutationFn: (kind: Asking | 'resume') =>
      kind === 'remove'
        ? api.delete(`/api/members/${m.id}`)
        : kind === 'admin'
          ? api.put(`/api/members/${m.id}/role`, { role: 'admin' })
          : api.post(`/api/members/${m.id}/${kind}`),
    onSuccess: (_r, kind) => {
      done();
      if (kind === 'remove') {
        onClose();
        toast(`${m.email} removed`);
      } else if (kind === 'resume') toast(`${m.email} can sign in again`);
    },
  });
  const ask = (kind: Asking): void => {
    action.reset();
    setConfirm(kind);
  };
  const member = m.role === 'member';
  const since = m.status === 'invited' ? (m.invite_sent_at ?? m.created_at) : m.created_at;

  return (
    <Drawer
      title={
        <span className="flex items-center gap-3">
          <Avatar name={m.email} size={44} />
          <span className="min-w-0 text-xl">{m.email}</span>
        </span>
      }
      onClose={onClose}
    >
      <div className="mb-3 flex flex-wrap gap-[7px]">
        <RoleTag role={m.role} />
        <MemberStatus m={m} />
        {m.is_you && <Tag>This is you</Tag>}
      </div>
      <KV
        rows={[
          member && ['Mailbox', m.mailbox ? <Mono>{m.mailbox.address}</Mono> : 'None'],
          member
            ? [
                'Shared mailboxes',
                m.shared.length
                  ? m.shared.map((s) => (
                      <Mono key={s.id} className="block">
                        {s.address}
                      </Mono>
                    ))
                  : 'None',
              ]
            : ['Can open', 'Everything except members’ own mailboxes'],
          ['Personal email', m.contact_email ?? 'None'],
          ['Sent, last 7 days', m.sent_7d],
          ['Active keys', m.active_keys],
          [
            m.status === 'invited' ? 'Invited' : 'Joined',
            <span title={fmtTime(since)}>{fmtWhen(since)}</span>,
          ],
        ]}
      />

      <h2 className="mb-1 mt-6">Access</h2>
      {m.status === 'invited' && (
        <ActionRow
          title="Send a new invite"
          text={
            m.invite_expired
              ? 'The last link expired. A new one replaces it.'
              : 'The new link replaces the one they have.'
          }
        >
          <Button
            variant="plain"
            size="sm"
            onClick={() => resend.mutate()}
            disabled={resend.isPending}
          >
            {resend.isPending ? 'Sending…' : 'Send invite'}
          </Button>
        </ActionRow>
      )}
      {m.status === 'active' && (
        <ActionRow title="Reset their password" text="Emails a link to their personal address.">
          <Button
            variant="plain"
            size="sm"
            onClick={() => reset.mutate()}
            disabled={reset.isPending}
          >
            {reset.isPending ? 'Sending…' : 'Send link'}
          </Button>
        </ActionRow>
      )}
      <ErrorNote error={resend.error ?? reset.error} className="my-2" />
      {member && m.status !== 'invited' && (
        <ActionRow title="Make them an admin" text="They manage everything. This can’t be undone.">
          <Button variant="plain" size="sm" onClick={() => ask('admin')}>
            Make admin
          </Button>
        </ActionRow>
      )}
      {!m.is_you && (
        <>
          {m.status === 'paused' && (
            <ActionRow
              title="Resume"
              text="They can’t sign in and their keys don’t work right now."
            >
              <Button
                variant="plain"
                size="sm"
                onClick={() => action.mutate('resume')}
                disabled={action.isPending}
              >
                Resume
              </Button>
            </ActionRow>
          )}
          {m.status === 'active' && (
            <ActionRow title="Pause" text="No sign-in, and keys stop working. Nothing is deleted.">
              <Button variant="plain" size="sm" onClick={() => ask('pause')}>
                Pause
              </Button>
            </ActionRow>
          )}
          <ActionRow
            title="Remove"
            text="Signs them out and revokes their keys. Their mailbox stays."
          >
            <Button variant="danger" size="sm" onClick={() => ask('remove')}>
              Remove
            </Button>
          </ActionRow>
          {!confirm && <ErrorNote error={action.error} className="mt-2" />}
        </>
      )}

      {confirm && (
        <Confirm
          title={ASK[confirm].title(m.email)}
          danger={confirm === 'remove'}
          confirmLabel={ASK[confirm].label}
          confirmWord={confirm === 'remove' ? 'remove' : undefined}
          busy={action.isPending}
          onConfirm={() => action.mutate(confirm)}
          onCancel={() => setConfirm(null)}
        >
          <p>{ASK[confirm].text}</p>
          <ErrorNote error={action.error} />
        </Confirm>
      )}
    </Drawer>
  );
}
