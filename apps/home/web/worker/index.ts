/**
 * Serves the film in parts. Safari only plays a video whose server answers
 * Range requests, and static assets always send the whole file. Everything
 * else on postey.app is a plain static asset and never reaches this worker
 * (see run_worker_first in wrangler.toml).
 */
interface Env {
  ASSETS: { fetch(request: Request | string): Promise<Response> };
}

/** The first and last byte asked for, null for the whole file, or 'bad'
 *  when the part lies outside it. Several parts at once get the whole file. */
export function byteRange(header: string | null, size: number): [number, number] | null | 'bad' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (m[1] && m[2] && Number(m[2]) < Number(m[1])) return null;
  return from > to ? 'bad' : [from, to];
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    // Asked for without the visitor's headers, so it is always the full file.
    const asset = await env.ASSETS.fetch(new URL(request.url).toString());
    if (!asset.ok) return asset;
    const file = await asset.arrayBuffer();
    const etag = asset.headers.get('ETag');
    const headers = new Headers({
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
    });
    if (etag) headers.set('ETag', etag);

    if (etag && request.headers.get('If-None-Match') === etag) {
      return new Response(null, { status: 304, headers });
    }
    // A part of an older film can't be continued with this one.
    const ifRange = request.headers.get('If-Range');
    const range =
      ifRange && ifRange !== etag ? null : byteRange(request.headers.get('Range'), file.byteLength);
    if (range === 'bad') {
      headers.set('Content-Range', `bytes */${file.byteLength}`);
      return new Response(null, { status: 416, headers });
    }
    const body = range ? file.slice(range[0], range[1] + 1) : file;
    headers.set('Content-Length', String(body.byteLength));
    if (range) headers.set('Content-Range', `bytes ${range[0]}-${range[1]}/${file.byteLength}`);
    return new Response(request.method === 'HEAD' ? null : body, {
      status: range ? 206 : 200,
      headers,
    });
  },
};
