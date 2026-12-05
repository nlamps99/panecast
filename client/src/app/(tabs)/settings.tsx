import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AboutSection } from '../../ui/settings/AboutSection';
import { UpdateSection } from '../../ui/settings/UpdateSection';
import { useAppState } from '../../state/hooks';
import { ComputerSection } from '../../ui/settings/ComputerSection';
import { NotificationSection } from '../../ui/settings/NotificationSection';
import { TerminalSection } from '../../ui/settings/TerminalSection';
import { TransportPicker } from '../../ui/settings/TransportPicker';
import { DiagnosticSection } from '../../ui/settings/DiagnosticSection';
import { KeyboardProfileSection } from '../../ui/settings/KeyboardProfileSection';
import { activeTheme, colors } from '../../ui/theme';
import { StatusBarScrim } from '../../ui/StatusBarScrim';
import { router } from 'expo-router';
import { ActionRow, Section } from '../../ui/settings/Section';

/** Each section is its own component so features can grow independently. */
export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const { machine, account } = useAppState();
  const computer = machine?.mode === 'relay' ? machine.computer : null;
  return (
    <View style={styles.screen}>
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 12, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }]}
    >
      <Text style={styles.title}>设置</Text>
      <Section title="账号"><ActionRow label={account ? `${account.user.username} · 管理账号与电脑` : '登录账号，同步电脑列表'} divided={false} onPress={() => router.push('/account')} /></Section>
      <ComputerSection />
      {computer ? <TransportPicker computerId={computer.id} /> : null}
      <Section title="外观"><ActionRow label={`主题「${activeTheme.name}」· 颜色、字体、字号`} divided={false} onPress={() => router.push('/appearance')} /></Section>
      <TerminalSection />
      <KeyboardProfileSection />
      <NotificationSection />
      <DiagnosticSection key={computer?.id ?? 'demo'} />
      <UpdateSection />
      <AboutSection />
    </ScrollView>
    {/* The list scrolls under the status bar; keep the clock off the text. */}
    <StatusBarScrim />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { paddingBottom: 24, gap: 22 },
  title: { color: colors.ink, fontSize: 28, fontWeight: '700' },
});
