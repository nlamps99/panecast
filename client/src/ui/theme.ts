import { Platform } from 'react-native';

import { startupAppearance, type TerminalFont } from '../state/appearance';
import { themeById, type Theme, type ThemeColors } from './themes';

/**
 * The theme this run of the app uses (`themes.ts`; Tokyo Night Storm by
 * default, the palette of the native clients). Style sheets copy these values
 * when their modules load, so choosing another theme reloads the app.
 */
export const activeTheme: Theme = themeById(startupAppearance().theme);
export const colors: Readonly<ThemeColors> = { ...activeTheme.colors };

/**
 * The browser and desktop app load GeistMono at startup (`platform/fonts`)
 * and fall back to the system monospace, never to the default serif face; a
 * proportional fallback broke every column and box on the Mac app.
 */
const webMono = (face: string) => `${face}, ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace`;

export const fonts = Platform.OS === 'web'
  ? { mono: webMono('GeistMono-Regular'), monoBold: webMono('GeistMono-Bold') }
  : { mono: 'GeistMono-Regular', monoBold: 'GeistMono-Bold' };

/** The system's own monospace (SF Mono on the Mac, Menlo on iOS, Droid Sans Mono on Android). */
const SYSTEM_WEB = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
const systemMono = Platform.OS === 'web' ? { mono: SYSTEM_WEB, monoBold: SYSTEM_WEB }
  : Platform.OS === 'ios' ? { mono: 'Menlo-Regular', monoBold: 'Menlo-Bold' }
  : { mono: 'monospace', monoBold: 'monospace' };

/** The terminal's faces for the chosen font. */
export function terminalFonts(font: TerminalFont): { mono: string; monoBold: string } {
  return font === 'system' ? systemMono : fonts;
}

/** Advance width of one GeistMono cell, as a fraction of the font size. */
export const MONO_ADVANCE_EM = 0.6;
