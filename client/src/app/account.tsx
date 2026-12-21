import { router, useCanGoBack } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Alert } from '../platform/alert';
import { appStore } from '../state/appStore';
import { useAppState } from '../state/hooks';
import { storageSupported } from '../state/pairingStorage';
import { Icon } from '../ui/Icon';
import { SettingsTile } from '../ui/settings/Section';
import { colors } from '../ui/theme';
import { SignedOutNotice } from '../ui/SignedOutNotice';
import { desktopBridge } from '../platform/desktop';

const DEFAULT_SERVER = process.env.EXPO_PUBLIC_ACCOUNT_SERVER ?? 'https://panecast.drinklake.com/cmux-remote';

function serverHost(url: string): string {
  return url.trim().replace(/^https?:\/\//i, '').split(/[/?#]/)[0] || url;
}

export default function AccountScreen() {
  const insets = useSafeAreaInsets();
  const canGoBack = useCanGoBack();
  const { account, accountError, computers } = useAppState();
  const [server, setServer] = useState(computers.computers[0]?.broker.serverUrl ?? DEFAULT_SERVER);
  // Most people use the default server; a self-hosted one is behind 自定义服务器.
  const [customServer, setCustomServer] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [register, setRegister] = useState(false);
  const [manage, setManage] = useState<'password' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!account) return;
    const interval = setInterval(() => { void appStore.refreshAccount().catch(() => {}); }, 15_000);
    return () => clearInterval(interval);
  }, [account]);
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(null); setNotice(null);
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : '操作失败，请重试。'); }
    finally { setBusy(false); }
  };
  const login = () => void run(async () => {
    if (register && password !== confirmation) throw new Error('两次输入的密码不一致。');
    await appStore.login(server, username, password, register);
    setPassword(''); setConfirmation('');
  });
  const close = () => { if (canGoBack) router.back(); else router.replace('/pair'); };
  const bound = computers.computers.filter((c) => c.accountId === account?.user.id && c.accountId);
  const local = computers.computers.filter((c) => !c.accountId && c.broker.serverUrl === account?.serverUrl);

  return <KeyboardAvoidingView style={s.screen} behavior="padding">
    <ScrollView contentContainerStyle={[s.content, { paddingTop: insets.top + 16, paddingBottom: insets.bottom + 28 }]} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
      <View style={s.header}>
        <Pressable onPress={close} hitSlop={8} style={s.backCircle} accessibilityRole="button" accessibilityLabel="返回">
          <Icon name="back" size={16} color={colors.ink} />
        </Pressable>
        <Text style={s.title}>账号与电脑</Text>
        <View style={{ width: 36 }} />
      </View>
      {!storageSupported ? <Text style={s.detail}>请在 Panecast 手机或桌面 App 中登录。</Text> : account ? <>
        <View style={s.profileCard}>
          <SettingsTile initials={account.user.username.slice(0, 2).toUpperCase()} tint="blue" size={46} />
          <View style={s.profileTextCol}>
            <Text style={s.heading} numberOfLines={1}>{account.user.username}</Text>
            <Text selectable style={s.serverBadge} numberOfLines={1}>{serverHost(account.serverUrl)}</Text>
            <Text style={s.mutedText}>在其他设备登录同一账号即可自动发现下列电脑</Text>
          </View>
        </View>
        <View style={s.sectionHeader}>
          <Text style={s.sectionLabel}>我的电脑</Text>
          <Pressable disabled={busy} onPress={() => void run(() => appStore.refreshAccount())} style={s.smallPill} accessibilityRole="button">
            <Text style={s.smallPillText}>刷新</Text>
          </Pressable>
        </View>
        {bound.length === 0 ? (
          <View style={s.card}>
            <Text style={s.detail}>还没有绑定电脑。你可以添加新配对链接，或将下方已配对的本机电脑绑定到账号。</Text>
          </View>
        ) : bound.map((computer) => (
          <View key={computer.id} style={s.computerCard}>
            <View style={s.computerRow}>
              <SettingsTile icon="computer" tint={computer.online ? 'green' : 'graphite'} size={36} />
              <View style={s.profileTextCol}>
                <Text style={s.heading} numberOfLines={1}>{computer.name}</Text>
                <View style={s.onlineRow}>
                  <View style={[s.statusDot, { backgroundColor: computer.online ? colors.green : colors.muted }]} />
                  <Text style={{ color: computer.online ? colors.green : colors.muted, fontSize: 12.5, fontWeight: '600' }}>
                    {computer.online ? '在线' : '离线'}
                  </Text>
                </View>
              </View>
              <Pressable
                disabled={busy}
                onPress={() => void run(async () => { await appStore.select(computer.id); router.replace('/'); })}
                style={[s.connectPill, busy && { opacity: 0.45 }]}
                accessibilityRole="button"
              >
                <Text style={s.connectPillText}>连接</Text>
              </Pressable>
            </View>
          </View>
        ))}
        <Action label="添加新电脑" disabled={busy} onPress={() => router.push('/pair')} primary />
        {local.map((computer) => (
          <View key={computer.id} style={s.card}>
            <Text style={s.heading}>{computer.name}</Text>
            <Text style={s.detail}>这台电脑目前只在本机配对，绑定后可在其他设备同步访问。</Text>
            <Action label="绑定到当前账号" disabled={busy} onPress={() => void run(() => appStore.bindExisting(computer.id))} />
          </View>
        ))}
        <View style={s.row}>
          <Action label="修改密码" onPress={() => { setManage('password'); setPassword(''); }} disabled={busy} />
          <Action label="退出登录" disabled={busy} onPress={() => Alert.alert(
            '退出登录？',
            `${desktopBridge() ? '这个 App 里' : '这台手机上'}会移除这个账号的${bound.length ? ` ${bound.length} 台` : ''}电脑，以及它们的收件箱、常用输入、快捷键配置和缓存。电脑上的内容不受影响，重新登录后电脑会回来。`,
            [{ text: '取消', style: 'cancel' }, { text: '退出登录', style: 'destructive', onPress: () => void run(() => appStore.logout()) }],
          )} />
          <Action label="删除账号" destructive onPress={() => { setManage('delete'); setPassword(''); }} disabled={busy} />
        </View>
        {manage ? <View style={s.card}>
          <Text style={s.heading}>{manage === 'password' ? '修改密码' : '删除账号'}</Text>
          <Text style={s.detail}>{manage === 'password' ? '修改后，其他设备需要重新登录。' : '账号和绑定关系将永久删除，电脑上的文件和程序会保留。'}</Text>
          <Field label="当前密码" value={password} onChangeText={setPassword} secure autofill="password" />
          {manage === 'password' ? <Field label="新密码（至少 12 个字符）" value={newPassword} onChangeText={setNewPassword} secure autofill="newPassword" /> : null}
          <Action label={manage === 'password' ? '保存新密码' : '永久删除账号'} destructive={manage === 'delete'} primary={manage === 'password'} disabled={busy || !password} onPress={() => {
            if (manage === 'password') void run(async () => { await appStore.changePassword(password, newPassword); setManage(null); setPassword(''); setNewPassword(''); setNotice('密码已修改。'); });
            else Alert.alert('永久删除账号？', '删除后无法恢复，需要重新注册和绑定电脑。', [{ text: '取消', style: 'cancel' }, { text: '删除', style: 'destructive', onPress: () => void run(async () => { await appStore.deleteAccount(password); setManage(null); setPassword(''); }) }]);
          }} />
          <Action label="取消" onPress={() => { setManage(null); setPassword(''); setNewPassword(''); }} />
        </View> : null}
      </> : <>
        <SignedOutNotice signIn={false} />
        <View style={s.card}>
          <Text style={s.heading}>{register ? '创建 Panecast 账号' : '登录 Panecast 账号'}</Text>
          <Text style={s.detail}>登录电脑上运行 panecast setup 使用的账号，电脑会自动出现在列表里。</Text>
          <Field label="用户名" value={username} onChangeText={setUsername} placeholder="字母、数字、点、下划线或短横线" autofill="username" />
          <Field label={register ? '密码（至少 12 个字符）' : '密码'} value={password} onChangeText={setPassword} secure autofill={register ? 'newPassword' : 'password'} />
          {register ? <Field label="再次输入密码" value={confirmation} onChangeText={setConfirmation} secure autofill="newPassword" /> : null}
          {customServer ? <>
            <Field label="服务器地址" value={server} onChangeText={setServer} placeholder="https://你的服务器" />
            <Text style={s.mutedText}>自建中继服务时才需要修改，填写配对链接里的服务器地址。</Text>
          </> : <Pressable accessibilityRole="button" onPress={() => setCustomServer(true)} style={s.serverRow} accessibilityHint="改用自己搭的服务器">
            <Text style={s.mutedText}>服务器：{serverHost(server)}</Text><Text style={s.link}>自定义服务器</Text>
          </Pressable>}
          <Action label={register ? '创建账号' : '登录'} disabled={busy || !server.trim() || !username.trim() || !password} onPress={login} primary />
        </View>
        <Action label={register ? '已有账号？去登录' : '还没有账号？去注册'} disabled={busy} onPress={() => { setRegister(!register); setError(null); }} />
      </>}
      {busy ? <ActivityIndicator color={colors.inkDim} /> : null}
      {error || accountError ? <Text accessibilityRole="alert" style={s.error}>{error ?? accountError}</Text> : null}
      {notice ? <Text style={s.detail}>{notice}</Text> : null}
    </ScrollView>
  </KeyboardAvoidingView>;
}
type Autofill = 'username' | 'password' | 'newPassword';
const AUTOCOMPLETE = { username: 'username', password: 'current-password', newPassword: 'new-password' } as const;

