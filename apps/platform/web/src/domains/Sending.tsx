/**
 * The Sending tab of a domain's page: the step that's left or, once sending
 * is on, the facts about it, the default From and delivery tracking.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { ArrowRight, KeyRound, List, Plug, type LucideIcon } from 'lucide-react';
import { api, fmtTime, fmtWhen } from '@/lib/api';
import { Button, Card, Dialog, ErrorNote, Field, Input, KV, Note, Tile, toast } from '@/lib/ui';
import { updateUrl, useInstanceConfig } from '@/lib/instance';
import { sendingLane, type DomainRow } from './model';
import { LaneBadge } from './parts';
import { StepBody, type StepContext } from './step-bodies';
import { StepList } from './StepList';
import type { SetupStep } from './steps';

function DefaultFrom({
  d,
  onClose,
  onSaved,
}: {
  d: DomainRow;
  onClose: () => void;
  onSaved: () => void;
}): ReactElement {
  const [value, setValue] = useState(d.default_from ?? '');
  const save = useMutation({
    mutationFn: () => api.put(`/api/domains/${d.id}`, { default_from: value.trim() || null }),
    onSuccess: () => {
      onClose();
      toast('Default From saved');
      onSaved();
    },
  });
  return (
    <Dialog
      title="Default From"
      sub="Used when an app doesn’t say who an email is from."
      onClose={onClose}
      onSubmit={() => !save.isPending && save.mutate()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <Field label="Name and address" hint="Leave it empty to have none.">
        <Input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={`Bloom <hello@${d.name}>`}
        />
      </Field>
      <ErrorNote error={save.error} className="mt-3.5" />
    </Dialog>
  );
}

/** True from the moment `on` flips from false to true during this visit. */
export function useJustTurnedOn(on: boolean): boolean {
  const was = useRef(on);
  const [just, setJust] = useState(false);
  useEffect(() => {
    if (on && !was.current) setJust(true);
    was.current = on;
  }, [on]);
  return just && on;
}

const NEXT: [icon: LucideIcon, label: string, to: '/keys' | '/mcp' | '/emails'][] = [
  [KeyRound, 'Create an API key', '/keys'],
  [Plug, 'Connect an AI client', '/mcp'],
  [List, 'See sent email', '/emails'],
];

export function Sending({
  d,
  steps,
  ctx,
  onChanged,
}: {
  d: DomainRow;
  /** The Sending steps this domain still has. */
  steps: SetupStep[];
  ctx: StepContext;
  onChanged: () => void;
}): ReactElement {
  const active = d.status === 'active';
  const justOn = useJustTurnedOn(active);
  const [tracking, setTracking] = useState(false);
  const config = useInstanceConfig();
  const [editingFrom, setEditingFrom] = useState(false);
  const setup = steps.filter((s) => !s.optional);
  const events = steps.find((s) => s.key === 'events');
  const to = d.verify?.to ?? ctx.me ?? 'you';

  return (
    <div className="grid gap-3">
      <Card title="Sending" action={<LaneBadge lane={sendingLane(d)} />}>
        <p className="mt-0.5 text-mute">
          {d.status === 'archived'
            ? `This domain is archived. Email from @${d.name} is refused until you unarchive it. Its history, keys and templates are kept.`
            : active
              ? `Your apps and mailboxes can send from any address @${d.name}.`
              : `One step in Cloudflare, then your apps and mailboxes can send from any address @${d.name}.`}
        </p>
        {justOn && (
          <Note tone="good" className="mt-3.5">
            <b>Sending is on.</b> Cloudflare accepted a test email from {d.name}
            {d.verify?.to ? `, sent to ${d.verify.to}` : ''}.
          </Note>
        )}
        {setup.length > 0 && (
          <StepList
            steps={setup}
            ctx={ctx}
            then={[
              {
                title: 'Postey sends you a test email',
                text: `To ${to}, to prove the domain is in this account`,
              },
              { title: 'Sending turns on', text: 'You don’t need to do anything here' },
            ]}
          />
        )}
        {d.status !== 'pending' && (
          <KV
            className="mt-2"
            rows={[
              [
                'Sending since',
                <span title={fmtTime(d.onboarded_at)}>{fmtWhen(d.onboarded_at)}</span>,
              ],
              [
                'Proven by',
                d.verify?.ok
                  ? `Test email to ${d.verify.to}, ${fmtWhen(d.verify.at)}`
                  : 'Set up before test emails existed',
              ],
              [
                'Default From',
                <span className="inline-flex flex-wrap items-center justify-end gap-2.5">
                  {d.default_from ?? <span className="font-normal text-mute">Not set</span>}
                  <Button variant="plain" size="sm" onClick={() => setEditingFrom(true)}>
                    {d.default_from ? 'Change' : 'Set'}
                  </Button>
                </span>,
              ],
              active && [
                'Delivery tracking',
                d.events_seen ? (
                  'On'
                ) : (
                  <span className="inline-flex flex-wrap items-center justify-end gap-2.5">
                    <span className="font-normal text-mute">Off. Bounces aren’t recorded</span>
                    {events && (
                      <Button
                        variant="plain"
                        size="sm"
                        aria-expanded={tracking}
                        onClick={() => setTracking((t) => !t)}
                      >
                        {tracking ? 'Hide' : 'Set up'}
                      </Button>
                    )}
                  </span>
                ),
              ],
            ]}
          />
        )}
        {tracking && events && (
          <div className="k-rise min-w-0">
            <h2 className="mt-5">Set up delivery tracking</h2>
            <p className="mb-3 text-mute">
              Cloudflare reports deliveries one domain at a time. Until this is on for {d.name},
              bounces and spam complaints aren’t recorded, so Postey can’t stop emailing addresses
              that bounce. It shows On when the first report arrives.
            </p>
            {config?.deployInstanceId && (
              <p className="mb-3 text-mute">
                <a href={updateUrl(config)} target="_blank" rel="noreferrer">
                  Run the Postey update
                </a>{' '}
                to turn it on for all your active domains, even if you have the newest version. Or
                do it here for this one:
              </p>
            )}
            <StepBody step="events" ctx={ctx} />
          </div>
        )}
      </Card>

      {active && (
        <div className="grid gap-3 min-[1000px]:grid-cols-3">
          {NEXT.map(([Icon, label, path]) => (
            <Link
              key={path}
              to={path}
              className="flex items-center gap-3.5 rounded-[22px] border border-line bg-card px-[18px] py-4 transition-colors hover:border-edge"
            >
              <Tile>
                <Icon />
              </Tile>
              <b className="flex-1">{label}</b>
              <ArrowRight aria-hidden className="h-[18px] w-[18px] text-mute" />
            </Link>
          ))}
        </div>
      )}
      {editingFrom && (
        <DefaultFrom d={d} onClose={() => setEditingFrom(false)} onSaved={onChanged} />
      )}
    </div>
  );
}
