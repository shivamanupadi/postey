import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LayoutTemplate, Plus } from 'lucide-react';
import { api, fmtTime, fmtWhen } from '@/lib/api';
import {
  Button,
  Confirm,
  Dialog,
  Dropdown,
  Empty,
  ErrorNote,
  Field,
  Input,
  Mono,
  Note,
  Page,
  PageHead,
  Seg,
  Skeleton,
  Table,
  TableSkeleton,
  toast,
} from '@/lib/ui';

export const Route = createFileRoute('/templates')({
  component: TemplatesPage,
});

interface TemplateRow {
  id: string;
  slug: string;
  name: string;
  subject: string;
  html: string | null;
  text: string | null;
  domain_id: string | null;
  domain_name: string | null;
  version: number;
  updated_at: number;
}

interface DomainOption {
  id: string;
  name: string;
}

/** Domains that can send, for the scope and the test. */
function useActiveDomains(): DomainOption[] {
  const domains = useQuery({
    queryKey: ['domains'],
    queryFn: () => api.get<(DomainOption & { status: string })[]>('/api/domains'),
  });
  return domains.data?.filter((d) => d.status === 'active') ?? [];
}

const CodeEditor = lazy(() => import('@/lib/code-editor'));

/* ── the preview ─────────────────────────────────────────────────────── */

/** What the preview puts in the blanks. */
const SAMPLE: Record<string, string> = {
  name: 'Hana',
  product: 'Bloom',
  company: 'Bloom',
  email: 'hana@example.com',
  order: '#20418',
  cta_url: '#',
  url: '#',
};
const fillVars = (s: string): string =>
  s.replace(
    /\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([\w.]+)\s*\}\}/g,
    (_, raw?: string, escaped?: string) => {
      const v = (raw ?? escaped) as string;
      return SAMPLE[v] ?? `[${v}]`;
    }
  );

/**
 * Double-buffered preview: rewriting one iframe's srcdoc reloads its document
 * and flashes white on every keystroke. So new content goes into a hidden
 * second iframe, and the two swap once it has loaded.
 */
function PreviewFrame({ html }: { html: string }): ReactElement {
  const frameA = useRef<HTMLIFrameElement>(null);
  const frameB = useRef<HTMLIFrameElement>(null);
  const frontRef = useRef<0 | 1>(0);
  const [front, setFront] = useState<0 | 1>(0);
  useEffect(() => {
    const t = setTimeout(() => {
      const back = frontRef.current === 0 ? 1 : 0;
      const el = (back === 0 ? frameA : frameB).current;
      if (!el) return;
      const onLoad = (): void => {
        el.removeEventListener('load', onLoad);
        frontRef.current = back;
        setFront(back);
      };
      el.addEventListener('load', onLoad);
      el.setAttribute('srcdoc', html);
    }, 250);
    return () => clearTimeout(t);
  }, [html]);
  const frameClass = (visible: boolean): string =>
    `absolute inset-0 h-full w-full bg-white ${visible ? '' : 'invisible'}`;
  return (
    <div className="relative min-h-0 flex-1 bg-white">
      <iframe ref={frameA} title="Preview" sandbox="" className={frameClass(front === 0)} />
      <iframe ref={frameB} title="Next preview" sandbox="" className={frameClass(front === 1)} />
    </div>
  );
}

/* ── sending a test ──────────────────────────────────────────────────── */

/** Sends the preview to a real inbox through the dashboard's test endpoint,
 *  which stays out of the email log. */
function TestDialog({
  subject,
  html,
  text,
  domains,
  defaultDomainId,
  onClose,
}: {
  subject: string;
  html: string | null;
  text: string | null;
  domains: DomainOption[];
  defaultDomainId: string;
  onClose: () => void;
}): ReactElement {
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => api.get<{ email: string }>('/api/me'),
    staleTime: Infinity,
  });
  const [to, setTo] = useState(me.data?.email ?? '');
  const [picked, setPicked] = useState(defaultDomainId);
  const domainId = domains.some((d) => d.id === picked) ? picked : (domains[0]?.id ?? '');
  const send = useMutation({
    mutationFn: (address: string) =>
      api.post('/api/test-send', { to: address, subject, html, text, domain_id: domainId }),
  });
  const ready = !send.isPending && Boolean(to) && domains.length > 0;
  return (
    <Dialog
      size="sm"
      title="Send a test"
      sub="Sends the preview, with the sample words, to a real inbox."
      onClose={onClose}
      onSubmit={() => ready && send.mutate(to)}
      foot={
        <>
          <Button variant="plain" onClick={onClose}>
            {send.isSuccess ? 'Done' : 'Cancel'}
          </Button>
          <Button type="submit" disabled={!ready}>
            {send.isPending ? 'Sending…' : send.isSuccess ? 'Send again' : 'Send test'}
          </Button>
        </>
      }
    >
      <div className="grid gap-[18px]">
        <Field label="To">
          <Input
            type="email"
            placeholder="you@example.com"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </Field>
        {domains.length ? (
          <Field label="From domain">
            <Dropdown
              full
              value={domainId}
              onChange={setPicked}
              options={domains.map((d) => ({ value: d.id, label: d.name }))}
            />
          </Field>
        ) : (
          <Note tone="warn">
            No domain can send yet. Finish setting one up on the Domains page first.
          </Note>
        )}
        <p className="text-mute">
          The subject starts with [Test]. Tests aren’t in the email log and don’t call webhooks.
        </p>
        <ErrorNote error={send.error} />
        {send.isSuccess && <Note tone="good">Sent. Check {send.variables}.</Note>}
      </div>
    </Dialog>
  );
}

