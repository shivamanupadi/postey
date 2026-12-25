import { useState, type FormEvent, type ReactElement } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Check, Clock, KeyRound, Link2Off, Lock, LogOut, UsersRound } from 'lucide-react';
import { AuthShell, authField, type PanelItem } from '@/lib/auth-shell';
import {
  Avatar,
  Button,
  Empty,
  ErrorNote,
  Field,
  PasswordInput,
  Skeleton,
  buttonLook,
} from '@/lib/ui';

/* An invite or password-reset link. No session: the token in the link is
 * the credential, checked (and used up) by the server. */
export const Route = createFileRoute('/invite/$token')({
  component: InvitePage,
});

type LinkState =
  | { ok: true; kind: 'invite' | 'reset'; email: string; expires_at: number }
  | { ok: false; reason: 'expired' | 'used' | 'invalid' };

const WHAT_YOU_GET: { title: string; items: PanelItem[] } = {
  title: 'What you get',
  items: [
    {
      mark: Lock,
      title: 'A private mailbox',
      text: 'Only you can read it in Postey. Admins can’t open it.',
    },
    {
      mark: UsersRound,
      title: 'Shared mailboxes',
      text: 'Team addresses an admin shares with you sit next to your own.',
    },
    {
      mark: KeyRound,
      title: 'Keys for your AI tools',
      text: 'Let an AI client read and answer your email.',
    },
  ],
};

const WHEN_YOU_SAVE: typeof WHAT_YOU_GET = {
  title: 'When you save',
  items: [
    {
      mark: LogOut,
      title: 'Your other devices are signed out',
      text: 'Anyone using your old password loses access right away.',
    },
    {
      mark: Check,
      title: 'You’re signed in here',
      text: 'You don’t need to type the new password again.',
    },
  ],
};

const WHY_LINKS_STOP: typeof WHAT_YOU_GET = {
  title: 'Why a link stops working',
  items: [
    {
      mark: Clock,
      title: 'It expired',
      text: 'Links work for a few days, or until a newer one is sent.',
    },
    {
      mark: Check,
      title: 'It was already used',
      text: 'Each link works once. Sign in with your password instead.',
    },
    { mark: Link2Off, title: 'Part of it is missing', text: 'Copy the whole link from the email.' },
  ],
};

const DEAD_LINK = {
  expired: {
    title: 'This link has expired',
    text: 'Ask the person who sent it for a new one. Older links stop working when a new one is sent.',
  },
  used: {
    title: 'This link was already used',
    text: 'Sign in with your email and password.',
  },
  invalid: {
    title: 'This link doesn’t work',
    text: 'Check you copied the whole link, or ask for a new one.',
  },
} as const;

function InvitePage(): ReactElement {
  const { token } = Route.useParams();
  const link = useQuery({
    queryKey: ['invite', token],
    queryFn: async () => {
      const res = await fetch(`/api/invites/${encodeURIComponent(token)}`);
      const body = (await res.json().catch(() => null)) as {
        data?: LinkState;
        error?: string;
      } | null;
      if (!res.ok || !body?.data) throw new Error(body?.error ?? 'Could not check this link');
      return body.data;
    },
    retry: false,
    staleTime: Infinity,
  });

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && confirm !== password;
  const ready = password.length >= 10 && confirm === password && !busy;

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/invites/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(body?.error ?? 'Request failed');
      // Signed in now; the dashboard opens the right home for the role.
      window.location.replace('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      setBusy(false);
    }
  };

  if (link.isLoading) {
    return (
      <AuthShell title="Checking your link…" panel={WHAT_YOU_GET}>
        <div className="grid gap-3.5" aria-busy>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      </AuthShell>
    );
  }
  if (!link.data) {
    return (
      <AuthShell title="Couldn’t check this link" panel={WHY_LINKS_STOP}>
        <Empty
          error={link.error ?? 'Could not check this link'}
          onRetry={() => void link.refetch()}
        />
      </AuthShell>
    );
  }
  if (!link.data.ok) {
    const copy = DEAD_LINK[link.data.reason];
    return (
      <AuthShell title={copy.title} sub={copy.text} panel={WHY_LINKS_STOP}>
        <a href="/login" {...buttonLook({ size: 'lg' })} className="k-btn w-full">
          Go to sign in
        </a>
      </AuthShell>
    );
  }

  const invite = link.data.kind === 'invite';
  const email = link.data.email;
  return (
    <AuthShell
      title={invite ? 'Your mailbox is ready' : 'Choose a new password'}
      sub={
        invite
          ? 'Choose a password to finish. From now on you sign in with this address.'
          : `for ${email}`
      }
      foot="This link works once."
      panel={invite ? WHAT_YOU_GET : WHEN_YOU_SAVE}
    >
      <form onSubmit={(e) => void submit(e)} className="grid gap-[18px]">
        {invite && (
          <div className="flex items-center gap-3.5 rounded-[22px] border border-line px-[18px] py-4">
            <Avatar name={email} />
            <div className="min-w-0">
              <b className="block truncate">{email}</b>
              <span className="text-[13.5px] text-mute">Your sign-in email</span>
            </div>
          </div>
        )}
        {/* Lets a password manager file the new password under the right account. */}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <Field label={invite ? 'Password' : 'New password'}>
          <PasswordInput
            autoComplete="new-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 10 characters"
            autoFocus
            className={authField}
          />
        </Field>
        <Field
          label="Password again"
          error={mismatch && 'The passwords don’t match.'}
          hint={ready && <span className="text-ok">The passwords match.</span>}
        >
          <PasswordInput
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className={authField}
          />
        </Field>
        <ErrorNote error={error} />
        <Button type="submit" size="lg" disabled={!ready} className="w-full">
          {busy ? 'Saving…' : invite ? 'Join and sign in' : 'Save and sign in'}
        </Button>
      </form>
    </AuthShell>
  );
}
