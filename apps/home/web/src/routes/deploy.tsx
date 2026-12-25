import { useEffect, useRef, useState, type ReactElement } from 'react';
import { usePageTitle } from '../site/chrome';
import { usePhaseEvents } from '../site/track';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Globe, KeyRound, Server, ShieldCheck, type LucideIcon } from 'lucide-react';
import {
  BackButton,
  Centered,
  ConnectSection,
  CopyField,
  createSession,
  currentStep,
  ErrorBox,
  Hero,
  Note,
  PhaseTitle,
  PrimaryButton,
  PROVISION_PLAN,
  readSse,
  seconds,
  runIsFresh,
  SelectField,
  SplitShell,
  TextField,
  useConnect,
  WizardRail,
  WizardShell,
  wizardApi,
  type ResumeState,
  type StepEvent,
} from '../deploy/shared';

export const Route = createFileRoute('/deploy')({
  component: DeployWizard,
  validateSearch: (s: Record<string, unknown>): { instance?: string } =>
    typeof s.instance === 'string' ? { instance: s.instance } : {},
});

type Phase = 'intro' | 'connect' | 'setup' | 'deploying' | 'failed' | 'done';

const INTRO: [LucideIcon, string, string][] = [
  [
    KeyRound,
    'Connect Cloudflare',
    'Sign in or paste a token. It’s used for this setup only and never stored.',
  ],
  [
    Server,
    'Postey sets itself up',
    'Three Workers, a database, a storage bucket and a queue, in your account.',
  ],
  [
    Globe,
    'Turn on your domain',
    'Two guided steps in the dashboard, for sending and for receiving, whenever you’re ready.',
  ],
  [
    ShieldCheck,
    'It’s all yours',
    'Your domain, your data, your sender reputation. Nothing leaves your account.',
  ],
];

const PHASE_INDEX: Record<Phase, number> = {
  intro: 0,
  connect: 1,
  setup: 2,
  deploying: 3,
  failed: 3,
  done: 4,
};

const INTERRUPTED_MSG =
  'The last setup stopped before it finished. Everything already created is kept. Connect again and set up to carry on from there.';

const failedMsg = (detail: string): string =>
  `The last setup stopped: ${detail} Fix that, connect again and set up. Everything already created is kept.`;