/** `autofill` lets iOS and Android offer saved passwords and suggest strong new ones. */
function Field({ label, value, onChangeText, secure = false, placeholder, autofill }: { label: string; value: string; onChangeText(value: string): void; secure?: boolean; placeholder?: string; autofill?: Autofill }) {
  return <View style={s.field}><Text style={s.fieldLabel}>{label}</Text><TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} secureTextEntry={secure} autoCapitalize="none" autoCorrect={false} placeholder={placeholder} placeholderTextColor={colors.muted} style={s.input} maxLength={secure ? 256 : 512}
    textContentType={autofill ?? 'none'} autoComplete={autofill ? AUTOCOMPLETE[autofill] : 'off'} /></View>;
}
function Action({ label, onPress, disabled = false, primary = false, destructive = false }: { label: string; onPress(): void; disabled?: boolean; primary?: boolean; destructive?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        primary && s.primary,
        destructive && !primary && s.destructiveBtn,
        disabled && { opacity: 0.42 },
        pressed && { opacity: 0.75 },
      ]}
    >
      <Text style={[s.buttonText, primary && { color: colors.canvas, fontWeight: '700' }, destructive && { color: colors.red }]}>{label}</Text>
    </Pressable>
  );
}
const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 18, gap: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 4 },
  backCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  title: { color: colors.ink, fontSize: 22, fontWeight: '700', letterSpacing: -0.3 },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: colors.surface,
    padding: 16,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  profileTextCol: { flex: 1, minWidth: 0, gap: 3 },
  serverBadge: { color: colors.inkDim, fontSize: 12.5, fontWeight: '500' },
  mutedText: { color: colors.muted, fontSize: 12.5, lineHeight: 18 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4, marginTop: 4 },
  sectionLabel: { color: colors.inkDim, fontSize: 13.5, fontWeight: '600' },
  smallPill: { height: 30, paddingHorizontal: 12, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceRaised },
  smallPillText: { color: colors.ink, fontSize: 12.5, fontWeight: '600' },
  computerCard: {
    backgroundColor: colors.surface,
    padding: 14,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  computerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  onlineRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  connectPill: { height: 34, paddingHorizontal: 16, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.ink },
  connectPillText: { color: colors.canvas, fontSize: 13.5, fontWeight: '700' },
  heading: { color: colors.ink, fontSize: 17, fontWeight: '700', flexShrink: 1 },
  detail: { color: colors.inkDim, fontSize: 13.5, lineHeight: 20 },
  card: {
    backgroundColor: colors.surface,
    padding: 18,
    borderRadius: 20,
    gap: 13,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  field: { gap: 6 },
  fieldLabel: { color: colors.inkDim, fontSize: 13, fontWeight: '600', paddingHorizontal: 2 },
  input: {
    color: colors.ink,
    backgroundColor: colors.surfaceSunken,
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 48,
    fontSize: 15.5,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  button: {
    height: 46,
    paddingHorizontal: 18,
    borderRadius: 23,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  primary: { backgroundColor: colors.ink, borderColor: colors.ink },
  destructiveBtn: { backgroundColor: 'rgba(248, 113, 113, 0.12)', borderColor: 'rgba(248, 113, 113, 0.3)' },
  buttonText: { color: colors.ink, fontSize: 15, fontWeight: '600' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  error: { color: colors.red, fontSize: 13.5, lineHeight: 20, paddingHorizontal: 4 },
  serverRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 38 },
  link: { color: colors.ink, fontSize: 13, fontWeight: '600' },
});
