import { ActivityIndicator, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { desktopBridge } from '../platform/desktop';
import { pullData, pullLink } from '../platform/pullFile';
import { previewsAsImage, previewsAsText, type Puller, type RemoteEntry, type RemoteFilesStore } from '../session/remoteFiles';
import { formatSize } from '../session/sharedFiles';
import { useStore } from '../state/hooks';
import { fileKind, fileTime } from './fileKind';
import { colors, fonts } from './theme';

/** Pulls files with this device's own apps: Quick Look on a phone, Downloads on the Mac, a tab in a browser. */
export const platformPuller: Puller = { link: (link, options) => pullLink(link, options), data: (file) => pullData(file) };

async function copyText(text: string): Promise<boolean> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Clipboard = require('../platform/clipboard') as typeof import('../platform/clipboard');
    return Boolean(await Clipboard.setStringAsync(text));
  } catch {
    return false;
  }
}

async function copyLink(store: RemoteFilesStore, entry: RemoteEntry): Promise<void> {
  const link = await store.link(entry);
  if (!link) return;
  if (await copyText(link.url)) store.say(`已复制 ${entry.name} 的下载链接，1 小时内有效`);
  else store.say('复制失败', true);
}

/** In a browser, a window opened during the tap survives the wait for the link. */
function pull(store: RemoteFilesStore, entry: RemoteEntry): void {
  if (store.getState().pulling) return;
  const placeholder = Platform.OS === 'web' && !desktopBridge() ? window.open('', '_blank') : null;
  void store.pull(entry, placeholder);
}

function progressText(name: string, phase: 'link' | 'download', received: number, total: number): string {
  if (phase === 'link') return `电脑正在准备 ${name}…`;
  return total > 0 ? `正在下载 ${name}  ${formatSize(received)} / ${formatSize(total)}` : `正在下载 ${name}…`;
}

/**
 * A folder of the computer, one level at a time. Tapping a file brings it to
 * this device and opens it there; a small text file of the owner's opens here
 * first, with its contents to copy.
 */
