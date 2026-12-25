import { useSyncExternalStore } from 'react';

/** What the person chose: follow the system, or always light or dark. */
export type Mode = 'auto' | 'light' | 'dark';

const KEY = 'postey:mode';
const system = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

function read(): Mode {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

let mode: Mode = read();

/** Puts the resolved mode on <html>; every colour follows from there. */
function apply(): void {
  const dark = mode === 'dark' || (mode === 'auto' && system.matches);
  document.documentElement.dataset.mode = dark ? 'dark' : 'light';
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#111113' : '#ffffff');
  listeners.forEach((l) => l());
}

system.addEventListener('change', apply);
// Another tab changed it.
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  mode = read();
  apply();
});

export function setMode(next: Mode): void {
  mode = next;
  try {
    if (next === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    // Private windows: the choice lasts until reload.
  }
  apply();
}

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The chosen mode and its setter, for the Appearance setting. */
export function useMode(): [Mode, (next: Mode) => void] {
  return [useSyncExternalStore(subscribe, () => mode), setMode];
}
