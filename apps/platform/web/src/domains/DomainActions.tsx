/**
 * Archive, unarchive and delete for one domain, with their confirmations.
 * `onDone` gets the status it ended up in (`deleted` after a delete).
 */
import { useState, type ReactElement } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Button, Confirm, ErrorNote, Mono, toast } from '@/lib/ui';
import type { DomainRow } from './model';

type Pending = { kind: 'archive' | 'unarchive' | 'delete'; d: DomainRow } | null;

export function DomainActions({
  d,
  onDone,
}: {
  d: DomainRow;
  onDone: (status: 'archived' | 'active' | 'deleted') => void;
}): ReactElement {
  const qc = useQueryClient();
  const [pending, setPending] = useState<Pending>(null);
  const run = useMutation({
    mutationFn: async (p: NonNullable<Pending>) => {
      if (p.kind === 'archive') await api.post(`/api/domains/${p.d.id}/archive`);
      if (p.kind === 'unarchive') await api.post(`/api/domains/${p.d.id}/activate`);
      if (p.kind === 'delete') await api.delete(`/api/domains/${p.d.id}`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['domains'] }),
        qc.invalidateQueries({ queryKey: ['counts'] }),
        qc.invalidateQueries({ queryKey: ['domain-setup', p.d.id] }),
        // A delete also removes the domain's inbox addresses and mail,
        // revokes its scoped keys and unscopes its templates.
        ...(p.kind === 'delete'
          ? ['inbox-addresses', 'inbox-messages', 'keys', 'templates'].map((key) =>
              qc.invalidateQueries({ queryKey: [key] })
            )
          : []),
      ]);
      return p;
    },
    onSuccess: (p) => {
      setPending(null);
      const status =
        p.kind === 'archive' ? 'archived' : p.kind === 'unarchive' ? 'active' : 'deleted';
      toast(status === 'active' ? `${p.d.name} is unarchived` : `${p.d.name} ${status}`);
      onDone(status);
    },
  });
  const open = (kind: NonNullable<Pending>['kind']): void => {
    run.reset();
    setPending({ kind, d });
  };
  const cancel = (): void => {
    run.reset();
    setPending(null);
  };

  const s = (n: number): string => (n === 1 ? '' : 's');

  return (
    <>
      {d.status === 'archived' && (
        <Button variant="plain" onClick={() => open('unarchive')}>
          Unarchive
        </Button>
      )}
      {d.status === 'active' && (
        <Button variant="plain" onClick={() => open('archive')}>
          Archive
        </Button>
      )}
      {/* An active domain is archived first: that is what stops sending. */}
      {d.status !== 'active' && (
        <Button variant="danger" onClick={() => open('delete')}>
          Delete
        </Button>
      )}

      {pending?.kind === 'delete' && (
        <Confirm
          title={`Delete ${d.name}?`}
          sub="This can’t be undone."
          confirmLabel="Delete domain"
          confirmWord={d.name}
          busy={run.isPending}
          onConfirm={() => run.mutate(pending)}
          onCancel={cancel}
        >
          <p>
            Sending from <Mono>@{d.name}</Mono> stops right away. A domain that has sent email can’t
            be deleted, only archived.
          </p>
          <ul className="grid list-disc gap-1 pl-5">
            {d.key_count > 0 && (
              <li>
                {d.key_count} API key{s(d.key_count)} for this domain{' '}
                {d.key_count === 1 ? 'is' : 'are'} revoked
              </li>
            )}
            {d.address_count > 0 && (
              <li>
                {d.address_count} mailbox{d.address_count === 1 ? '' : 'es'} and their stored email
                are deleted
              </li>
            )}
            {d.template_count > 0 && (
              <li>
                {d.template_count} template{s(d.template_count)} for this domain start
                {d.template_count === 1 ? 's' : ''} working on all domains
              </li>
            )}
            <li>Suppressions for this domain are removed</li>
          </ul>
          <p className="text-mute">
            Nothing changes in Cloudflare. If you add the domain again later, its setup there still
            counts.
          </p>
          <ErrorNote error={run.error} />
        </Confirm>
      )}

      {pending?.kind === 'archive' && (
        <Confirm
          title={`Archive ${d.name}?`}
          sub="You can unarchive it any time."
          confirmLabel="Archive domain"
          danger={false}
          busy={run.isPending}
          onConfirm={() => run.mutate(pending)}
          onCancel={cancel}
        >
          <p>
            Sending from <Mono>@{d.name}</Mono> stops right away. Its email history, keys and
            templates stay.
          </p>
          {d.address_count > 0 && <p>Its mailboxes keep receiving until you turn receiving off.</p>}
          <ErrorNote error={run.error} />
        </Confirm>
      )}

      {pending?.kind === 'unarchive' && (
        <Confirm
          title={`Unarchive ${d.name}?`}
          sub="Postey sends a test email first, then turns sending back on."
          confirmLabel="Unarchive domain"
          danger={false}
          busy={run.isPending}
          onConfirm={() => run.mutate(pending)}
          onCancel={cancel}
        >
          <ErrorNote error={run.error} />
        </Confirm>
      )}
    </>
  );
}