function DeployWizard(): ReactElement {
  usePageTitle('Deploy');
  const { instance: sessionId } = Route.useSearch();
  const navigate = useNavigate();
  const connect = useConnect('deploy', sessionId);

  const [phase, setPhase] = useState<Phase>('intro');
  usePhaseEvents(phase, {
    connect: 'deploy_started',
    setup: 'deploy_connected',
    deploying: 'deploy_launched',
    done: 'deploy_succeeded',
    failed: 'deploy_failed',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [latest, setLatest] = useState<string | null>(null);

  const [instanceName, setInstanceName] = useState('postey');
  const [zones, setZones] = useState<{ id: string; name: string }[]>([]);
  const [zonesLoaded, setZonesLoaded] = useState(false);
  const [zoneId, setZoneId] = useState('');
  const [subdomain, setSubdomain] = useState('mail');

  const [steps, setSteps] = useState<StepEvent[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<{
    apiUrl: string;
    sendUrl: string;
    claimCode?: string;
  } | null>(null);
  const startedRef = useRef(false);
  const pollRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    void wizardApi<{ version?: string }>('/latest-version')
      .then((d) => setLatest(d.version ?? null))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (connect.oauthError) {
      setError(connect.oauthError);
      setPhase('connect');
    } else if (connect.oauthSignedIn) {
      setPhase((p) => (p === 'intro' ? 'connect' : p));
    }
  }, [connect.oauthError, connect.oauthSignedIn]);

  const stopPolling = (): void => {
    if (pollRef.current !== undefined) {
      window.clearInterval(pollRef.current);
      pollRef.current = undefined;
    }
  };
  useEffect(() => stopPolling, []);

  // Reattach to a deploy that's running server-side (this tab refreshed
  // mid-run, or another tab owns the SSE stream): watch the instance row.
  const startPolling = (): void => {
    stopPolling();
    pollRef.current = window.setInterval(() => {
      void wizardApi<ResumeState>(`/instance/${sessionId}`)
        .then((state) => {
          setSteps(state.steps ?? []);
          if (state.status === 'ready' && state.apiUrl) {
            stopPolling();
            setResult({ apiUrl: state.apiUrl, sendUrl: state.sendUrl ?? '' });
            setPhase('done');
          } else if (state.status === 'failed') {
            stopPolling();
            setError(state.error ? failedMsg(state.error) : INTERRUPTED_MSG);
            setPhase('failed');
          } else if (!runIsFresh(state)) {
            stopPolling();
            setError(INTERRUPTED_MSG);
            setPhase('connect');
          }
        })
        .catch(() => undefined);
    }, 3000);
  };

  // Resume a returning ?instance= session - or hand it to the right flow.
  useEffect(() => {
    if (!sessionId || startedRef.current) return;
    startedRef.current = true;
    void (async () => {
      const state = await wizardApi<ResumeState>(`/instance/${sessionId}`).catch(() => null);
      if (!state) return;
      if (state.status === 'ready') {
        // A finished session means "manage this instance" - that's /update.
        void navigate({ to: '/update', search: { instance: sessionId }, replace: true });
        return;
      }
      if (state.instanceName) setInstanceName(state.instanceName);
      if (state.steps) setSteps(state.steps);
      if (state.sendingDomain) {
        // Restore the domain choice so a resumed run re-deploys onto the same
        // hostname; the zones fetch replaces this seed once connected.
        setZones([{ id: state.sendingDomain.zoneId, name: state.sendingDomain.zoneName }]);
        setZoneId(state.sendingDomain.zoneId);
        setSubdomain(state.sendingDomain.subdomain);
      }
      if (state.status === 'deploying' && runIsFresh(state)) {
        // The run is still going server-side - show it live, no token needed.
        setPhase('deploying');
        startPolling();
      } else if (state.status === 'failed' || state.status === 'deploying') {
        setError(state.error ? failedMsg(state.error) : INTERRUPTED_MSG);
        setPhase('connect');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Elapsed ticker while the run is live.
  useEffect(() => {
    if (phase !== 'deploying') return;
    const startedAt = Date.now() - elapsed * 1000;
    const t = window.setInterval(
      () => setElapsed(Math.round((Date.now() - startedAt) / 1000)),
      1000
    );
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  const begin = async (): Promise<void> => {
    if (sessionId) {
      setPhase('connect');
      return;
    }
    setBusy(true);
    try {
      const id = await createSession();
      void navigate({ to: '/deploy', search: { instance: id }, replace: true });
      setError('');
      setPhase('connect');
    } catch {
      setError('Could not reach the server to start. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  // Zones for the sending-domain picker (per chosen account).
  useEffect(() => {
    if (phase !== 'setup' || !connect.accountId || !sessionId) return;
    setZonesLoaded(false);
    void wizardApi<{ id: string; name: string }[]>(`/instance/${sessionId}/zones`, {
      apiToken: connect.token.trim(),
      accountId: connect.accountId,
    })
      .then((list) => {
        setZones(list);
        setZoneId((prev) => (list.some((z) => z.id === prev) ? prev : (list[0]?.id ?? '')));
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Could not load your domains.');
      })
      .finally(() => setZonesLoaded(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, connect.accountId, sessionId]);

  const zoneName = zones.find((z) => z.id === zoneId)?.name ?? '';
  // Mirrors the server's schema so a bad value is caught here, not as a 400.
  const nameOk = /^[a-z][a-z0-9-]{2,20}$/.test(instanceName.trim());
  const sub = subdomain.trim();
  const subOk = sub === '' || /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(sub);
  const sendingHost = sub ? `${sub}.${zoneName || 'example.com'}` : zoneName || 'example.com';

  const existing = connect.installs.filter((i) => i.account_id === connect.accountId);

  const deploy = async (): Promise<void> => {
    const zone = zones.find((z) => z.id === zoneId);
    if (!zone) return;
    setBusy(true);
    setError('');
    setSteps([]);
    setElapsed(0);
    setPhase('deploying');
    try {
      const res = await fetch(`/api/deploy/instance/${sessionId}/provision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiToken: connect.token.trim(),
          accountId: connect.accountId,
          instanceName: instanceName.trim(),
          sendingDomain: { zoneId: zone.id, zoneName: zone.name, subdomain: sub },
        }),
      });
      if (res.status === 409) {
        // Our own session's run is already going (another tab of this
        // wizard): watch it. Anything else - another session deploying or
        // destroying the same instance - is explained, not watched.
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        const own = await wizardApi<ResumeState>(`/instance/${sessionId}`).catch(() => null);
        if (own && own.status === 'deploying' && runIsFresh(own)) {
          startPolling();
          return;
        }
        throw new Error(body?.error ?? 'This install is busy. Try again in a moment.');
      }
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `Setup could not start (${res.status}).`);
      }
      const terminal = await readSse(res, (payload) => {
        if (payload.type === 'step') {
          setSteps((prev) => [...prev, payload as unknown as StepEvent]);
        } else if (payload.type === 'done') {
          setResult(payload as unknown as { apiUrl: string; sendUrl: string; claimCode?: string });
          setPhase('done');
        } else if (payload.type === 'error') {
          setError(String(payload.message));
          setPhase('failed');
        }
      });
      // Stream ended without done/error (tab hiccup, proxy timeout): reattach.
      if (!terminal) startPolling();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed.');
      setPhase('failed');
    } finally {
      setBusy(false);
    }
  };

  const resumeUrl = sessionId ? `${window.location.origin}/deploy?instance=${sessionId}` : '';

  const now = currentStep(steps, PROVISION_PLAN);
  const dashboardUrl = result
    ? result.claimCode
      ? `${result.apiUrl}/login#claim=${result.claimCode}`
      : result.apiUrl
    : '';

  const rail = (
    <WizardRail
      name={instanceName.trim() || 'postey'}
      sub={zoneId ? sendingHost : undefined}
      meta={latest ? `Installs v${latest}` : 'Installs the latest version'}
      plan={PROVISION_PLAN}
      steps={steps}
      running={phase === 'deploying' || phase === 'failed'}
      finished={phase === 'done'}
      elapsed={elapsed}
    />
  );

  return (
    <WizardShell
      title="Set up Postey"
      subtitle="In your own Cloudflare account"
      link={{ href: '/changelog', label: 'Release notes' }}
      progress={phase === 'intro' ? undefined : { current: PHASE_INDEX[phase] - 1, total: 4 }}
      heading={phase !== 'intro'}
    >
      {phase === 'intro' && (
        <>
          <Hero
            big
            title="Set up Postey"
            body="In your own Cloudflare account. It takes about five minutes."
          >
            <button
              type="button"
              onClick={() => void begin()}
              disabled={busy}
              className="btn d big"
            >
              {busy ? 'Starting…' : 'Get started'}
              <ArrowRight />
            </button>
          </Hero>
          {error && (
            <div className="mt-3">
              <ErrorBox>{error}</ErrorBox>
            </div>
          )}
          <ul className="wz-points">
            {INTRO.map(([Icon, title, body]) => (
              <li key={title}>
                <Icon strokeWidth={1.8} />
                <span className="leading-snug">
                  <b className="text-[17px]">{title}</b>
                  <span className="mt-0.5 block text-[15px] text-mute">{body}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-center text-[15px] text-mute">
            You need Cloudflare’s <b className="text-ink">Workers Paid</b> plan ($5 a month) and a
            domain on Cloudflare DNS.
          </p>
        </>
      )}

      {phase === 'connect' && (
        <SplitShell
          rail={rail}
          footer={
            <>
              <BackButton onClick={() => setPhase('intro')} />
              <PrimaryButton
                onClick={() => {
                  setError('');
                  setPhase('setup');
                }}
                disabled={connect.tokenStatus !== 'ok'}
              >
                Continue
                <ArrowRight />
              </PrimaryButton>
            </>
          }
        >
          <PhaseTitle
            title="Connect your Cloudflare account"
            sub="Postey checks access before it changes anything."
          />
          {error && <ErrorBox>{error}</ErrorBox>}
          <ConnectSection connect={connect} />
        </SplitShell>
      )}

      {phase === 'setup' && (
        <SplitShell
          rail={rail}
          footer={
            <>
              <BackButton onClick={() => setPhase('connect')} />
              <PrimaryButton
                onClick={() => void deploy()}
                busy={busy}
                disabled={!zoneId || !nameOk || !subOk}
              >
                Set up Postey
                <ArrowRight />
              </PrimaryButton>
            </>
          }
        >
          <PhaseTitle title="Choose your domain and a name" sub="Everything else is automatic." />
          {error && <ErrorBox>{error}</ErrorBox>}
          {existing.length > 0 && (
            <Note tone="warn">
              This account already runs{' '}
              {existing.length === 1 ? 'a Postey called' : `${existing.length} Posteys:`}{' '}
              <b>{existing.map((i) => i.instance_name).join(', ')}</b>. Using the same name updates
              that one instead of making another.
            </Note>
          )}
          <div className="grid gap-6">
            <SelectField
              id="zone"
              label="Domain"
              placeholder={zonesLoaded ? 'No domains in this account' : 'Loading your domains…'}
              value={zoneId}
              options={zones.map((z) => ({ value: z.id, label: z.name }))}
              onChange={setZoneId}
            />
            <div className="grid gap-6 sm:grid-cols-2">
              <TextField
                id="subdomain"
                label="Subdomain for sending"
                value={subdomain}
                onChange={(e) => setSubdomain(e.target.value)}
                placeholder="mail"
                invalid={!subOk}
                help={
                  subOk
                    ? 'Keeps your main domain’s reputation separate. You can leave it empty.'
                    : 'Use lowercase letters, digits and dashes.'
                }
              />
              <TextField
                id="instance-name"
                label="Name of this install"
                value={instanceName}
                onChange={(e) => setInstanceName(e.target.value)}
                placeholder="postey"
                invalid={!nameOk}
                help={
                  nameOk
                    ? 'Everything created in your account starts with this name.'
                    : 'Use 3 to 21 lowercase letters, digits and dashes, starting with a letter.'
                }
              />
            </div>
            <Note>
              You’ll send from <b className="font-mono text-[14px]">anything@{sendingHost}</b>.
              Nothing else on this domain changes.
            </Note>
          </div>
        </SplitShell>
      )}

      {phase === 'failed' && (
        <SplitShell
          rail={rail}
          footer={
            <>
              <BackButton onClick={() => setPhase('setup')} label="Change settings" />
              <PrimaryButton
                onClick={() => void deploy()}
                busy={busy}
                disabled={connect.tokenStatus !== 'ok' || !zoneId}
              >
                Try again
              </PrimaryButton>
            </>
          }
        >
          <PhaseTitle
            title="Setup stopped"
            sub="Everything already created is kept, so trying again carries on from here."
          />
          {error && <ErrorBox>{error}</ErrorBox>}
          {connect.tokenStatus !== 'ok' && (
            <p className="text-[15px] text-mute">
              To try again,{' '}
              <button type="button" className="lnk" onClick={() => setPhase('connect')}>
                connect your Cloudflare account
              </button>{' '}
              first.
            </p>
          )}
        </SplitShell>
      )}

      {phase === 'deploying' && (
        <SplitShell rail={rail}>
          <Centered icon={Server} title={`${now.label}…`} busy>
            {now.detail && <p className="mb-2">{now.detail}</p>}
            <p>
              {seconds(elapsed)} so far. Keep this tab open. You can also come back to this page
              later.
            </p>
          </Centered>
        </SplitShell>
      )}

      {phase === 'done' && result && (
        <SplitShell rail={rail}>
          <Hero
            title="Postey is running"
            body={
              result.claimCode
                ? 'Next, create your admin account. This link has your one-time code, so open it now.'
                : 'Everything is in your Cloudflare account.'
            }
          >
            <a href={dashboardUrl} target="_blank" rel="noreferrer" className="btn d">
              {result.claimCode ? 'Create my account' : 'Open Postey'}
              <ArrowRight />
            </a>
          </Hero>
          <div className="mt-7 grid gap-6">
            {!result.claimCode && (
              <Note tone="warn">
                This page reconnected after setup finished, so it doesn’t have your one-time code.
                If you haven’t created the admin account yet,{' '}
                <a
                  className="font-semibold underline underline-offset-2"
                  href={`/update?instance=${encodeURIComponent(sessionId ?? '')}`}
                >
                  run the update for this install
                </a>{' '}
                to get a new one.
              </Note>
            )}
            <CopyField
              label="Dashboard"
              value={result.apiUrl}
              href={dashboardUrl}
              hint="Where you and your team sign in."
            />
            <CopyField
              label="Address for your apps"
              value={`${result.sendUrl}/api/emails`}
              hint="Create an API key in the dashboard, then send here. Resend’s SDKs work too."
            />
            {resumeUrl && (
              <CopyField
                label="Setup link"
                value={resumeUrl}
                hint="Save this. You need it to update or remove Postey later, and it isn’t kept anywhere else."
              />
            )}
          </div>
          <h2 className="mb-3 mt-10 text-[22px]">Next steps</h2>
          <ol className="grid list-decimal gap-2.5 pl-5 text-mute">
            <li>Open the dashboard and create your admin account.</li>
            <li>
              Go to <b className="text-ink">Domains</b> and open{' '}
              <b className="break-all text-ink">{sendingHost}</b>. It walks you through turning on
              sending and receiving.
            </li>
            <li>Create an API key and send a test email to yourself.</li>
            <li>
              When a new version comes out,{' '}
              <a className="lnk" href={`/update?instance=${encodeURIComponent(sessionId ?? '')}`}>
                update here
              </a>
              .
            </li>
          </ol>
        </SplitShell>
      )}
    </WizardShell>
  );
}
