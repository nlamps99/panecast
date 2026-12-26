// Rendered inside Hexclave's existing user page. Only use ServerUser's admin
// SDK, which already owns the project context and refreshes the user on save.
export function PanecastAccessHours({ React, Button, user }) {
  const metadata = user.serverMetadata;
  const field = 'panecast_access_hours';
  const stored = metadata?.[field];
  const defaults = { enabled: false, start: '00:00', end: '06:00', time_zone: 'Asia/Shanghai', allow_until: 0, reminder: '' };
  const persisted = { ...defaults, ...stored };
  const [draft, setDraft] = React.useState(null);
  const [pending, setPending] = React.useState(false);
  const [feedback, setFeedback] = React.useState(null);
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(interval);
  }, []);
  const zones = React.useMemo(() => {
    const choices = new Map([
      ['Asia/Shanghai', '北京时间'], ['America/Los_Angeles', '洛杉矶'], ['America/New_York', '纽约'],
      ['Asia/Tokyo', '东京'], ['Europe/London', '伦敦'], ['UTC', '协调世界时'],
    ]);
    for (const zone of Intl.supportedValuesOf?.('timeZone') ?? []) {
      if (!choices.has(zone)) choices.set(zone, '');
    }
    return Array.from(choices, ([zone, label]) =>
      <option key={zone} value={zone}>{label || zone}</option>);
  }, []);
  const rule = draft ?? persisted;
  const reminder = typeof rule.reminder === 'string' ? rule.reminder : '';
  const validMetadata = [metadata, stored].every(v => v == null || (typeof v === 'object' && !Array.isArray(v)));
  const validRange = [rule.start, rule.end].every(t => typeof t === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t)) && rule.start !== rule.end;
  const temporary = persisted.enabled && persisted.allow_until > now;
  const edit = change => {
    setFeedback(null);
    setDraft({ ...rule, ...change });
  };
  // Native time controls can use English AM/PM even on a Chinese dashboard.
  const timeField = (key, label) => {
    const parts = String(rule[key]).split(':');
    const select = (i, unit, count) => <select value={parts[i] ?? ''} aria-label={label + unit}
      onChange={e => edit({ [key]: i === 0 ? e.target.value + ':' + parts[1] : parts[0] + ':' + e.target.value })}>
      {Array.from({ length: count }, (_, n) => {
        const value = String(n).padStart(2, '0');
        return <option value={value} key={value}>{value}</option>;
      })}
    </select>;
    return <div role="group" aria-label={label}>{label}
      <div className="pc-clock">{select(0, '小时', 24)}<span>:</span>{select(1, '分钟', 60)}</div>
    </div>;
  };
  const save = async next => {
    if (pending || !validMetadata) return;
    setPending(true);
    setFeedback(null);
    try {
      const value = { ...next, reminder: reminder.trim(), allow_until: next.enabled ? next.allow_until : 0 };
      await user.setServerMetadata({ ...metadata, [field]: value });
      setDraft(null);
      setNow(Date.now());
      setFeedback({ message: '已保存。在线连接通常会在 15 秒内更新。' });
    } catch {
      setFeedback({ error: true, message: '保存失败，请检查管理权限和网络后重试。' });
    } finally {
      setPending(false);
    }
  };
  let localTime = '', releaseTime = '';
  try {
    const format = new Intl.DateTimeFormat('en-GB', { timeZone: rule.time_zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    localTime = format.format(now);
    if (temporary) releaseTime = format.format(persisted.allow_until);
  } catch { /* Let the administrator correct an unsupported zone. */ }

  return <section className="pc-hours" aria-label="Panecast 防沉迷">
    <style>{`
      .pc-hours { color: inherit; font-size:14px; line-height:1.6; max-width:760px; }
      .pc-hours .pc-top, .pc-hours .pc-actions { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }
      .pc-hours .pc-top { justify-content:space-between; margin-bottom:14px; }
      .pc-hours h2 { font-size:16px; font-weight:600; margin:0; }
      .pc-hours p { margin:0; font-size:13px; }
      .pc-hours .pc-note { color:color-mix(in srgb,currentColor 68%,transparent); }
      .pc-hours .pc-toggle { display:inline-flex; align-items:center; gap:9px; font-size:13px; cursor:pointer; }
      .pc-hours .pc-toggle input { appearance:none; width:36px; height:21px; border-radius:20px; background:#8c949f; padding:3px; cursor:pointer; }
      .pc-hours .pc-toggle input:checked { background:#13805c; }
      .pc-hours .pc-toggle input:before { content:""; display:block; height:15px; width:15px; background:white; border-radius:50%; }
      .pc-hours .pc-toggle input:checked:before { transform:translateX(15px); }
      .pc-hours fieldset { min-width:0; padding:16px; border-radius:12px; border:1px solid color-mix(in srgb,currentColor 15%,transparent); }
      .pc-hours .pc-inputs { display:grid; gap:12px; grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,2fr); margin-bottom:12px; }
      .pc-hours .pc-inputs > * { display:grid; gap:5px; font-size:13px; min-width:0; }
      .pc-hours .pc-clock { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); align-items:center; gap:3px; font-variant-numeric:tabular-nums; }
      .pc-hours .pc-inputs :is(input,select) { height:38px; width:100%; min-width:0; color:inherit; font-size:14px; padding:0 9px; background:transparent; border:1px solid color-mix(in srgb,currentColor 22%,transparent); border-radius:7px; }
      .pc-hours .pc-inputs option { color:CanvasText; background:Canvas; }
      .pc-hours .pc-clock select { padding-inline:3px; }
      .pc-hours .pc-reminder { display:grid; gap:5px; margin-top:12px; font-size:13px; }
      .pc-hours .pc-reminder input { min-width:0; height:38px; color:inherit; background:transparent; padding:0 9px; border:1px solid color-mix(in srgb,currentColor 22%,transparent); border-radius:7px; }
      .pc-hours .pc-actions { margin:16px 0 10px; }
      .pc-hours .pc-ok { color:light-dark(#12694a,#76dbb4); }
      .pc-hours [role=alert] { color:light-dark(#ac361e,#ff9580); }
      @media(max-width:720px) { .pc-hours .pc-inputs { grid-template-columns:repeat(2,minmax(0,1fr)); } .pc-hours .pc-zone { grid-column:span 2; } }
    `}</style>
    <div className="pc-top">
      <div>
        <h2>每日休息时段</h2>
        <p className="pc-note">仅限制此账号在手机端和桌面端的远程访问。其他用户不受影响。</p>
      </div>
      <label className="pc-toggle">
        {rule.enabled ? '已开启' : '已关闭'}
        <input type="checkbox" role="switch" aria-label="开启防沉迷" checked={!!rule.enabled}
          disabled={pending || !validMetadata} onChange={e => edit({ enabled: e.target.checked })} />
      </label>
    </div>
    <form onSubmit={e => { e.preventDefault(); if (validRange && localTime) void save(rule); }}>
      <fieldset disabled={pending || !validMetadata}>
        <div className="pc-inputs">
          {timeField('start', '开始禁用')}
          {timeField('end', '恢复使用')}
          <label className="pc-zone">时区<select value={rule.time_zone} onChange={e => edit({ time_zone: e.target.value })}>{zones}</select></label>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={pending}
          onClick={() => edit({ enabled: true, start: '00:00', end: '06:00', time_zone: 'Asia/Shanghai' })}>
          使用北京时间 00:00–06:00
        </Button>
        {!validMetadata ? <p role="alert">此账号的服务器元数据格式不兼容，请先在 Metadata 中核对。</p>
          : !validRange ? <p role="alert">请选择两个不同的时间。</p>
          : !localTime ? <p role="alert">请选择有效的时区。</p>
          : <p style={{ marginTop: 10 }}>{rule.enabled ? `每天 ${rule.start} 暂停访问，${rule.end < rule.start ? '次日 ' : ''}${rule.end} 恢复访问。` : '当前设置不限制访问时间。'}
            <span className="pc-note"> 所选时区现在是 {localTime}。</span></p>}
        <label className="pc-reminder">给这个用户的提醒（选填）
          <input type="text" maxLength={48} value={reminder} placeholder="留空时只显示防沉迷提醒和恢复时间"
            onChange={e => edit({ reminder: e.target.value })} />
        </label>
        {rule.enabled && validRange && localTime && <p role="status" style={{ marginTop: 10, overflowWrap: 'anywhere' }}>
          聊天提示预览<br/>
          {reminder.trim() && <><strong>{reminder.trim()}</strong><br/></>}
          防沉迷提醒：{rule.time_zone === 'Asia/Shanghai' ? '北京时间' : rule.time_zone} {rule.end} 恢复远程访问，休息时段内消息不会发送
        </p>}
        {temporary && <p>已临时放行至 {releaseTime}，到时自动恢复原规则。</p>}
      </fieldset>
      <div className="pc-actions">
        <Button type="submit" size="sm" disabled={!draft || pending || !validRange || !localTime || !validMetadata}>
          {pending ? '正在保存…' : '保存设置'}
        </Button>
        {draft && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => { setDraft(null); setFeedback(null); }}>取消修改</Button>}
        {draft && !pending && !feedback && <p className="pc-note">尚未保存</p>}
        {!draft && persisted.enabled && validMetadata &&
          <Button type="button" size="sm" variant="outline" disabled={pending}
            onClick={() => void save({ ...persisted, allow_until: temporary ? 0 : Date.now() + 30 * 60_000 })}>
            {temporary ? '结束临时放行' : '临时放行 30 分钟'}
          </Button>}
        {feedback && <p className="pc-ok" role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      </div>
    </form>
    <p className="pc-note">按服务器时间执行，电脑上的任务继续运行。局域网、本机直连、独立配对和分享密钥不受账号时段限制。</p>
  </section>;
}
