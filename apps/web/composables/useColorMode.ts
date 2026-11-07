import { useTheme } from 'vuetify';
import { storeColorMode, type ColorMode } from '~/theme/color-mode';

/** Light / dark switch. The choice is remembered per browser (see theme/color-mode.ts). */
export function useColorMode() {
  const theme = useTheme();
  const isDark = computed(() => theme.global.current.value.dark);

  function set(mode: ColorMode) {
    theme.global.name.value = mode;
    storeColorMode(mode);
  }
  function toggle() {
    set(isDark.value ? 'light' : 'dark');
  }

  return { isDark, set, toggle };
}
