import type { TextStyle } from 'react-native';

import { getAppearance, type Appearance } from '../state/appearance';
import { activeTheme, terminalFonts } from '../ui/theme';
import { contrast, isLight, luminance } from '../ui/themes';
import {
  FLAG_BOLD,
  FLAG_DIM,
  FLAG_INVERSE,
  FLAG_ITALIC,
  FLAG_STRIKE,
  FLAG_UNDERLINE,
  type Attr,
  type Color,
} from './ansi';

/**
 * The terminal's colours: the theme's 16-colour palette and default text and
 * background, which the appearance settings can override. They change live,
 * without the reload a theme needs.
 */
export type TerminalColors = {
  fg: string; bg: string; light: boolean; adapt: boolean; font: { mono: string; monoBold: string };
  /** The cursor block and the character under it. */
  cursor: { bg: string; fg: string };
};

/** Text for a background the theme's own text does not read on (a light one on a dark theme, say). */
export const AUTO_TEXT = { light: '#1f2328', dark: '#f1f2f8' } as const;

function resolve(appearance: Appearance): TerminalColors {
  const bg = appearance.terminalBackground ?? activeTheme.terminalBackground;
  let fg = appearance.terminalText ?? activeTheme.colors.terminalText;
  // Text left to the theme follows the background; a colour picked by hand stays as picked.
  if (appearance.terminalText === null && contrast(fg, bg) < 4.5) fg = isLight(bg) ? AUTO_TEXT.light : AUTO_TEXT.dark;
  // The theme's own cursor until either colour is changed, then the text colour on the background.
  const themed = fg === activeTheme.colors.terminalText && bg === activeTheme.terminalBackground;
  const cursor = themed ? { bg: activeTheme.colors.ink, fg: activeTheme.colors.terminal } : { bg: fg, fg: bg };
  return { fg, bg, light: isLight(bg), adapt: appearance.adaptColors, font: terminalFonts(appearance.font), cursor };
}

const BASE16: readonly string[] = activeTheme.ansi;
let resolvedFor = getAppearance();
let terminal = resolve(resolvedFor);
/** Span styles per set of colours: a new set (another appearance) starts empty. */
const styleCaches = new WeakMap<TerminalColors, Map<string, TextStyle | null>>();

/**
 * The colours for `appearance` (the current one by default). The same
 * colours come back as the same object, so components that take them as a
 * prop redraw only when they really change.
 */
export function terminalColors(appearance: Appearance = getAppearance()): TerminalColors {
  if (appearance !== resolvedFor) {
    resolvedFor = appearance;
    const next = resolve(appearance);
    if (next.fg !== terminal.fg || next.bg !== terminal.bg || next.adapt !== terminal.adapt || next.font !== terminal.font || next.cursor.bg !== terminal.cursor.bg) terminal = next;
  }
  return terminal;
}

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

export function paletteHex(index: number): string {
  const i = Math.max(0, Math.min(255, index));
  if (i < 16) return BASE16[i];
  if (i >= 232) {
    const shade = 8 + (i - 232) * 10;
    return rgbHex(shade, shade, shade);
  }
  const n = i - 16;
  return rgbHex(CUBE_LEVELS[Math.floor(n / 36) % 6], CUBE_LEVELS[Math.floor(n / 6) % 6], CUBE_LEVELS[n % 6]);
}

export function colorHex(color: Color): string {
  if (color.kind === 'index') return paletteHex(color.value);
  return rgbHex((color.value >> 16) & 0xff, (color.value >> 8) & 0xff, color.value & 0xff);
}

function rgbHex(r: number, g: number, b: number): string {
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function blend(fgHex: string, bgHex: string, amount: number): string {
  const f = parseInt(fgHex.slice(1), 16);
  const b = parseInt(bgHex.slice(1), 16);
  const mix = (shift: number) =>
    Math.round(((f >> shift) & 0xff) * (1 - amount) + ((b >> shift) & 0xff) * amount);
  return rgbHex(mix(16), mix(8), mix(0));
}

/** The terminal's default text colour now. */
export function defaultFg(): string { return terminalColors().fg; }
/** Behind the terminal's text now. */
export function defaultBg(): string { return terminalColors().bg; }

/**
 * A colour that reads on `against`: mixed toward black (or white) until it
 * reaches `ratio`. Used only on light backgrounds, for output meant for a
 * dark terminal.
 */
export function readable(color: string, against: string, ratio: number): string {
  if (contrast(color, against) >= ratio) return color;
  const target = luminance(against) > 0.4 ? '#000000' : '#ffffff';
  for (let step = 1; step <= 10; step++) {
    const mixed = blend(color, target, step / 10);
    if (contrast(mixed, against) >= ratio) return mixed;
  }
  return target;
}

/** A dark bar (a diff line, a selected row) turned into a light tint of the same hue. */
function lightTint(color: string, background: string): string {
  return luminance(color) < 0.25 ? blend(color, background, 0.78) : color;
}

/**
 * The style for a span with these attributes, or null for the default (the
 * line's base style applies). Cached per interned attribute key.
 */
export function styleForAttr(attr: Attr, colors: TerminalColors = terminalColors()): TextStyle | null {
  let cache = styleCaches.get(colors);
  if (!cache) { cache = new Map(); styleCaches.set(colors, cache); }
  const cached = cache.get(attr.key);
  if (cached !== undefined) return cached;
  const style = computeStyle(attr, colors);
  if (cache.size > 4_096) cache.clear();
  cache.set(attr.key, style);
  return style;
}

function computeStyle(attr: Attr, colors: TerminalColors): TextStyle | null {
  if (attr.fg === null && attr.bg === null && attr.flags === 0) return null;
  const { fg: defaultText, bg: background, light, adapt, font } = colors;
  let fg = attr.fg ? colorHex(attr.fg) : defaultText;
  let bg: string | undefined = attr.bg ? colorHex(attr.bg) : undefined;
  if (attr.flags & FLAG_INVERSE) {
    const swappedFg = bg ?? background;
    bg = fg;
    fg = swappedFg;
  }
  const adapting = adapt && light;
  // Dark bars from a dark-theme program would be blocks of black on a light terminal.
  if (adapting && bg && !(attr.flags & FLAG_INVERSE)) bg = lightTint(bg, background);
  // Nested Text cannot take opacity; blend toward the background instead.
  if (attr.flags & FLAG_DIM) fg = blend(fg, bg ?? background, 0.45);
  if (adapting && fg !== defaultText) fg = readable(fg, bg ?? background, attr.flags & FLAG_DIM ? 2.6 : 3.6);

  const style: { -readonly [K in keyof TextStyle]: TextStyle[K] } = {};
  if (fg !== defaultText) style.color = fg;
  if (bg) style.backgroundColor = bg;
  if (attr.flags & FLAG_BOLD) {
    style.fontFamily = font.monoBold;
    // A system font with one family name takes its bold face from the weight.
    if (font.monoBold === font.mono) style.fontWeight = '700';
  }
  // GeistMono ships no italic face; iOS and Android would substitute another font.
  if (attr.flags & FLAG_ITALIC) style.fontStyle = 'normal';
  const underline = (attr.flags & FLAG_UNDERLINE) !== 0;
  const strike = (attr.flags & FLAG_STRIKE) !== 0;
  if (underline && strike) style.textDecorationLine = 'underline line-through';
  else if (underline) style.textDecorationLine = 'underline';
  else if (strike) style.textDecorationLine = 'line-through';
  return Object.keys(style).length > 0 ? style : null;
}
