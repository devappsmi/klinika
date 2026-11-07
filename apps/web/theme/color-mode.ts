/**
 * Light / dark choice. Pure so it can be tested without a browser.
 *
 * Light is the default and the system setting is deliberately NOT followed: dark mode is
 * opt-in from the top bar, so nobody lands in it by accident on a screen nobody has checked
 * in dark. Following the system again is a one-line change in `resolveColorMode`.
 */
export type ColorMode = 'light' | 'dark';

export const COLOR_MODE_KEY = 'ucms-theme';

/** Only an explicit stored choice of dark gives dark; anything else (nothing, garbage) is light. */
export function resolveColorMode(stored: string | null | undefined): ColorMode {
  return stored === 'dark' ? 'dark' : 'light';
}

/** Reads the browser; the access is guarded (private windows and blocked storage throw). */
export function initialColorMode(): ColorMode {
  try {
    return resolveColorMode(localStorage.getItem(COLOR_MODE_KEY));
  } catch {
    return 'light';
  }
}

export function storeColorMode(mode: ColorMode): void {
  try {
    localStorage.setItem(COLOR_MODE_KEY, mode);
  } catch {
    /* the choice then lasts for this visit only */
  }
}
