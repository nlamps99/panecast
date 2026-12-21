import { useEffect, useMemo } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { desktopBridge } from '../platform/desktop';
import { RemoteFilesStore, ShareFileSource } from '../session/remoteFiles';
import { type SharedFile, type SharedFilesStore } from '../session/sharedFiles';
import { useStore } from '../state/hooks';
import { fileKind } from './fileKind';
import { platformPuller, RemoteFileList } from './RemoteFileList';
import { Sheet } from './Sheet';
import { colors } from './theme';

/** In a browser, a window opened during the click survives the wait for the link. */
function openFile(store: SharedFilesStore, file: SharedFile): void {
  const placeholder = Platform.OS === 'web' && !desktopBridge() ? window.open('', '_blank') : null;
  void store.open(file, placeholder);
}

/** Recently changed files of the shared folder, above the input. Tapping one opens it with this computer's own apps. */
export function SharedFilesBar({ store, onShowAll }: { store: SharedFilesStore; onShowAll(): void }) {
  const { files, changed, busy, message, loaded, unsupported } = useStore(store);
  if (!loaded || unsupported) return null;
  return <View style={s.bar}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.row} keyboardShouldPersistTaps="handled">
      <Pressable onPress={onShowAll} style={s.label} accessibilityRole="button" accessibilityLabel={`查看全部 ${files.length} 个文件`}>
        <Text style={s.labelText}>文件{files.length ? ` ${files.length}` : ''}</Text>
      </Pressable>
      {files.length === 0 ? <Text style={s.hint}>Claude 写出的文件会出现在这里，点一下就用这台设备上的应用打开</Text> : null}
      {files.slice(0, 6).map((file) => {
        const [label, color] = fileKind(file.name);
        return <Pressable key={file.path} onPress={() => openFile(store, file)} disabled={busy !== null} style={({ pressed }) => [s.chip, changed[file.path] && s.chipChanged, pressed && s.pressed]}
          accessibilityRole="button" accessibilityLabel={`打开 ${file.name}`} accessibilityValue={changed[file.path] ? { text: '刚改过' } : undefined}>
          {busy === file.path ? <ActivityIndicator size="small" color={colors.green} style={s.spinner} /> : <Text style={[s.kind, { color }]}>{label}</Text>}
          <Text style={s.name} numberOfLines={1}>{file.name}</Text>
          {changed[file.path] ? <View style={s.dot} /> : null}
        </Pressable>;
      })}
    </ScrollView>
    {message ? <Pressable onPress={() => store.dismiss()} accessibilityRole="button" accessibilityLabel="关闭提示">
      <Text style={[s.message, message.error && s.error]} numberOfLines={2}>{message.text}</Text>
    </Pressable> : null}
  </View>;
}

/**
 * The shared folder, one level at a time, and nothing outside it: the
 * shared computer answers only for its shared directory.
 */
export function SharedFilesSheet({ store, visible, onClose }: { store: SharedFilesStore; visible: boolean; onClose(): void }) {
  const { unsupported } = useStore(store);
  return <Sheet visible={visible} title="分享目录里的文件" onClose={onClose}>
    {unsupported ? <Text style={s.note}>对方电脑上的 Panecast 还不支持发送文件，请对方升级后再试。</Text> : <SharedFolder store={store} />}
    <Text style={s.note}>只能看到对方分享的这个目录，看不到对方电脑上的其他文件。</Text>
  </Sheet>;
}

function SharedFolder({ store }: { store: SharedFilesStore }) {
  const folder = useMemo(() => new RemoteFilesStore(new ShareFileSource(store.channel), platformPuller, (path) => store.markSeen(path)), [store]);
  useEffect(() => {
    void folder.open('');
    return () => folder.dispose();
  }, [folder]);
  return <RemoteFileList store={folder} />;
}

const s = StyleSheet.create({
  bar: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider, paddingVertical: 6 },
  row: { alignItems: 'center', gap: 7, paddingHorizontal: 12 },
  label: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 13, backgroundColor: colors.surface },
  labelText: { color: colors.ink, fontSize: 12.5, fontWeight: '700' },
  hint: { color: colors.muted, fontSize: 12 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 220,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 15,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  chipChanged: { borderColor: 'rgba(52, 211, 153, 0.5)' },
  pressed: { opacity: 0.65 },
  kind: { fontSize: 11, fontWeight: '700' },
  spinner: { width: 34, transform: [{ scale: 0.7 }] },
  name: { color: colors.ink, fontSize: 13, fontWeight: '500', flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.green },
  message: { color: colors.inkDim, fontSize: 12, paddingHorizontal: 16, paddingTop: 4 },
  error: { color: colors.red },
  note: { color: colors.muted, fontSize: 12.5, lineHeight: 18, paddingHorizontal: 18, paddingVertical: 8 },
});
