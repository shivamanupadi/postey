import { useState, type ReactElement } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ChevronUp,
  ExternalLink,
  KeyRound,
  LogOut,
  RefreshCw,
  ScrollText,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from './api';
import {
  changelogUrl,
  destroyUrl,
  updateUrl,
  useCheckForUpdates,
  useInstanceConfig,
  useLatestVersion,
} from './instance';
import {
  Avatar,
  Button,
  Confirm,
  Dialog,
  ErrorNote,
  Field,
  KV,
  Menu,
  Mono,
  Note,
  PasswordInput,
  buttonLook,
  toast,
} from './ui';

/* ── signing out ─────────────────────────────────────────────────────── */

/** Signs out here, or on every device, and goes to the sign-in page. */
export function useSignOut(): (everywhere?: boolean) => Promise<void> {
  const queryClient = useQueryClient();
  return async (everywhere = false) => {
    try {
      await api.post(everywhere ? '/api/auth/logout-all' : '/api/auth/logout');
    } catch (err) {
      toast({
        text: `Couldn’t sign out: ${err instanceof Error ? err.message : String(err)}`,
        tone: 'bad',
      });
      return;
    }
    queryClient.clear();
    window.location.href = '/login';
  };
}

/** Asks before ending every session. */
export function SignOutEverywhere({ onClose }: { onClose: () => void }): ReactElement {
  const signOut = useSignOut();
  const [busy, setBusy] = useState(false);
  return (
    <Confirm
      title="Sign out everywhere?"
      confirmLabel="Sign out everywhere"
      danger={false}
      busy={busy}
      onCancel={onClose}
      onConfirm={() => {
        setBusy(true);
        void signOut(true).finally(() => setBusy(false));
      }}
    >
      <p>Every device is signed out, including this one.</p>
    </Confirm>
  );
}

/* ── updates ─────────────────────────────────────────────────────────── */

export type UpdateCheck = 'idle' | 'checking' | 'current' | 'available' | 'failed';

/**
 * The running version, whether a newer one is out, and a check that skips
 * every cache. Updates only exist for instances the postey.app wizard set
 * up; `managed` is false on a local or hand-deployed one.
 */
export function useUpdates(): {
  managed: boolean;
  version: string | null;
  /** The newer version, once known. */
  available: string | null;
  state: UpdateCheck;
  href: string;
  check: () => Promise<UpdateCheck>;
} {
  const config = useInstanceConfig();
  const latest = useLatestVersion();
  const fetchLatest = useCheckForUpdates();
  const [asked, setAsked] = useState<UpdateCheck>('idle');
  const version = config?.version ?? null;
  const managed = Boolean(version && config?.deployInstanceId);
  const available = managed && latest && latest !== version ? latest : null;
  const check = async (): Promise<UpdateCheck> => {
    setAsked('checking');
    let result: UpdateCheck = 'failed';
    try {
      const newest = await fetchLatest();
      if (newest) result = newest === version ? 'current' : 'available';
    } catch {
      // Said by the state.
    }
    setAsked(result);
    return result;
  };
  return {
    managed,
    version,
    available,
    state: available && asked !== 'checking' ? 'available' : asked,
    href: updateUrl(config),
    check,
  };
}

/* ── change password ─────────────────────────────────────────────────── */

/** Change your own password. The current one is required; every other
 *  session ends, this one stays signed in. */
export function PasswordDialog({ onClose }: { onClose: () => void }): ReactElement {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const mismatch = confirm.length > 0 && confirm !== next;
  const ready = current.length > 0 && next.length >= 10 && confirm === next && !busy;

  const submit = async (): Promise<void> => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/account/password', { current, next });
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Dialog
        key="done"
        title="Password changed"
        onClose={onClose}
        foot={<Button onClick={onClose}>Done</Button>}
      >
        <Note tone="good">Your other devices were signed out. This one stays signed in.</Note>
      </Dialog>
    );
  }
  return (
    <Dialog
      key="form"
      title="Change password"
      sub="Your other devices get signed out."
      onClose={onClose}
      onSubmit={() => void submit()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!ready}>
            {busy ? 'Saving…' : 'Change password'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[18px]">
        <Field label="Current password">
          <PasswordInput
            autoComplete="current-password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
          />
        </Field>
        <Field label="New password">
          <PasswordInput
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            placeholder="At least 10 characters"
          />
        </Field>
        <Field label="New password again" error={mismatch && 'The passwords don’t match.'}>
          <PasswordInput
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        <ErrorNote error={error} />
      </div>
    </Dialog>
  );
}

/* ── destroy ─────────────────────────────────────────────────────────── */

