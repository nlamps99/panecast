import { router, useCanGoBack } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, useWindowDimensions, type DimensionValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { desktopBridge } from '../platform/desktop';
import { reloadApp } from '../platform/reload';
import { CHAT_SCALES, DEFAULT_APPEARANCE, LINE_HEIGHTS, setAppearance, useAppearance } from '../state/appearance';
import { terminalColors } from '../terminal/palette';
import { FontSizeRow, fontSizeFootnote, useTerminalFontSize } from '../ui/settings/FontSizeRow';
import { Section, settingsStyles } from '../ui/settings/Section';
import { TerminalPreview } from '../ui/settings/TerminalPreview';
import { StatusBarScrim } from '../ui/StatusBarScrim';
import { activeTheme, colors, fonts, systemMonoAvailable } from '../ui/theme';
import { contrast, normalizeHex, THEMES, type Theme } from '../ui/themes';

const BACKGROUNDS = ['#000000', '#16161e', '#1a1b26', '#1e1e1e', '#282a36', '#002b36', '#2e3440', '#ffffff', '#fdf6e3', '#f6efde', '#c7edcc', '#e8f0fb'];
const TEXTS = ['#ffffff', '#f1f2f8', '#d4d4d4', '#c0caf5', '#93a1a1', '#9ece6a', '#ffb000', '#000000', '#1f2328', '#3b3228', '#1e3322', '#073642'];

/** Themes for the whole app, then the terminal's text and colours, which change live. */
export default function AppearanceScreen() {
  const insets = useSafeAreaInsets();
  const canGoBack = useCanGoBack();
  const appearance = useAppearance();
  const { width } = useWindowDimensions();
  const [switching, setSwitching] = useState<string | null>(null);
  const [themeError, setThemeError] = useState<string | null>(null);
  const size = useTerminalFontSize();
  const close = () => { if (canGoBack) router.back(); else router.replace('/settings'); };
  const columns = width >= 700 ? 3 : 2;

  const chooseTheme = (theme: Theme) => {
    if (switching) return;
    setThemeError(null);
    // The running theme again: only the saved choice may differ (a reload that failed).
    if (theme.id === activeTheme.id) { setAppearance({ theme: theme.id }); return; }
    // Custom terminal colours were picked against the old theme.
    if (!setAppearance({ theme: theme.id, terminalBackground: null, terminalText: null })) {
      setAppearance({ theme: activeTheme.id });
      setThemeError('没能保存主题，这台设备上的设置存不下来。');
      return;
    }
    setSwitching(theme.name);
    // The Mac app's window takes the new colour at once, so the reload does not flash the old one.
    void desktopBridge()?.setWindowBackground?.(theme.colors.canvas).catch(() => {});
    // Let the "switching" note paint before the reload.
    setTimeout(() => {
      void reloadApp('切换主题').catch(() => {
        setAppearance({ theme: activeTheme.id });
        void desktopBridge()?.setWindowBackground?.(colors.canvas).catch(() => {});
        setSwitching(null);
        setThemeError('没能重新载入界面，主题没有切换。请稍后再试，或关掉 App 再打开。');
      });
    }, 120);
  };

  const tint = terminalColors(appearance);
  const ratio = contrast(tint.fg, tint.bg);
  const customized = appearance.terminalBackground !== null || appearance.terminalText !== null || appearance.lineHeight !== DEFAULT_APPEARANCE.lineHeight
    || appearance.font !== DEFAULT_APPEARANCE.font || appearance.adaptColors !== DEFAULT_APPEARANCE.adaptColors || appearance.chatScale !== DEFAULT_APPEARANCE.chatScale;

  return <View style={s.screen}>
    <ScrollView contentContainerStyle={[s.content, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 24, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }]}>
      <View style={s.header}>
        <Text style={s.title} accessibilityRole="header">外观与主题</Text>
        <Pressable onPress={close} hitSlop={8} style={({ pressed }) => [s.donePill, pressed && s.pressed]} accessibilityRole="button" accessibilityLabel="返回设置">
          <Text style={s.back}>完成</Text>
        </Pressable>
      </View>

      <TerminalPreview appearance={appearance} fontSize={size} />

      <Section title="主题" footnote={themeError ?? (switching ? `正在切换到「${switching}」…` : '主题决定整个 App 的配色。切换时界面会重新载入一下，连接会自动恢复。')}>
        <View style={s.themes} accessibilityRole="radiogroup" accessibilityLabel="主题">
          {THEMES.map((theme) => <ThemeCard key={theme.id} theme={theme} selected={theme.id === activeTheme.id} width={`${100 / columns - 2}%` as DimensionValue} onPress={() => chooseTheme(theme)} />)}
        </View>
      </Section>

      <Section title="终端文字" footnote={fontSizeFootnote()}>
        <FontSizeRow />
        {systemMonoAvailable() ? <ChoiceRow title="字体" value={appearance.font} options={[{ value: 'geist', label: 'Geist Mono' }, { value: 'system', label: '系统等宽' }]} onChange={(font) => setAppearance({ font })} /> : null}
        <ChoiceRow title="行距" value={appearance.lineHeight} options={LINE_HEIGHTS} onChange={(lineHeight) => setAppearance({ lineHeight })} />
      </Section>

      <Section title="终端颜色" footnote={ratio < 4.5 ? `当前文字和背景的对比度是 ${ratio.toFixed(1)}，有点低，可能看不清。` : '不选就跟随主题。'}>
        <ColorRow title="背景" value={appearance.terminalBackground} themeValue={activeTheme.terminalBackground} swatches={BACKGROUNDS} onChange={(terminalBackground) => setAppearance({ terminalBackground })} />
        <ColorRow title="文字" value={appearance.terminalText} themeValue={tint.fg} automatic={tint.fg !== activeTheme.colors.terminalText} swatches={TEXTS} onChange={(terminalText) => setAppearance({ terminalText })} />
        <View style={[settingsStyles.row, settingsStyles.divided]}>
          <View style={settingsStyles.rowText}>
            <Text style={settingsStyles.rowTitle}>浅色背景自动调色</Text>
            <Text style={settingsStyles.rowDetail}>Claude Code、git 等程序按深色终端配色，浅色背景上会出现很淡的字和黑色色块；打开后自动调成看得清的颜色</Text>
          </View>
          <Switch value={appearance.adaptColors} onValueChange={(adaptColors) => { setAppearance({ adaptColors }); }}
            trackColor={{ false: colors.divider, true: colors.green }} ios_backgroundColor={colors.divider} accessibilityLabel="浅色背景自动调色" />
        </View>
      </Section>

      <Section title="对话模式">
        <ChoiceRow title="文字大小" value={appearance.chatScale} options={CHAT_SCALES} onChange={(chatScale) => setAppearance({ chatScale })} divided={false} />
      </Section>

      {customized ? <Pressable onPress={() => setAppearance({ ...DEFAULT_APPEARANCE, theme: appearance.theme })} style={({ pressed }) => [s.reset, pressed && settingsStyles.pressed]} accessibilityRole="button">
        <Text style={s.resetText}>恢复终端和对话的默认外观</Text>
      </Pressable> : null}
    </ScrollView>
    {/* The page scrolls under the status bar; keep the clock off the text. */}
    <StatusBarScrim />
  </View>;
}

