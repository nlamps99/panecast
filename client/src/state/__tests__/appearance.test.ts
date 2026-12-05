import { DEFAULT_APPEARANCE, getAppearance, resetAppearanceForTests, sanitizeAppearance, setAppearance, subscribeAppearance } from '../appearance';

afterEach(() => resetAppearanceForTests());

describe('appearance', () => {
  it('keeps only valid values from storage', () => {
    expect(sanitizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(sanitizeAppearance({ theme: 'paper', terminalBackground: 'FFF', terminalText: 'blue', lineHeight: 1.5, font: 'system', adaptColors: false, chatScale: 1.2 }))
      .toEqual({ theme: 'paper', terminalBackground: '#ffffff', terminalText: null, lineHeight: 1.45, font: 'system', adaptColors: false, chatScale: 1.15 });
    expect(sanitizeAppearance({ theme: 'neon', lineHeight: 'tall', font: 'comic', chatScale: Infinity })).toEqual(DEFAULT_APPEARANCE);
  });

  it('notifies on a change and ignores one that changes nothing', () => {
    const seen: string[] = [];
    const stop = subscribeAppearance(() => seen.push(String(getAppearance().terminalBackground)));
    setAppearance({ terminalBackground: '#000' });
    setAppearance({ terminalBackground: '#000000' });
    setAppearance({ terminalBackground: null });
    stop();
    expect(seen).toEqual(['#000000', 'null']);
  });
});
