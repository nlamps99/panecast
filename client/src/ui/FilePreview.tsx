import { createElement, useEffect, useMemo } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { TEXT_SHOWN, type FilePreviewStore } from '../session/filePreview';
import { formatSize } from '../session/sharedFiles';
import { useStore } from '../state/hooks';
import { hoverTitle } from './ContextMenu';
import { fileActions } from './fileActions';
import { Icon } from './Icon';
import { colors, fonts } from './theme';

/**
 * A file's preview over the terminal (see session/filePreview): the selected
 * file of the tree or a path ⌘-clicked in the output. Esc or × closes it.
 * A web page renders in a sandboxed frame: no scripts, forms or navigation,
 * and nothing it names is fetched from the network.
 */
export function FilePreview({ store, guest }: { store: FilePreviewStore; guest: boolean }) {
  const state = useStore(store);
  const file = state.file;
  useEffect(() => {
    if (!file || typeof window === 'undefined') return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault(); event.stopPropagation();
      store.close();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [file, store]);
  if (!file) return null;
  const actions = fileActions(store.source, store);
  const ref = { ...file, directory: false };
  const content = state.content;
  const shownPath = guest ? `./${file.path.replace(/^\.\//, '')}` : file.local ?? file.path;
  return <View style={styles.cover} accessibilityLabel={`预览 ${file.name}`}>
    <View style={styles.header}>
      <View style={styles.titleBox}>
        <Text style={styles.title} numberOfLines={1}>{file.name}</Text>
        <Text style={styles.path} numberOfLines={1} ref={hoverTitle(shownPath)}>{[shownPath, state.size !== null ? formatSize(state.size) : ''].filter(Boolean).join(' · ')}</Text>
      </View>
      {content?.kind === 'html' ? <Button label={state.source ? '显示网页' : '显示源码'} onPress={() => store.toggleSource()} /> : null}
      {actions.canQuickLook ? <Button label="快速查看" onPress={() => void actions.quickLook(ref)} busy={state.busy === file.path} /> : null}
      <Button label="打开" onPress={() => void actions.open(ref)} />
      {actions.canDownload(ref) ? <Button label="下载" onPress={() => void actions.download(ref)} /> : null}
      {actions.canReveal(ref) ? <Button label="在 Finder 中显示" onPress={() => void actions.reveal(ref)} /> : null}
      <Pressable onPress={() => store.close()} ref={hoverTitle('关闭预览（Esc）')} accessibilityRole="button" accessibilityLabel="关闭预览"
        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.close, hovered && styles.hovered]}>
        <Icon name="close" size={12} color={colors.inkDim} />
      </Pressable>
    </View>
    {state.message ? <Pressable onPress={() => store.dismiss()} accessibilityRole="button" accessibilityLabel="关闭提示">
      <Text style={[styles.message, state.message.error && styles.error]} numberOfLines={2}>{state.message.text}</Text>
    </Pressable> : null}
    <View style={styles.body}>
      {state.loading ? <ActivityIndicator color={colors.green} style={styles.center} /> : null}
      {state.error ? <Text style={[styles.note, styles.error]}>{state.error}</Text> : null}
      {content?.kind === 'text' || (content?.kind === 'html' && state.source) ? <ScrollView style={styles.fill} contentContainerStyle={styles.textBox}>
        <Text selectable style={styles.text}>{content.kind === 'text' ? content.text : content.html.slice(0, TEXT_SHOWN)}</Text>
        {(content.kind === 'text' && content.truncated) || (content.kind === 'html' && content.html.length > TEXT_SHOWN)
          ? <Text style={styles.note}>只显示前 20 万个字符，完整内容用「打开」或下载查看。</Text> : null}
      </ScrollView> : null}
      {content?.kind === 'html' && !state.source ? <WebPage html={content.html} title={file.name} /> : null}
      {content?.kind === 'image' ? <Image source={{ uri: content.uri }} resizeMode="contain" style={styles.image} accessibilityLabel={file.name} /> : null}
      {content?.kind === 'other' ? <View style={styles.card}>
        <Text style={styles.cardKind}>{file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.') + 1).toUpperCase() : '文件'}</Text>
        <Text style={styles.note}>{content.note}</Text>
        {actions.canQuickLook ? <Button label="快速查看" onPress={() => void actions.quickLook(ref)} busy={state.busy === file.path} /> : null}
      </View> : null}
    </View>
  </View>;
}

/**
 * The page in a frame with every sandbox permission off (no scripts, forms,
 * popups or navigation). A blob: document, the one kind of frame the app's
 * content security policy allows; it keeps that policy, so nothing the page
 * names is fetched from the network.
 */
function WebPage({ html, title }: { html: string; title: string }) {
  const url = useMemo(() => Platform.OS === 'web' ? URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' })) : null, [html]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  if (Platform.OS !== 'web') return <Text style={styles.note}>这里不能显示网页</Text>;
  return url ? createElement('iframe', { title, sandbox: '', src: url, referrerPolicy: 'no-referrer',
    style: { flex: 1, width: '100%', height: '100%', border: 'none', background: '#ffffff' } }) : null;
}

function Button({ label, onPress, busy = false }: { label: string; onPress(): void; busy?: boolean }) {
  return <Pressable onPress={onPress} disabled={busy} accessibilityRole="button" accessibilityLabel={label}
    style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.button, hovered && styles.hovered]}>
    {busy ? <ActivityIndicator size="small" color={colors.green} style={styles.spinner} /> : <Text style={styles.buttonText}>{label}</Text>}
  </Pressable>;
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill, zIndex: 5, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 14, paddingRight: 8, height: 44,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider, backgroundColor: colors.surfaceSunken },
  titleBox: { flex: 1, minWidth: 0 },
  title: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  path: { color: colors.muted, fontSize: 11, fontFamily: fonts.mono },
  button: { paddingHorizontal: 9, height: 26, borderRadius: 6, justifyContent: 'center', backgroundColor: colors.surfaceRaised },
  buttonText: { color: colors.ink, fontSize: 12 },
  spinner: { transform: [{ scale: 0.6 }] },
  close: { width: 26, height: 26, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  hovered: { backgroundColor: colors.divider },
  message: { color: colors.inkDim, fontSize: 12, paddingHorizontal: 14, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  error: { color: colors.red },
  body: { flex: 1 },
  fill: { flex: 1 },
  center: { marginTop: 40 },
  textBox: { padding: 14 },
  text: { color: colors.terminalText, fontFamily: fonts.mono, fontSize: 12, lineHeight: 18 },
  note: { color: colors.muted, fontSize: 12, padding: 14 },
  image: { flex: 1, margin: 14 },
  card: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  cardKind: { color: colors.inkDim, fontSize: 28, fontWeight: '700', fontFamily: fonts.mono },
});
