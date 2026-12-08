import { useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { confirmClose } from '../platform/confirm';
import { desktopBridge, desktopOnWindows } from '../platform/desktop';
import type { RpcChannel, SurfaceTarget } from '../session/terminalSession';
import type { StoredComputer } from '../state/computers';
import type { PairStatus, SyncPair } from '../sync/engine';
import { DEFAULT_EXCLUDE, DEFAULT_MAX_BYTES } from '../sync/plan';
import { folderSync, type LocalFolder } from '../sync/store';
import { Sheet } from './Sheet';
import { colors, fonts } from './theme';

/**
 * 文件夹同步 (Mac desktop): the top-right button over a terminal and its
 * panel. A pair keeps a folder of the computer the terminal runs on (the
 * terminal's own folder by default, the shared folder for a guest) and a
 * folder of this Mac the same, in both directions, large files left out.
 */
export function useFolderSync() {
  return useSyncExternalStore(folderSync.subscribe, folderSync.getSnapshot);
}

/** Folder sync runs in the Mac app only: it needs the app's own access to this Mac's folders. */
export function folderSyncAvailable(): boolean {
  return Boolean(desktopBridge()?.folderSync) && !desktopOnWindows();
}

const SIZE_CHOICES = [5, 20, 50, 100];
const SPEED_CHOICES: [number, string][] = [[256 * 1024, '256 KB/s'], [512 * 1024, '512 KB/s'], [1024 * 1024, '1 MB/s'], [2 * 1024 * 1024, '2 MB/s'], [0, '不限']];
const tilde = (path: string) => path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
const lastPart = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path;
const megabytes = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const clock = (at: number) => { const d = new Date(at); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

type Tone = 'ok' | 'busy' | 'quiet' | 'warn' | 'bad';
const toneColor = (tone: Tone) => ({ ok: colors.green, busy: colors.blue, quiet: colors.muted, warn: colors.yellow, bad: colors.red })[tone];

/** One line on how a pair is doing. */
export function pairLine(status: PairStatus | undefined, pair: SyncPair): { text: string; tone: Tone } {
  if (pair.paused) return { text: '已暂停', tone: 'quiet' };
  if (!status || status.phase === 'starting') return { text: '正在比较两边的文件…', tone: 'busy' };
  if (status.phase === 'confirm' && status.held) {
    const where = status.held.local ? `这台 Mac 上的 ${status.held.local} 个文件` : `对方电脑上的 ${status.held.remote} 个文件`;
    return { text: `等你确认：同步会删除${where}`, tone: 'warn' };
  }
  if (status.phase === 'offline') return { text: '没有连上电脑，连上后继续', tone: 'quiet' };
  if (status.phase === 'error') return { text: status.message ?? '同步出错了', tone: 'bad' };
  const p = status.progress;
  if (p) {
    const bytes = p.bytesTotal >= 1024 * 1024 ? ` · ${megabytes(Math.min(p.bytesDone, p.bytesTotal))} / ${megabytes(p.bytesTotal)}` : '';
    return { text: `${p.first ? '首次同步' : '正在同步'}：${Math.min(p.done, p.total)} / ${p.total} 项${bytes}${timeLeft(p)}`, tone: 'busy' };
  }
  if (status.phase === 'syncing') return { text: `正在同步，还有 ${status.remaining} 项`, tone: 'busy' };
  if (status.errors.length) return { text: `${status.errors.length} 个文件没能同步`, tone: 'warn' };
  return { text: `已同步 ${status.files} 个文件${status.lastSyncedAt ? ` · ${clock(status.lastSyncedAt)}` : ''}`, tone: 'ok' };
}

type Progress = NonNullable<PairStatus['progress']>;
const seconds = (p: Progress) => (Date.now() - p.startedAt) / 1000;

/** 「大约还要 2 分钟」, from the pace so far (bytes when the round copies much, else items); nothing in the first seconds. */
export function timeLeft(p: Progress): string {
  const elapsed = seconds(p);
  if (elapsed < 3) return '';
  const left = p.bytesTotal >= 256 * 1024 && p.bytesDone > 0 ? (p.bytesTotal - p.bytesDone) / (p.bytesDone / elapsed)
    : p.done > 0 ? (p.total - p.done) / (p.done / elapsed) : NaN;
  if (!Number.isFinite(left) || left < 1) return '';
  return left < 60 ? ` · 大约还要 ${Math.round(left)} 秒` : left < 3600 ? ` · 大约还要 ${Math.round(left / 60)} 分钟` : ` · 大约还要 ${(left / 3600).toFixed(1)} 小时`;
}

/** The round's share done: bytes when it copies much, else items. */
const fraction = (p: Progress) => p.bytesTotal >= 256 * 1024 ? Math.min(1, p.bytesDone / p.bytesTotal) : p.total ? Math.min(1, p.done / p.total) : 0;

/** The pairs of one computer, summed up for the button: the worst state wins. */
function summary(pairs: SyncPair[], status: Record<string, PairStatus>): Tone | null {
  if (!pairs.length) return null;
  const tones = pairs.map((pair) => pairLine(status[pair.id], pair).tone);
  for (const tone of ['bad', 'warn', 'busy', 'ok', 'quiet'] as Tone[]) if (tones.includes(tone)) return tone;
  return 'quiet';
}

/** For the header's sync button: a dot in the worst state's colour, and each pair's line as its tooltip. */
export function useFolderSyncSummary(computerId: string | null): { color: string | null; text: string | null } {
  const { pairs, status } = useFolderSync();
  const mine = pairs.filter((p) => p.computerId === computerId);
  const tone = summary(mine, status);
  return { color: tone && tone !== 'quiet' ? toneColor(tone) : null, text: mine.length ? `文件夹同步：${mine.map((p) => pairLine(status[p.id], p).text).join('；')}` : null };
}

type PanelProps = { computer: StoredComputer; channel: RpcChannel; target: SurfaceTarget | null; onClose(): void };

export function FolderSyncPanel({ computer, channel, target, onClose }: PanelProps) {
  const { ready, supported, pairs, status } = useFolderSync();
  const mine = pairs.filter((p) => p.computerId === computer.id);
  const guest = Boolean(computer.share);
  return <Sheet visible title="文件夹同步" onClose={onClose}>
    <View style={s.body} testID="folder-sync-panel">
      <Text style={s.intro}>
        {guest ? `让分享目录「${computer.share!.name}」和这台 Mac 上的一个文件夹保持一样：哪边改了、加了、删了，另一边跟着变。`
          : `让「${computer.name}」上的文件夹和这台 Mac 上的一个文件夹保持一样：哪边改了、加了、删了，另一边跟着变。`}
        删掉的文件移到废纸篓；两边同时改了同一个文件，两份都留下。App 开着就同步，关掉窗口也照常。{guest ? '隐藏文件（.env、.git 等）不同步。' : ''}
      </Text>
      {ready && supported ? <SpeedChoice /> : null}
      {!ready ? <ActivityIndicator color={colors.muted} style={s.spinner} /> : !supported
        ? <Text style={s.error}>这个版本的桌面应用不支持文件夹同步，请更新。</Text>
        : <>
          {mine.map((pair) => <PairCard key={pair.id} pair={pair} status={status[pair.id]} />)}
          <AddPair computer={computer} channel={channel} target={target} first={!mine.length} />
        </>}
    </View>
  </Sheet>;
}

function PairCard({ pair, status }: { pair: SyncPair; status: PairStatus | undefined }) {
  const [open, setOpen] = useState<'skipped' | 'recent' | 'settings' | null>(null);
  const line = pairLine(status, pair);
  const skipped = status?.skipped ?? [];
  const stop = async () => {
    if (await confirmClose('停止同步？', `两边的文件都会留着，只是以后不再自动同步。\n\n${pair.remoteLabel} ↔ ${tilde(pair.localPath)}`)) await folderSync.remove(pair.id);
  };
  return <View style={s.card} testID={`folder-sync-pair-${pair.id}`}>
    <Text style={s.pairTitle} numberOfLines={2}>{pair.remoteLabel}<Text style={s.arrow}>  ⇄  </Text>{tilde(pair.localPath)}</Text>
    <View style={s.statusRow}>
      {line.tone === 'busy' ? <ActivityIndicator size="small" color={colors.blue} style={s.statusSpinner} /> : <View style={[s.dot, { backgroundColor: toneColor(line.tone) }]} />}
      <Text style={[s.status, { color: line.tone === 'bad' ? colors.red : line.tone === 'warn' ? colors.yellow : colors.inkDim }]} testID="folder-sync-status">{line.text}</Text>
    </View>
    {status?.progress && !pair.paused ? <View style={s.progress} testID="folder-sync-progress">
      <View style={s.track} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction(status.progress) * 100)}>
        <View style={[s.fill, { width: `${Math.round(fraction(status.progress) * 100)}%` }]} />
      </View>
      {status.current ? <Text style={s.currentFile} numberOfLines={1}>
        {`${status.current.direction === 'up' ? '↑ 上传' : '↓ 下载'} ${status.current.path}${status.current.total >= 1024 * 1024 ? `（${megabytes(status.current.done)} / ${megabytes(status.current.total)}）` : ''}${pace(status.progress)}`}
      </Text> : null}
    </View> : null}
    {status?.phase === 'confirm' && status.held ? <View style={s.confirm}>
      <Text style={s.confirmText}>{status.held.local
        ? `对方电脑上删掉了 ${status.held.local} 个文件（或者那边的文件夹空了）。要在这台 Mac 上也删除吗？删除的文件会移到废纸篓。`
        : `这台 Mac 上删掉了 ${status.held.remote} 个文件（或者这边的文件夹空了）。要在对方电脑上也删除吗？删除的文件会移到对方的废纸篓。`}</Text>
      <View style={s.row}>
        <Button label="也删除" tone="danger" onPress={() => folderSync.resolveHeld(pair.id, 'delete')} />
        <Button label="不删，把文件恢复回来" onPress={() => folderSync.resolveHeld(pair.id, 'restore')} />
      </View>
    </View> : null}
    <View style={s.row}>
      <Button label="在 Finder 中显示" onPress={() => void folderSync.reveal(pair.id)} />
      <Button label={pair.paused ? '继续同步' : '暂停'} onPress={() => void folderSync.update(pair.id, { paused: !pair.paused })} />
      <Button label="设置" selected={open === 'settings'} onPress={() => setOpen(open === 'settings' ? null : 'settings')} />
      <Button label="最近" selected={open === 'recent'} onPress={() => setOpen(open === 'recent' ? null : 'recent')} />
      {skipped.length ? <Button label={`跳过 ${skipped.length}`} selected={open === 'skipped'} onPress={() => setOpen(open === 'skipped' ? null : 'skipped')} /> : null}
      <Button label="停止同步" tone="danger" onPress={() => void stop()} />
    </View>
    {open === 'recent' ? <View style={s.list}>
      {status?.errors.map((e) => <Text key={`e:${e.path}`} style={[s.listItem, { color: colors.yellow }]} numberOfLines={2}>{`! ${e.path}：${e.message}`}</Text>)}
      {status?.recent.length ? status.recent.map((r, i) => <Text key={`${r.at}:${i}`} style={s.listItem} numberOfLines={1}>
        {`${clock(r.at)}  ${{ up: '↑ 上传', down: '↓ 下载', 'deleted-here': '删除（这台 Mac）', 'deleted-there': '删除（对方电脑）', conflict: '⚠ 冲突，两份都留下' }[r.kind]}  ${r.copy ?? r.path}`}
      </Text>) : <Text style={s.listItem}>还没有同步过文件</Text>}
    </View> : null}
    {open === 'skipped' ? <View style={s.list}>
      {skipped.map((item) => <Text key={item.path} style={s.listItem} numberOfLines={1}>
        {`${item.path}  ${item.reason === 'too_large' ? `${megabytes(item.size ?? 0)}，太大` : item.reason === 'case' ? '只有大小写不同的文件名' : item.reason === 'linked' ? '硬链接文件' : item.reason === 'link' ? '链接（不跟随，里面的文件也不同步）' : '一边是文件夹，一边是文件'}`}
      </Text>)}
    </View> : null}
    {open === 'settings' ? <Settings pair={pair} /> : null}
  </View>;
}

