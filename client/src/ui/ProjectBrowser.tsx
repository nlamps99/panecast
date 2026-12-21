import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { parseUnifiedDiff, summarizeDiffFiles, type DiffFileStatus, type ParsedDiffFile } from '../session/gitDiffParser';
import { ProjectFileSource, RemoteFilesStore } from '../session/remoteFiles';
import { describeError, type RpcChannel, type SurfaceTarget } from '../session/terminalSession';
import { Icon } from './Icon';
import { platformPuller, RemoteFileList } from './RemoteFileList';
import { Sheet } from './Sheet';
import { colors, fonts } from './theme';

type Diff = { root: string; working: string; staged: string; truncated: boolean };
type DiffScope = 'all' | 'working' | 'staged';

const MAX_PREVIEW_LINES = 320;
const STATUS_COLOR: Record<DiffFileStatus, string> = {
  M: colors.blue,
  A: colors.green,
  D: colors.red,
  R: colors.magenta,
};
const STATUS_NAME: Record<DiffFileStatus, string> = {
  M: '修改',
  A: '新增',
  D: '删除',
  R: '重命名',
};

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
  const [notice, setNotice] = useState('');
  const [scope, setScope] = useState<DiffScope>('all');
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  const generation = useRef(0);

  const load = (token: number) => channel.call<Diff>('project.diff', { workspace_id: target.workspaceId, surface_id: target.surfaceId, path: '' }, 20_000)
    .then((result) => {
      if (token !== generation.current) return;
      setDiff(result);
      setFolds({});
    })
    .catch((failure: unknown) => { if (token === generation.current) setError(`读取失败：${describeError(failure)}`); })
    .finally(() => { if (token === generation.current) setBusy(false); });

  const read = () => {
    setBusy(true); setError(''); setNotice('');
    void load(++generation.current);
  };

  useEffect(() => {
    void load(++generation.current);
    return () => { generation.current = -1; };
    // Read once per terminal; 刷新 reads again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, target.workspaceId, target.surfaceId]);

  const workingFiles = useMemo(() => parseUnifiedDiff(diff?.working ?? '', 'working'), [diff?.working]);
  const stagedFiles = useMemo(() => parseUnifiedDiff(diff?.staged ?? '', 'staged'), [diff?.staged]);
  const visibleFiles = useMemo(
    () => (scope === 'working' ? workingFiles : scope === 'staged' ? stagedFiles : [...workingFiles, ...stagedFiles]),
    [scope, workingFiles, stagedFiles],
  );
  const summary = useMemo(() => summarizeDiffFiles(visibleFiles), [visibleFiles]);

  const isExpanded = (file: ParsedDiffFile, index: number): boolean => {
    if (Object.hasOwn(folds, file.key)) return !folds[file.key];
    return visibleFiles.length <= 4 ? index < 2 : index === 0;
  };

  const setAllFolded = (collapsed: boolean) => {
    const next: Record<string, boolean> = {};
    for (const file of visibleFiles) next[file.key] = collapsed;
    setFolds(next);
  };

  const copy = async (text: string, okText = '已复制') => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Clipboard = require('../platform/clipboard') as typeof import('../platform/clipboard');
      if (await Clipboard.setStringAsync(text)) setNotice(okText);
      else setError('复制失败');
    } catch {
      setError('复制失败');
    }
  };

  const allExpanded = visibleFiles.length > 0 && visibleFiles.every((f, idx) => isExpanded(f, idx));

  return <View style={s.diffBody}>
    <View style={s.toolbarRow}>
      <View style={s.scopeTabs} accessibilityRole="tablist">
        <ScopeChip label={`全部 (${workingFiles.length + stagedFiles.length})`} selected={scope === 'all'} onPress={() => setScope('all')} />
        <ScopeChip label={`未暂存 (${workingFiles.length})`} selected={scope === 'working'} onPress={() => setScope('working')} />
        <ScopeChip label={`已暂存 (${stagedFiles.length})`} selected={scope === 'staged'} onPress={() => setScope('staged')} />
      </View>
      <View style={s.row}>
        <Button label="刷新" onPress={read} disabled={busy} />
        {visibleFiles.length > 1 ? (
          <Button label={allExpanded ? '全部折叠' : '全部展开'} onPress={() => setAllFolded(allExpanded)} />
        ) : null}
        {diff && (diff.working || diff.staged) ? (
          <Button label="复制差异" onPress={() => void copy(`未暂存\n${diff.working}\n已暂存\n${diff.staged}`, '已复制完整差异')} />
        ) : null}
      </View>
    </View>
    {diff?.root ? <Text selectable style={s.note}>{diff.root}</Text> : null}
    {notice ? <Text style={s.notice}>{notice}</Text> : null}
    {busy ? <ActivityIndicator color={colors.green} /> : null}
    {error ? <Text style={s.error}>{error}</Text> : null}
    {diff ? <>
      {diff.truncated ? <Text style={s.note}>差异过大，电脑只返回了部分内容。</Text> : null}
      {visibleFiles.length > 0 ? (
        <View style={s.summaryBar}>
          <Text style={s.summaryText}>共 {summary.fileCount} 个改动文件</Text>
          <View style={s.statRow}>
            <Text style={s.addedStat}>+{summary.additions}</Text>
            <Text style={s.removedStat}>−{summary.deletions}</Text>
          </View>
        </View>
      ) : (
        <View style={s.emptyBox}>
          <Text style={s.emptyText}>
            {scope === 'working' ? '工作区没有未暂存改动' : scope === 'staged' ? '暂存区没有已暂存改动' : '当前 Git 工作区干净，没有未提交改动'}
          </Text>
        </View>
      )}
      {visibleFiles.map((file, index) => (
        <DiffFileCard
          key={file.key}
          file={file}
          showSectionBadge={scope === 'all'}
          expanded={isExpanded(file, index)}
          onToggle={() => {
            const currentlyExpanded = isExpanded(file, index);
            setFolds((prev) => ({ ...prev, [file.key]: currentlyExpanded }));
          }}
          onCopyPath={() => void copy(file.path, `已复制路径：${file.path}`)}
        />
      ))}
    </> : null}
  </View>;
}

