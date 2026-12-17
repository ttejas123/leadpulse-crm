import { useSyncExternalStore } from 'react';

/** Colour theme. 'system' follows the operating system setting. Stored per device (UI preference only). */
export type ThemePref = 'light' | 'dark' | 'system';

const KEY = 'leadpulse.theme';
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const listeners = new Set<() => void>();

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function resolveTheme(pref: ThemePref): 'light' | 'dark' {
  if (pref === 'system') return media?.matches ? 'dark' : 'light';
  return pref;
}

function apply(pref: ThemePref) {
  const resolved = resolveTheme(pref);
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#0f1115' : '#ffffff');
}

let current: ThemePref = typeof window !== 'undefined' ? readPref() : 'system';

export function initTheme() {
  apply(current);
  media?.addEventListener('change', () => {
    if (current === 'system') {
      apply(current);
      listeners.forEach((l) => l());
    }
  });
}

export function setThemePref(pref: ThemePref) {
  current = pref;
  try {
    if (pref === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {
    /* storage unavailable: theme still applies for this visit */
  }
  apply(pref);
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTheme() {
  const pref = useSyncExternalStore(subscribe, () => current);
  return { pref, resolved: resolveTheme(pref), setPref: setThemePref };
}
