import { expect, test } from 'bun:test';
import worker, { byteRange } from '../apps/home/web/worker/index';

const film = new Uint8Array(1000).map((_, i) => i % 251);
const env = {
  ASSETS: { fetch: async () => new Response(film, { headers: { ETag: '"v1"' } }) },
};
const get = (headers: Record<string, string> = {}): Promise<Response> =>
  worker.fetch(new Request('https://postey.app/postey-film.mp4', { headers }), env);

test('reads every form of range', () => {
  expect(byteRange('bytes=0-1', 1000)).toEqual([0, 1]);
  expect(byteRange('bytes=900-', 1000)).toEqual([900, 999]);
  expect(byteRange('bytes=-100', 1000)).toEqual([900, 999]);
  expect(byteRange('bytes=0-5000', 1000)).toEqual([0, 999]);
  expect(byteRange('bytes=1000-', 1000)).toBe('bad');
  expect(byteRange('bytes=-0', 1000)).toBe('bad');
  expect(byteRange('bytes=5-2', 1000)).toBeNull();
  expect(byteRange('bytes=0-1,4-5', 1000)).toBeNull();
  expect(byteRange(null, 1000)).toBeNull();
});

test('sends the part asked for, or the whole film', async () => {
  const part = await get({ Range: 'bytes=10-19' });
  expect(part.status).toBe(206);
  expect(part.headers.get('Content-Range')).toBe('bytes 10-19/1000');
  expect(new Uint8Array(await part.arrayBuffer())).toEqual(film.slice(10, 20));

  const whole = await get();
  expect(whole.status).toBe(200);
  expect(whole.headers.get('Accept-Ranges')).toBe('bytes');
  expect((await whole.arrayBuffer()).byteLength).toBe(1000);

  expect((await get({ Range: 'bytes=2000-' })).status).toBe(416);
  expect((await get({ 'If-None-Match': '"v1"' })).status).toBe(304);
  // The film changed since the first part: start over.
  expect((await get({ Range: 'bytes=10-19', 'If-Range': '"v0"' })).status).toBe(200);
});