/** A theme as a small screen: its page, a card and a few terminal lines in its colours. */
function ThemeCard({ theme, selected, width, onPress }: { theme: Theme; selected: boolean; width: DimensionValue; onPress(): void }) {
  const c = theme.colors;
  return <Pressable onPress={onPress} style={({ pressed }) => [s.card, { width, backgroundColor: c.canvas, borderColor: selected ? colors.green : c.divider }, selected && s.cardSelected, pressed && s.pressed]}
    accessibilityRole="radio" accessibilityLabel={`主题：${theme.name}，${theme.description}`} aria-checked={selected} accessibilityState={{ selected }}>
    <View style={[s.cardTerminal, { backgroundColor: theme.terminalBackground, borderColor: c.divider }]}>
      <Text style={[s.cardCode, { color: theme.ansi[4] }]} numberOfLines={1}>~/app <Text style={{ color: c.terminalText }}>$ ls</Text></Text>
      <Text style={[s.cardCode, { color: theme.ansi[2] }]} numberOfLines={1}>✓ <Text style={{ color: c.terminalText }}>已完成</Text></Text>
      <Text style={[s.cardCode, { color: theme.ansi[1] }]} numberOfLines={1}>✗ <Text style={{ color: theme.ansi[3] }}>警告</Text></Text>
    </View>
    <View style={s.cardText}>
      <View style={s.cardTitleRow}>
        <Text style={[s.cardName, { color: c.ink }]}>{theme.name}</Text>
        {selected ? <Text style={[s.cardCheck, { color: c.green }]}>✓ 使用中</Text> : null}
      </View>
      <Text style={[s.cardDetail, { color: c.muted }]} numberOfLines={2}>{theme.description}</Text>
    </View>
  </Pressable>;
}

