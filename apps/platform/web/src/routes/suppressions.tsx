import { useEffect, useState, type ReactElement } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Plus } from 'lucide-react';
import { api, fmtTime, fmtWhen } from '@/lib/api';
import {
  Button,
  Chip,
  Confirm,
  Dialog,
  Dropdown,
  Empty,
  ErrorNote,
  Field,
  Input,
  KV,
  Mono,
  Page,
  PageHead,
  SearchInput,
  Table,
  TableSkeleton,
  Tag,
  toast,
  type TagTone,
} from '@/lib/ui';

export const Route = createFileRoute('/suppressions')({
  component: SuppressionsPage,
});

interface SuppressionRow {
  id: string;
  address: string;
  reason: string;
  domain_name: string | null;
  source_message_id: string | null;
  created_at: number;
}

const REASONS: { key: string; label: string; tone: TagTone }[] = [
  { key: 'hard_bounce', label: 'Hard bounce', tone: 'bad' },
  { key: 'complaint', label: 'Complaint', tone: 'bad' },
  { key: 'unsubscribe', label: 'Unsubscribe', tone: 'warn' },
  { key: 'manual', label: 'Manual', tone: 'plain' },
];

function ReasonTag({ reason }: { reason: string }): ReactElement {
  const known = REASONS.find((r) => r.key === reason);
  return <Tag tone={known?.tone}>{known?.label ?? reason.replaceAll('_', ' ')}</Tag>;
}

/** Sending again to these can hurt delivery, so removing them asks first. */
const REMOVE_WARNING: Record<string, string> = {
  hard_bounce:
    'This address bounced. If the mailbox still doesn’t exist, the next email bounces too, and that hurts your delivery. Only remove it if you know it works now.',
  complaint:
    'This person marked your email as spam. Emailing them again without asking will probably get another complaint, and that hurts delivery for the whole domain.',
};

/** Rows the API returns per request (resources.ts LIMIT). */
const SUPPRESSION_PAGE = 200;

