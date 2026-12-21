/**
 * The app's colour themes. Every screen styles itself with `colors` from
 * `theme.ts`, which is the chosen theme's `colors`, read once at startup:
 * choosing another theme reloads the app.
 *
 * `ansi` is the terminal's 16-colour palette (black … bright white). On a
 * dark theme "black" is kept visible against the background, as terminals
 * with a dark profile do.
 */
export type ThemeColors = {
  /** The screen behind everything. */
  canvas: string;
  /** Cards, sheets, bars. */
  surface: string;
  /** Buttons and chips on a surface. */
  surfaceRaised: string;
  /** Inputs and wells. */
  surfaceSunken: string;
  /** Text drawn on top of a bright colour (the cursor, a match, a green button). */
  terminal: string;
  ink: string;
  inkDim: string;
  muted: string;
  mutedDim: string;
  divider: string;
  border: string;
  blue: string;
  cyan: string;
  green: string;
  yellow: string;
  orange: string;
  red: string;
  magenta: string;
  /** The terminal's default text. */
  terminalText: string;
};

export type Theme = {
  id: ThemeId;
  name: string;
  description: string;
  /** Dark themes get light status-bar text and dark system controls. */
  dark: boolean;
  colors: ThemeColors;
  /** Behind the terminal's text. */
  terminalBackground: string;
  ansi: readonly string[];
};

export type ThemeId = 'night' | 'black' | 'dracula' | 'light' | 'paper' | 'green';

const night: Theme = {
  id: 'night',
  name: '黑曜',
  description: '默认。深曜石墨底与纯净白字，原生通透不刺眼',
  dark: true,
  colors: {
    canvas: '#0b0c10', surface: '#16181e', surfaceRaised: '#22252e', surfaceSunken: '#111318', terminal: '#0d0e13',
    ink: '#f4f5f8', inkDim: '#b4bac8', muted: '#7c8498', mutedDim: '#4c5264', divider: '#262934', border: '#363b4a',
    blue: '#60a5fa', cyan: '#38bdf8', green: '#34d399', yellow: '#fbbf24', orange: '#fb923c', red: '#f87171', magenta: '#c084fc',
    terminalText: '#f1f2f8',
  },
  terminalBackground: '#1a1b26',
  ansi: ['#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6',
    '#565f89', '#ff899d', '#9fe044', '#faba4a', '#8db0ff', '#c7a9ff', '#a4daff', '#f1f2f8'],
};

const black: Theme = {
  id: 'black',
  name: '纯黑',
  description: '黑底白字，对比最强；OLED 屏更省电',
  dark: true,
  colors: {
    canvas: '#000000', surface: '#141416', surfaceRaised: '#232326', surfaceSunken: '#0b0b0c', terminal: '#000000',
    ink: '#ededed', inkDim: '#c4c4c6', muted: '#7c7c80', mutedDim: '#4c4c50', divider: '#2c2c2e', border: '#48484a',
    blue: '#5ea8ff', cyan: '#5ad4e6', green: '#7ed66a', yellow: '#f2c55c', orange: '#ff9f45', red: '#ff6464', magenta: '#cf8cff',
    terminalText: '#f5f5f5',
  },
  terminalBackground: '#000000',
  ansi: ['#4c4c50', '#ff6464', '#7ed66a', '#f2c55c', '#5ea8ff', '#cf8cff', '#5ad4e6', '#c4c4c6',
    '#7c7c80', '#ff8a8a', '#a2e88e', '#ffd97f', '#8cc2ff', '#e0b0ff', '#8ae6f4', '#ffffff'],
};

