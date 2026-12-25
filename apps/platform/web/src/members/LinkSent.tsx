/**
 * Shown after an invite or password-reset link is created: whether it was
 * emailed, and the link itself to pass on by hand when email didn't get
 * there. Only Done closes it, because the link isn't shown again.
 */
import type { ReactElement } from 'react';
import { fmtTime } from '@/lib/api';
import { Button, CopyLine, Dialog, KV, Mono } from '@/lib/ui';
import type { LinkResult } from './model';

export type SentLink = LinkResult & { email: string; kind: 'invite' | 'reset' };

export function LinkSent({
  result,
  onClose,
}: {
  result: SentLink;
  onClose: () => void;
}): ReactElement {
  const what = result.kind === 'invite' ? 'Invite' : 'Reset link';
  return (
    <Dialog
      title={result.emailed ? `${what} sent` : `${what} ready`}
      sub={
        result.emailed
          ? 'Emailed to their personal address. If it doesn’t arrive, send them this link yourself.'
          : 'It couldn’t be emailed, because no domain can send yet. Send them this link yourself.'
      }
      onClose={onClose}
      dismissible={false}
      foot={<Button onClick={onClose}>Done</Button>}
    >
      <CopyLine text={result.link} />
      <KV
        className="mt-2"
        rows={[
          ['Signs in as', <Mono>{result.email}</Mono>],
          ['Expires', fmtTime(result.expires_at)],
        ]}
      />
      <p className="mt-2 text-mute">
        Anyone with this link can set the password for {result.email}. Share it only with them.
      </p>
    </Dialog>
  );
}