/** The average speed of this round, once there is enough to tell. */
function pace(p: Progress): string {
  const elapsed = seconds(p);
  return elapsed >= 3 && p.bytesDone >= 64 * 1024 ? ` · ${megabytes(p.bytesDone / elapsed)}/s` : '';
}

/** One limit for every pair: what crosses the server, so the terminals and phones keep their share of its bandwidth. */
function SpeedChoice() {
  const { speedLimit } = useFolderSync();
  return <View testID="folder-sync-speed">
    <Text style={s.label}>经服务器同步时的速度上限（所有同步共用，局域网直连时不限）</Text>
    <View style={s.row}>
      {SPEED_CHOICES.map(([bytes, label]) => <Button key={label} label={label} selected={speedLimit === bytes} onPress={() => void folderSync.setSpeedLimit(bytes)} />)}
    </View>
  </View>;
}

function Settings({ pair }: { pair: SyncPair }) {
  const [rules, setRules] = useState(pair.exclude.join('\n'));
  const save = (patch: Partial<SyncPair>) => void folderSync.update(pair.id, patch);
  return <View style={s.list}>
    <SizeChoice value={pair.maxBytes} guest={pair.guest} onChange={(maxBytes) => save({ maxBytes })} />
    <Text style={s.label}>不同步这些名字（每行一个，可以用 * 和 ?）</Text>
    <TextInput style={s.rules} value={rules} onChangeText={setRules} multiline autoCapitalize="none" autoCorrect={false}
      onBlur={() => save({ exclude: parseRules(rules) })} accessibilityLabel="排除规则" />
  </View>;
}

