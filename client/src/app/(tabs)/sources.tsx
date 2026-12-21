import { router, useFocusEffect, useLocalSearchParams, usePathname } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, KeyboardAvoidingView, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SourceStore, type AgentRequest, type SourceInfo } from '../../session/sourceStore';
import { agentTimeline, type AgentTimelineRow } from '../../session/agentTimeline';
import { AgentMessage, AgentToolsSummary } from '../../ui/AgentConversationItem';
import { GlassSurface } from '../../ui/GlassSurface';
import { Icon } from '../../ui/Icon';
import { ImageLightboxModal, TerminalImageContext, type LightboxTarget, type TerminalImageContextValue } from '../../ui/RemoteImage';
import { fileName } from '../../session/filePreview';
import { useConnectionStatus, useMachine, useStore } from '../../state/hooks';
import { ComputerBar } from '../../ui/ComputerBar';
import { DialogModal, NameDialog } from '../../ui/NameDialog';
import { colors, fonts } from '../../ui/theme';
import { sessionMemory } from '../../state/sessionMemory';
import { SourceNavigation } from '../../state/sourceNavigation';
import { conversationCache } from '../../session/conversationCache';
import { openSurface } from '../../state/navigation';

const modes = { terminal: '终端', history: '仅历史', attach: '连到正在运行的 Codex', managed: '由 Panecast 运行' };
const statuses = { online: '在线', offline: '离线', revoked: '未授权', unknown: '检查中' };

export default function SourcesScreen() {
  const machine = useMachine();
  return <SourcesContent key={machine.computer?.id ?? 'demo'} />;
}

