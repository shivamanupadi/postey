import { useState, type FormEvent, type ReactElement } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Bot, Inbox, Send } from 'lucide-react';
import { safeNext } from '@/lib/api';
import { AuthShell, authField } from '@/lib/auth-shell';
import { Button, ErrorNote, Field, Input, PasswordInput } from '@/lib/ui';

export const Route = createFileRoute('/login')({
  component: LoginPage,
});

function LoginPage(): ReactElement {
  const claimStatus = useQuery({
    queryKey: ['claim-status'],
    queryFn: async () => {
      const res = await fetch('/api/claim-status');
      return (await res.json()) as { claimed: boolean; needsCode: boolean };
    },
  });
  const claiming = claimStatus.data ? !claimStatus.data.claimed : false;
  // The wizard hands the claim code over in the URL fragment (never logged).
  const [fragmentCode] = useState(
    () => new URLSearchParams(window.location.hash.slice(1)).get('claim') ?? ''
  );

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState(fragmentCode);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = claiming && confirm.length > 0 && confirm !== password;
  const ready = !busy && (!claiming || (password.length >= 10 && confirm === password));

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(claiming ? '/api/auth/claim' : '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          claiming ? { email, password, code: code || undefined } : { email, password }
        ),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? 'Request failed');
      // Back to the page that sent you here, when it's a dashboard path;
      // otherwise home, which opens the right page for the role.
      window.location.href =
        safeNext(new URLSearchParams(window.location.search).get('next')) ?? '/';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
      setBusy(false);
    }
  };

  const emailField = (
    <Field label="Email">
      <Input
        type="email"
        autoComplete="username"
        required
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        className={authField}
      />
    </Field>
  );

  if (claiming) {
    return (
      <AuthShell
        title="Create the admin account"
        sub="You’re the first person here, so this account runs Postey. You can add more people later."
        foot={window.location.host}
        panel={{
          title: 'What happens next',
          items: [
            { mark: 1, title: 'Create the admin account', text: 'That’s this page.' },
            {
              mark: 2,
              title: 'Add your domain',
              text: 'Postey shows you each step in Cloudflare.',
            },
            { mark: 3, title: 'Send your first email', text: 'From the inbox, or from your app.' },
          ],
        }}
      >
        <form onSubmit={(e) => void submit(e)} className="grid gap-[18px]">
          {claimStatus.data?.needsCode && (
            <Field
              label="Claim code"
              hint={
                fragmentCode && code === fragmentCode
                  ? 'Filled in from the setup page.'
                  : 'The setup page showed it at the end.'
              }
            >
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className={`k-mono ${authField}`}
              />
            </Field>
          )}
          {emailField}
          <Field label="Password">
            <PasswordInput
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 10 characters"
              className={authField}
            />
          </Field>
          <Field label="Password again" error={mismatch && 'The passwords don’t match.'}>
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
            {busy ? 'Creating…' : 'Create account'}
          </Button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Sign in"
      sub={`to ${window.location.host}`}
      panel={{
        title: 'Email for your team and your apps',
        items: [
          {
            mark: Inbox,
            title: 'Your inbox',
            text: 'Every address on your domains, in one place.',
          },
          { mark: Send, title: 'Your apps', text: 'Send through an API that works like Resend’s.' },
          { mark: Bot, title: 'Your AI tools', text: 'They can read and answer email for you.' },
        ],
      }}
    >
      <form onSubmit={(e) => void submit(e)} className="grid gap-[18px]">
        <ErrorNote error={error} />
        {emailField}
        <Field label="Password">
          <PasswordInput
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={authField}
          />
        </Field>
        <Button type="submit" size="lg" disabled={busy} className="w-full">
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>
        <p className="text-mute">Forgot your password? Ask an admin to send you a reset link.</p>
      </form>
    </AuthShell>
  );
}