const parseRules = (text: string) => [...new Set(text.split('\n').map((l) => l.trim()).filter((l) => l && !l.includes('/') && l.length <= 200))].slice(0, 100);

/** A shared window's gateway takes files up to 50 MB. */
function SizeChoice({ value, guest, onChange }: { value: number; guest: boolean; onChange(bytes: number): void }) {
  return <View>
    <Text style={s.label}>大文件不同步：超过</Text>
    <View style={s.row}>
      {SIZE_CHOICES.filter((mb) => !guest || mb <= 50).map((mb) => <Button key={mb} label={`${mb} MB`} selected={value === mb * 1024 * 1024} onPress={() => onChange(mb * 1024 * 1024)} />)}
    </View>
  </View>;
}

function AddPair({ computer, channel, target, first }: { computer: StoredComputer; channel: RpcChannel; target: SurfaceTarget | null; first: boolean }) {
  const guest = Boolean(computer.share);
  const [open, setOpen] = useState(first);
  const [remote, setRemote] = useState('');
  const [local, setLocal] = useState<LocalFolder | null>(null);
  const [maxBytes, setMaxBytes] = useState(DEFAULT_MAX_BYTES);
  const [rules, setRules] = useState(DEFAULT_EXCLUDE.filter((r) => r !== 'Icon\r').join('\n'));
  const [showRules, setShowRules] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The owner's default: the terminal's own folder, as the file tree shows it.
  useEffect(() => {
    if (guest || !target || remote) return;
    let live = true;
    void channel.call<{ root?: unknown }>('project.list', { workspace_id: target.workspaceId, surface_id: target.surfaceId, path: '' }, 20_000)
      .then((r) => { if (live && typeof r.root === 'string') setRemote((current) => current || r.root as string); }).catch(() => {});
    return () => { live = false; };
  }, [guest, target, channel, remote]);
  const label = guest ? computer.share!.name : lastPart(remote.trim() || '文件夹');
  if (!open) return <Button label="＋ 再同步一个文件夹" onPress={() => setOpen(true)} />;
  const start = async () => {
    setBusy(true); setError(null);
    try {
      const remoteRoot = guest ? null : remote.trim();
      if (!guest && !remoteRoot?.startsWith('/') && !remoteRoot?.startsWith('~/')) throw new Error('请填写对方电脑上的完整路径，比如 ~/Documents/论文');
      const problem = folderSync.conflict(computer.id, remoteRoot, local);
      if (problem) throw new Error(problem);
      // The other side answers first: a missing folder or an old gateway shows here, before anything is made on this Mac.
      await channel.call('sync.scan', { ...(remoteRoot ? { root: remoteRoot } : {}), exclude: ['*'] }, 30_000).catch((e: { code?: string; message?: string }) => {
        // An older gateway: not known to the owner's session, refused to a guest's.
        const old = e.code === 'method_not_found' || (guest && e.code === 'forbidden');
        throw new Error(old ? `${guest ? '分享者' : '对方'}电脑上的 Panecast 需要更新，才能同步文件夹` : e.message || '对方电脑没有回应');
      });
      const folder = local ?? await folderSync.createFolder(`${computer.share?.name ?? computer.name} · ${label}`);
      await folderSync.add({ computer, remoteRoot, remoteLabel: guest ? `分享目录「${label}」` : `${computer.name}：${tilde(remoteRoot!)}`, local: folder, exclude: parseRules(rules), maxBytes });
      setOpen(false); setLocal(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  return <View style={[s.card, s.addCard]} testID="folder-sync-add">
    <Text style={s.label}>{guest ? '对方电脑上的文件夹' : `「${computer.name}」上的文件夹`}</Text>
    {guest ? <Text style={s.value}>{`分享目录「${label}」`}</Text>
      : <TextInput style={s.input} value={remote} onChangeText={setRemote} placeholder="~/Documents/论文" placeholderTextColor={colors.mutedDim}
        autoCapitalize="none" autoCorrect={false} accessibilityLabel="对方电脑上的文件夹" testID="folder-sync-remote" />}
    <Text style={s.label}>这台 Mac 上的文件夹</Text>
    <Text style={s.value} numberOfLines={2}>{local ? tilde(local.path) : `~/Panecast 同步/${computer.share?.name ?? computer.name} · ${label}（新建）`}</Text>
    <View style={s.row}>
      <Button label="选择其他文件夹…" onPress={() => void folderSync.pickFolder(`选择要和「${label}」同步的文件夹`).then((chosen) => { if (chosen) setLocal(chosen); })} />
      {local ? <Button label="用新建的文件夹" onPress={() => setLocal(null)} /> : null}
    </View>
    <SizeChoice value={maxBytes} guest={guest} onChange={setMaxBytes} />
    <Pressable onPress={() => setShowRules(!showRules)} accessibilityRole="button"><Text style={s.link}>{showRules ? '收起排除规则' : '排除规则：.git、node_modules、build 等…'}</Text></Pressable>
    {showRules ? <TextInput style={s.rules} value={rules} onChangeText={setRules} multiline autoCapitalize="none" autoCorrect={false} accessibilityLabel="排除规则" /> : null}
    {error ? <Text style={s.error}>{error}</Text> : null}
    <View style={s.row}>
      <Button label={busy ? '正在开始…' : '开始同步'} tone="primary" disabled={busy} onPress={() => void start()} testID="folder-sync-start" />
      {!first ? <Button label="取消" onPress={() => setOpen(false)} /> : null}
    </View>
  </View>;
}

function Button({ label, onPress, tone, selected, disabled, testID }: { label: string; onPress(): void; tone?: 'primary' | 'danger'; selected?: boolean; disabled?: boolean; testID?: string }) {
  return <Pressable onPress={onPress} disabled={disabled} testID={testID} accessibilityRole="button" accessibilityState={{ selected, disabled }}
    style={({ pressed }) => [s.button, tone === 'primary' && s.primary, selected && s.selected, (pressed || disabled) && s.pressed]}>
    <Text style={[s.buttonText, tone === 'primary' && s.primaryText, tone === 'danger' && { color: colors.red }]}>{label}</Text>
  </Pressable>;
}

const s = StyleSheet.create({
  pressed: { opacity: 0.6 },
  body: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  intro: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  spinner: { marginVertical: 24 },
  card: { backgroundColor: colors.surfaceRaised, borderRadius: 10, padding: 12, gap: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  addCard: { backgroundColor: colors.surface },
  pairTitle: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  arrow: { color: colors.muted, fontWeight: '400' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusSpinner: { transform: [{ scale: 0.7 }], width: 12, height: 12 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  progress: { gap: 6 },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.surfaceSunken, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3, backgroundColor: colors.blue },
  currentFile: { color: colors.muted, fontSize: 12, fontFamily: fonts.mono },
  status: { fontSize: 13, flexShrink: 1 },
  confirm: { backgroundColor: colors.surfaceSunken, borderRadius: 8, padding: 10, gap: 8 },
  confirmText: { color: colors.ink, fontSize: 13, lineHeight: 19 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6, backgroundColor: colors.surfaceSunken, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  selected: { borderColor: colors.blue },
  primary: { backgroundColor: colors.blue, borderColor: colors.blue },
  buttonText: { color: colors.inkDim, fontSize: 13 },
  primaryText: { color: colors.terminal, fontWeight: '600' },
  list: { gap: 4, paddingTop: 4 },
  listItem: { color: colors.inkDim, fontSize: 12, fontFamily: fonts.mono },
  label: { color: colors.muted, fontSize: 12 },
  value: { color: colors.ink, fontSize: 13 },
  input: { color: colors.ink, fontSize: 13, backgroundColor: colors.surfaceSunken, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  rules: { color: colors.ink, fontSize: 12, fontFamily: fonts.mono, minHeight: 120, backgroundColor: colors.surfaceSunken, borderRadius: 6, padding: 8, textAlignVertical: 'top' },
  link: { color: colors.blue, fontSize: 12 },
  error: { color: colors.red, fontSize: 13 },
});
