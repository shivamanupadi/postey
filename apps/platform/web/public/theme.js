/* Runs before the first paint, so a dark dashboard never flashes white. It is
 * a file and not an inline script because the CSP only allows our own origin.
 * lib/theme.ts takes over once the app has loaded; keep the key in sync. */
(function () {
  var mode = 'auto';
  try {
    mode = localStorage.getItem('postey:mode') || 'auto';
  } catch (e) {
    /* storage blocked: follow the system */
  }
  var dark =
    mode === 'dark' || (mode !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.mode = dark ? 'dark' : 'light';
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#111113' : '#ffffff';
})();