export function RemoteFileList({ store }: { store: RemoteFilesStore }) {
  const { listing, loading, error, pulling, linking, preview } = useStore(store);
  const { source } = store;
  const path = listing?.path ?? '';
  const crumbs = path ? path.split('/') : [];

  if (preview) {
    const { entry, file, imageUri } = preview;
    return <View style={s.body}>
      <View style={s.row}>
        <Button label="返回" accessibilityLabel="返回文件列表" onPress={() => store.closePreview()} />
        <Button label="取回到手机" strong onPress={() => pull(store, entry)} disabled={pulling !== null} />
        {imageUri ? <Button label="复制链接" onPress={() => void copyLink(store, entry)} disabled={pulling !== null || linking !== null} /> : null}
        {file.text !== undefined ? <Button label="复制内容" onPress={() => void copyText(file.text!).then((ok) => store.say(ok ? '已复制文件内容' : '复制失败', !ok))} /> : null}
      </View>
      <Text style={s.title} numberOfLines={2}>{entry.name} · {formatSize(file.size)}</Text>
      <Status store={store} />
      {imageUri ? (
        <View style={s.imageBox}>
          <Image
            testID="remote-file-image-preview"
            source={{ uri: imageUri }}
            resizeMode="contain"
            style={s.previewImage}
            onError={() => store.say('这台设备暂不支持直接预览该图片格式，请点「取回到手机」打开', true)}
          />
        </View>
      ) : file.text !== undefined
        ? <><Text selectable style={s.code}>{file.text.slice(0, 80_000)}</Text>{file.text.length > 80_000 ? <Text style={s.note}>这里只显示前 80,000 个字符，取回到手机可以看完整文件。</Text> : null}</>
        : <Text style={s.note}>这个文件不是文本，取回到手机后用对应的应用打开。</Text>}
    </View>;
  }

  const tapFile = (entry: RemoteEntry) => {
    if (previewsAsImage(entry)) void store.showImage(entry);
    else if (source.canRead && previewsAsText(entry)) void store.showText(entry);
    else pull(store, entry);
  };

  return <View style={s.body}>
    <View style={s.crumbs} accessibilityRole="toolbar">
      <Crumb label={source.rootLabel} onPress={() => void store.open('')} current={crumbs.length === 0} />
      {crumbs.map((name, index) => <View key={index} style={s.crumbItem}>
        <Text style={s.crumbSep}>›</Text>
        <Crumb label={name} onPress={() => void store.open(crumbs.slice(0, index + 1).join('/'))} current={index === crumbs.length - 1} />
      </View>)}
      <View style={s.spacer} />
      <Pressable onPress={() => void store.refresh()} disabled={loading} hitSlop={8} accessibilityRole="button" accessibilityLabel="刷新文件列表">
        <Text style={[s.link, loading && s.dim]}>刷新</Text>
      </Pressable>
    </View>
    {listing?.root ? <Text selectable style={s.rootPath} numberOfLines={2}>{[listing.root, path].filter(Boolean).join('/')}</Text> : null}
    <Status store={store} />
    {error ? <View style={s.errorRow}>
      <Text style={s.error}>{error}</Text>
      <Button label="重试" onPress={() => void store.retry()} />
    </View> : null}
    {loading && !listing ? <ActivityIndicator color={colors.green} style={s.loading} /> : null}
    {listing ? <View style={loading && s.dim}>
      {path ? <Pressable style={s.entry} onPress={() => void store.up()} accessibilityRole="button" accessibilityLabel="返回上一级文件夹">
        <Text style={[s.badge, { color: colors.blue }]}>↑</Text>
        <Text style={s.name}>上一级</Text>
      </Pressable> : null}
      {listing.entries.map((entry) => entry.directory
        ? <Pressable key={entry.path} style={({ pressed }) => [s.entry, pressed && s.pressed]} onPress={() => void store.open(entry.path)}
            accessibilityRole="button" accessibilityLabel={`打开文件夹 ${entry.name}`}>
            <Text style={[s.badge, { color: colors.blue }]}>文件夹</Text>
            <Text style={s.name} numberOfLines={1}>{entry.name}</Text>
            <Text style={s.chevron}>›</Text>
          </Pressable>
        : <FileRow key={entry.path} entry={entry} busy={pulling?.path === entry.path} disabled={pulling !== null} linking={linking === entry.path} linkDisabled={pulling !== null || linking !== null}
            onPress={() => tapFile(entry)} onCopyLink={() => void copyLink(store, entry)} />)}
      {listing.entries.length === 0 ? <Text style={s.note}>这个文件夹是空的。</Text> : null}
      {listing.flat ? <Text style={s.note}>对方电脑上的 Panecast 较旧，只列出最近改动的文件，不能按文件夹浏览。</Text> : null}
      {listing.truncated ? <Text style={s.note}>文件太多，只显示了一部分。</Text> : null}
      {listing.entries.some((entry) => !entry.directory) ? <Text style={s.note}>点文件会下载到这台设备并打开；手机上用预览里的分享按钮存到「文件」或发给其他应用。「链接」复制 1 小时内有效的下载链接。</Text> : null}
    </View> : null}
  </View>;
}

function FileRow({ entry, busy, disabled, linking, linkDisabled, onPress, onCopyLink }: { entry: RemoteEntry; busy: boolean; disabled: boolean; linking: boolean; linkDisabled: boolean; onPress(): void; onCopyLink(): void }) {
  const [label, color] = fileKind(entry.name);
  const detail = [formatSize(entry.size), entry.mtimeMs !== null ? fileTime(entry.mtimeMs) : ''].filter(Boolean).join(' · ');
  return <View style={s.entry}>
    <Pressable style={({ pressed }) => [s.entryMain, pressed && s.pressed]} onPress={onPress} disabled={disabled}
      accessibilityRole="button" accessibilityLabel={`取回 ${entry.name}`} accessibilityHint={detail}>
      {busy ? <ActivityIndicator size="small" color={colors.green} style={s.badge} /> : <Text style={[s.badge, { color }]}>{label}</Text>}
      <View style={s.entryText}>
        <Text style={s.name} numberOfLines={1} ellipsizeMode="middle">{entry.name}</Text>
        <Text style={s.detail} numberOfLines={1}>{detail}</Text>
      </View>
    </Pressable>
    <Pressable onPress={onCopyLink} disabled={linkDisabled} hitSlop={6} style={s.copy} accessibilityRole="button" accessibilityLabel={`复制 ${entry.name} 的下载链接`}
      accessibilityState={{ busy: linking, disabled: linkDisabled }}>
      {linking ? <ActivityIndicator size="small" color={colors.blue} /> : <Text style={[s.link, linkDisabled && s.dim]}>链接</Text>}
    </Pressable>
  </View>;
}

