/**
 * The "Add a member" dialog. First who they are (an employee with a mailbox,
 * or another admin), then the few fields that kind needs. The invite goes
 * to their personal email.
 */
import { useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Inbox, KeyRound } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, ChoiceCard, Dialog, Dropdown, ErrorNote, Field, Input, Note } from '@/lib/ui';
import type { LinkResult } from './model';

type Kind = 'member' | 'admin';

export function AddMember({
  onClose,
  onSent,
}: {
  onClose: () => void;
  onSent: (r: LinkResult & { email: string }) => void;
}): ReactElement {
  const qc = useQueryClient();
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<{ id: string; name: string; status: string }[]>('/api/domains'),
  });
  const usable = (domains.data ?? []).filter((d) => d.status !== 'archived');
  const [kind, setKind] = useState<Kind>('member');
  const [local, setLocal] = useState('');
  const [domainId, setDomainId] = useState('');
  const [contact, setContact] = useState('');
  const domain = domainId || usable[0]?.id || '';
  const asAdmin = kind === 'admin';
  // A member needs a mailbox, and a mailbox needs a domain.
  const noDomain = !asAdmin && !domains.isLoading && usable.length === 0;

  const invite = useMutation({
    mutationFn: () =>
      api.post<LinkResult & { id: string; email: string }>(
        '/api/members',
        asAdmin
          ? { role: 'admin', email: contact.trim() }
          : {
              role: 'member',
              domain_id: domain,
              local_part: local.trim(),
              contact_email: contact.trim(),
            }
      ),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['members'] });
      void qc.invalidateQueries({ queryKey: ['inbox-addresses'] });
      onSent(r);
    },
  });
  const ready = asAdmin
    ? contact.includes('@')
    : Boolean(local.trim() && domain && contact.includes('@'));
  return (
    <Dialog
      title="Add a member"
      sub="They get an invite link by email."
      onClose={onClose}
      onSubmit={() => ready && !invite.isPending && !noDomain && invite.mutate()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready || invite.isPending || noDomain}>
            {invite.isPending ? 'Sending…' : 'Send invite'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[18px]">
        <div role="radiogroup" aria-label="Who are they" className="grid gap-2.5 sm:grid-cols-2">
          <ChoiceCard
            icon={<Inbox />}
            title="An employee"
            text="Gets one private mailbox and signs in with it."
            selected={!asAdmin}
            onSelect={() => setKind('member')}
          />
          <ChoiceCard
            icon={<KeyRound />}
            title="An admin"
            text="Manages everything, except members’ own mailboxes."
            selected={asAdmin}
            onSelect={() => setKind('admin')}
          />
        </div>

        {noDomain ? (
          <Note tone="warn">
            An employee’s mailbox lives on one of your domains, and there isn’t one yet. Add a
            domain first, or add them as an admin.
          </Note>
        ) : (
          <>
            {!asAdmin && (
              <div>
                <div className="grid grid-cols-[minmax(0,.75fr)_auto_minmax(0,1.25fr)] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                  <Field label="Their mailbox">
                    <Input
                      autoCapitalize="none"
                      autoCorrect="off"
                      autoComplete="off"
                      spellCheck={false}
                      value={local}
                      onChange={(e) => setLocal(e.target.value.toLowerCase())}
                      placeholder="sam"
                    />
                  </Field>
                  <span className="pb-2.5 text-mute">@</span>
                  <Field label="Domain">
                    <Dropdown
                      full
                      value={domain}
                      onChange={setDomainId}
                      options={usable.map((d) => ({ value: d.id, label: d.name }))}
                    />
                  </Field>
                </div>
                <p className="mt-[7px] text-sm text-mute">
                  They sign in with this address. Postey makes the mailbox if it doesn’t exist yet.
                </p>
              </div>
            )}
            <Field
              label={asAdmin ? 'Their email' : 'Their personal email'}
              hint={
                asAdmin
                  ? 'They sign in with this, and the invite goes here. The link works once, for 7 days.'
                  : 'The invite and any reset link go here. It’s never used to sign in. The link works once, for 7 days.'
              }
            >
              <Input
                type="email"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder="sam.rivera@example.com"
              />
            </Field>
          </>
        )}
        <ErrorNote error={invite.error} />
      </div>
    </Dialog>
  );
}