function SuppressionsPage(): ReactElement {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [reason, setReason] = useState('');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<SuppressionRow | null>(null);

  // Search after a pause in typing, and keep the current rows on screen
  // meanwhile instead of flashing skeletons on every keystroke.
  const [search, setSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const rows = useQuery({
    queryKey: ['suppressions', search, reason],
    queryFn: () =>
      api.get<SuppressionRow[]>(
        `/api/suppressions?q=${encodeURIComponent(search)}&reason=${encodeURIComponent(reason)}`
      ),
    placeholderData: keepPreviousData,
  });
  const counts = useQuery({
    queryKey: ['suppression-counts'],
    queryFn: () => api.get<{ reason: string; n: number }[]>('/api/suppressions/counts'),
  });
  const countFor = (key: string): number => counts.data?.find((r) => r.reason === key)?.n ?? 0;
  const total = counts.data?.reduce((sum, r) => sum + r.n, 0) ?? 0;

  const refresh = (): Promise<unknown> =>
    Promise.all(
      ['suppressions', 'suppression-counts', 'counts'].map((k) =>
        qc.invalidateQueries({ queryKey: [k] })
      )
    );
  const remove = useMutation({
    // Stay "pending" until the list has refetched, so the row keeps its
    // busy state right up to the moment it disappears.
    mutationFn: async (s: SuppressionRow) => {
      await api.delete(`/api/suppressions/${s.id}`);
      await refresh();
    },
    onSuccess: (_, s) => {
      setRemoving(null);
      toast(`Postey can send to ${s.address} again`);
    },
  });
  const onRemove = (s: SuppressionRow): void => {
    remove.reset();
    if (s.reason in REMOVE_WARNING) setRemoving(s);
    else remove.mutate(s);
  };

  const add = (
    <Button onClick={() => setAdding(true)}>
      <Plus />
      Suppress an address
    </Button>
  );

  return (
    <Page>
      <PageHead
        title="Suppressions"
        sub="Addresses Postey won’t send to. Bounces and spam complaints are added by themselves."
        action={add}
      />
      <ErrorNote error={removing ? null : remove.error} className="mb-3" />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Chip active={reason === ''} onClick={() => setReason('')} label="All" count={total} />
        {REASONS.map((r) => (
          <Chip
            key={r.key}
            active={reason === r.key}
            onClick={() => setReason(r.key)}
            label={r.label}
            count={countFor(r.key)}
          />
        ))}
        <SearchInput
          value={q}
          onChange={setQ}
          placeholder="Search addresses"
          className="ml-auto w-[240px] max-sm:ml-0 max-sm:w-full"
        />
      </div>

      {rows.isLoading ? (
        <TableSkeleton />
      ) : !rows.data ? (
        <Empty error={rows.error} onRetry={() => void rows.refetch()} />
      ) : rows.data.length ? (
        <Table
          head={['Address', 'Reason', 'Applies to', 'Email', 'Added', '']}
          foot={
            rows.data.length >= SUPPRESSION_PAGE &&
            `These are the newest ${SUPPRESSION_PAGE}. Search for an address to find older ones.`
          }
        >
          {rows.data.map((s) => {
            const busy = remove.isPending && remove.variables.id === s.id;
            return (
              <tr key={s.id} aria-busy={busy} className={busy ? 'opacity-45' : ''}>
                <td>
                  <Mono>{s.address}</Mono>
                </td>
                <td>
                  <ReasonTag reason={s.reason} />
                </td>
                <td>{s.domain_name ?? 'All domains'}</td>
                <td>
                  {s.source_message_id ? (
                    <Link
                      to="/emails/$id"
                      params={{ id: s.source_message_id }}
                      className="k-link"
                      title={s.source_message_id}
                    >
                      See email
                    </Link>
                  ) : (
                    <span className="text-mute">None</span>
                  )}
                </td>
                <td title={fmtTime(s.created_at)}>{fmtWhen(s.created_at)}</td>
                <td className="!text-right">
                  <Button variant="danger" size="sm" onClick={() => onRemove(s)} disabled={busy}>
                    {busy ? 'Removing…' : 'Remove'}
                  </Button>
                </td>
              </tr>
            );
          })}
        </Table>
      ) : q || reason ? (
        <Empty icon={<Ban />} title="No addresses match">
          Try another reason, or clear the search.
        </Empty>
      ) : (
        <Empty icon={<Ban />} title="Nobody is suppressed">
          When an address bounces or someone marks your email as spam, Postey adds it here and stops
          sending to it.
        </Empty>
      )}

      {adding && (
        <AddSuppression
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            toast('Address suppressed');
            void refresh();
          }}
        />
      )}
      {removing && (
        <Confirm
          title="Remove this suppression?"
          sub="Postey can send to it again."
          confirmLabel="Remove suppression"
          busy={remove.isPending}
          onConfirm={() => remove.mutate(removing)}
          onCancel={() => setRemoving(null)}
        >
          <KV
            rows={[
              ['Address', <Mono>{removing.address}</Mono>],
              ['Reason', <ReasonTag reason={removing.reason} />],
              ['Added', fmtTime(removing.created_at)],
            ]}
          />
          <p>{REMOVE_WARNING[removing.reason]}</p>
          <ErrorNote error={remove.error} />
        </Confirm>
      )}
    </Page>
  );
}

function AddSuppression({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: () => void;
}): ReactElement {
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ id: string; name: string; status: string }[]>('/api/domains'),
  });
  const [address, setAddress] = useState('');
  const [domainId, setDomainId] = useState('');
  const add = useMutation({
    mutationFn: () =>
      api.post('/api/suppressions', { address, reason: 'manual', domain_id: domainId || null }),
    onSuccess: onAdded,
  });
  const ready = Boolean(address) && !add.isPending;
  return (
    <Dialog
      title="Suppress an address"
      sub="Postey won’t send anything to it."
      onClose={onClose}
      onSubmit={() => ready && add.mutate()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready}>
            {add.isPending ? 'Saving…' : 'Suppress'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[18px]">
        <Field label="Email address">
          <Input
            type="email"
            placeholder="person@example.com"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </Field>
        <Field label="Applies to">
          <Dropdown
            full
            value={domainId}
            onChange={setDomainId}
            options={[
              { value: '', label: 'All domains' },
              ...(domains.data ?? [])
                .filter((d) => d.status === 'active')
                .map((d) => ({ value: d.id, label: d.name })),
            ]}
          />
        </Field>
        <p className="text-mute">You can remove it from the list any time.</p>
        <ErrorNote error={add.error} />
      </div>
    </Dialog>
  );
}
