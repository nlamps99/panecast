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
import { NavRow, Section } from '../../ui/settings/Section';

/** Each section is its own component so features can grow independently. */
export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const { machine, account } = useAppState();
  const computer = machine?.mode === 'relay' ? machine.computer : null;
  const initials = account?.user.username ? account.user.username.slice(0, 2).toUpperCase() : undefined;
  return (
    <View style={styles.screen}>
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingTop: insets.top + 12, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }]}
      showsVerticalScrollIndicator={false}
    >
      <Text style={styles.title}>设置</Text>
      <Section>
        <NavRow
          icon={initials ? undefined : 'person'}
          initials={initials}
          tint="blue"
          title={account ? account.user.username : '账号与多端同步'}
          detail={account ? '管理已绑定电脑与登录状态' : '登录同一账号，电脑自动出现在列表'}
          value={account ? '已登录' : '去登录'}
          onPress={() => router.push('/account')}
        />
        <NavRow
          icon="palette"
          tint="purple"
          title="外观与主题"
          detail="整体配色、终端等宽字体与对话字号"
          value={activeTheme.name}
          divided
          onPress={() => router.push('/appearance')}
        />
      </Section>
      <ComputerSection />
      {computer ? <TransportPicker computerId={computer.id} /> : null}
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
  content: { paddingBottom: 28, gap: 20 },
  title: { color: colors.ink, fontSize: 30, fontWeight: '700', letterSpacing: -0.5 },
});
