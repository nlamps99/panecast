import * as Clipboard from '../platform/clipboard';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { ProjectFileSource, RemoteFilesStore } from '../session/remoteFiles';
import { describeError, type RpcChannel, type SurfaceTarget } from '../session/terminalSession';
import { platformPuller, RemoteFileList } from './RemoteFileList';
import { Sheet } from './Sheet';
import { colors, fonts } from './theme';

type Diff = { root: string; working: string; staged: string; truncated: boolean };

/** The folder the terminal is in: its files, pulled to this device, and its uncommitted Git changes. */
export function ProjectBrowser({ target, channel, onClose }: { target: SurfaceTarget; channel: RpcChannel; onClose(): void }) {
  const [tab, setTab] = useState<'files' | 'diff'>('files');
  const files = useMemo(() => new RemoteFilesStore(new ProjectFileSource(channel, { workspaceId: target.workspaceId, surfaceId: target.surfaceId }), platformPuller),
    [channel, target.workspaceId, target.surfaceId]);
  useEffect(() => {
    void files.open('');
    return () => files.dispose();
  }, [files]);
  return <Sheet visible title="终端目录里的文件" onClose={onClose}>
    <View style={s.body}>
      <View style={s.tabs} accessibilityRole="tablist">
        <Tab label="文件" selected={tab === 'files'} onPress={() => setTab('files')} />
        <Tab label="Git 改动" selected={tab === 'diff'} onPress={() => setTab('diff')} />
      </View>
      {tab === 'files' ? <RemoteFileList store={files} /> : <GitChanges target={target} channel={channel} />}
    </View>
  </Sheet>;
}

function GitChanges({ target, channel }: { target: SurfaceTarget; channel: RpcChannel }) {
  const [diff, setDiff] = useState<Diff | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const load = (token: number) => channel.call<Diff>('project.diff', { workspace_id: target.workspaceId, surface_id: target.surfaceId, path: '' }, 20_000)
    .then((result) => { if (token === generation.current) setDiff(result); })
    .catch((failure: unknown) => { if (token === generation.current) setError(`读取失败：${describeError(failure)}`); })
    .finally(() => { if (token === generation.current) setBusy(false); });
  const read = () => {
    setBusy(true); setError('');
    void load(++generation.current);
  };
  useEffect(() => {
    void load(++generation.current);
    return () => { generation.current = -1; };
    // Read once per terminal; 刷新 reads again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, target.workspaceId, target.surfaceId]);
  const copy = async (text: string) => {
    try { if (!await Clipboard.setStringAsync(text)) setError('复制失败'); }
    catch { setError('复制失败'); }
  };
  return <View style={s.diffBody}>
    <View style={s.row}>
      <Button label="刷新" onPress={read} disabled={busy} />
      {diff ? <Button label="复制差异" onPress={() => void copy(`未暂存\n${diff.working}\n已暂存\n${diff.staged}`)} /> : null}
    </View>
    {diff?.root ? <Text selectable style={s.note}>{diff.root}</Text> : null}
    {busy ? <ActivityIndicator color={colors.green} /> : null}
    {error ? <Text style={s.error}>{error}</Text> : null}
    {diff ? <>
      {diff.truncated ? <Text style={s.note}>差异过大，电脑只返回了部分内容。</Text> : null}
      <DiffText title="未暂存" text={diff.working} /><DiffText title="已暂存" text={diff.staged} />
    </> : null}
  </View>;
}

function DiffText({ title, text }: { title: string; text: string }) {
  return <View style={s.diff}><Text style={s.title}>{title}</Text><Text selectable style={s.code}>{text ? text.slice(0, 80_000).split('\n').map((line, i) => <Text key={i} style={line.startsWith('+') ? s.added : line.startsWith('-') ? s.removed : undefined}>{line}{'\n'}</Text>) : '没有改动'}</Text>{text.length > 80_000 ? <Text style={s.note}>预览已截断，可以复制完整返回内容。</Text> : null}</View>;
}
function Tab({ label, selected, onPress }: { label: string; selected: boolean; onPress(): void }) {
  return <Pressable style={[s.tab, selected && s.tabSelected]} onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected }}>
    <Text style={[s.label, selected && s.labelSelected]}>{label}</Text>
  </Pressable>;
}
function Button({ label, onPress, disabled }: { label: string; onPress(): void; disabled?: boolean }) { return <Pressable style={s.button} onPress={onPress} disabled={disabled} accessibilityRole="button"><Text style={s.label}>{label}</Text></Pressable>; }
const s = StyleSheet.create({
  body: { paddingTop: 6, gap: 8 },
  tabs: { flexDirection: 'row', gap: 4, marginHorizontal: 14, padding: 3, borderRadius: 9, backgroundColor: colors.surfaceSunken, alignSelf: 'flex-start' },
  tab: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 7 },
  tabSelected: { backgroundColor: colors.surfaceRaised },
  labelSelected: { fontWeight: '600' },
  diffBody: { paddingHorizontal: 14, paddingBottom: 12, gap: 12 },
  row: { flexDirection: 'row', gap: 8 },
  button: { padding: 10, borderRadius: 8, backgroundColor: colors.surfaceRaised, alignSelf: 'flex-start' },
  title: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  label: { color: colors.ink, fontSize: 13 },
  note: { color: colors.muted, fontSize: 12 },
  error: { color: colors.red, fontSize: 13 },
  code: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 12, lineHeight: 18 },
  diff: { gap: 8 }, added: { color: colors.green }, removed: { color: colors.red },
});
