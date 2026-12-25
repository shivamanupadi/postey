import { useEffect, useRef, useState, type ReactElement } from 'react';
import { usePageTitle } from '../site/chrome';
import { usePhaseEvents } from '../site/track';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ArrowRight, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  BackButton,
  Card,
  Centered,
  ConnectSection,
  CopyField,
  currentStep,
  ErrorBox,
  Hero,
  PhaseTitle,
  PrimaryButton,
  PROVISION_PLAN,
  readSse,
  seconds,
  runIsFresh,
  SplitShell,
  TwoLists,
  useConnect,
  useRunPoller,
  WizardRail,
  WizardShell,
  wizardApi,
  type ResumeState,
  type StepEvent,
} from '../deploy/shared';
import { ReleaseNotes, entriesBetween, useChangelog } from '../changelog/shared';

export const Route = createFileRoute('/update')({
  component: UpdateWizard,
  validateSearch: (s: Record<string, unknown>): { instance?: string } =>
    typeof s.instance === 'string' ? { instance: s.instance } : {},
});

type Phase = 'loading' | 'no-session' | 'connect' | 'review' | 'updating' | 'done';

const PHASE_INDEX: Record<Phase, number> = {
  loading: 0,
  'no-session': 0,
  connect: 0,
  review: 1,
  updating: 2,
  done: 3,
};

/* ── wizard ─────────────────────────────────────────────────────── */

