import { useEffect, useRef, useState, type ReactElement } from 'react';
import { usePageTitle } from '../site/chrome';
import { usePhaseEvents } from '../site/track';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Check, ShieldCheck, Trash2 } from 'lucide-react';
import {
  BackButton,
  Card,
  Centered,
  ConnectSection,
  currentStep,
  DangerButton,
  DESTROY_PLAN,
  ErrorBox,
  Note,
  PhaseTitle,
  PrimaryButton,
  readSse,
  seconds,
  SplitShell,
  TextField,
  TwoLists,
  useConnect,
  useRunPoller,
  WizardRail,
  WizardShell,
  wizardApi,
  type ResumeState,
  type StepEvent,
} from '../deploy/shared';

export const Route = createFileRoute('/destroy')({
  component: DestroyWizard,
  validateSearch: (s: Record<string, unknown>): { instance?: string } =>
    typeof s.instance === 'string' ? { instance: s.instance } : {},
});

type Phase = 'loading' | 'no-session' | 'connect' | 'confirm' | 'destroying' | 'done';

const PHASE_INDEX: Record<Phase, number> = {
  loading: 0,
  'no-session': 0,
  connect: 0,
  confirm: 1,
  destroying: 2,
  done: 3,
};

function DestroyWizard(): ReactElement {
  usePageTitle('Remove an instance');
  const { instance: sessionId } = Route.useSearch();
  const navigate = useNavigate();
  const connect = useConnect('destroy', sessionId);

  const [phase, setPhase] = useState<Phase>('loading');
  usePhaseEvents(phase, {
    confirm: 'destroy_started',
    destroying: 'destroy_launched',
    done: 'destroy_succeeded',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState<ResumeState | null>(null);
  const [confirmName, setConfirmName] = useState('');
  const [steps, setSteps] = useState<StepEvent[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [retained, setRetained] = useState<{ bucket: string; reason: string } | null>(null);
  const startedRef = useRef(false);

  // When the stream is gone, follow the teardown through the registry.
  const poller = useRunPoller(sessionId, (s, stop) => {
    setSteps(s.steps ?? []);
    if (s.running === 'destroy') return;
    stop();
    if (s.status === 'destroyed') setPhase('done');
    else setError(s.error ?? 'It stopped before it finished. Run it again; it’s safe to repeat.');
  });

  useEffect(() => {
    if (connect.oauthError) setError(connect.oauthError);
  }, [connect.oauthError]);

  // Verified: on to the confirmation.
  // Only once per verified account, so Back can return to the connect step.
  const advanced = useRef(false);
  useEffect(() => {
    if (connect.tokenStatus !== 'ok') advanced.current = false;
    if (phase !== 'connect' || connect.tokenStatus !== 'ok' || advanced.current) return;
    advanced.current = true;
    const owning = connect.installs.find((i) => i.instance_name === state?.instanceName);
    if (owning) connect.setAccountId(owning.account_id);
    setPhase('confirm');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connect.tokenStatus, phase]);

  useEffect(() => {
    if (!sessionId) {
      setPhase('no-session');
      return;
    }
    if (startedRef.current) return;
    startedRef.current = true;
    void (async () => {
      try {
        const s = await wizardApi<ResumeState>(`/instance/${sessionId}`);
        if (!s.instanceName) {
          setPhase('no-session');
          return;
        }
        setState(s);
        if (s.running === 'destroy') {
          // A teardown is running right now (this tab refreshed mid-run).
          setSteps(s.steps ?? []);
          setPhase('destroying');
          poller.start();
          return;
        }
        setPhase(s.status === 'destroyed' ? 'done' : 'connect');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load this install.');
        setPhase('no-session');
      }
    })();
  }, [sessionId]);

  // Elapsed ticker while the teardown is live.
  useEffect(() => {
    if (phase !== 'destroying') return;
    const startedAt = Date.now() - elapsed * 1000;
    const t = window.setInterval(
      () => setElapsed(Math.round((Date.now() - startedAt) / 1000)),
      1000
    );
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const runDestroy = async (): Promise<void> => {
    if (!state?.instanceName) return;
    setBusy(true);
    setError('');
    setSteps([]);
    setElapsed(0);
    setPhase('destroying');
    try {
      const res = await fetch(`/api/deploy/instance/${sessionId}/destroy`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiToken: connect.token.trim(),
          accountId: connect.accountId,
          instanceName: state.instanceName,
          confirmName,
        }),
      });
      if (res.status === 409) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? 'This install is busy. Try again in a moment.');
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `Removing Postey could not start (${res.status}).`);
      }
      const terminal = await readSse(res, (payload) => {
        if (payload.type === 'step') setSteps((prev) => [...prev, payload as unknown as StepEvent]);
        else if (payload.type === 'done') {
          if (payload.retainedBucket) {
            setRetained({
              bucket: String(payload.retainedBucket),
              reason: String(payload.retainedReason ?? ''),
            });
          }
          setPhase('done');
        } else if (payload.type === 'error') setError(String(payload.message));
      });
      // Stream ended without done/error: follow the teardown until it ends.
      if (!terminal) poller.start();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Removing Postey failed.');
    } finally {
      setBusy(false);
    }
  };

  const name = state?.instanceName ?? '';
  const domain = state?.sendingDomain
    ? state.sendingDomain.subdomain
      ? `${state.sendingDomain.subdomain}.${state.sendingDomain.zoneName}`
      : state.sendingDomain.zoneName
    : undefined;

  const now = currentStep(steps, DESTROY_PLAN);

  const rail = (
    <WizardRail
      name={name}
      sub={domain}
      meta={state?.deployedVersion ? `v${state.deployedVersion}` : undefined}
      plan={DESTROY_PLAN}
      steps={steps}
      running={phase === 'destroying'}
      finished={phase === 'done'}
      elapsed={elapsed}
    />
  );

  return (
    <WizardShell
      title="Destroy Postey"
      subtitle="Removes it from your Cloudflare account. There’s no undo."
      progress={
        phase === 'loading' || phase === 'no-session'
          ? undefined
          : { current: PHASE_INDEX[phase], total: 4 }
      }
    >
      {phase === 'loading' && (
        <Card>
          <p className="text-mute">Loading…</p>
        </Card>
      )}

      {phase === 'no-session' && (
        <Card
          footer={
            <BackButton onClick={() => void navigate({ to: '/' })} label="Back to postey.app" />
          }
        >
          <PhaseTitle title="Open this page from your setup link" />
          {error && <ErrorBox>{error}</ErrorBox>}
          <p className="text-mute">
            You got the link when Postey was set up. Use the same id here:{' '}
            <code className="font-mono text-[14px] text-ink">/destroy?instance=&lt;id&gt;</code>.
          </p>
        </Card>
      )}

      {phase === 'connect' && (
        <SplitShell
          rail={rail}
          footer={
            <PrimaryButton
              onClick={() => {
                setError('');
                setPhase('confirm');
              }}
              disabled={connect.tokenStatus !== 'ok'}
            >
              Continue
              <ArrowRight />
            </PrimaryButton>
          }
        >
          <PhaseTitle
            title="Connect the account that has this Postey"
            sub="You confirm on the next page before anything is deleted."
          />
          {error && <ErrorBox>{error}</ErrorBox>}
          <ConnectSection connect={connect} />
        </SplitShell>
      )}

      {phase === 'confirm' && (
        <SplitShell
          rail={rail}
          footer={
            <>
              <BackButton onClick={() => setPhase('connect')} />
              <DangerButton
                onClick={() => void runDestroy()}
                busy={busy}
                disabled={!connect.accountId || confirmName !== name}
              >
                Destroy for good
              </DangerButton>
            </>
          }
        >
          <PhaseTitle
            title="This deletes your email"
            sub="Read what goes before you type the name."
          />
          {error && <ErrorBox>{error}</ErrorBox>}
          <TwoLists
            lists={[
              {
                icon: Trash2,
                title: 'Deleted for good',
                items: [
                  'The three Workers',
                  'The queues and delivery updates',
                  'The database: email log, templates, keys and suppressions',
                  'The bucket: email text and files',
                ],
              },
              {
                icon: ShieldCheck,
                title: 'Stays',
                items: [
                  'Your domain and its DNS records',
                  'Cloudflare’s Email Sending setup on the domain',
                  'Your Cloudflare plan and billing',
                  'Everything else in the account',
                ],
              },
            ]}
          />
          <div className="mt-7">
            <TextField
              id="confirm-name"
              label={
                <>
                  Type <span className="font-mono">{name}</span> to confirm
                </>
              }
              value={confirmName}
              onChange={(e) => setConfirmName(e.target.value)}
              placeholder={name}
            />
          </div>
        </SplitShell>
      )}

      {phase === 'destroying' && error && (
        <SplitShell
          rail={rail}
          footer={
            connect.tokenStatus === 'ok' ? (
              <DangerButton
                onClick={() => void runDestroy()}
                busy={busy}
                disabled={confirmName !== name}
              >
                Try again
              </DangerButton>
            ) : (
              <PrimaryButton onClick={() => setPhase('connect')}>
                Connect and try again
              </PrimaryButton>
            )
          }
        >
          <PhaseTitle
            title="It stopped before everything was deleted"
            sub="Trying again carries on from here."
          />
          <ErrorBox>{error}</ErrorBox>
        </SplitShell>
      )}

      {phase === 'destroying' && !error && (
        <SplitShell rail={rail}>
          <Centered icon={Trash2} title={`${now.label}…`} busy>
            {now.detail && <p className="mb-2">{now.detail}</p>}
            <p>{seconds(elapsed)} so far. Keep this tab open until it finishes.</p>
          </Centered>
        </SplitShell>
      )}

      {phase === 'done' && (
        <SplitShell
          rail={rail}
          footer={
            <>
              <BackButton onClick={() => void navigate({ to: '/' })} label="Back to postey.app" />
              <a href="/deploy" className="btn">
                Set up a new one
              </a>
            </>
          }
        >
          <Centered icon={Check} title="Postey is gone">
            <p>Your domain, DNS and the rest of your Cloudflare account weren’t touched.</p>
          </Centered>
          {retained && (
            <Note tone="warn">
              The bucket <b className="font-mono text-[14px]">{retained.bucket}</b> was kept.{' '}
              {retained.reason.replace(/\.?$/, '.')} It costs storage until you delete it in the
              Cloudflare dashboard: R2, {retained.bucket}, Settings, Delete.
            </Note>
          )}
        </SplitShell>
      )}
    </WizardShell>
  );
}
