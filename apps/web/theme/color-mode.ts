/**
 * Light / dark choice. Pure so it can be tested without a browser: the plugin and the
 * switch pass in what they read from storage and from the system setting.
 */
export type ColorMode = 'light' | 'dark';

export const COLOR_MODE_KEY = 'ucms-theme';

/** A stored choice wins; with none (first visit, storage blocked) the system setting decides. */
export function resolveColorMode(stored: string | null | undefined, prefersDark: boolean): ColorMode {
  if (stored === 'light' || stored === 'dark') return stored;
  return prefersDark ? 'dark' : 'light';
}

/** Reads the browser; every access is guarded (private windows and blocked storage throw). */
export function initialColorMode(): ColorMode {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(COLOR_MODE_KEY);
  } catch {
    /* storage unavailable: fall through to the system setting */
  }
  let prefersDark = false;
  try {
    prefersDark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    /* no matchMedia */
  }
  return resolveColorMode(stored, prefersDark);
}

export function storeColorMode(mode: ColorMode): void {
  try {
    localStorage.setItem(COLOR_MODE_KEY, mode);
  } catch {
    /* the choice then lasts for this visit only */
  }
}