function UpdateWizard(): ReactElement {
  usePageTitle('Update');
  const { instance: sessionId } = Route.useSearch();
  const navigate = useNavigate();
  const connect = useConnect('update', sessionId);

  const [phase, setPhase] = useState<Phase>('loading');
  usePhaseEvents(phase, {
    review: 'update_started',
    updating: 'update_launched',
    done: 'update_succeeded',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState<ResumeState | null>(null);
  const [latest, setLatest] = useState<string | null>(null);
  const changelog = useChangelog();
  const [steps, setSteps] = useState<StepEvent[]>([]);
  const [result, setResult] = useState<{ apiUrl: string; claimCode?: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const startedRef = useRef(false);

  // When the stream is gone (refresh, dropped connection, a run started in
  // another tab), follow the run through the registry until it ends.
  const poller = useRunPoller(sessionId, (s, stop) => {
    setSteps(s.steps ?? []);
    if (s.running === 'deploy' || (s.status === 'deploying' && runIsFresh(s))) return;
    stop();
    if (s.status === 'deploying') {
      setError(
        'The update stopped before it finished. Run it again; every step is safe to repeat.'
      );
    } else if (s.error) {
      setError(s.error);
    } else if (s.apiUrl) {
      setResult({ apiUrl: s.apiUrl });
      setPhase('done');
    }
  });

  useEffect(() => {
    // Cache-busted: the endpoint is edge-cached five minutes for instance
    // banners, but the wizard must offer the release that is live right now.
    void wizardApi<{ version?: string }>(`/latest-version?bust=${Date.now()}`)
      .then((d) => setLatest(d.version ?? null))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (connect.oauthError) setError(connect.oauthError);
  }, [connect.oauthError]);

  // Once the account is verified, land on review with the owning account picked.
  // Only once per verified account, so Back can return to the connect step.
  const advanced = useRef(false);
  useEffect(() => {
    if (connect.tokenStatus !== 'ok') advanced.current = false;
    if (phase !== 'connect' || connect.tokenStatus !== 'ok' || advanced.current) return;
    advanced.current = true;
    const owning = connect.installs.find((i) => i.instance_name === state?.instanceName);
    if (owning) connect.setAccountId(owning.account_id);
    setPhase('review');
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
        if (!s.instanceName || !s.sendingDomain) {
          setPhase('no-session');
          return;
        }
        setState(s);
        if (s.running === 'deploy' || (s.status === 'deploying' && runIsFresh(s))) {
          // An update is running right now (this tab refreshed mid-run).
          setSteps(s.steps ?? []);
          setPhase('updating');
          poller.start();
          return;
        }
        setPhase('connect');
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load this install.');
        setPhase('no-session');
      }
    })();
  }, [sessionId]);

  // Elapsed ticker while the run is live.
  useEffect(() => {
    if (phase !== 'updating') return;
    const startedAt = Date.now() - elapsed * 1000;
    const t = window.setInterval(
      () => setElapsed(Math.round((Date.now() - startedAt) / 1000)),
      1000
    );
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const runUpdate = async (): Promise<void> => {
    if (!state?.sendingDomain || !state.instanceName) return;
    setBusy(true);
    setError('');
    setSteps([]);
    setElapsed(0);
    setPhase('updating');
    try {
      const res = await fetch(`/api/deploy/instance/${sessionId}/provision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiToken: connect.token.trim(),
          accountId: connect.accountId,
          instanceName: state.instanceName,
          sendingDomain: state.sendingDomain,
        }),
      });
      if (res.status === 409) {
        // Already running (another tab, or a retry): say so and watch it.
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        if (body?.error) setError(body.error);
        poller.start();
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `The update could not start (${res.status}).`);
      }
      const terminal = await readSse(res, (payload) => {
        if (payload.type === 'step') setSteps((prev) => [...prev, payload as unknown as StepEvent]);
        else if (payload.type === 'done') {
          setResult(payload as unknown as { apiUrl: string; claimCode?: string });
          setPhase('done');
        } else if (payload.type === 'error') setError(String(payload.message));
      });
      // Stream ended without done/error: the run may still be going.
      if (!terminal) poller.start();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The update failed.');
    } finally {
      setBusy(false);
    }
  };

  const domain = state?.sendingDomain
    ? state.sendingDomain.subdomain
      ? `${state.sendingDomain.subdomain}.${state.sendingDomain.zoneName}`
      : state.sendingDomain.zoneName
    : '';
  const upToDate = Boolean(latest && state?.deployedVersion && latest === state.deployedVersion);
  // What this update brings: every release after the one recorded at the
  // last update, up to the latest. Without a recorded version, just the latest.
  const pending = changelog
    ? state?.deployedVersion
      ? entriesBetween(changelog, state.deployedVersion, latest ?? undefined)
      : changelog.slice(0, 1)
    : [];

  const now = currentStep(steps, PROVISION_PLAN);
  const name = state?.instanceName ?? '';
  const version = latest ? `v${latest}` : 'the latest version';
  const dashboardUrl = result
    ? result.claimCode
      ? `${result.apiUrl}/login#claim=${result.claimCode}`
      : result.apiUrl
    : '';

  const rail = (
    <WizardRail
      name={name}
      sub={domain}
      meta={
        upToDate && phase !== 'updating' && phase !== 'done'
          ? `v${state?.deployedVersion}, the newest`
          : `${state?.deployedVersion ? `v${state.deployedVersion}` : 'Unknown version'} to ${version}`
      }
      plan={PROVISION_PLAN}
      steps={steps}
      running={phase === 'updating'}
      finished={phase === 'done'}
      elapsed={elapsed}
    />
  );

  return (
    <WizardShell
      title="Update Postey"
      subtitle="Your email, keys and settings stay as they are"
      link={{ href: '/changelog', label: latest ? `What’s new in v${latest}` : 'Release notes' }}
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
            You got the link when Postey was set up. It ends in{' '}
            <code className="font-mono text-[14px] text-ink">/update?instance=&lt;id&gt;</code>,
            with the same id as your deploy link.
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
                setPhase('review');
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
            sub="Access is used for this update only and never stored."
          />
          {error && <ErrorBox>{error}</ErrorBox>}
          <ConnectSection connect={connect} />
        </SplitShell>
      )}

      {phase === 'review' && (
        <SplitShell
          rail={rail}
          footer={
            <>
              <BackButton onClick={() => setPhase('connect')} />
              <PrimaryButton
                onClick={() => void runUpdate()}
                busy={busy}
                disabled={!connect.accountId}
              >
                {upToDate ? `Install v${latest ?? ''} again` : `Update to ${version}`}
                <ArrowRight />
              </PrimaryButton>
            </>
          }
        >
          <PhaseTitle
            title={
              upToDate ? 'You already have the newest version' : `Ready to update to ${version}`
            }
            sub={
              upToDate
                ? 'You can install it again, if the last update was interrupted or something looks wrong.'
                : `In your Cloudflare account ${
                    connect.accounts.find((a) => a.id === connect.accountId)?.name ?? ''
                  }`.trim()
            }
          />
          {error && <ErrorBox>{error}</ErrorBox>}
          <TwoLists
            lists={[
              {
                icon: RefreshCw,
                title: 'What changes',
                items: ['The three Workers', 'The dashboard', 'The database gets new fields'],
              },
              {
                icon: ShieldCheck,
                title: 'What stays',
                items: [
                  'Emails, logs and suppressions',
                  'API keys and templates',
                  'Domains and DNS',
                ],
              },
            ]}
          />
          {!upToDate && pending.length > 0 && (
            <div className="mt-3 rounded-[22px] bg-well p-5">
              <h3 className="text-[17px] !tracking-tight">What’s new</h3>
              <div
                className="mt-4 grid max-h-[300px] gap-7 overflow-y-auto pr-2"
                tabIndex={0}
                role="region"
                aria-label="Release notes"
              >
                {pending.map((entry) => (
                  <ReleaseNotes key={entry.version} entry={entry} />
                ))}
              </div>
              {pending.length > 1 && (
                <p className="mt-4 text-[14px] text-mute">
                  {pending.length} versions since v{state?.deployedVersion}.{' '}
                  <a href="/changelog" className="lnk">
                    Full changelog
                  </a>
                </p>
              )}
            </div>
          )}
          <p className="mt-5 text-[15px] text-mute">
            If an update stops part-way, the version you have keeps working. Run it again to finish.
          </p>
        </SplitShell>
      )}

      {phase === 'updating' && error && (
        <SplitShell
          rail={rail}
          footer={
            connect.tokenStatus === 'ok' ? (
              <PrimaryButton onClick={() => void runUpdate()} busy={busy}>
                Try again
              </PrimaryButton>
            ) : (
              <PrimaryButton onClick={() => setPhase('connect')}>
                Connect and try again
              </PrimaryButton>
            )
          }
        >
          <PhaseTitle
            title="The update stopped"
            sub="Everything already done is kept, so trying again carries on from here."
          />
          <ErrorBox>{error}</ErrorBox>
        </SplitShell>
      )}

      {phase === 'updating' && !error && (
        <SplitShell rail={rail}>
          <Centered icon={RefreshCw} title={`${now.label}…`} busy>
            {now.detail && <p className="mb-2">{now.detail}</p>}
            <p>
              {seconds(elapsed)} so far. If this stops, the version you have keeps working. Keep
              this tab open until it finishes.
            </p>
          </Centered>
        </SplitShell>
      )}

      {phase === 'done' && (
        <SplitShell rail={rail}>
          <Hero
            title={latest ? `Updated to v${latest}` : 'Updated'}
            body={
              result?.claimCode
                ? 'This link has a one-time code for creating the admin account, so open it now.'
                : 'Your email, keys and settings are as you left them.'
            }
          >
            {result && (
              <a href={dashboardUrl} target="_blank" rel="noreferrer" className="btn d">
                {result.claimCode ? 'Create my account' : 'Open Postey'}
                <ArrowRight />
              </a>
            )}
          </Hero>
          {result && (
            <div className="mt-7">
              <CopyField
                label="Dashboard"
                value={result.apiUrl}
                href={dashboardUrl}
                hint="It’s already on the new version."
              />
            </div>
          )}
        </SplitShell>
      )}
    </WizardShell>
  );
}
