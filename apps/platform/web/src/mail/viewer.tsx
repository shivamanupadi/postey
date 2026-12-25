/** Looks at an attachment without leaving the conversation. */
import { useEffect, useState, type ReactElement } from 'react';
import { ChevronLeft, ChevronRight, Download, FileText } from 'lucide-react';
import { fmtSize } from '@/lib/api';
import { buttonLook, Dialog, Empty, IconButton, Skeleton } from '@/lib/ui';
import type { Attachment } from './model';

export const isPicture = (type: string): boolean => /^image\/(?!svg)/i.test(type);
const isPdf = (f: { type: string; filename: string }): boolean =>
  /^application\/pdf/i.test(f.type) || /\.pdf$/i.test(f.filename);
const isText = (f: { type: string; size: number }): boolean =>
  /^(text\/(plain|csv)|application\/json)/i.test(f.type) && f.size < 1_000_000;

export interface Viewable {
  file: Attachment;
  url: string;
}

export function FileViewer({
  files,
  start,
  onClose,
}: {
  files: Viewable[];
  start: number;
  onClose: () => void;
}): ReactElement {
  const [at, setAt] = useState(start);
  const { file, url } = files[at]!;
  const step = (by: number): void => setAt((n) => (n + by + files.length) % files.length);
  useEffect(() => {
    if (files.length < 2) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowRight') step(1);
      if (e.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <Dialog
      size="full"
      title={file.filename}
      sub={`${fmtSize(file.size)}${files.length > 1 ? `, file ${at + 1} of ${files.length}` : ''}`}
      onClose={onClose}
      foot={
        <>
          {files.length > 1 && (
            <>
              <IconButton label="Previous file" onClick={() => step(-1)}>
                <ChevronLeft />
              </IconButton>
              <IconButton label="Next file" onClick={() => step(1)}>
                <ChevronRight />
              </IconButton>
              <span className="flex-1" />
            </>
          )}
          <a href={url} download={file.filename} {...buttonLook()}>
            <Download aria-hidden /> Download
          </a>
        </>
      }
    >
      <Preview key={url} file={file} url={url} />
    </Dialog>
  );
}

function Preview({ file, url }: Viewable): ReactElement {
  const pdf = isPdf(file);
  const text = isText(file);
  const [loaded, setLoaded] = useState<{ blob?: string; text?: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!pdf && !text) return;
    const stop = new AbortController();
    let blob: string | undefined;
    void fetch(url, { signal: stop.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        if (text) return setLoaded({ text: await res.text() });
        // Always as a PDF, whatever the sender called it: nothing else may
        // open as a page of this site.
        blob = URL.createObjectURL(
          new Blob([await res.arrayBuffer()], { type: 'application/pdf' })
        );
        setLoaded({ blob });
      })
      .catch(() => !stop.signal.aborted && setFailed(true));
    return () => {
      stop.abort();
      if (blob) URL.revokeObjectURL(blob);
    };
  }, [pdf, text, url]);

  if (isPicture(file.type) && !failed) {
    return (
      <div className="v-stage">
        <img src={url} alt={file.filename} onError={() => setFailed(true)} />
      </div>
    );
  }
  if (loaded?.blob) return <iframe src={loaded.blob} title={file.filename} className="v-frame" />;
  if (loaded?.text !== undefined) return <pre className="v-text">{loaded.text}</pre>;
  if ((pdf || text) && !failed) return <Skeleton className="h-[60vh] rounded-2xl" />;
  return (
    <div className="grid min-h-[50vh] place-items-center">
      <Empty
        icon={<FileText />}
        title={failed ? 'This file didn’t open' : 'No preview for this file'}
      >
        Download it to open it on your computer.
      </Empty>
    </div>
  );
}