function ChoiceRow<T extends string | number>({ title, value, options, onChange, divided = true }: { title: string; value: T; options: readonly { value: T; label: string }[]; onChange(value: T): void; divided?: boolean }) {
  return <View style={[settingsStyles.row, divided && settingsStyles.divided, s.choiceRow]}>
    <Text style={settingsStyles.rowTitle}>{title}</Text>
    <View style={s.segment} accessibilityRole="radiogroup">
      {options.map((option) => {
        const selected = option.value === value;
        return <Pressable key={String(option.value)} onPress={() => onChange(option.value)} style={[s.segmentItem, selected && s.segmentSelected]}
          accessibilityRole="radio" aria-checked={selected} accessibilityLabel={`${title}：${option.label}`}>
          <Text style={[s.segmentText, selected && s.segmentTextSelected]}>{option.label}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

/** 跟随主题, a row of colours, and a hex field for any other. */
function ColorRow({ title, value, themeValue, automatic = false, swatches, onChange }: { title: string; value: string | null; themeValue: string; automatic?: boolean; swatches: string[]; onChange(value: string | null): void }) {
  const [draft, setDraft] = useState('');
  const typed = normalizeHex(draft);
  const apply = () => { if (typed) { onChange(typed); setDraft(''); } };
  return <View style={[settingsStyles.row, settingsStyles.divided, s.colorRow]}>
    <View style={s.colorHeader}>
      <Text style={settingsStyles.rowTitle}>{title}</Text>
      <Text style={settingsStyles.rowValue}>{value ?? (automatic ? `自动（配合背景）${themeValue}` : `跟随主题 ${themeValue}`)}</Text>
    </View>
    <View style={s.swatches} accessibilityRole="radiogroup" accessibilityLabel={title}>
      <Pressable onPress={() => onChange(null)} style={[s.follow, value === null && s.swatchSelected]} accessibilityRole="radio" aria-checked={value === null} accessibilityLabel={`${title}：跟随主题`}>
        <View style={[s.followDot, { backgroundColor: themeValue }]} />
        <Text style={s.followText}>主题</Text>
      </Pressable>
      {swatches.map((hex) => <Pressable key={hex} onPress={() => onChange(hex)} style={[s.swatch, { backgroundColor: hex }, value === hex && s.swatchSelected]}
        accessibilityRole="radio" aria-checked={value === hex} accessibilityLabel={`${title}：${hex}`} />)}
    </View>
    <View style={s.hexRow}>
      <TextInput value={draft} onChangeText={setDraft} onSubmitEditing={apply} placeholder="自定义，如 #1e1e2e" placeholderTextColor={colors.muted}
        autoCapitalize="none" autoCorrect={false} maxLength={7} style={s.hex} accessibilityLabel={`${title}的自定义颜色`} returnKeyType="done" />
      <Pressable onPress={apply} disabled={!typed} style={[s.hexApply, !typed && s.dim]} accessibilityRole="button" accessibilityLabel={`使用自定义${title}颜色`}>
        {typed ? <View style={[s.followDot, { backgroundColor: typed }]} /> : null}
        <Text style={s.hexApplyText}>使用</Text>
      </Pressable>
    </View>
  </View>;
}


const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { gap: 20 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { color: colors.ink, fontSize: 30, fontWeight: '700', letterSpacing: -0.5 },
  donePill: {
    height: 34,
    paddingHorizontal: 15,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  back: { color: colors.ink, fontSize: 14.5, fontWeight: '700' },
  themes: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12, padding: 12 },
  card: { borderRadius: 16, borderWidth: 1.5, overflow: 'hidden' },
  cardSelected: { borderWidth: 2 },
  pressed: { opacity: 0.72 },
  cardTerminal: { margin: 8, marginBottom: 0, padding: 9, borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, gap: 2 },
  cardCode: { fontFamily: fonts.mono, fontSize: 11, lineHeight: 15 },
  cardText: { padding: 10, gap: 2 },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  cardName: { fontSize: 14.5, fontWeight: '700' },
  cardCheck: { fontSize: 11, fontWeight: '700' },
  cardDetail: { fontSize: 11.5, lineHeight: 16 },
  choiceRow: { flexWrap: 'wrap', justifyContent: 'space-between' },
  segment: { flexDirection: 'row', padding: 3, borderRadius: 16, backgroundColor: colors.surfaceSunken },
  segmentItem: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 13 },
  segmentSelected: { backgroundColor: colors.surfaceRaised },
  segmentText: { color: colors.muted, fontSize: 13, fontWeight: '500' },
  segmentTextSelected: { color: colors.ink, fontWeight: '700' },
  colorRow: { flexDirection: 'column', alignItems: 'stretch', gap: 10, paddingVertical: 12 },
  colorHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderColor: colors.border },
  swatchSelected: { borderWidth: 3, borderColor: colors.ink },
  follow: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, paddingHorizontal: 10, borderRadius: 15, borderWidth: 1, borderColor: colors.border },
  followDot: { width: 14, height: 14, borderRadius: 7, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  followText: { color: colors.ink, fontSize: 12, fontWeight: '600' },
  hexRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  hex: { flex: 1, height: 38, paddingHorizontal: 12, borderRadius: 14, backgroundColor: colors.surfaceSunken, color: colors.ink, fontSize: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider },
  hexApply: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingHorizontal: 14, borderRadius: 19, backgroundColor: colors.surfaceRaised },
  hexApplyText: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  dim: { opacity: 0.45 },
  reset: { alignItems: 'center', paddingVertical: 15, borderRadius: 18, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider },
  resetText: { color: colors.red, fontSize: 15, fontWeight: '600' },
});
