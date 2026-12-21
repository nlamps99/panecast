import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { Redirect, router, useCanGoBack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { appStore, PairingError } from '../state/appStore';
import { useAppState } from '../state/hooks';
import { storageSupported } from '../state/pairingStorage';
import { Icon } from '../ui/Icon';
import { SettingsTile } from '../ui/settings/Section';
import { ConnectionGuide } from '../ui/ConnectionGuide';
import { describePairingInput } from '../ui/pairingInput';
import { SignedOutNotice } from '../ui/SignedOutNotice';
import { colors, fonts } from '../ui/theme';
import { desktopBridge } from '../platform/desktop';

/** Re-scanning a code that just failed is ignored for this long. */
const RETRY_SAME_CODE_MS = 4_000;

/**
 * Two roles. As the only screen in the stack (first run, or the last
 * computer was removed) it replaces itself with the tabs once a computer or
 * the demo is ready. Opened over the tabs (`openPairing`, presented as a
 * modal) it has a close button and closes itself after pairing; the tabs
 * underneath are already on the new computer. `?computer=<id>` re-pairs that
 * computer.
 */
export default function PairScreen() {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const presented = useCanGoBack();
  const { phase, computers } = useAppState();
  const { computer: repairId } = useLocalSearchParams<{ computer?: string }>();
  const repairing = computers.computers.find((c) => c.id === repairId) ?? null;
  const [permission, requestPermission] = useCameraPermissions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const desktop = desktopBridge() !== null;
  // A guest's key cannot be re-scanned; they paste the new one the owner sends.
  const [manual, setManual] = useState(desktop || Boolean(repairing?.share));
  const [manualText, setManualText] = useState('');
  const handling = useRef(false);
  const rejected = useRef<{ data: string; at: number } | null>(null);
  // A modal swiped away mid-pairing must not pop whatever is underneath.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // As the root screen; the tabs guard has already been lifted in the same render.
  if (!presented && phase === 'ready') return <Redirect href="/" />;

  const attempt = async (data: string) => {
    if (handling.current) return;
    handling.current = true;
    setBusy(true);
    setError(null);
    try {
      await appStore.pair(data);
      if (presented && mounted.current) router.back();
    } catch (failure) {
      rejected.current = { data, at: Date.now() };
      setError(failure instanceof PairingError ? failure.message : `配对失败：${String(failure)}`);
    } finally {
      handling.current = false;
      setBusy(false);
    }
  };

  const onScanned = ({ data }: BarcodeScanningResult) => {
    const last = rejected.current;
    if (last && last.data === data && Date.now() - last.at < RETRY_SAME_CODE_MS) return;
    void attempt(data);
  };

  // An iOS modal sheet starts below the status bar; full screen (and Android's modal) needs the inset.
  const paddingTop = (presented && Platform.OS === 'ios' ? 0 : insets.top) + 12;
  const title = repairing ? '重新配对' : presented ? '添加电脑' : '连接电脑';

  if (!storageSupported) {
    return (
      <View style={[styles.screen, { paddingTop, paddingBottom: insets.bottom + 12 }]}>
        <Header title="Panecast" presented={presented} />
        <View style={styles.center}>
          <Text style={styles.body}>请使用 Panecast 手机或桌面 App 连接电脑。</Text>
          {presented ? null : (
            <Pressable onPress={() => appStore.enterDemo()} accessibilityRole="button">
              <Text style={styles.link}>先看看演示</Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  }

  let camera;
  if (!permission) {
    camera = <ActivityIndicator color={colors.muted} />;
  } else if (!permission.granted) {
    camera = (
      <View style={styles.center}>
        <Text style={styles.body}>需要相机权限来扫描电脑上的配对二维码。</Text>
        <Pressable
          style={styles.button}
          // Once denied, iOS never asks again; only the Settings app can turn the camera back on.
          onPress={() => { if (permission.canAskAgain) void requestPermission(); else void Linking.openSettings(); }}
          accessibilityRole="button"
        >
          <Text style={styles.buttonText}>{permission.canAskAgain ? '允许使用相机' : '去设置里打开相机权限'}</Text>
        </Pressable>
      </View>
    );
  } else {
    camera = (
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={busy ? undefined : onScanned}
      />
    );
  }

  // The camera gets about a third of the screen, so a 4.7-inch phone still
  // shows the paste link, the demo and any error without scrolling.
  const cameraSize = Math.round(Math.min(windowWidth - insets.left - insets.right - 40, 700, Math.max(180, windowHeight * 0.36)));
  const recognised = manual ? describePairingInput(manualText) : null;
  let instructions;
  if (repairing?.share) instructions = <>「{repairing.name}」的分享密钥已失效。请向分享给你的人要一把新的密钥，粘贴到下面。</>;
  else if (repairing) instructions = <>「{repairing.name}」的配对已失效。在这台电脑上运行 <Text style={styles.code}>panecast pair</Text>，{desktop ? '粘贴它显示的配对链接。' : '重新扫描它显示的二维码。'}</>;
  else instructions = <>登录和电脑相同的账号，电脑会自动出现。也可以在电脑上运行 <Text style={styles.code}>panecast pair</Text>，{desktop ? '粘贴它显示的配对链接。' : '扫描它显示的二维码。'}</>;

  // Scrolls so the paste field and 配对 stay reachable above the keyboard (both platforms draw edge to edge).
  return (
    <KeyboardAvoidingView style={styles.fill} behavior="padding">
    <ScrollView
      style={styles.fill}
      contentContainerStyle={[styles.screen, { paddingTop, paddingBottom: insets.bottom + 16 }]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      showsVerticalScrollIndicator={false}
    >
      <Header title={title} presented={presented} />
      <SignedOutNotice signIn={false} />
      <Pressable
        style={({ pressed }) => [styles.accountCard, pressed && styles.pressed]}
        onPress={() => router.push('/account')}
        accessibilityRole="button"
      >
        <SettingsTile icon="person" tint="blue" size={38} />
        <View style={styles.accountTextCol}>
          <Text style={styles.accountTitle}>账号登录与电脑管理</Text>
          <Text style={styles.accountSubtitle}>登录与电脑一致的账号，设备自动同步</Text>
        </View>
        <Icon name="forward" size={14} color={colors.muted} />
      </Pressable>

      <Text style={styles.body}>{instructions}</Text>
      {repairing?.share ? null : <ConnectionGuide />}

      {!desktop ? (
        <View style={styles.modeSwitch} accessibilityRole="tablist">
          <Pressable
            onPress={() => { setManual(false); setError(null); }}
            style={[styles.modePill, !manual && styles.modePillActive]}
            accessibilityRole="tab"
            accessibilityState={{ selected: !manual }}
          >
            <Icon name="qrcode" size={14} color={!manual ? colors.ink : colors.muted} />
            <Text style={[styles.modePillText, !manual && styles.modePillTextActive]}>扫码配对</Text>
          </Pressable>
          <Pressable
            onPress={() => { setManual(true); setError(null); }}
            style={[styles.modePill, manual && styles.modePillActive]}
            accessibilityRole="tab"
            accessibilityState={{ selected: manual }}
          >
            <Icon name="key" size={14} color={manual ? colors.ink : colors.muted} />
            <Text style={[styles.modePillText, manual && styles.modePillTextActive]}>粘贴链接或密钥</Text>
          </Pressable>
        </View>
      ) : null}

      {desktop || manual ? null : (
        <View style={[styles.cameraBox, { width: cameraSize, height: cameraSize }]}>
          {camera}
        </View>
      )}
      {manual ? (
        <View style={styles.manualCard}>
          <TextInput
            value={manualText}
            onChangeText={setManualText}
            placeholder="粘贴配对链接或分享密钥…"
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            // The link and the key are credentials; the line below says what was pasted instead.
            secureTextEntry
            returnKeyType="go"
            onSubmitEditing={() => manualText && !busy && void attempt(manualText)}
            style={styles.manualInput}
          />
          {recognised ? (
            <Text style={[styles.recognised, !recognised.ok && styles.unrecognised]} accessibilityLiveRegion="polite">{recognised.text}</Text>
          ) : null}
          <Pressable
            style={({ pressed }) => [styles.button, (!manualText || busy) && styles.buttonDim, pressed && styles.pressed]}
            disabled={!manualText || busy}
            onPress={() => void attempt(manualText)}
            accessibilityRole="button"
          >
            <Text style={styles.buttonText}>立即连接</Text>
          </Pressable>
        </View>
      ) : null}
      {busy ? (
        <View style={styles.status}>
          <ActivityIndicator color={colors.ink} />
          <Text style={styles.body}>正在连接…</Text>
        </View>
      ) : null}
      {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
      {presented ? null : (
        <Pressable onPress={() => appStore.enterDemo()} style={({ pressed }) => [styles.demo, pressed && styles.pressed]} accessibilityRole="button">
          <Text style={styles.demoText}>还没有电脑可连？先体验演示模式</Text>
        </Pressable>
      )}
    </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** The title, plus a close button when opened over the tabs (swipe-down and Android back also close it). */
function Header({ title, presented }: { title: string; presented: boolean }) {
  return (
    <View style={styles.header}>
      <Text style={styles.title} accessibilityRole="header">
        {title}
      </Text>
      {presented ? (
        <Pressable onPress={() => router.back()} hitSlop={10} style={styles.close} accessibilityRole="button" accessibilityLabel="关闭">
          <Icon name="close" size={14} color={colors.inkDim} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.canvas },
  screen: { flexGrow: 1, width: '100%', maxWidth: 680, alignSelf: 'center', backgroundColor: colors.canvas, paddingHorizontal: 18, gap: 14 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 20 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 2 },
  title: { flex: 1, color: colors.ink, fontSize: 30, fontWeight: '700', letterSpacing: -0.5 },
  close: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
  },
  accountCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    padding: 15,
    borderRadius: 18,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  accountTextCol: { flex: 1, minWidth: 0, gap: 2 },
  accountTitle: { color: colors.ink, fontSize: 16, fontWeight: '700' },
  accountSubtitle: { color: colors.muted, fontSize: 12.5 },
  pressed: { opacity: 0.75 },
  body: { color: colors.inkDim, fontSize: 14, lineHeight: 21 },
  code: { fontFamily: fonts.mono, color: colors.green },
  modeSwitch: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  modePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 36,
    borderRadius: 17,
  },
  modePillActive: { backgroundColor: colors.surfaceRaised },
  modePillText: { color: colors.muted, fontSize: 13.5, fontWeight: '500' },
  modePillTextActive: { color: colors.ink, fontWeight: '700' },
  cameraBox: {
    alignSelf: 'center',
    borderRadius: 28,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  status: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  error: { color: colors.red, fontSize: 13.5, lineHeight: 20 },
  button: { backgroundColor: colors.ink, borderRadius: 23, height: 46, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' },
  buttonDim: { opacity: 0.4 },
  buttonText: { color: colors.canvas, fontSize: 15, fontWeight: '700' },
  link: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  demo: {
    marginTop: 'auto',
    alignSelf: 'center',
    height: 40,
    paddingHorizontal: 18,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  demoText: { color: colors.inkDim, fontSize: 13.5, fontWeight: '600' },
  recognised: { color: colors.green, fontSize: 13, lineHeight: 18 },
  unrecognised: { color: colors.yellow },
  manualCard: {
    gap: 12,
    padding: 16,
    borderRadius: 20,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  manualInput: {
    color: colors.ink,
    fontFamily: fonts.mono,
    fontSize: 13.5,
    backgroundColor: colors.surfaceSunken,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 46,
  },
});