function DiffFileCard({
  file,
  showSectionBadge,
  expanded,
  onToggle,
  onCopyPath,
}: {
  file: ParsedDiffFile;
  showSectionBadge: boolean;
  expanded: boolean;
  onToggle: () => void;
  onCopyPath: () => void;
}) {
  const [showAllLines, setShowAllLines] = useState(false);
  const flatLines = useMemo(() => file.hunks.flatMap((h) => h.lines), [file.hunks]);
  const truncatedLines = !showAllLines && flatLines.length > MAX_PREVIEW_LINES;
  const shownLines = truncatedLines ? flatLines.slice(0, MAX_PREVIEW_LINES) : flatLines;
  const statusColor = STATUS_COLOR[file.status];

  return (
    <View style={s.fileCard}>
      <View style={s.fileHeader}>
        <Pressable
          onPress={onToggle}
          style={({ pressed }) => [s.fileHeaderMain, pressed && s.pressed]}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={`${STATUS_NAME[file.status]}文件 ${file.path}，新增 ${file.additions} 行，删除 ${file.deletions} 行`}
        >
          <Text style={s.chevron}>{expanded ? '▾' : '▸'}</Text>
          <View style={[s.statusBadge, { borderColor: statusColor }]}>
            <Text style={[s.statusText, { color: statusColor }]}>{file.status}</Text>
          </View>
          <View style={s.pathBox}>
            <Text style={s.filePath} numberOfLines={1}>
              {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
            </Text>
            {showSectionBadge ? (
              <Text style={[s.sectionTag, file.section === 'staged' && s.sectionTagStaged]}>
                {file.section === 'staged' ? '已暂存' : '未暂存'}
              </Text>
            ) : null}
          </View>
          {file.binary ? (
            <Text style={s.binaryBadge}>二进制</Text>
          ) : (
            <View style={s.statRow}>
              {file.additions > 0 || file.deletions === 0 ? <Text style={s.addedStat}>+{file.additions}</Text> : null}
              {file.deletions > 0 ? <Text style={s.removedStat}>−{file.deletions}</Text> : null}
            </View>
          )}
        </Pressable>
        <Pressable
          onPress={onCopyPath}
          hitSlop={8}
          style={({ pressed }) => [s.copyPathButton, pressed && s.pressed]}
          accessibilityRole="button"
          accessibilityLabel={`复制文件路径 ${file.path}`}
        >
          <Icon name="copy" size={13} color={colors.muted} />
        </Pressable>
      </View>
      {expanded ? (
        <View style={s.hunkContainer}>
          {file.binary && shownLines.length === 0 ? (
            <Text style={s.binaryNote}>二进制文件已修改，无法直接展示文本差异。</Text>
          ) : shownLines.length === 0 ? (
            <Text style={s.binaryNote}>仅文件模式或重命名变更，无正文行差异。</Text>
          ) : (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.hunkScroll}>
              <View style={s.hunkLines}>
                {shownLines.map((line, i) => (
                  <View
                    key={i}
                    style={[
                      s.diffLineRow,
                      line.kind === 'add' && s.diffLineAddBg,
                      line.kind === 'del' && s.diffLineDelBg,
                      line.kind === 'hunk' && s.diffLineHunkBg,
                    ]}
                  >
                    <Text
                      selectable
                      style={[
                        s.code,
                        line.kind === 'add' && s.added,
                        line.kind === 'del' && s.removed,
                        line.kind === 'hunk' && s.hunkHeader,
                        line.kind === 'meta' && s.note,
                      ]}
                    >
                      {line.text || ' '}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          )}
          {truncatedLines ? (
            <Pressable onPress={() => setShowAllLines(true)} style={s.moreButton} accessibilityRole="button" accessibilityLabel="展开当前文件剩余差异">
              <Text style={s.moreButtonText}>展开剩余 {flatLines.length - MAX_PREVIEW_LINES} 行差异</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function ScopeChip({ label, selected, onPress }: { label: string; selected: boolean; onPress(): void }) {
  return (
    <Pressable style={[s.scopeChip, selected && s.scopeChipSelected]} onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected }}>
      <Text style={[s.scopeLabel, selected && s.scopeLabelSelected]}>{label}</Text>
    </Pressable>
  );
}

function Tab({ label, selected, onPress }: { label: string; selected: boolean; onPress(): void }) {
  return <Pressable style={[s.tab, selected && s.tabSelected]} onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected }}>
    <Text style={[s.label, selected && s.labelSelected]}>{label}</Text>
  </Pressable>;
}

function Button({ label, onPress, disabled }: { label: string; onPress(): void; disabled?: boolean }) {
  return (
    <Pressable style={[s.button, disabled && s.disabled]} onPress={onPress} disabled={disabled} accessibilityRole="button">
      <Text style={s.buttonLabel}>{label}</Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  body: { paddingTop: 6, gap: 10 },
  tabs: { flexDirection: 'row', gap: 4, marginHorizontal: 16, padding: 3, borderRadius: 18, backgroundColor: colors.surfaceSunken, alignSelf: 'flex-start' },
  tab: { paddingHorizontal: 16, paddingVertical: 7, borderRadius: 15 },
  tabSelected: { backgroundColor: colors.surfaceRaised },
  labelSelected: { color: colors.ink, fontWeight: '700' },
  diffBody: { paddingHorizontal: 16, paddingBottom: 20, gap: 11 },
  toolbarRow: { gap: 9 },
  scopeTabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  scopeChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 15, backgroundColor: colors.surfaceSunken, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider },
  scopeChipSelected: { backgroundColor: colors.ink, borderColor: colors.ink },
  scopeLabel: { color: colors.inkDim, fontSize: 12.5, fontWeight: '500' },
  scopeLabelSelected: { color: colors.canvas, fontWeight: '700' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { paddingHorizontal: 13, paddingVertical: 7, borderRadius: 15, backgroundColor: colors.surfaceRaised, alignSelf: 'flex-start' },
  disabled: { opacity: 0.42 },
  buttonLabel: { color: colors.ink, fontSize: 12.5, fontWeight: '600' },
  label: { color: colors.inkDim, fontSize: 13, fontWeight: '500' },
  note: { color: colors.muted, fontSize: 12 },
  notice: { color: colors.green, fontSize: 12, fontWeight: '500' },
  error: { color: colors.red, fontSize: 13 },
  summaryBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14, backgroundColor: colors.surfaceSunken },
  summaryText: { color: colors.inkDim, fontSize: 12.5, fontWeight: '600' },
  statRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  addedStat: { color: colors.green, fontFamily: fonts.mono, fontSize: 12, fontWeight: '700' },
  removedStat: { color: colors.red, fontFamily: fonts.mono, fontSize: 12, fontWeight: '700' },
  emptyBox: { paddingVertical: 24, alignItems: 'center' },
  emptyText: { color: colors.muted, fontSize: 13.5 },
  fileCard: { borderRadius: 16, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider, overflow: 'hidden' },
  fileHeader: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surfaceSunken },
  fileHeaderMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 8, paddingVertical: 11 },
  pressed: { backgroundColor: colors.surfaceRaised },
  chevron: { color: colors.muted, fontFamily: fonts.mono, fontSize: 12 },
  statusBadge: { width: 21, height: 21, borderRadius: 6, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  statusText: { fontFamily: fonts.mono, fontSize: 11, fontWeight: '700' },
  pathBox: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  filePath: { flexShrink: 1, color: colors.ink, fontFamily: fonts.mono, fontSize: 12, fontWeight: '600' },
  sectionTag: { color: colors.muted, fontSize: 10, paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 6, backgroundColor: colors.surface },
  sectionTagStaged: { color: colors.green },
  binaryBadge: { color: colors.yellow, fontSize: 11, fontWeight: '600' },
  copyPathButton: { width: 36, height: 38, alignItems: 'center', justifyContent: 'center', borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.divider },
  hunkContainer: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  hunkScroll: { minWidth: '100%' },
  hunkLines: { minWidth: '100%', paddingVertical: 5 },
  diffLineRow: { paddingHorizontal: 12, paddingVertical: 1.5 },
  diffLineAddBg: { backgroundColor: 'rgba(52, 211, 153, 0.12)' },
  diffLineDelBg: { backgroundColor: 'rgba(248, 113, 113, 0.12)' },
  diffLineHunkBg: { backgroundColor: colors.surfaceSunken },
  code: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 12, lineHeight: 18 },
  added: { color: colors.green },
  removed: { color: colors.red },
  hunkHeader: { color: colors.cyan },
  binaryNote: { color: colors.muted, fontSize: 12.5, padding: 14 },
  moreButton: { paddingVertical: 10, alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider, backgroundColor: colors.surfaceSunken },
  moreButtonText: { color: colors.ink, fontSize: 12.5, fontWeight: '600' },
});