/**
 * What "destroy" means, before anyone leaves for the wizard. The wizard on
 * postey.app does the actual teardown and asks for the instance name to be
 * typed. The list mirrors the engine's destroy plan.
 */
export function DestroyDialog({ onClose }: { onClose: () => void }): ReactElement {
  const config = useInstanceConfig();
  return (
    <Dialog
      role="alertdialog"
      title="Destroy this instance?"
      sub="Everything Postey made in your Cloudflare account is removed. There’s no undo."
      onClose={onClose}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <a
            {...buttonLook({ variant: 'delete' })}
            href={destroyUrl(config)}
            target="_blank"
            rel="noreferrer"
            onClick={onClose}
          >
            Continue on postey.app
            <ExternalLink aria-hidden />
          </a>
        </>
      }
    >
      <KV
        rows={[
          config?.sendingDomain ? ['Sending domain', <Mono>{config.sendingDomain}</Mono>] : null,
          ['Three Workers', 'Send, dashboard, inbound'],
          ['Database', 'Emails, inbox, templates, keys, suppressions'],
          ['Events queue', 'Delivery updates'],
          ['Storage bucket', 'Email text and attachments'],
        ]}
      />
      <Note tone="warn" className="my-3.5">
        Your domain, DNS records and Email Routing stay. Email sent to your addresses will bounce.
      </Note>
      <p className="text-mute">
        Nothing is deleted yet. The next page asks you to type the instance name.
      </p>
    </Dialog>
  );
}

/* ── the menu ────────────────────────────────────────────────────────── */

/** The person at the bottom of the sidebar, and what they can do there. */
export function AccountMenu({
  email,
  admin,
  extra,
}: {
  email: string | undefined;
  /** Members get no instance items (updates, release notes, destroy). */
  admin: boolean;
  /** Items to put first. */
  extra?: Parameters<typeof Menu>[0]['items'];
}): ReactElement {
  const [dialog, setDialog] = useState<'password' | 'destroy' | 'everywhere' | null>(null);
  const updates = useUpdates();
  const signOut = useSignOut();
  const managed = admin && updates.managed;
  const close = (): void => setDialog(null);

  const check = async (): Promise<void> => {
    const result = await updates.check();
    if (result === 'current') toast(`You have the newest version, v${updates.version}`);
    else if (result === 'available')
      toast({
        text: 'A new version is out',
        action: { label: 'Update', run: () => window.open(updates.href, '_blank', 'noopener') },
      });
    else toast({ text: 'Couldn’t reach postey.app. Try again later.', tone: 'bad' });
  };

  return (
    <>
      <Menu
        label="Account"
        trigger={(props) => (
          <button
            {...props}
            type="button"
            className="mx-2.5 mb-3 flex items-center gap-2.5 rounded-2xl border border-line bg-card px-2.5 py-[9px] text-left text-sm leading-[1.3] transition-colors hover:border-edge"
          >
            <Avatar name={email ?? ''} size={32} />
            <span className="min-w-0 flex-1">
              <b className="block truncate">{email}</b>
              <span className="text-[12.5px] text-mute">
                {!admin
                  ? 'Member'
                  : updates.available
                    ? `v${updates.available} is out`
                    : updates.version
                      ? `Admin, v${updates.version}`
                      : 'Admin, local build'}
              </span>
            </span>
            <ChevronUp aria-hidden className="h-4 w-4 text-mute" />
          </button>
        )}
        items={[
          ...(extra ?? []),
          managed &&
            (updates.available
              ? {
                  label: `Update to v${updates.available}`,
                  icon: <Sparkles aria-hidden />,
                  href: updates.href,
                }
              : {
                  label: 'Check for updates',
                  icon: <RefreshCw aria-hidden />,
                  onSelect: () => void check(),
                }),
          admin && {
            label: 'Release notes',
            icon: <ScrollText aria-hidden />,
            href: changelogUrl,
          },
          {
            label: 'Change password',
            icon: <KeyRound aria-hidden />,
            onSelect: () => setDialog('password'),
          },
          'line',
          { label: 'Sign out', icon: <LogOut aria-hidden />, onSelect: () => void signOut() },
          {
            label: 'Sign out everywhere',
            icon: <LogOut aria-hidden className="opacity-0" />,
            onSelect: () => setDialog('everywhere'),
          },
          managed && 'line',
          managed && {
            label: 'Destroy this instance',
            icon: <Trash2 aria-hidden />,
            tone: 'bad' as const,
            onSelect: () => setDialog('destroy'),
          },
        ]}
      />
      {dialog === 'password' && <PasswordDialog onClose={close} />}
      {dialog === 'destroy' && <DestroyDialog onClose={close} />}
      {dialog === 'everywhere' && <SignOutEverywhere onClose={close} />}
    </>
  );
}