const dracula: Theme = {
  id: 'dracula',
  name: '暗紫',
  description: 'Dracula 配色，紫灰底，颜色鲜明',
  dark: true,
  colors: {
    canvas: '#282a36', surface: '#313442', surfaceRaised: '#3b3e50', surfaceSunken: '#21222c', terminal: '#21222c',
    ink: '#f8f8f2', inkDim: '#d4d5de', muted: '#7280b0', mutedDim: '#4e567a', divider: '#44475a', border: '#5d6180',
    blue: '#bd93f9', cyan: '#8be9fd', green: '#50fa7b', yellow: '#f1fa8c', orange: '#ffb86c', red: '#ff5555', magenta: '#ff79c6',
    terminalText: '#f8f8f2',
  },
  terminalBackground: '#282a36',
  ansi: ['#4e567a', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#d4d5de',
    '#7280b0', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff'],
};

const light: Theme = {
  id: 'light',
  name: '浅色',
  description: '白底黑字，白天和强光下更清楚',
  dark: false,
  colors: {
    canvas: '#f2f2f7', surface: '#ffffff', surfaceRaised: '#e8e8ee', surfaceSunken: '#ebebf0', terminal: '#ffffff',
    ink: '#1f2328', inkDim: '#3d444d', muted: '#6e7781', mutedDim: '#aab2bb', divider: '#d8dce1', border: '#b9c0c8',
    blue: '#0969da', cyan: '#1b7c83', green: '#1a7f37', yellow: '#9a6700', orange: '#bc4c00', red: '#cf222e', magenta: '#8250df',
    terminalText: '#1f2328',
  },
  terminalBackground: '#ffffff',
  ansi: ['#24292f', '#cf222e', '#116329', '#7d4e00', '#0969da', '#8250df', '#1b7c83', '#6e7781',
    '#57606a', '#a40e26', '#1a7f37', '#633c01', '#218bff', '#a475f9', '#3192aa', '#8c959f'],
};

const paper: Theme = {
  id: 'paper',
  name: '暖纸',
  description: '米黄底深棕字，像纸一样，久看不累',
  dark: false,
  colors: {
    canvas: '#efe7d3', surface: '#faf5e9', surfaceRaised: '#e6dcc4', surfaceSunken: '#e9e0ca', terminal: '#f6efde',
    ink: '#3b3228', inkDim: '#574a3b', muted: '#8a7a64', mutedDim: '#bcae94', divider: '#dccfb3', border: '#c4b597',
    blue: '#2f6f9f', cyan: '#2a7f7a', green: '#4f7a28', yellow: '#8f6400', orange: '#b5531d', red: '#b3372f', magenta: '#8a4f8f',
    terminalText: '#3b3228',
  },
  terminalBackground: '#f6efde',
  ansi: ['#3b3228', '#b3372f', '#4f7a28', '#8a6100', '#2f6f9f', '#8a4f8f', '#2a7f7a', '#7a6b57',
    '#8a7a64', '#c9463c', '#5f8f32', '#a87700', '#3d85bb', '#a160a6', '#34958f', '#a89a82'],
};

const green: Theme = {
  id: 'green',
  name: '豆沙绿',
  description: '护眼绿底，对比柔和',
  dark: false,
  colors: {
    canvas: '#bfe3c4', surface: '#d8f0dc', surfaceRaised: '#acd6b2', surfaceSunken: '#b5dcbb', terminal: '#c7edcc',
    ink: '#1e3322', inkDim: '#33503a', muted: '#5a7a60', mutedDim: '#8fb395', divider: '#a2cba8', border: '#86b48d',
    blue: '#22609c', cyan: '#1d7470', green: '#2f6f1f', yellow: '#7d5a00', orange: '#a2470f', red: '#a8322a', magenta: '#7c3f88',
    terminalText: '#1e3322',
  },
  terminalBackground: '#c7edcc',
  ansi: ['#1e3322', '#a8322a', '#2f6f1f', '#7d5a00', '#22609c', '#7c3f88', '#1d7470', '#4f6b55',
    '#5a7a60', '#c0453b', '#3c8728', '#946c00', '#2c76bb', '#9350a0', '#248c87', '#6f8c75'],
};

export const THEMES: readonly Theme[] = [night, black, dracula, light, paper, green];
export const DEFAULT_THEME: ThemeId = 'night';

export function themeById(id: unknown): Theme {
  return THEMES.find((theme) => theme.id === id) ?? night;
}

/** `#rgb` or `#rrggbb`, as `#rrggbb` in lower case; null for anything else. */
export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (/^#?[0-9a-f]{6}$/.test(v)) return v.startsWith('#') ? v : `#${v}`;
  const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : null;
}

/** WCAG relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const channel = (shift: number) => {
    const c = ((n >> shift) & 0xff) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

/** WCAG contrast ratio, 1–21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export const isLight = (hex: string) => luminance(hex) > 0.4;
