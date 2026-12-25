/** People: whoever this person has written to, plus those added by hand. */
import { useMemo, useRef, useState, type ReactElement } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Mail, Plus, UsersRound } from 'lucide-react';
import { api, fmtTime, fmtWhen } from '@/lib/api';
import {
  Avatar,
  Button,
  Confirm,
  Dialog,
  Empty,
  ErrorNote,
  Field,
  Input,
  Note,
  Page,
  PageHead,
  SearchInput,
  Table,
  TableSkeleton,
  Textarea,
  toast,
} from '@/lib/ui';
import { newEmail } from '@/mail/actions';
import { readContactFile } from '@/mail/contact-file';
import { contactsQuery, isEmail, useContacts, type Contact } from '@/mail/model';

export const Route = createFileRoute('/contacts')({ component: ContactsPage });

/** Rows shown at once; the search narrows down the rest. */
const PAGE = 100;

function ContactsPage(): ReactElement {
  const qc = useQueryClient();
  const { data, isPending, error, refetch } = useContacts();
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<Contact | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const found = useMemo(() => {
    const words = q.trim().toLowerCase();
    return (data ?? []).filter(
      (c) =>
        !words ||
        c.email.includes(words) ||
        c.name?.toLowerCase().includes(words) ||
        c.notes?.toLowerCase().includes(words)
    );
  }, [data, q]);

  return (
    <Page>
      <PageHead
        title="Contacts"
        sub="People you’ve emailed are added by themselves. They fill in as you type in To."
        action={
          <>
            <Button variant="plain" onClick={() => setImporting(true)}>
              Import
            </Button>
            <Button onClick={() => setEditing('new')}>
              <Plus aria-hidden /> New contact
            </Button>
          </>
        }
      />
      {isPending ? (
        <TableSkeleton />
      ) : error || !data?.length ? (
        <Empty
          icon={<UsersRound />}
          title={error ? undefined : 'No contacts yet'}
          error={error}
          onRetry={() => void refetch()}
          action={<Button onClick={() => setEditing('new')}>New contact</Button>}
        >
          People you email are added here by themselves.
        </Empty>
      ) : (
        <>
          <SearchInput
            value={q}
            onChange={(v) => {
              setQ(v);
              setLimit(PAGE);
            }}
            placeholder="Search contacts"
            className="mb-4 max-w-sm"
          />
          {found.length === 0 ? (
            <Empty icon={<UsersRound />} title="Nobody matches">
              Try another name or address.
            </Empty>
          ) : (
            <div className="people">
              <Table
                head={['Name', 'Last email', 'Emails', '']}
                foot={
                  found.length > limit ? (
                    <Button variant="plain" size="sm" onClick={() => setLimit((n) => n + PAGE)}>
                      Show more ({found.length - limit} left)
                    </Button>
                  ) : undefined
                }
              >
                {found.slice(0, limit).map((c) => (
                  <tr key={c.email}>
                    <td>
                      <span className="flex items-center gap-3">
                        <Avatar name={c.name ?? c.email} seed={c.email} size={36} />
                        <span className="min-w-0">
                          <b className="block max-w-[280px] truncate">{c.name ?? c.email}</b>
                          {c.name && (
                            <span className="block max-w-[280px] truncate font-normal text-mute">
                              {c.email}
                            </span>
                          )}
                        </span>
                      </span>
                    </td>
                    <td title={fmtTime(c.last_at)}>
                      {c.last_at ? fmtWhen(c.last_at) : <span className="text-mute">None yet</span>}
                    </td>
                    <td>{c.emails}</td>
                    <td>
                      <span className="flex justify-end gap-2">
                        <Button
                          variant="plain"
                          size="sm"
                          onClick={() => void newEmail(qc, [c.email])}
                        >
                          <Mail aria-hidden /> <span>Email</span>
                        </Button>
                        <Button variant="plain" size="sm" onClick={() => setEditing(c)}>
                          Edit
                        </Button>
                      </span>
                    </td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
        </>
      )}
      {editing && (
        <ContactDialog
          contact={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </Page>
  );
}

function ContactDialog({
  contact,
  onClose,
}: {
  contact: Contact | null;
  onClose: () => void;
}): ReactElement {
  const qc = useQueryClient();
  const [email, setEmail] = useState(contact?.email ?? '');
  const [name, setName] = useState(contact?.name ?? '');
  const [notes, setNotes] = useState(contact?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [removing, setRemoving] = useState(false);
  const run = (work: Promise<unknown>, done: string): void => {
    setBusy(true);
    setError(null);
    work
      .then(() => {
        void qc.invalidateQueries({ queryKey: contactsQuery.queryKey });
        toast(done);
        onClose();
      })
      .catch((err: unknown) => {
        setError(err);
        setRemoving(false);
        setBusy(false);
      });
  };
  if (removing && contact) {
    return (
      <Confirm
        title={`Remove ${contact.name ?? contact.email}?`}
        sub="Your emails with them stay. Writing to them again adds them back."
        confirmLabel="Remove"
        busy={busy}
        onCancel={() => setRemoving(false)}
        onConfirm={() =>
          run(
            api.delete(`/api/mail/contacts/${encodeURIComponent(contact.email)}`),
            'Contact removed'
          )
        }
      />
    );
  }
  return (
    <Dialog
      title={contact ? 'Edit contact' : 'New contact'}
      onClose={onClose}
      onSubmit={() => {
        if (!isEmail(email.trim())) return setError(new Error('Type a complete email address.'));
        run(
          api.post('/api/mail/contacts', {
            email: email.trim(),
            name: name.trim(),
            notes: notes.trim(),
            ...(contact ? { was: contact.email } : {}),
          }),
          contact ? 'Contact saved' : 'Contact added'
        );
      }}
      foot={
        <>
          {contact && (
            <>
              <Button variant="danger" onClick={() => setRemoving(true)}>
                Remove
              </Button>
              <span className="flex-1" />
            </>
          )}
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !email.trim()}>
            {busy ? 'Saving…' : contact ? 'Save' : 'Add contact'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </Field>
        <Field label="Email">
          <Input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
          />
        </Field>
        <Field label="Notes" hint="Only you see these.">
          <Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <ErrorNote error={error} />
      </div>
    </Dialog>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }): ReactElement {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{
    name: string;
    people: { email: string; name: string }[];
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const read = async (f: File): Promise<void> => {
    setError(null);
    try {
      const people = readContactFile(f.name, await f.text());
      if (!people.length) throw new Error('No email addresses were found in this file.');
      setFile({ name: f.name, people });
    } catch (err) {
      setFile(null);
      setError(err);
    }
  };
  const run = async (): Promise<void> => {
    if (!file) return;
    setBusy(true);
    try {
      let added = 0;
      for (let i = 0; i < file.people.length; i += 500) {
        const res = await api.post<{ added: number }>('/api/mail/contacts/import', {
          people: file.people.slice(i, i + 500),
        });
        added += res.added;
      }
      void qc.invalidateQueries({ queryKey: contactsQuery.queryKey });
      toast(added === 1 ? '1 contact added' : `${added} contacts added`);
      onClose();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Import contacts"
      sub="From Gmail, Outlook, Apple Contacts or any CSV file."
      onClose={onClose}
      onSubmit={() => void run()}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!file || busy}>
            {busy ? 'Importing…' : file ? `Import ${file.people.length}` : 'Import'}
          </Button>
        </>
      }
    >
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files[0]) void read(e.dataTransfer.files[0]);
        }}
        className="grid w-full justify-items-center gap-1 rounded-[20px] border-2 border-dashed border-edge px-6 py-10 transition-colors hover:border-ink"
      >
        <b>{file ? file.name : 'Choose a file'}</b>
        <span className="text-mute">
          {file
            ? `${file.people.length} ${file.people.length === 1 ? 'person' : 'people'} found`
            : '.csv or .vcf'}
        </span>
      </button>
      <input
        ref={input}
        type="file"
        accept=".csv,.vcf,text/csv,text/vcard"
        hidden
        onChange={(e) => {
          if (e.target.files?.[0]) void read(e.target.files[0]);
          e.target.value = '';
        }}
      />
      <Note className="mt-4">People you already have are skipped.</Note>
      <ErrorNote error={error} className="mt-3" />
    </Dialog>
  );
}
