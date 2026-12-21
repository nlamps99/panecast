import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Icon } from './Icon';
import { Sheet, useSheet } from './Sheet';
import { colors, fonts } from './theme';

export const DOWNLOAD_PAGE = 'https://ningzx.cn/panecast/';

/** The same three steps as the download page: install, `panecast setup` + `start`, then sign in or scan. */
export function ConnectionGuide() {
  const sheet = useSheet();
  const [message, setMessage] = useState('');
  const copy = async (text: string, what: string) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Clipboard = require('../platform/clipboard') as typeof import('../platform/clipboard');
      setMessage(await Clipboard.setStringAsync(text) ? `${what}已复制` : '复制失败，可以长按文字复制');
    } catch {
      setMessage('复制失败，可以长按文字复制');
    }
  };
  return <>
    <Pressable onPress={sheet.open} accessibilityRole="button" style={({ pressed }) => [s.openPill, pressed && { opacity: 0.75 }]} hitSlop={{ top: 4, bottom: 4 }}>
      <Icon name="info" size={14} color={colors.inkDim} />
      <Text style={s.openText}>第一次用？3 步连接你的电脑</Text>
    </Pressable>
    <Sheet visible={sheet.visible} title="连接你的电脑" onClose={() => sheet.close()} onClosed={sheet.onClosed}>
      <View style={s.body}>
        <View style={s.stepCard}>
          <Text style={s.title}>1. 在电脑上安装 Panecast</Text>
          <Text style={s.text}>在电脑浏览器打开下载页，按页面提示一键安装：</Text>
          <View style={s.codeRow}>
            <Text selectable style={s.code}>{DOWNLOAD_PAGE}</Text>
            <Copy label="复制网址" onPress={() => void copy(DOWNLOAD_PAGE, '网址')} />
          </View>
        </View>
        <View style={s.stepCard}>
          <Text style={s.title}>2. 登录并启动后台服务</Text>
          <Text style={s.text}>在电脑终端依次执行并登录账号：</Text>
          <View style={s.codeRow}>
            <Text selectable style={s.code}>panecast setup && panecast start</Text>
            <Copy label="复制命令" onPress={() => void copy('panecast setup && panecast start', '命令')} />
          </View>
        </View>
        <View style={s.stepCard}>
          <Text style={s.title}>3. 手机连接电脑</Text>
          <Text style={s.text}>手机登录同一账号即可自动出现；或运行下方命令扫码配对：</Text>
          <View style={s.codeRow}>
            <Text selectable style={s.code}>panecast pair</Text>
            <Copy label="复制命令" onPress={() => void copy('panecast pair', '命令')} />
          </View>
        </View>
        <Text style={s.footnote}>电脑关机或休眠时无法连接；遇到异常可在「设置 → 连接诊断」一键自检。</Text>
        {message ? <Text style={s.copiedToast} accessibilityLiveRegion="polite">{message}</Text> : null}
      </View>
    </Sheet>
  </>;
}

function Copy({ label, onPress }: { label: string; onPress(): void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [s.copyPill, pressed && { opacity: 0.72 }]} hitSlop={{ top: 6, bottom: 6 }}>
      <Text style={s.copyText}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  openPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  openText: { color: colors.inkDim, fontSize: 12.5, fontWeight: '600' },
  body: { padding: 18, gap: 12 },
  stepCard: {
    gap: 8,
    padding: 14,
    borderRadius: 16,
    backgroundColor: colors.surfaceSunken,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  title: { color: colors.ink, fontSize: 15, fontWeight: '700' },
  text: { color: colors.inkDim, fontSize: 13.5, lineHeight: 20 },
  codeRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
  code: { flex: 1, color: colors.green, fontFamily: fonts.mono, fontSize: 12.5, lineHeight: 19 },
  copyPill: { paddingHorizontal: 11, paddingVertical: 5, borderRadius: 12, backgroundColor: colors.surfaceRaised },
  copyText: { color: colors.ink, fontSize: 12, fontWeight: '600' },
  footnote: { color: colors.muted, fontSize: 12, lineHeight: 18, paddingHorizontal: 4 },
  copiedToast: { color: colors.green, fontSize: 13, fontWeight: '600', textAlign: 'center' },
});
