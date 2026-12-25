/**
 * The "Add a domain" dialog. Only the name is asked: sending and receiving
 * are set up on the domain's own page. Postey reads the name's public DNS
 * while it is typed and says what it found before anything is saved.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, TriangleAlert } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, Dialog, ErrorNote, Field, Input } from '@/lib/ui';

interface Inspect {
  name: string;
  zone: string | null;
  is_subdomain: boolean | null;
  cloudflare_dns: boolean | null;
  apex_routing: boolean | null;
  existing_id: string | null;
}

const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i;

function Finding({ ok, children }: { ok: boolean; children: string }): ReactElement {
  const Icon = ok ? Check : TriangleAlert;
  return (
    <span className="k-rise flex items-center gap-2">
      <Icon aria-hidden className={`h-4 w-4 ${ok ? 'text-ok' : 'text-warn'}`} />
      {children}
    </span>
  );
}

export function AddDomain({
  onAdded,
  onClose,
}: {
  onAdded: (id: string) => void;
  onClose: () => void;
}): ReactElement {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(name.trim().toLowerCase()), 400);
    return () => clearTimeout(t);
  }, [name]);
  const inspect = useQuery({
    queryKey: ['domain-inspect', debounced],
    queryFn: () => api.get<Inspect>(`/api/domains/inspect?name=${encodeURIComponent(debounced)}`),
    enabled: HOST.test(debounced),
    staleTime: 60_000,
  });
  const add = useMutation({
    mutationFn: () => api.post<{ id: string }>('/api/domains', { name: name.trim().toLowerCase() }),
    onSuccess: (created) => {
      void qc.invalidateQueries({ queryKey: ['domains'] });
      void qc.invalidateQueries({ queryKey: ['counts'] });
      onAdded(created.id);
    },
  });
  const typed = name.trim().toLowerCase();
  const valid = HOST.test(typed);
  // Only show findings for exactly what is in the field right now.
  const f = HOST.test(debounced) && debounced === typed ? inspect.data : undefined;
  const ready = valid && !f?.existing_id && !add.isPending;

  return (
    <Dialog
      title="Add a domain"
      sub="Only the name for now. You set up sending and receiving next."
      onClose={onClose}
      onSubmit={() => ready && add.mutate()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready}>
            {add.isPending ? 'Adding…' : 'Add domain'}
          </Button>
        </>
      }
    >
      <Field label="Domain">
        <Input
          placeholder="mail.yourcompany.com"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <div aria-live="polite" className="mt-3 grid min-h-[76px] content-start gap-1.5">
        {typed.length > 3 && !valid && (
          <span className="text-mute">Type a full name, like mail.yourcompany.com</span>
        )}
        {valid && !f && inspect.isFetching && <span className="text-mute">Reading its DNS…</span>}
        {f?.existing_id && <Finding ok={false}>You’ve already added this domain.</Finding>}
        {f && !f.existing_id && f.zone === null && (
          <Finding ok={false}>DNS doesn’t answer for this name yet.</Finding>
        )}
        {f && !f.existing_id && f.zone !== null && (
          <>
            <Finding ok={Boolean(f.cloudflare_dns)}>
              {f.cloudflare_dns
                ? `${f.zone} is on Cloudflare`
                : `${f.zone} isn’t on Cloudflare DNS`}
            </Finding>
            {f.cloudflare_dns ? (
              <Finding ok>{f.is_subdomain ? `Subdomain of ${f.zone}` : 'Main domain'}</Finding>
            ) : (
              <span className="text-mute">
                Sending and receiving need it there. You can add the domain now, but setup can’t
                finish until {f.zone} moves.
              </span>
            )}
          </>
        )}
      </div>
      <ErrorNote error={add.error} />
    </Dialog>
  );
}
