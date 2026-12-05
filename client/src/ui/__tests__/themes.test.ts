import { contrast, isLight, normalizeHex, themeById, THEMES } from '../themes';

describe('themes', () => {
  it.each(THEMES.map((theme) => [theme.name, theme] as const))('%s keeps every text readable', (_name, theme) => {
    const c = theme.colors;
    expect(theme.ansi).toHaveLength(16);
    for (const value of [...Object.values(c), ...theme.ansi, theme.terminalBackground]) expect(normalizeHex(value)).toBe(value);
    expect(isLight(theme.terminalBackground)).toBe(!theme.dark);
    // Body text and the terminal's own text: AAA.
    expect(contrast(c.ink, c.canvas)).toBeGreaterThanOrEqual(7);
    expect(contrast(c.ink, c.surface)).toBeGreaterThanOrEqual(7);
    expect(contrast(c.terminalText, theme.terminalBackground)).toBeGreaterThanOrEqual(7);
    // Secondary text and accents used as text.
    expect(contrast(c.inkDim, c.surface)).toBeGreaterThanOrEqual(4.5);
    for (const accent of [c.blue, c.green, c.red]) expect(contrast(accent, c.surface)).toBeGreaterThanOrEqual(3);
    // Colour text in the terminal (black and white excepted, as terminals do).
    for (const color of theme.ansi.slice(1, 7)) expect(contrast(color, theme.terminalBackground)).toBeGreaterThanOrEqual(3);
  });

  it('falls back to the default theme and reads colours defensively', () => {
    expect(themeById('nope').id).toBe('night');
    expect(themeById('paper').name).toBe('暖纸');
    expect(normalizeHex('#ABC')).toBe('#aabbcc');
    expect(normalizeHex('1e1e2e')).toBe('#1e1e2e');
    expect(normalizeHex('#12345')).toBeNull();
    expect(normalizeHex('red')).toBeNull();
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21);
  });
});
