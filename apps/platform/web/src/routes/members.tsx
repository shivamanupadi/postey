import { useState, type ReactElement } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Plus, UsersRound } from 'lucide-react';
import { api, fmtWhen } from '@/lib/api';
import { Avatar, Button, Empty, Page, PageHead, Table, TableSkeleton } from '@/lib/ui';
import { AddMember } from '@/members/AddMember';
import { LinkSent, type SentLink } from '@/members/LinkSent';
import { MemberPanel } from '@/members/MemberPanel';
import { accessOf, sublineOf, type MemberRow } from '@/members/model';
import { MemberStatus } from '@/members/parts';

export const Route = createFileRoute('/members')({
  component: MembersPage,
});

function MembersPage(): ReactElement {
  const members = useQuery({
    queryKey: ['members'],
    queryFn: () => api.get<MemberRow[]>('/api/members'),
  });
  const [adding, setAdding] = useState(false);
  const [sent, setSent] = useState<SentLink | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const all = members.data ?? [];
  const open = all.find((m) => m.id === openId) ?? null;
  const add = (
    <Button onClick={() => setAdding(true)}>
      <Plus />
      Add member
    </Button>
  );

  return (
    <Page>
      <PageHead
        title="Members"
        sub="Each person gets their own private mailbox. Shared ones are up to you."
        action={add}
      />
      {members.isLoading ? (
        <TableSkeleton rows={3} />
      ) : !members.data ? (
        <Empty error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <div className="grid gap-3">
          <Table head={['Person', 'Role', 'Can open', 'Last 7 days', 'Status', '']}>
            {all.map((m) => (
              <tr key={m.id} data-click="" onClick={() => setOpenId(m.id)}>
                <td>
                  <span className="flex items-center gap-3">
                    <Avatar name={m.email} />
                    <span className="min-w-0">
                      <span className="block max-w-[280px] truncate">{m.email}</span>
                      <span className="block max-w-[280px] truncate font-normal text-mute">
                        {sublineOf(m, fmtWhen(m.created_at))}
                      </span>
                    </span>
                  </span>
                </td>
                <td>{m.role === 'admin' ? 'Admin' : 'Member'}</td>
                <td>
                  <span className="block max-w-[220px] truncate" title={accessOf(m)}>
                    {accessOf(m)}
                  </span>
                </td>
                <td>{m.status === 'invited' ? '' : `${m.sent_7d} sent`}</td>
                <td>
                  <MemberStatus m={m} />
                </td>
                <td className="!text-right">
                  <Button
                    variant="plain"
                    size="sm"
                    aria-label={`Manage ${m.email}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setOpenId(m.id);
                    }}
                  >
                    Manage
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
          {/* A fresh instance has exactly one person: the admin who set it up. */}
          {all.length === 1 && (
            <Empty icon={<UsersRound />} title="It’s just you so far" action={add}>
              Add someone and they get an invite link by email.
            </Empty>
          )}
          <p className="px-1.5 text-mute">
            Everyone sends through your Cloudflare account, so they share its daily limit and its
            reputation. If someone’s email starts bouncing, pause them here.
          </p>
        </div>
      )}

      {adding && (
        <AddMember
          onClose={() => setAdding(false)}
          onSent={(r) => {
            setAdding(false);
            setSent({ ...r, kind: 'invite' });
          }}
        />
      )}
      {open && (
        <MemberPanel
          key={open.id}
          member={open}
          onClose={() => setOpenId(null)}
          onLink={(r, kind) => setSent({ ...r, email: open.email, kind })}
        />
      )}
      {sent && <LinkSent result={sent} onClose={() => setSent(null)} />}
    </Page>
  );
}
