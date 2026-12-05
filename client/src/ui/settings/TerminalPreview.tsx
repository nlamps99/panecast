import { StyleSheet, Text, View, type TextStyle } from 'react-native';

import { intern, FLAG_DIM, type Attr, type Color } from '../../terminal/ansi';
import { styleForAttr, terminalColors } from '../../terminal/palette';
import type { Appearance } from '../../state/appearance';

const ansi = (value: number): Color => ({ kind: 'index', value });
const rgb = (value: number): Color => ({ kind: 'rgb', value });
type Run = [string, Attr | null];

/**
 * A few lines as Claude Code and git print them: ANSI colours, a grey
 * truecolour note, dark diff bars and the cursor. Drawn with the terminal's
 * own styles, so it shows exactly what the terminal will.
 */
const SAMPLE: Run[][] = [
  [['~/code/panecast', intern(ansi(4), null, 0)], [' $ git diff --stat', null]],
  [['⏺ ', intern(ansi(2), null, 0)], ['已修改 3 个文件，加了外观设置', null]],
  [['+ const theme = themeById(id);', intern(ansi(2), rgb(0x1f3d2b), 0)]],
  [['- const theme = NIGHT;', intern(ansi(1), rgb(0x4a1f24), 0)]],
  [['✓ 1035 项测试通过', intern(rgb(0x999999), null, 0)], ['  ', null], ['ctrl+o 展开', intern(null, null, FLAG_DIM)]],
  [['提示：', intern(ansi(3), null, 0)], ['颜色和字体改了马上生效', null]],
  [['> ', null]],
];

export function TerminalPreview({ appearance, fontSize }: { appearance: Appearance; fontSize: number }) {
  // `appearance` changes with every setting; the terminal's colours are read again for it.
  void appearance;
  const tint = terminalColors();
  const lineHeight = Math.round(fontSize * appearance.lineHeight);
  const base: TextStyle = { fontFamily: tint.font.mono, fontSize, lineHeight, color: tint.fg };
  return <View style={[s.frame, { backgroundColor: tint.bg }]} accessibilityLabel="终端外观预览" accessible>
    {SAMPLE.map((runs, row) => <Text key={row} style={base} numberOfLines={1}>
      {runs.map(([text, attr], index) => <Text key={index} style={attr ? styleForAttr(attr) : undefined}>{text}</Text>)}
      {row === SAMPLE.length - 1 ? <Text style={{ backgroundColor: tint.fg, color: tint.bg }}> </Text> : null}
    </Text>)}
  </View>;
}

const s = StyleSheet.create({
  frame: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, overflow: 'hidden' },
});
