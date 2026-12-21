import { Switch, Text, View, useWindowDimensions } from 'react-native';

import {
  HISTORY_LINES_MAX,
  HISTORY_LINES_MIN,
  HISTORY_LINES_STEP,
  setPrefs,
  usePrefs,
} from '../../state/prefs';
import { colors } from '../theme';
import { desktopBridge } from '../../platform/desktop';
import { Section, Stepper, settingsStyles as s } from './Section';

/** Terminal display and input preferences. */
export function TerminalSection() {
  const prefs = usePrefs();
  const { historyLines, keyHaptics, extraKeyRow, terminalWrap, tabletSidebar } = prefs;
  const { width, height } = useWindowDimensions();
  const desktop = desktopBridge() !== null;
  // The split view needs a tablet-sized screen (see TerminalScreen), so a phone never uses it.
  const canSplit = desktop || Math.min(width, height) >= 600;
  return (
    <Section title="终端" icon="terminal" tint="graphite" footnote="字号、字体、行距和颜色在「外观与主题」里设置。">
      <View style={s.row}>
        <View style={s.rowText}>
          <Text style={s.rowTitle}>实时行数</Text>
          <Text style={s.rowDetail}>实时刷新的行数，更早的内容往上滑时加载</Text>
        </View>
        <Text style={s.rowValue}>{historyLines} 行</Text>
        <Stepper
          label="−"
          a11y={`减少到 ${historyLines - HISTORY_LINES_STEP} 行`}
          disabled={historyLines <= HISTORY_LINES_MIN}
          onPress={() => setPrefs({ historyLines: historyLines - HISTORY_LINES_STEP })}
        />
        <Stepper
          label="+"
          a11y={`增加到 ${historyLines + HISTORY_LINES_STEP} 行`}
          disabled={historyLines >= HISTORY_LINES_MAX}
          onPress={() => setPrefs({ historyLines: historyLines + HISTORY_LINES_STEP })}
        />
      </View>
      <SwitchRow title="按键震动" value={keyHaptics} onChange={(value) => setPrefs({ keyHaptics: value })} />
      <SwitchRow title="自动折行" detail="关闭后保留原始列宽，左右滑动查看表格和终端界面" value={desktop ? prefs.desktopTerminalWrap : terminalWrap} onChange={(value) => setPrefs(desktop ? { desktopTerminalWrap: value } : { terminalWrap: value })} />
      {canSplit ? <SwitchRow title="宽屏工作区侧栏" detail="宽度足够时并排显示工作区和终端；缩小窗口后自动收起" value={tabletSidebar} onChange={(value) => setPrefs({ tabletSidebar: value })} /> : null}
      <SwitchRow
        title="第二排按键"
        detail="ctrl、/ | ~ - _ `、翻页、行首行尾。点一下 ctrl，下一个键就带 Ctrl 发送"
        value={extraKeyRow}
        onChange={(value) => setPrefs({ extraKeyRow: value })}
      />
    </Section>
  );
}

function SwitchRow({
  title,
  detail,
  value,
  onChange,
}: {
  title: string;
  detail?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <View style={[s.row, s.divided]}>
      <View style={s.rowText}>
        <Text style={s.rowTitle}>{title}</Text>
        {detail ? <Text style={s.rowDetail}>{detail}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onChange}
        trackColor={{ false: colors.divider, true: colors.green }}
        ios_backgroundColor={colors.divider}
        accessibilityLabel={title}
      />
    </View>
  );
}
