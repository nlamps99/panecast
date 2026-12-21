import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { makeId, useInputLibrary, type InputEntry, type InputLibrary } from '../input/library';
import type { RpcChannel } from '../session/terminalSession';
import { Alert } from '../platform/alert';
import { Sheet } from './Sheet';
import { colors, fonts } from './theme';
import { desktopBridge } from '../platform/desktop';

const thisDevice = () => (desktopBridge() ? '这台电脑' : '这台手机');

type Props = { visible: boolean; onClose(): void; onClosed(): void; library: InputLibrary; workspaceId: string; draft: string; channel: RpcChannel; onInsert(text: string): void };
export function InputLibrarySheet({ visible, onClose, onClosed, library, workspaceId, draft, channel, onInsert }: Props) {
  const { entries, error } = useInputLibrary(library);
  const [filter, setFilter] = useState<'favorite' | 'recent' | 'project'>('favorite');
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<InputEntry | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const shown = entries.filter((e) => (filter === 'favorite' ? e.favorite : filter === 'project' ? e.workspaceId === workspaceId : true)
    && `${e.title}\n${e.text}`.toLowerCase().includes(query.trim().toLowerCase()));
  const importSnippets = async () => {
    try {
      const result = await channel.call<{ snippets?: { name?: string; title?: string; label?: string; text?: string }[] }>('relay.snippets');
      let count = 0;
      for (const e of result.snippets ?? []) {
        if (!e.text?.trim() || entries.some((old) => old.text === e.text)) continue;
        if (library.put({ id: makeId(), title: e.name ?? e.title ?? e.label ?? '', text: e.text, workspaceId: null, favorite: true, at: Date.now() })) count++;
      }
      setMessage(count ? `已导入 ${count} 条常用输入` : '电脑上没有新的常用输入');
    } catch { setMessage('电脑上的 Panecast 版本较旧，还不能导入。请在电脑上更新后再试'); }
  };
  const recentCount = entries.filter((e) => !e.favorite).length;
  const confirmClearRecent = () => Alert.alert('清除最近输入？', `${thisDevice()}上 ${recentCount} 条没收藏的最近输入会被删除，收藏的不受影响。`, [
    { text: '取消', style: 'cancel' },
    { text: '清除', style: 'destructive', onPress: () => library.clearRecent() },
  ]);
  const confirmRemove = (entry: InputEntry) => Alert.alert('删除这条常用输入？', entry.title || entry.text.slice(0, 80), [
    { text: '取消', style: 'cancel' },
    { text: '删除', style: 'destructive', onPress: () => library.remove(entry.id) },
  ]);
  return (
    <Sheet visible={visible} title={editor ? '编辑常用输入' : '常用输入'} onClose={onClose} onClosed={onClosed}>
      <View style={s.body}>
        {error ? <Text style={s.muted}>{error}</Text> : null}
        {editor ? <Editor key={editor.id} entry={editor} onCancel={() => setEditor(null)} onSave={(entry) => { if (library.put(entry)) setEditor(null); }} /> : <>
          <View style={s.row}>{(['favorite', 'recent', 'project'] as const).map((f) => <Pressable key={f} style={[s.button, filter === f && s.active]} onPress={() => setFilter(f)} accessibilityRole="tab" accessibilityState={{ selected: filter === f }}><Text style={s.label}>{f === 'favorite' ? '收藏' : f === 'recent' ? '最近输入' : '当前项目'}</Text></Pressable>)}</View>
          <TextInput style={s.input} placeholder="搜索命令或提示词" placeholderTextColor={colors.muted} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} accessibilityLabel="搜索常用输入" />
          <View style={s.row}>
            <Pressable style={s.button} onPress={() => setEditor({ id: makeId(), title: '', text: draft, workspaceId, favorite: true, at: Date.now() })}><Text style={s.label}>＋ 新建</Text></Pressable>
            <Pressable style={s.button} onPress={() => void importSnippets()}><Text style={s.label}>从电脑导入</Text></Pressable>
            {filter === 'recent' && recentCount > 0 ? <Pressable style={s.button} onPress={confirmClearRecent} accessibilityRole="button"><Text style={s.muted}>清除历史</Text></Pressable> : null}
          </View>
          {message ? <Text style={s.muted}>{message}</Text> : null}
          {!shown.length ? <Text style={s.empty}>还没有记录。可以新建常用输入，或从最近发送的内容中收藏。</Text> : null}
          {shown.map((e) => <View key={e.id} style={s.entry}>
            <Pressable onPress={() => onInsert(e.text)} style={s.grow} accessibilityRole="button" accessibilityLabel={`填入 ${e.title || e.text}`}>
              {e.title ? <Text style={s.label}>{e.title}</Text> : null}
              <Text style={s.code} numberOfLines={3}>{e.text}</Text>
            </Pressable>
            <View style={s.row}>
              <Pressable onPress={() => library.favorite(e.id)} style={s.small} accessibilityRole="button" accessibilityLabel={e.favorite ? '取消收藏' : '收藏'}><Text style={s.label}>{e.favorite ? '★' : '☆'}</Text></Pressable>
              <Pressable onPress={() => setEditor(e)} style={s.small} accessibilityRole="button"><Text style={s.smallText}>编辑</Text></Pressable>
              <Pressable onPress={() => confirmRemove(e)} style={s.small} accessibilityRole="button"><Text style={s.smallText}>删除</Text></Pressable>
            </View>
          </View>)}
          <Text style={s.muted}>点按填入输入框，编辑后再发送。记录仅保存在{thisDevice()}上。</Text>
        </>}
      </View>
    </Sheet>
  );
}
function Editor({ entry, onCancel, onSave }: { entry: InputEntry; onCancel(): void; onSave(entry: InputEntry): void }) {
  const [title, setTitle] = useState(entry.title);
  const [text, setText] = useState(entry.text);
  return <View style={s.body}>
    <TextInput defaultValue={entry.title} onChangeText={setTitle} style={s.input} placeholder="名称（可选）" placeholderTextColor={colors.muted} accessibilityLabel="常用输入名称" />
    <TextInput defaultValue={entry.text} onChangeText={setText} style={[s.input, s.multiline]} multiline autoCapitalize="none" autoCorrect={false} placeholder="命令或提示词" placeholderTextColor={colors.muted} accessibilityLabel="常用输入内容" />
    <View style={s.row}><Pressable style={s.button} onPress={onCancel}><Text style={s.label}>取消</Text></Pressable><Pressable style={[s.button, s.active]} disabled={!text.trim()} onPress={() => onSave({ ...entry, title, text, favorite: true })}><Text style={s.label}>保存</Text></Pressable></View>
  </View>;
}
const s = StyleSheet.create({
  body: { padding: 16, gap: 12 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  grow: { flex: 1 },
  button: {
    paddingHorizontal: 14,
    height: 36,
    justifyContent: 'center',
    borderRadius: 18,
    backgroundColor: colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  active: { borderColor: colors.ink, backgroundColor: colors.surfaceRaised },
  label: { color: colors.ink, fontSize: 13.5, fontWeight: '600' },
  muted: { color: colors.muted, fontSize: 12.5 },
  code: { color: colors.inkDim, fontFamily: fonts.mono, fontSize: 13, marginTop: 4 },
  input: {
    color: colors.ink,
    backgroundColor: colors.surfaceSunken,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 14,
    fontSize: 14.5,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.divider,
  },
  multiline: { minHeight: 140, textAlignVertical: 'top' },
  entry: { gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.divider, paddingVertical: 12 },
  small: { minWidth: 44, height: 32, paddingHorizontal: 10, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceSunken },
  smallText: { color: colors.inkDim, fontSize: 12.5, fontWeight: '500' },
  empty: { color: colors.muted, paddingVertical: 24, lineHeight: 21, textAlign: 'center' },
});