/** What is being pulled, or how the last pull went. */
function Status({ store }: { store: RemoteFilesStore }) {
  const { pulling, message } = useStore(store);
  if (pulling) {
    const share = pulling.total > 0 ? Math.min(1, pulling.received / pulling.total) : 0;
    return <View style={s.status} accessibilityLiveRegion="polite">
      <View style={s.statusRow}>
        <Text style={s.statusText} numberOfLines={2}>{progressText(pulling.name, pulling.phase, pulling.received, pulling.total)}</Text>
        <Pressable onPress={() => store.cancelPull()} hitSlop={8} accessibilityRole="button" accessibilityLabel="取消取回"><Text style={s.link}>取消</Text></Pressable>
      </View>
      {pulling.phase === 'download' ? <View style={s.track}><View style={[s.fill, { width: `${Math.round(share * 100)}%` }]} /></View> : null}
    </View>;
  }
  if (!message) return null;
  return <Pressable onPress={() => store.dismiss()} accessibilityRole="button" accessibilityLabel={`${message.text}，点按关闭`}>
    <Text style={[s.statusText, s.status, message.error && s.error]}>{message.text}</Text>
  </Pressable>;
}

function Crumb({ label, onPress, current }: { label: string; onPress(): void; current: boolean }) {
  return <Pressable onPress={onPress} disabled={current} hitSlop={6} accessibilityRole="button" accessibilityLabel={`打开 ${label}`}>
    <Text style={[s.crumb, current && s.crumbCurrent]} numberOfLines={1}>{label}</Text>
  </Pressable>;
}

function Button({ label, onPress, disabled, strong, accessibilityLabel }: { label: string; onPress(): void; disabled?: boolean; strong?: boolean; accessibilityLabel?: string }) {
  return <Pressable style={({ pressed }) => [s.button, strong && s.buttonStrong, (pressed || disabled) && s.pressed]} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}>
    <Text style={[s.buttonText, strong && s.buttonTextStrong]}>{label}</Text>
  </Pressable>;
}

const s = StyleSheet.create({
  body: { gap: 9, paddingBottom: 14 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16 },
  crumbs: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4, paddingHorizontal: 16, paddingTop: 4 },
  crumbItem: { flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '60%' },
  crumb: { color: colors.inkDim, fontSize: 13.5, fontWeight: '500' },
  crumbCurrent: { color: colors.ink, fontWeight: '700' },
  crumbSep: { color: colors.muted, fontSize: 14 },
  spacer: { flex: 1 },
  rootPath: { color: colors.muted, fontSize: 11, fontFamily: fonts.mono, paddingHorizontal: 16 },
  link: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  dim: { opacity: 0.45 },
  loading: { paddingVertical: 24 },
  errorRow: { gap: 8, paddingHorizontal: 16 },
  error: { color: colors.red },
  status: { marginHorizontal: 16, padding: 12, borderRadius: 14, backgroundColor: colors.surfaceRaised, gap: 8 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  statusText: { flex: 1, color: colors.inkDim, fontSize: 12.5 },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.divider, overflow: 'hidden' },
  fill: { height: 4, backgroundColor: colors.green },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 50, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider },
  entryMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9 },
  entryText: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.65 },
  badge: { width: 42, fontSize: 11, fontWeight: '700', textAlign: 'center' },
  name: { flex: 1, color: colors.ink, fontSize: 14.5, fontWeight: '500' },
  detail: { color: colors.muted, fontSize: 11.5, fontFamily: fonts.mono, marginTop: 2 },
  chevron: { color: colors.muted, fontSize: 18 },
  copy: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 12, backgroundColor: colors.surfaceRaised },
  title: { color: colors.ink, fontSize: 14.5, fontWeight: '700', paddingHorizontal: 16 },
  note: { color: colors.muted, fontSize: 12, lineHeight: 17, paddingHorizontal: 16, paddingVertical: 8 },
  code: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 12, lineHeight: 18, paddingHorizontal: 16 },
  imageBox: { marginHorizontal: 16, borderRadius: 16, overflow: 'hidden', backgroundColor: colors.canvas, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider },
  previewImage: { width: '100%', height: 320 },
  button: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.surfaceRaised },
  buttonStrong: { backgroundColor: colors.ink },
  buttonText: { color: colors.ink, fontSize: 13, fontWeight: '600' },
  buttonTextStrong: { color: colors.canvas, fontWeight: '700' },
});