function SourcesContent() {
  const machine = useMachine(), insets = useSafeAreaInsets();
  const computerId = machine.computer?.id ?? 'demo';
  const cache = useMemo(() => computerId === 'demo' ? undefined : conversationCache(computerId), [computerId]);
  const store = useMemo(() => new SourceStore(machine.channel, { cache }), [machine.channel, cache]);
  const state = useStore(store);
  const connection = useConnectionStatus(machine.channel);
  const source = state.sources.find((s) => s.id === state.sourceId);
  const [newConversation, setNewConversation] = useState(false);
  const routeParams = useLocalSearchParams<{ sourceId?: string; threadId?: string }>();
  const pathname = usePathname();
  const routeSourceId = typeof routeParams.sourceId === 'string' ? routeParams.sourceId : null;
  const routeThreadId = typeof routeParams.threadId === 'string' ? routeParams.threadId : null;
  const navigation = useMemo(() => new SourceNavigation(store), [store]);
  useEffect(() => () => { navigation.cancel(); store.dispose(); }, [store, navigation]);
  useEffect(() => {
    const listener = AppState.addEventListener('change', (next) => { if (next !== 'active') void cache?.flush(); else void store.readThread(); });
    return () => listener.remove();
  }, [cache, store]);
  useFocusEffect(useCallback(() => { void store.refresh(); const timer = setInterval(() => void store.refresh(), 15_000); return () => clearInterval(timer); }, [store]));

  useEffect(() => {
    if (pathname !== '/sources' || state.supported !== true) return;
    const routeKey = `${computerId}:${routeSourceId ?? 'saved'}:${routeThreadId ?? ''}`;
    if (navigation.completed === routeKey) return;
    const saved = sessionMemory.computer(computerId).source;
    const sourceId = routeSourceId ?? saved?.sourceId;
    const threadId = routeSourceId ? routeThreadId : saved?.threadId;
    const found = state.sources.find((s) => s.id === sourceId);
    if (!found?.enabled || (found.status !== 'online' && !store.hasCachedSource(found.id))) return;
    void navigation.open(found.id, threadId, () => {
      const current = store.getState();
      if (current.sourceId) sessionMemory.rememberSource(computerId, { sourceId: current.sourceId, threadId: current.thread?.id ?? null });
      navigation.markCompleted(`${computerId}:saved:`);
      if (routeSourceId) router.setParams({ sourceId: undefined, threadId: undefined });
    }).catch(() => {});
    const taskVersion = navigation.version;
    return () => navigation.cancel(taskVersion);
  }, [computerId, pathname, connection.state, routeSourceId, routeThreadId, state.sources, state.supported, store, navigation]);

  useEffect(() => {
    if (pathname !== '/sources') return;
    const unsubscribe = store.subscribe(() => {
    if (navigation.active) return;
    const current = store.getState();
    if (current.sourceId) sessionMemory.rememberSource(computerId, { sourceId: current.sourceId, threadId: current.thread?.id ?? null });
    });
    return () => { unsubscribe(); };
  }, [computerId, pathname, store, navigation]);

  const open = async (item: SourceInfo) => {
    navigation.cancel(); navigation.markCompleted(`${computerId}:saved:`);
    const intent = navigation.version;
    if (routeSourceId) router.setParams({ sourceId: undefined, threadId: undefined });
    if (item.type === 'codex') { await store.selectSource(item.id); return; }
    await machine.workspaces.refresh();
    if (navigation.version !== intent) return;
    const window = machine.workspaces.getState().windows.find((w) => w.sourceId === item.id);
    if (window) await machine.workspaces.selectWindow(window.id);
    if (navigation.version !== intent) return;
    router.navigate('/');
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { paddingTop: insets.top + 12, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }]}>
      <View style={styles.header}>
        <Text style={styles.title}>{state.thread ? 'Codex 会话' : source ? source.name : '来源'}</Text>
        {source ? <Button label="返回" onPress={() => { navigation.cancel(); navigation.markCompleted(`${computerId}:saved:`); if (routeSourceId) router.setParams({ sourceId: undefined, threadId: undefined }); if (state.thread) void store.selectSource(source.id); else { sessionMemory.rememberSource(computerId, null); void store.selectSource(null); } }} /> : <Button label="刷新" onPress={() => void store.refresh()} />}
      </View>
      <ComputerBar />
      {connection.state !== 'open' ? <Text style={styles.warning}>正在连接电脑，恢复后才能操作</Text> : null}
      {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
      {state.loading && !state.turns.length ? <ActivityIndicator color={colors.green} style={{ marginVertical: 8 }} /> : null}
      {!source ? (
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.help}>这台电脑上能连的终端和 Codex 都列在这里。</Text>
          {state.supported === false ? <Text style={styles.help}>这台电脑上的 Panecast 版本较旧，只能连一种终端。在电脑上安装新版 Panecast 后，这里会显示 cmux、tmux 和 Codex；现在的终端仍可以从「工作区」打开。</Text> : null}
          {state.supported && !state.sources.length ? <Text style={styles.help}>这台电脑上还没有可连的终端或 Codex。在电脑上打开 cmux、tmux 或用过 Codex 后，一分钟内会自动出现，也可以点右上角的「刷新」。</Text> : null}
          {state.sources.map((item) => (
            <Pressable key={item.id} onPress={() => void open(item)} disabled={!item.enabled || (item.status !== 'online' && !store.hasCachedSource(item.id))} style={styles.card} accessibilityRole="button" accessibilityLabel={`打开 ${item.name}`}>
              <View style={styles.row}><Text style={styles.cardTitle}>{item.name}</Text><Text style={{ color: item.status === 'online' ? colors.green : colors.muted }}>{item.status !== 'online' && store.hasCachedSource(item.id) ? '本机记录' : statuses[item.status]}</Text></View>
              <Text style={styles.meta}>{item.type} · {modes[item.mode]} · {item.capabilities.control && item.status === 'online' ? '可操作' : '只读'}</Text>
              {item.error ? <Text style={styles.error}>{item.error}</Text> : null}
            </Pressable>
          ))}
          <Text style={styles.help}>能不能操作、能看哪些来源，由电脑上的设置决定。标为「仅历史」的 Codex 只能看保存的对话，要继续对话，得连到正在运行的 Codex。</Text>
        </ScrollView>
      ) : state.thread ? (
        <Conversation key={`${source.id}:${state.thread.id}`} source={source} store={store} connected={connection.state === 'open'} />
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.row}><Text style={styles.meta}>{modes[source.mode]} · {source.capabilities.control ? '可操作' : '只读'}</Text><Button label="刷新" onPress={() => void store.loadThreads()} /></View>
          {source.capabilities.control ? <Button label="新建对话" disabled={state.busy || connection.state !== 'open' || source.status !== 'online'} onPress={() => { setNewConversation(true); void store.loadProjects(); }} /> : null}
          {!state.loading && !state.threads.length ? <Text style={styles.help}>没有可显示的会话</Text> : null}
          {state.threads.map((thread) => <Pressable key={thread.id} style={styles.card} onPress={() => { navigation.cancel(); navigation.markCompleted(`${computerId}:saved:`); if (routeSourceId) router.setParams({ sourceId: undefined, threadId: undefined }); void store.openThread(thread.id); }} accessibilityRole="button"><Text style={styles.cardTitle}>{thread.name}</Text><Text style={styles.meta} numberOfLines={2}>{thread.cwd}</Text><Text style={styles.meta}>{thread.writerState === 'other_process' ? '仍在原 Codex 进程中打开' : thread.live === false || thread.status?.type === 'history' ? '已保存的历史' : thread.status?.type === 'active' ? '正在运行 · 已连接' : thread.live ? '已连接 · 可继续' : thread.status?.type ?? '已保存'}</Text></Pressable>)}
          {state.threadCursor ? <Button label="更多会话" disabled={state.loading} onPress={() => void store.loadThreads(true)} /> : null}
        </ScrollView>
      )}
      {newConversation && source ? <NewConversation store={store} onClose={() => setNewConversation(false)} /> : null}
    </KeyboardAvoidingView>
  );
}

