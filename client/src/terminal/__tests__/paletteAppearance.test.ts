import { resetAppearanceForTests, setAppearance, DEFAULT_APPEARANCE } from '../../state/appearance';
import { contrast } from '../../ui/themes';
import { FLAG_BOLD, FLAG_INVERSE, intern } from '../ansi';
import { defaultBg, defaultFg, readable, styleForAttr, terminalColors } from '../palette';

afterEach(() => resetAppearanceForTests());
const rgb = (value: number) => ({ kind: 'rgb' as const, value });

describe('terminal colours from the appearance settings', () => {
  it('follows the theme until the colours are set, and redraws spans then', () => {
    expect(defaultBg()).toBe('#1a1b26');
    expect(defaultFg()).toBe('#f1f2f8');
    const inverse = intern(null, null, FLAG_INVERSE);
    expect(styleForAttr(inverse)).toMatchObject({ color: '#1a1b26', backgroundColor: '#f1f2f8' });
    setAppearance({ terminalBackground: '#000000', terminalText: '#ffb000' });
    expect(terminalColors()).toMatchObject({ bg: '#000000', fg: '#ffb000', light: false });
    expect(styleForAttr(inverse)).toMatchObject({ color: '#000000', backgroundColor: '#ffb000' });
  });

  it('keeps the same colours object for the same colours, and styles spans per object', () => {
    const night = terminalColors();
    expect(terminalColors({ ...DEFAULT_APPEARANCE })).toBe(night);
    const black = terminalColors({ ...DEFAULT_APPEARANCE, terminalBackground: '#000000' });
    expect(black).not.toBe(night);
    const inverse = intern(null, null, FLAG_INVERSE);
    expect(styleForAttr(inverse, night)).toMatchObject({ color: '#1a1b26' });
    expect(styleForAttr(inverse, black)).toMatchObject({ color: '#000000' });
  });

  it('leaves a dark terminal exactly as programs print it', () => {
    const grey = intern(rgb(0x3a3a3a), rgb(0x1f3d2b), 0);
    expect(styleForAttr(grey)).toEqual({ color: '#3a3a3a', backgroundColor: '#1f3d2b' });
  });

  it('on a light background, lifts pale text and turns dark bars into tints', () => {
    setAppearance({ terminalBackground: '#ffffff', terminalText: '#1f2328' });
    const pale = styleForAttr(intern(rgb(0xdddddd), null, 0))!;
    expect(contrast(String(pale.color), '#ffffff')).toBeGreaterThanOrEqual(3.6);
    const bar = styleForAttr(intern(null, rgb(0x1f3d2b), 0))!;
    expect(contrast(String(bar.backgroundColor), '#ffffff')).toBeLessThan(2);
    setAppearance({ adaptColors: false });
    expect(styleForAttr(intern(rgb(0xdddddd), null, 0))).toEqual({ color: '#dddddd' });
  });

  it('takes bold from the weight for a system font with one family', () => {
    setAppearance({ ...DEFAULT_APPEARANCE, font: 'system' });
    expect(styleForAttr(intern(null, null, FLAG_BOLD))).toMatchObject({ fontFamily: 'Menlo-Bold' });
  });

  it('picks readable text for a background the theme\'s text does not read on, unless the text was chosen', () => {
    setAppearance({ terminalBackground: '#ffffff' });
    expect(terminalColors().fg).toBe('#1f2328');
    setAppearance({ terminalText: '#f8f8f2' });
    expect(terminalColors().fg).toBe('#f8f8f2');
  });

  it('mixes a colour toward black until it reads', () => {
    expect(readable('#000000', '#ffffff', 4.5)).toBe('#000000');
    expect(contrast(readable('#ffff00', '#ffffff', 4.5), '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });
});