/* ── the editor ──────────────────────────────────────────────────────── */

function TemplateEditor({
  template,
  onClose,
  onSaved,
}: {
  /** Null for a new one. */
  template: TemplateRow | null;
  onClose: () => void;
  onSaved: () => void;
}): ReactElement {
  const domains = useActiveDomains();
  const [initial] = useState({
    slug: template?.slug ?? '',
    name: template?.name ?? '',
    subject: template?.subject ?? '',
    html: template?.html ?? '',
    text: template?.text ?? '',
    domain_id: template?.domain_id ?? '',
  });
  const [form, setForm] = useState(initial);
  const [tab, setTab] = useState<'html' | 'text'>('html');
  const [discarding, setDiscarding] = useState(false);
  const [testing, setTesting] = useState(false);
  const set =
    (key: keyof typeof form) =>
    (value: string): void =>
      setForm((f) => ({ ...f, [key]: value }));

  const requestClose = (): void => {
    if (JSON.stringify(form) === JSON.stringify(initial)) onClose();
    else setDiscarding(true);
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        ...form,
        html: form.html.trimEnd() || null,
        text: form.text.trimEnd() || null,
        domain_id: form.domain_id || null,
      };
      return template
        ? api.put(`/api/templates/${template.id}`, body)
        : api.post('/api/templates', body);
    },
    onSuccess: onSaved,
  });
  const ready = !save.isPending && Boolean(form.slug && form.name && form.subject);
  const html = useMemo(() => fillVars(form.html), [form.html]);
  const subject = fillVars(form.subject);
  const box = 'min-h-0 flex-1 overflow-hidden rounded-[18px] border border-line';

  return (
    <Dialog
      size="full"
      title={template ? `Edit ${template.name}` : 'New template'}
      sub={
        template
          ? `Version ${template.version} now. Saving makes version ${template.version + 1}.`
          : 'Saves as version 1.'
      }
      onClose={requestClose}
      foot={
        <>
          <Button
            variant="plain"
            className="mr-auto"
            onClick={() => setTesting(true)}
            disabled={!form.subject || (!form.html.trim() && !form.text.trim())}
          >
            Send a test
          </Button>
          <Button variant="plain" onClick={requestClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={!ready}>
            {save.isPending ? 'Saving…' : template ? 'Save' : 'Create template'}
          </Button>
        </>
      }
    >
      <div className="grid gap-5 min-[1100px]:h-full min-[1100px]:grid-cols-[280px_1fr_1fr]">
        <div className="grid min-h-0 content-start gap-[18px] min-[1100px]:overflow-y-auto min-[1100px]:p-0.5">
          <ErrorNote error={save.error} />
          <Field label="Name">
            <Input
              placeholder="Order shipped"
              value={form.name}
              onChange={(e) => set('name')(e.target.value)}
            />
          </Field>
          <Field label="Short name for your app" hint="Your app sends it as template_id.">
            <Input
              placeholder="order-shipped"
              className="k-mono"
              autoCapitalize="none"
              spellCheck={false}
              value={form.slug}
              onChange={(e) => set('slug')(e.target.value)}
            />
          </Field>
          <Field label="Subject">
            <Input
              placeholder="Your order {{order}} is on its way"
              value={form.subject}
              onChange={(e) => set('subject')(e.target.value)}
            />
          </Field>
          <Field label="Works on">
            <Dropdown
              full
              value={form.domain_id}
              onChange={set('domain_id')}
              options={[
                { value: '', label: 'All domains' },
                ...domains.map((d) => ({ value: d.id, label: d.name })),
              ]}
            />
          </Field>
          <p className="text-sm text-mute">
            Write blanks like <Mono>{'{{name}}'}</Mono>. Your app fills them in when it sends, and
            Postey refuses the email if one is missing. To put in HTML as it is, use{' '}
            <Mono>{'{{{html}}}'}</Mono>.
          </p>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col gap-2.5 max-[1099px]:h-[420px]">
          <div className="flex min-h-10 items-center justify-between">
            <h2>Body</h2>
            <Seg
              label="Body format"
              size="sm"
              options={[
                { value: 'html', label: 'HTML' },
                { value: 'text', label: 'Text' },
              ]}
              value={tab}
              onChange={setTab}
            />
          </div>
          <div className={`${box} focus-within:border-ink`}>
            <Suspense fallback={<Skeleton className="m-4 h-24" />}>
              <CodeEditor
                key={tab}
                lang={tab}
                value={form[tab]}
                onChange={set(tab)}
                placeholder={tab === 'html' ? '<h1>Hi {{name}}</h1>' : 'Hi {{name}}'}
              />
            </Suspense>
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 flex-col gap-2.5 max-[1099px]:h-[460px]">
          <div className="flex min-h-10 items-center justify-between">
            <h2>Preview</h2>
            <span className="text-mute">With sample words</span>
          </div>
          <div className={`${box} flex flex-col`}>
            <div className="truncate border-b border-line px-4 py-3 font-semibold">
              {subject || <span className="font-normal text-mute">(no subject)</span>}
            </div>
            {/* What gets sent: the text part shows when there's no HTML, or
                when that's the part being written. */}
            {form.html && tab === 'html' ? (
              <PreviewFrame html={html} />
            ) : (
              <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap px-4 py-3 font-sans">
                {fillVars(form.text) || <span className="text-mute">Nothing written yet.</span>}
              </pre>
            )}
          </div>
        </div>
      </div>

      {testing && (
        <TestDialog
          subject={subject}
          html={form.html.trim() ? html : null}
          text={form.text.trim() ? fillVars(form.text) : null}
          domains={domains}
          defaultDomainId={form.domain_id}
          onClose={() => setTesting(false)}
        />
      )}
      {discarding && (
        <Confirm
          title="Discard your changes?"
          sub="They haven’t been saved."
          confirmLabel="Discard changes"
          onConfirm={onClose}
          onCancel={() => setDiscarding(false)}
        />
      )}
    </Dialog>
  );
}