function Conversation({ source, store, connected }: { source: SourceInfo; store: SourceStore; connected: boolean }) {
  const machine = useMachine();
  const state = useStore(store);
  const [draft, setDraft] = useState('');
  const draftRef = useRef('');
  const inputRef = useRef<TextInputInstance>(null);
  const listRef = useRef<FlatList<AgentTimelineRow>>(null);
  const followInput = useRef(false);
  const followTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (followTimer.current) clearTimeout(followTimer.current); }, []);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxTarget | null>(null);
  const [expandedTools, setExpandedTools] = useState<ReadonlySet<string>>(() => new Set());
  const active = state.activeTurnId;
  const occupiedElsewhere = state.thread?.writerState === 'other_process';
  const liveControl = source.capabilities.control && state.thread?.live !== false;
  const canManage = connected && source.status === 'online' && source.capabilities.control && !occupiedElsewhere && state.threadVerified && !state.busy && !state.loading;
  const canControl = canManage && liveControl;
  const rows = useMemo(() => agentTimeline(state.turns, expandedTools, active).reverse(), [state.turns, expandedTools, active]);
  const workspacesState = useStore(machine.workspaces);
  const sessionState = useStore(machine.session);
  const firstFallbackTarget = (() => {
    for (const ws of workspacesState.workspaces) {
      const first = (workspacesState.surfaces[ws.id] ?? [])[0];
      if (first) return { workspaceId: ws.id, surfaceId: first.id };
    }
    return null;
  })();
  const imageTarget = state.thread?.originalTerminal
    ? { workspaceId: state.thread.originalTerminal.workspaceId, surfaceId: state.thread.originalTerminal.surfaceId }
    : sessionState.target ?? firstFallbackTarget;
  const imageContext: TerminalImageContextValue | null = imageTarget ? {
    channel: machine.channel,
    target: imageTarget,
    fallbackSurfaceId: imageTarget.surfaceId,
    windowId: workspacesState.selectedWindowId,
    shared: Boolean(machine.computer?.share),
    connected,
    openPath: (path, label) => setLightbox({ kind: 'path', path, label: label ?? fileName(path) }),
    openUri: (uri, label) => setLightbox({ kind: 'uri', uri, label: label ?? '图片' }),
    openSnapshot: (label) => setLightbox({ kind: 'snapshot', label: label ?? '电脑画面' }),
  } : null;
  return (
    <TerminalImageContext.Provider value={imageContext}>
    <View style={styles.conversation}>
      <View style={styles.threadHeader}>
        <View style={styles.threadMetaCol}>
          <Text style={styles.cardTitle} numberOfLines={1}>{state.thread?.name}</Text>
          <Text style={styles.meta} numberOfLines={1}>{state.thread?.cwd}</Text>
        </View>
        <View style={styles.threadActions}>
          <Pressable onPress={() => void store.readThread()} disabled={!connected} style={[styles.smallPill, !connected && styles.dim]} accessibilityRole="button" accessibilityLabel="刷新会话">
            <Icon name="sync" size={13} color={colors.inkDim} />
          </Pressable>
          {source.capabilities.control ? (
            <Pressable disabled={!canManage} onPress={() => setRenameOpen(true)} style={[styles.smallPill, !canManage && styles.dim]} accessibilityRole="button" accessibilityLabel="重命名">
              <Text style={styles.smallPillText}>重命名</Text>
            </Pressable>
          ) : null}
          {source.capabilities.control ? (
            <Pressable disabled={!canManage} onPress={() => setArchiveOpen(true)} style={[styles.smallPill, !canManage && styles.dim]} accessibilityRole="button" accessibilityLabel="归档">
              <Text style={styles.smallPillText}>归档</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      {state.fromCache ? <Text style={styles.meta}>{state.loading && connected ? '已显示本机历史，正在更新最新消息…' : '当前显示本机历史'}</Text> : null}
      <FlatList
        ref={listRef}
        testID="codex-messages" style={{ flex: 1 }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        data={rows} keyExtractor={(row) => row.key} initialNumToRender={10} maxToRenderPerBatch={10} windowSize={7}
        inverted maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 60 }}
        onContentSizeChange={() => { if (followInput.current) listRef.current?.scrollToOffset({ offset: 0, animated: false }); }}
        onEndReached={() => { if (!state.historyError) void store.loadOlder(); }} onEndReachedThreshold={1.5}
        ListFooterComponent={<View style={styles.historyBoundary}>
          {state.historyLoading ? <ActivityIndicator color={colors.inkDim} /> : null}
          {state.historyError ? <><Text style={styles.error}>{state.historyError}</Text><Button label="重试读取历史" disabled={!connected || state.historyLoading} onPress={() => void store.loadOlder()} /></>
            : state.historyCursor ? <Text style={styles.meta}>{connected ? '继续上滑，自动读取更早消息' : '连接后可继续读取更早消息'}</Text>
              : state.turns.length ? <Text style={styles.meta}>已到会话开头</Text> : null}
        </View>}
        renderItem={({ item: row }) => row.kind === 'item' ? <AgentMessage item={row.item} /> : row.kind === 'tools' ? <AgentToolsSummary group={row} onToggle={() => setExpandedTools((current) => {
          const next = new Set(current);
          if (next.has(row.key)) next.delete(row.key); else next.add(row.key);
          return next;
        })} /> : <View style={{ gap: 6 }}>
          {row.turnId === active && liveControl ? <Text style={styles.meta}>Codex 正在思考…</Text> : null}
          {row.omitted > 0 ? <Text style={styles.meta}>还有 {row.omitted} 条较早的工具记录未加载，完整记录可在电脑查看。</Text> : null}
          {row.error ? <Text style={styles.error}>{row.error}</Text> : null}
        </View>}
        ListHeaderComponent={<View style={{ gap: 12 }}>
          {state.submissions.map((submission) => <View key={submission.id} style={{ gap: 4 }}>
            <AgentMessage item={{ id: submission.id, type: 'userMessage', content: [{ type: 'text', text: submission.text.slice(0, 4000) }] }} />
            <Text style={[styles.meta, { alignSelf: 'flex-end', marginRight: 6 }]}>
              {submission.status === 'sending' ? '正在发送…' : submission.status === 'unknown' ? '发送未确认，请先刷新会话检查' : submission.mode === 'steer' ? '追加指令已接收' : '已送达 Codex'}
            </Text>
          </View>)}
        </View>}
        ListEmptyComponent={!state.loading ? <Text style={styles.help}>开始发送消息，与 Codex 一起处理这个项目。</Text> : undefined}
      />
      {state.requests.map((request) => <RequestCard key={request.id} request={request} store={store} enabled={canControl} />)}
      {!liveControl && source.capabilities.control ? <View style={styles.resume}>
        <Text style={styles.help}>{occupiedElsewhere
          ? '这条对话仍由原 Codex 终端或服务打开，即使任务已完成也可能被占用。可以去原终端操作；关闭原会话后可重试，也可以从历史新建一条对话。'
          : '可直接发消息继续这条对话，或基于它的历史开始一条新对话。'}</Text>
        <View style={styles.row}>
          {state.thread?.originalTerminal ? <Button label="去原终端继续" disabled={!connected} onPress={() => {
            const terminal = store.getState().thread?.originalTerminal;
            if (terminal) openSurface(machine, terminal.workspaceId, terminal.surfaceId);
          }} /> : null}
          <Button label={state.busy ? '正在连接…' : occupiedElsewhere ? '重试继续对话' : '继续对话'} disabled={!connected || !state.threadVerified || state.busy || state.loading} onPress={() => void store.action('agent.resume')} />
          <Button label="从历史新建" disabled={!connected || !state.threadVerified || state.busy || state.loading} onPress={() => void store.action('agent.fork')} />
        </View>
      </View> : !source.capabilities.control ? <Text style={styles.help}>当前来源只读。请切换到已授权操作的 Codex 桌面来源来继续或新建对话。</Text> : null}
      {source.capabilities.control && !occupiedElsewhere ? (
        <GlassSurface style={styles.composerCapsule} fallbackStyle={styles.composerFallback}>
          <TextInput
            ref={inputRef}
            multiline
            defaultValue=""
            onChangeText={(value) => { draftRef.current = value; setDraft(value); }}
            placeholder={active ? '追加指令给 Codex…' : '给 Codex 发消息…'}
            placeholderTextColor={colors.muted}
            style={styles.capsuleInput}
            accessibilityLabel="Codex 消息"
          />
          {active && !draft.trim() ? (
            <Pressable
              disabled={!canControl}
              onPress={() => void store.action('agent.interrupt', { turn_id: active })}
              style={[styles.circleAction, styles.stopCircle, !canControl && styles.dim]}
              accessibilityRole="button"
              accessibilityLabel="停止"
              hitSlop={8}
            >
              <Icon name="stop" size={12} color={colors.terminalText} />
            </Pressable>
          ) : (
            <Pressable
              disabled={!canManage || !draft.trim()}
              onPress={() => {
                const sent = draft;
                followInput.current = true;
                if (followTimer.current) clearTimeout(followTimer.current);
                void store.action(active ? 'agent.steer' : 'agent.send', { text: sent, ...(active ? { turn_id: active } : {}) }).then((ok) => {
                  if (ok && draftRef.current === sent) { inputRef.current?.clear(); draftRef.current = ''; setDraft(''); }
                  if (ok) listRef.current?.scrollToOffset({ offset: 0, animated: true });
                  followTimer.current = setTimeout(() => { followInput.current = false; }, 300);
                });
              }}
              style={[styles.circleAction, canManage && draft.trim() ? styles.sendCircleReady : styles.sendCircleIdle]}
              accessibilityRole="button"
              accessibilityLabel={active ? '追加' : '发送'}
              hitSlop={8}
            >
              {state.busy ? (
                <ActivityIndicator size="small" color={colors.terminal} />
              ) : (
                <Icon name="arrowUp" size={15} color={canManage && draft.trim() ? colors.terminal : colors.muted} />
              )}
            </Pressable>
          )}
        </GlassSurface>
      ) : null}
      {renameOpen ? <NameDialog visible title="重命名会话" initialValue={state.thread?.name} confirmLabel="保存" onCancel={() => setRenameOpen(false)} onSubmit={(name) => { setRenameOpen(false); void store.action('agent.rename', { name }); }} /> : null}
      <DialogModal visible={archiveOpen} placement="bottom" onDismiss={() => setArchiveOpen(false)}>
        <View style={styles.card}><Text style={styles.cardTitle}>归档这个会话？</Text><Text style={styles.help}>归档后可以在电脑上的 Codex 历史中找回。</Text><View style={styles.row}><Button label="取消" onPress={() => setArchiveOpen(false)} /><Button label="归档" disabled={!canManage} onPress={() => { setArchiveOpen(false); void store.action('agent.archive'); }} /></View></View>
      </DialogModal>
      <ImageLightboxModal
        request={lightbox}
        channel={machine.channel}
        target={imageTarget}
        fallbackSurfaceId={imageTarget?.surfaceId ?? null}
        windowId={workspacesState.selectedWindowId}
        shared={Boolean(machine.computer?.share)}
        onClose={() => setLightbox(null)}
      />
    </View>
    </TerminalImageContext.Provider>
  );
}

