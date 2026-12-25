/**
 * Mailboxes: the addresses that receive email, who can open each, and
 * adding, sharing or removing one. A member's own mailbox is private to
 * them; any other address can be shared with members.
 */
import { useState, type ReactElement } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Inbox, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import {
  Avatar,
  Button,
  Checkbox,
  Confirm,
  Dialog,
  Dropdown,
  Empty,
  ErrorNote,
  Field,
  Input,
  Mono,
  Note,
  Skeleton,
  Table,
  TableSkeleton,
  Tag,
  toast,
} from '@/lib/ui';
import type { AddressRow, DomainRow } from './model';

/* ── adding one ──────────────────────────────────────────────────────── */

export function NewMailbox({
  domains,
  onDone,
  onClose,
}: {
  /** The domains to choose from, the first one chosen. */
  domains: Pick<DomainRow, 'id' | 'name' | 'receiving'>[];
  onDone: () => void;
  onClose: () => void;
}): ReactElement {
  const [local, setLocal] = useState('');
  const [picked, setPicked] = useState('');
  const domain = domains.find((d) => d.id === picked) ?? domains[0];
  const address = `${local.trim().toLowerCase()}@${domain?.name}`;
  const create = useMutation({
    mutationFn: () =>
      api.post('/api/inbox/addresses', {
        domain_id: domain?.id,
        local_part: local.trim().toLowerCase(),
      }),
    onSuccess: () => {
      onClose();
      toast(`${address} created`);
      onDone();
    },
  });
  const ready = Boolean(local.trim() && domain) && !create.isPending;
  return (
    <Dialog
      title="New mailbox"
      sub="Email to an address that doesn’t exist here is rejected, so add each one you use."
      onClose={onClose}
      onSubmit={() => ready && create.mutate()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready}>
            {create.isPending ? 'Creating…' : 'Create mailbox'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3.5">
        <div className="grid grid-cols-[minmax(0,.75fr)_auto_minmax(0,1.25fr)] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <Field label="Address">
            <Input
              placeholder="billing"
              data-1p-ignore
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              value={local}
              onChange={(e) => setLocal(e.target.value)}
            />
          </Field>
          <span className="pb-2.5 text-mute">@</span>
          <Field label="Domain">
            <Dropdown
              full
              value={domain?.id ?? ''}
              onChange={setPicked}
              disabled={domains.length < 2}
              options={domains.map((d) => ({ value: d.id, label: d.name }))}
            />
          </Field>
        </div>
        {domain && domain.receiving.state !== 'on' && (
          <Note tone="warn">
            Email for {domain.name} isn’t reaching Postey yet. The mailbox works as soon as you
            finish the steps on its domain page.
          </Note>
        )}
        <ErrorNote error={create.error} />
      </div>
    </Dialog>
  );
}

/* ── removing one ────────────────────────────────────────────────────── */

function RemoveMailbox({
  address,
  addressId,
  last,
  onDone,
  onClose,
}: {
  address: string;
  addressId: string;
  /** It is the domain's only mailbox: removing it turns receiving off. */
  last: boolean;
  onDone: () => void;
  onClose: () => void;
}): ReactElement {
  const stats = useQuery({
    queryKey: ['inbox-address', addressId],
    queryFn: () => api.get<{ message_count: number }>(`/api/inbox/addresses/${addressId}`),
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/api/inbox/addresses/${addressId}`),
    onSuccess: () => {
      onClose();
      toast(`${address} removed`);
      onDone();
    },
  });
  const n = stats.data ? Number(stats.data.message_count) : null;
  return (
    <Confirm
      title={`Remove ${address}?`}
      sub="This can’t be undone."
      confirmLabel="Remove mailbox"
      busy={remove.isPending}
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    >
      <p>
        Email to this address is rejected from now on, and{' '}
        {n === null
          ? 'its stored emails are'
          : n === 1
            ? 'its 1 stored email is'
            : `its ${n} stored emails are`}{' '}
        deleted. Replies you sent stay in the email log.
        {last && ' It’s the only mailbox on this domain, so receiving turns off.'}
      </p>
      <ErrorNote error={remove.error} />
    </Confirm>
  );
}

/* ── sharing one ─────────────────────────────────────────────────────── */

function PeopleDialog({
  address,
  addressId,
  onClose,
}: {
  address: string;
  addressId: string;
  onClose: () => void;
}): ReactElement {
  const qc = useQueryClient();
  const members = useQuery({
    queryKey: ['members'],
    queryFn: () =>
      api.get<{ id: string; email: string; role: string; status: string }[]>('/api/members'),
  });
  const people = useQuery({
    queryKey: ['address-people', addressId],
    queryFn: () =>
      api.get<{ people: { id: string }[] }>(`/api/inbox/addresses/${addressId}/people`),
  });
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const current = picked ?? new Set(people.data?.people.map((p) => p.id) ?? []);
  const candidates = (members.data ?? []).filter((m) => m.role === 'member');
  const save = useMutation({
    mutationFn: () =>
      api.put(`/api/inbox/addresses/${addressId}/people`, { user_ids: [...current] }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['inbox-addresses'] });
      void qc.invalidateQueries({ queryKey: ['members'] });
      void qc.invalidateQueries({ queryKey: ['address-people', addressId] });
      onClose();
      toast('Access saved');
    },
  });
  // Saving replaces the whole list, so it needs the current one first.
  const ready = Boolean(people.data) && !save.isPending;
  const loading = members.isLoading || people.isLoading;
  return (
    <Dialog
      title={`Who can open ${address}`}
      sub="They read it in their own Postey and reply as this address. Each reply shows who sent it."
      onClose={onClose}
      onSubmit={() => ready && save.mutate()}
      foot={
        candidates.length === 0 ? (
          <Button variant="plain" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="plain" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!ready}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          </>
        )
      }
    >
      {loading ? (
        <Skeleton className="h-28" />
      ) : candidates.length ? (
        <>
          <div className="divide-y divide-line rounded-[18px] border border-line">
            {candidates.map((m) => (
              <Checkbox
                key={m.id}
                checked={current.has(m.id)}
                disabled={!people.data}
                onChange={(on) => {
                  const next = new Set(current);
                  if (on) next.add(m.id);
                  else next.delete(m.id);
                  setPicked(next);
                }}
                className="px-4 py-3"
              >
                <Avatar name={m.email} size={34} />
                <span className="min-w-0 flex-1 truncate">{m.email}</span>
                {m.status !== 'active' && (
                  <Tag tone={m.status === 'invited' ? 'warn' : 'plain'}>
                    {m.status === 'invited' ? 'Invited' : 'Paused'}
                  </Tag>
                )}
              </Checkbox>
            ))}
          </div>
          <p className="mt-3 text-mute">
            Unticking someone removes their access right away, for their keys too. Replies they
            already sent stay.
          </p>
        </>
      ) : (
        !members.error && <Note>There are no members yet. Add one on the Members page.</Note>
      )}
      <ErrorNote error={save.error ?? people.error ?? members.error} className="mt-3" />
    </Dialog>
  );
}

/* ── the list ────────────────────────────────────────────────────────── */

type Mailbox = AddressRow & { domain_name: string };

export function MailboxTable({
  mailboxes,
  onChanged,
}: {
  /** Every mailbox of each domain that's in the list. */
  mailboxes: Mailbox[];
  onChanged: () => void;
}): ReactElement {
  const [sharing, setSharing] = useState<Mailbox | null>(null);
  const [removing, setRemoving] = useState<Mailbox | null>(null);
  const nameOf = (m: Mailbox): string => `${m.local_part}@${m.domain_name}`;
  return (
    <>
      <Table head={['Address', 'Who can open it', '']}>
        {mailboxes.map((m) => (
          <tr key={m.id}>
            <td>
              {m.private ? (
                <Mono>{nameOf(m)}</Mono>
              ) : (
                <Link
                  to="/mail/$folder"
                  params={{ folder: 'inbox' }}
                  search={{ box: m.id }}
                  className="hover:underline"
                >
                  <Mono>{nameOf(m)}</Mono>
                </Link>
              )}
            </td>
            <td>
              <span className="block max-w-[340px] truncate" title={m.shared_with?.join(', ')}>
                {m.owner_email
                  ? 'Only the member who signs in with it'
                  : m.shared_with?.length
                    ? `Admins and ${m.shared_with.join(', ')}`
                    : 'Admins only'}
              </span>
            </td>
            <td className="!text-right">
              {m.owner_email ? (
                <Tag>Member’s own</Tag>
              ) : (
                <span className="inline-flex gap-2">
                  <Button variant="plain" size="sm" onClick={() => setSharing(m)}>
                    {m.shared_with?.length ? 'Change access' : 'Share'}
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => setRemoving(m)}>
                    Remove
                  </Button>
                </span>
              )}
            </td>
          </tr>
        ))}
      </Table>
      {sharing && (
        <PeopleDialog
          address={nameOf(sharing)}
          addressId={sharing.id}
          onClose={() => setSharing(null)}
        />
      )}
      {removing && (
        <RemoveMailbox
          address={nameOf(removing)}
          addressId={removing.id}
          last={mailboxes.filter((m) => m.domain_id === removing.domain_id).length === 1}
          onDone={onChanged}
          onClose={() => setRemoving(null)}
        />
      )}
    </>
  );
}

/* ── the tab on a domain's page ──────────────────────────────────────── */

export function Mailboxes({
  d,
  addresses,
  loading,
  error,
  onRetry,
  onSetUp,
  onChanged,
}: {
  d: DomainRow;
  addresses: AddressRow[];
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  /** Go to the Receiving tab, where the first mailbox is created. */
  onSetUp: () => void;
  onChanged: () => void;
}): ReactElement {
  const [adding, setAdding] = useState(false);
  if (loading) return <TableSkeleton rows={3} />;
  if (error) return <Empty error={error} onRetry={onRetry} />;
  if (addresses.length === 0) {
    return (
      <Empty
        icon={<Inbox />}
        title={`No mailboxes on ${d.name} yet`}
        action={d.status !== 'archived' && <Button onClick={onSetUp}>Set up receiving</Button>}
      >
        The first one is created when you set up receiving
        {d.status === 'archived' ? ', which needs the domain unarchived' : ''}.
      </Empty>
    );
  }
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-[1_1_260px] text-mute">
          Email to any other address @{d.name} is rejected.
        </p>
        <Button onClick={() => setAdding(true)}>
          <Plus />
          New mailbox
        </Button>
      </div>
      <MailboxTable
        mailboxes={addresses.map((a) => ({ ...a, domain_name: d.name }))}
        onChanged={onChanged}
      />
      <p className="px-1.5 pt-3.5 text-mute">
        A member’s own mailbox is private. Admins can’t open it.
      </p>
      {adding && <NewMailbox domains={[d]} onDone={onChanged} onClose={() => setAdding(false)} />}
    </>
  );
}