/* ── the page ────────────────────────────────────────────────────────── */

function TemplatesPage(): ReactElement {
  const qc = useQueryClient();
  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: () => api.get<TemplateRow[]>('/api/templates'),
  });
  const [editing, setEditing] = useState<TemplateRow | 'new' | null>(null);
  const [deleting, setDeleting] = useState<TemplateRow | null>(null);
  const refresh = (): void => void qc.invalidateQueries({ queryKey: ['templates'] });
  const remove = useMutation({
    mutationFn: (t: TemplateRow) => api.delete(`/api/templates/${t.id}`),
    onSuccess: (_, t) => {
      setDeleting(null);
      toast(`${t.name} deleted`);
      refresh();
    },
  });
  const add = (
    <Button onClick={() => setEditing('new')}>
      <Plus />
      New template
    </Button>
  );

  return (
    <Page>
      <PageHead
        title="Templates"
        sub="Emails your apps send by name, with blanks they fill in."
        action={add}
      />
      {templates.isLoading ? (
        <TableSkeleton />
      ) : !templates.data ? (
        <Empty error={templates.error} onRetry={() => void templates.refetch()} />
      ) : templates.data.length ? (
        <Table head={['Template', 'Subject', 'Works on', 'Version', 'Changed', '']}>
          {templates.data.map((t) => (
            <tr key={t.id}>
              <td>
                {t.name}
                <Mono className="block font-normal text-mute">{t.slug}</Mono>
              </td>
              <td>
                <span className="block max-w-[260px] truncate">{t.subject}</span>
              </td>
              <td>{t.domain_name ?? 'All domains'}</td>
              <td>v{t.version}</td>
              <td title={fmtTime(t.updated_at)}>{fmtWhen(t.updated_at)}</td>
              <td className="!text-right">
                <span className="inline-flex gap-2">
                  <Button variant="plain" size="sm" onClick={() => setEditing(t)}>
                    Edit
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      remove.reset();
                      setDeleting(t);
                    }}
                  >
                    Delete
                  </Button>
                </span>
              </td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty icon={<LayoutTemplate />} title="No templates yet" action={add}>
          A template keeps a subject and body here. Your app sends it by name and fills in the
          blanks.
        </Empty>
      )}

      {editing && (
        <TemplateEditor
          template={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            toast('Template saved');
            refresh();
          }}
        />
      )}
      {deleting && (
        <Confirm
          title={`Delete ${deleting.name}?`}
          sub="This can’t be undone."
          confirmLabel="Delete template"
          busy={remove.isPending}
          onConfirm={() => remove.mutate(deleting)}
          onCancel={() => setDeleting(null)}
        >
          <p>
            Apps that send <Mono>{deleting.slug}</Mono> get an error from now on. Emails already
            sent stay in the log.
          </p>
          <ErrorNote error={remove.error} />
        </Confirm>
      )}
    </Page>
  );
}
