import { useState } from 'react';
import { Text, View } from 'react-native';

import { appStore } from '../../state/appStore';
import { diagnose, diagnosticReport, type Diagnostic } from '../../state/diagnostics';
import { useMachine } from '../../state/hooks';
import { ConnectionGuide } from '../ConnectionGuide';
import { colors } from '../theme';
import { ActionRow, Section, settingsStyles as s } from './Section';

export function DiagnosticSection() {
  const machine = useMachine();
  const [rows, setRows] = useState<Diagnostic[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const copyReport = () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const Clipboard = require('../../platform/clipboard') as typeof import('../../platform/clipboard');
      void Clipboard.setStringAsync(diagnosticReport(rows)).then((ok) => setMessage(ok ? '已复制诊断结果' : '复制失败')).catch(() => setMessage('复制失败'));
    } catch {
      setMessage('复制失败');
    }
  };
  return <Section title="连接诊断" icon="wrench" tint="teal">
    <ActionRow label={busy ? '正在检查连接…' : '运行连接自检'} divided={false} onPress={() => {
      if (busy) return;
      setBusy(true); setMessage('');
      void diagnose(machine).then(setRows).catch(() => setMessage('自检失败，请重试')).finally(() => setBusy(false));
    }} />
    {rows.map((row) => <View key={row.name} style={[s.row, s.divided]}>
      <View style={[s.dot, { backgroundColor: row.state === 'ok' ? colors.green : row.state === 'warning' ? colors.yellow : colors.red }]} />
      <View style={s.rowText}><Text style={s.rowTitle}>{row.name}{row.ms === undefined ? '' : ` · ${row.ms} ms`}</Text><Text style={s.rowDetail}>{row.detail}</Text></View>
    </View>)}
    <ActionRow label="立即重连" onPress={() => appStore.wake()} />
    {rows.length ? <ActionRow label="复制诊断结果" onPress={copyReport} /> : null}
    {message ? <View style={[s.row, s.divided]}><Text style={s.rowDetail}>{message}</Text></View> : null}
    <View style={[s.row, s.divided]}><ConnectionGuide /></View>
  </Section>;
}
