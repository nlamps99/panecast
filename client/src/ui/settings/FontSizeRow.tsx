import { Text, View } from 'react-native';

import { desktopBridge } from '../../platform/desktop';
import { FONT_SIZE_MAX, FONT_SIZE_MIN, setPrefs, usePrefs } from '../../state/prefs';
import { shortcutLabel } from '../desktopShell';
import { desktopTerminalSize, zoomDesktopTerminal } from '../terminalZoom';
import { Stepper, settingsStyles as s } from './Section';

/** The terminal text size this device draws now: the Mac app's own (fitted or zoomed), else the preference. */
export function useTerminalFontSize(): number {
  const prefs = usePrefs();
  return desktopBridge() !== null ? desktopTerminalSize(prefs) : prefs.fontSize;
}

export function fontSizeFootnote(): string {
  return desktopBridge() !== null
    ? `也可以用 ${shortcutLabel('=')} / ${shortcutLabel('-')} 调整字号，${shortcutLabel('0')} 恢复为适应窗口。`
    : '也可以在终端上双指捏合调整字号。';
}

/** 字号 with A− / A+. The Mac app steps the size on screen (⌘= / ⌘-), a phone its preference. */
export function FontSizeRow() {
  const prefs = usePrefs();
  const desktop = desktopBridge() !== null;
  const size = useTerminalFontSize();
  const step = (delta: 1 | -1) => (desktop ? zoomDesktopTerminal(delta) : setPrefs({ fontSize: prefs.fontSize + delta }));
  return <View style={s.row}>
    <Text style={[s.rowTitle, s.grow]}>字号</Text>
    <Text style={s.rowValue}>{size} pt</Text>
    <Stepper label="A−" a11y="缩小字号" disabled={size <= FONT_SIZE_MIN} onPress={() => step(-1)} />
    <Stepper label="A+" a11y="放大字号" disabled={size >= FONT_SIZE_MAX} onPress={() => step(1)} />
  </View>;
}
