/** Where to return after signing in: a same-origin dashboard path only
 *  ("/emails?status=failed"), never "//evil.com" or an absolute URL. */
export function safeNext(next: string | null | undefined): string | null {
  if (!next?.startsWith('/')) return null;
  /* Decided the way the browser will read it: it drops tabs and newlines and
   * takes "\" for "/", so "/<tab>/evil.com" is another site too. */
  const here = 'http://dashboard.invalid';
  let url: URL;
  try {
    url = new URL(next, here);
  } catch {
    return null;
  }
  const path = url.pathname + url.search + url.hash;
  // "/.//evil.com" tidies up into "//evil.com".
  if (url.origin !== here || path.startsWith('//') || url.pathname.startsWith('/login'))
    return null;
  return path;
}

/** /login, remembering the page to come back to. */
export function loginUrl(): string {
  const here = window.location.pathname + window.location.search;
  return safeNext(here) ? `/login?next=${encodeURIComponent(here)}` : '/login';
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Error bodies are `{ error: string }`; anything else (a validator's
 *  issue list, say) is flattened rather than shown as "[object Object]". */
function errorText(error: unknown, status: number): string {
  if (typeof error === 'string' && error) return error;
  const issue = (error as { issues?: { path?: unknown[]; message?: string }[] } | null)
    ?.issues?.[0];
  if (issue?.message) {
    return issue.path?.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message;
  }
  return `Request failed (${status})`;
}

async function request<T>(path: string, init?: RequestInit, whole = false): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    credentials: 'same-origin',
  });
  // A session that expired while the tab was open: back to sign in, rather
  // than every page filling up with "Unauthorized".
  if (
    res.status === 401 &&
    !path.startsWith('/api/auth/') &&
    window.location.pathname !== '/login'
  ) {
    window.location.assign(loginUrl());
  }
  const body = (await res.json().catch(() => null)) as {
    data?: T;
    error?: unknown;
    request_id?: string;
  } | null;
  if (!res.ok) {
    // Server errors carry a request id that finds the failure in Workers Logs.
    const ref = body?.request_id ? ` (request ${body.request_id})` : '';
    throw new ApiError(res.status, errorText(body?.error, res.status) + ref);
  }
  return (whole ? body : (body?.data ?? body)) as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  /** The whole response body, for paged lists that carry a cursor next to
   *  `data`. */
  page: <T>(path: string) => request<T>(path, undefined, true),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, {
      method: 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  put: <T>(path: string, body: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};

export const fmtTime = (ms: number | null | undefined): string =>
  ms ? new Date(ms).toLocaleString() : '-';

/** Compact, glanceable time for lists and threads: "09:54" today, "Wed"
 *  within the week, "2 Sep" this year, "2 Sep 2025" before that. Pair it
 *  with fmtTime in a title attribute so the exact moment is a hover away. */
export const fmtWhen = (ms: number | null | undefined): string => {
  if (!ms) return '-';
  const d = new Date(ms);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days > 0 && days < 6) return d.toLocaleDateString(undefined, { weekday: 'short' });
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

export const STATUS_COLORS: Record<string, string> = {
  active: 'bg-ok-soft text-ok',
  pending: 'bg-warn-soft text-warn',
  archived: 'bg-ink/8 text-ink-soft',
  delivered: 'bg-ok-soft text-ok',
  sent: 'bg-ok-soft text-ok',
  queued: 'bg-warn-soft text-warn',
  scheduled: 'bg-warn-soft text-warn',
  sending: 'bg-warn-soft text-warn',
  deferred: 'bg-warn-soft text-warn',
  partial: 'bg-warn-soft text-warn',
  bounced: 'bg-bad-soft text-bad',
  complained: 'bg-bad-soft text-bad',
  rejected: 'bg-bad-soft text-bad',
  failed: 'bg-bad-soft text-bad',
  suppressed: 'bg-ink/10 text-ink-soft',
  canceled: 'bg-ink/10 text-ink-soft',
};

/** Attachment sizes: "340 KB", "2.4 MB". */
export const fmtSize = (bytes: number): string =>
  bytes >= 1_048_576
    ? `${(bytes / 1_048_576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
