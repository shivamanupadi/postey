import { describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';

// DOMPurify binds to the global window when it is imported, so the DOM goes
// in first. jsdom is what DOMPurify's own test suite runs on.
const { window } = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://postey.test/',
});
Object.assign(globalThis, { window, document: window.document });
const { sanitize } = await import('../apps/platform/web/src/lib/email-view');
const { safeNext } = await import('../apps/platform/web/src/lib/api');

const clean = (html: string, allowRemote = false, local: string[] = []) =>
  sanitize(html, { allowRemote, local: new Set(local) });

describe('received-mail sanitizer', () => {
  test('strips scripts, event handlers and javascript: links', () => {
    const { html } = clean(
      '<p onclick="x()">hi</p><script>alert(1)</script><a href="javascript:alert(1)">x</a><img src=x onerror=alert(1)>'
    );
    expect(html).not.toMatch(/script|onclick|onerror|javascript:/i);
    expect(html).toContain('hi');
  });

  test('removes forms, inputs and style blocks', () => {
    const { html } = clean(
      '<style>body{display:none}</style><form action="https://evil"><input name=p><button>Go</button></form>'
    );
    expect(html).not.toMatch(/<(style|form|input|button)/i);
  });

  test('holds back remote images and counts them, unless allowed', () => {
    const blocked = clean(
      '<img src="https://tracker.example/p.gif"><img src="https://t.example/b.gif">'
    );
    expect(blocked.html).not.toContain('<img');
    expect(blocked.blocked).toBe(2);

    const allowed = clean('<img src="https://img.example/a.png">', true);
    expect(allowed.html).toContain('referrerpolicy="no-referrer"');
    expect(allowed.blocked).toBe(0);
  });

  test('keeps inline images that resolve to attachments', () => {
    const { html } = clean('<img src="/api/att/1">', false, ['/api/att/1']);
    expect(html).toContain('src="/api/att/1"');
  });

  test('drops styles that can fetch, and positioning that could overlay the dashboard', () => {
    expect(clean('<div style="background:url(https://t.example/x)">a</div>').html).not.toContain(
      'style='
    );
    expect(clean('<div style="background:u\\72l(https://t.example/x)">a</div>').html).not.toContain(
      'style='
    );
    const pos = clean('<div style="position:fixed;top:0;color:red">a</div>').html;
    expect(pos).not.toMatch(/position/i);
    expect(pos).toContain('color:red');
  });

  test('opens links in a new tab without an opener', () => {
    const { html } = clean('<a href="https://example.com">x</a>');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });
});

describe('safeNext (post-login redirect)', () => {
  test('allows same-origin dashboard paths', () => {
    expect(safeNext('/emails?status=failed')).toBe('/emails?status=failed');
  });

  test('refuses anything that could leave the origin or loop', () => {
    for (const bad of [
      '//evil.com',
      '/\\evil.com',
      '/\t/evil.com',
      '/.//evil.com',
      '/\n\\evil.com',
      'https://evil.com',
      'evil',
      '',
      null,
      '/login?x=1',
      '/./login',
    ]) {
      expect(safeNext(bad)).toBeNull();
    }
  });
});
