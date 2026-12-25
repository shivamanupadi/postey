/** Every address that receives email, and who can open it (admins). */
import type { ReactElement } from 'react';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Inbox, Plus } from 'lucide-react';
import { MailboxTable, NewMailbox } from '@/domains/Mailboxes';
import type { DomainRow } from '@/domains/model';
import { api } from '@/lib/api';
import { Button, buttonLook, Empty, Page, PageHead, TableSkeleton } from '@/lib/ui';
import { useBoxes } from '@/mail/model';

interface Search {
  new?: boolean;
  /** With `new`: the domain id to start on. */
  domain?: string;
}
export const Route = createFileRoute('/mailboxes')({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(s.new ? { new: true } : {}),
    ...(typeof s.domain === 'string' ? { domain: s.domain } : {}),
  }),
  component: MailboxesPage,
});

function MailboxesPage(): ReactElement {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const boxes = useBoxes();
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<DomainRow[]>('/api/domains'),
    staleTime: 60_000,
  });
  const usable = (domains.data ?? [])
    .filter((d) => d.status !== 'archived')
    // The one asked for comes first, which is the one chosen.
    .sort((a, b) => Number(b.id === search.domain) - Number(a.id === search.domain));
  const open = (on: boolean): void =>
    void navigate({ to: '/mailboxes', search: on ? { new: true } : {}, replace: true });
  const error = boxes.error ?? domains.error;
  const changed = (): void => void qc.invalidateQueries();
  const add = domains.data && (
    <>
      {usable.length ? (
        <Button onClick={() => open(true)}>
          <Plus aria-hidden /> New mailbox
        </Button>
      ) : (
        <Link to="/domains" {...buttonLook()}>
          Add a domain
        </Link>
      )}
    </>
  );
  return (
    <Page>
      <PageHead
        title="Mailboxes"
        sub="Every address that receives email, and who can open it."
        action={add}
      />
      {error ? (
        <Empty
          error={error}
          onRetry={() => {
            void boxes.refetch();
            void domains.refetch();
          }}
        />
      ) : boxes.isPending || domains.isPending ? (
        <TableSkeleton />
      ) : !boxes.data?.length ? (
        <Empty icon={<Inbox />} title="No mailboxes yet" action={add}>
          {usable.length
            ? 'Create one, like support@ or hello@, on one of your domains.'
            : 'A mailbox lives on one of your domains. Add a domain first.'}
        </Empty>
      ) : (
        <>
          <MailboxTable mailboxes={boxes.data} onChanged={changed} />
          <p className="px-1.5 pt-3.5 text-mute">
            A member’s own mailbox is private. Admins can’t open it.
          </p>
        </>
      )}
      {search.new && usable.length > 0 && (
        <NewMailbox domains={usable} onDone={changed} onClose={() => open(false)} />
      )}
    </Page>
  );
}
