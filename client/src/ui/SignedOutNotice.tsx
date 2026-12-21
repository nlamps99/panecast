import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { appStore } from '../state/appStore';
import { useAppState } from '../state/hooks';
import { colors } from './theme';

/**
 * Says why the account disappeared when the server ended its session. Shown
 * on the next screen the user sees (pairing, workspaces or the account page)
 * until they dismiss it or sign in again.
 */
export function SignedOutNotice({ signIn = true }: { signIn?: boolean }) {
  const { signedOut } = useAppState();
  if (!signedOut) return null;
  return (
    <View style={s.card} accessibilityRole="alert">
      <Text style={s.text}>{signedOut}</Text>
      <View style={s.row}>
        {signIn ? <Pressable onPress={() => router.push('/account')} accessibilityRole="button" style={s.button}><Text style={s.primary}>重新登录</Text></Pressable> : null}
        <Pressable onPress={() => appStore.dismissSignedOut()} accessibilityRole="button" style={s.button}><Text style={s.secondary}>知道了</Text></Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: {
    gap: 10,
    padding: 15,
    borderRadius: 18,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(251, 191, 36, 0.4)',
  },
  text: { color: colors.ink, fontSize: 14, lineHeight: 20 },
  row: { flexDirection: 'row', gap: 10 },
  button: {
    height: 36,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: 18,
    backgroundColor: colors.surfaceRaised,
  },
  primary: { color: colors.ink, fontSize: 13.5, fontWeight: '700' },
  secondary: { color: colors.inkDim, fontSize: 13.5, fontWeight: '500' },
});