function NewConversation({ store, onClose }: { store: SourceStore; onClose(): void }) {
  const state = useStore(store);
  const [selected, setSelected] = useState<string | null>(null);
  const title = useRef('');
  const projectId = selected ?? state.projects[0]?.id;
  return <DialogModal visible placement="top" onDismiss={onClose}>
    <View style={styles.card}>
      <Text style={styles.cardTitle}>新建对话</Text>
      <Text style={styles.help}>选择电脑上的项目目录</Text>
      <TextInput defaultValue="" onChangeText={(value) => { title.current = value; }} placeholder="对话名称（可选）" placeholderTextColor={colors.muted} style={[styles.input, { flex: 0 }]} accessibilityLabel="对话名称" />
      {state.projectsLoading ? <ActivityIndicator color={colors.green} /> : null}
      <ScrollView style={{ maxHeight: 260 }} keyboardShouldPersistTaps="handled">
        {state.projects.map((project) => <Pressable key={project.id} onPress={() => setSelected(project.id)} style={[styles.project, project.id === projectId && styles.projectSelected]} accessibilityRole="button" accessibilityLabel={`选择项目 ${project.name}`}>
          <Text style={styles.cardTitle}>{project.id === projectId ? '✓ ' : ''}{project.name}</Text><Text numberOfLines={2} style={styles.meta}>{project.cwd}</Text>
        </Pressable>)}
      </ScrollView>
      {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
      {!state.projectsLoading && !state.projects.length ? <Text style={styles.help}>没有可用目录，请刷新或在电脑端配置项目。</Text> : null}
      <View style={styles.row}><Button label="取消" onPress={onClose} /><Button label="创建对话" disabled={!projectId || state.projectsLoading || state.busy} onPress={() => {
        void store.action('agent.create', { project_id: projectId, ...(title.current.trim() ? { name: title.current.trim() } : {}) }).then((ok) => { if (ok) onClose(); });
      }} /></View>
    </View>
  </DialogModal>;
}

function RequestCard({ request, store, enabled }: { request: AgentRequest; store: SourceStore; enabled: boolean }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const questions = request.params.questions ?? [];
  return <View style={styles.card}>
    <Text style={styles.cardTitle}>等待回应</Text>
    {request.params.reason ? <Text style={styles.messageText}>{request.params.reason}</Text> : null}
    {request.params.command ? <Text selectable style={styles.code}>{request.params.command}</Text> : null}
    {!request.supported ? <Text style={styles.help}>这个请求需要在电脑上的 Codex 中处理。</Text> : request.method === 'tool/requestUserInput' ? <>
      {questions.map((question) => <View key={question.id} style={{ gap: 6 }}><Text style={styles.messageText}>{question.question}</Text>
        {question.options?.map((option) => <Button key={option.label} label={`${answers[question.id] === option.label ? '✓ ' : ''}${option.label}${option.description ? ` · ${option.description}` : ''}`} disabled={!enabled} onPress={() => setAnswers((current) => ({ ...current, [question.id]: option.label }))} />)}
        <TextInput style={styles.input} value={answers[question.id] ?? ''} onChangeText={(value) => setAnswers((current) => ({ ...current, [question.id]: value }))} placeholder="输入回答" placeholderTextColor={colors.muted} accessibilityLabel={question.question} />
      </View>)}
      <Button label="提交回答" disabled={!enabled || questions.some((q) => !answers[q.id]?.trim())} onPress={() => void store.action('agent.respond', { request_id: request.id, answers: Object.fromEntries(questions.map((q) => [q.id, [answers[q.id]]])) })} />
    </> : <View style={styles.row}>
      <Button label="允许这次操作" disabled={!enabled} onPress={() => void store.action('agent.respond', { request_id: request.id, decision: 'accept' })} />
      <Button label="拒绝" disabled={!enabled} onPress={() => void store.action('agent.respond', { request_id: request.id, decision: 'decline' })} />
    </View>}
  </View>;
}

function Button({ label, onPress, disabled = false }: { label: string; onPress(): void; disabled?: boolean }) {
  return <Pressable onPress={onPress} disabled={disabled} style={[styles.button, disabled && { opacity: 0.4 }]} accessibilityRole="button" accessibilityState={{ disabled }}><Text style={styles.buttonText}>{label}</Text></Pressable>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas, gap: 8 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, title: { color: colors.ink, fontSize: 26, fontWeight: '700' },
  content: { paddingVertical: 12, paddingBottom: 24, gap: 12 }, row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  card: { backgroundColor: colors.surface, borderRadius: 14, padding: 16, gap: 10 }, cardTitle: { color: colors.ink, fontSize: 16, fontWeight: '600' },
  meta: { color: colors.inkDim, fontSize: 12 }, help: { color: colors.inkDim, fontSize: 13, lineHeight: 21, paddingVertical: 6 },
  error: { color: colors.red, fontSize: 13, lineHeight: 20 }, warning: { color: colors.yellow, fontSize: 13 },
  button: { borderRadius: 16, backgroundColor: colors.surfaceRaised, paddingVertical: 8, paddingHorizontal: 14, alignSelf: 'flex-start', maxWidth: '100%' }, buttonText: { color: colors.ink, fontSize: 13, fontWeight: '500' },
  conversation: { flex: 1, gap: 8, paddingBottom: 6 },
  threadHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 2 },
  threadMetaCol: { flex: 1, minWidth: 0, gap: 2 },
  threadActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  smallPill: { height: 30, paddingHorizontal: 10, borderRadius: 15, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.divider, alignItems: 'center', justifyContent: 'center' },
  smallPillText: { color: colors.inkDim, fontSize: 12, fontWeight: '500' },
  dim: { opacity: 0.4 },
  message: { padding: 12, backgroundColor: colors.surface, borderRadius: 12, gap: 8 }, userMessage: { backgroundColor: colors.surfaceRaised },
  messageText: { color: colors.ink, fontSize: 14.5, lineHeight: 22 }, code: { color: colors.ink, fontFamily: fonts.mono, fontSize: 12, lineHeight: 19 },
  input: { flex: 1, minHeight: 42, maxHeight: 140, color: colors.ink, backgroundColor: colors.surface, borderRadius: 12, padding: 12, fontSize: 14.5 },
  composerCapsule: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, borderRadius: 24, paddingLeft: 14, paddingRight: 6, paddingVertical: 6, overflow: 'hidden', marginBottom: 4 },
  composerFallback: { backgroundColor: 'rgba(30, 32, 44, 0.94)', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255, 255, 255, 0.13)' },
  capsuleInput: { flex: 1, minHeight: 32, maxHeight: 120, color: colors.terminalText, fontSize: 15.5, paddingTop: 6, paddingBottom: 6 },
  circleAction: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  sendCircleReady: { backgroundColor: colors.terminalText },
  sendCircleIdle: { backgroundColor: 'rgba(255, 255, 255, 0.08)' },
  stopCircle: { backgroundColor: 'rgba(255, 255, 255, 0.14)' },
  resume: { gap: 6, paddingBottom: 10 }, project: { padding: 10, gap: 5, borderRadius: 10, marginBottom: 6 }, projectSelected: { backgroundColor: colors.surfaceRaised, borderWidth: 1, borderColor: colors.inkDim },
  delivery: { color: colors.inkDim, fontSize: 12, lineHeight: 18, paddingTop: 6 },
  historyBoundary: { alignItems: 'center', gap: 8, paddingVertical: 12 },
});
