const byId = id => document.getElementById(id);
const link = (id, file, base = '.') => { const node = byId(id); node.href = `${base}/${file}`; node.hidden = false; };
const summary = byId('dr2-summary');

// Both download pages read the manifests next to this module.
async function manifest(file) {
  const response = await fetch(new URL(file, import.meta.url), { cache: 'no-store' });
  if (!response.ok) throw new Error('release metadata unavailable');
  return response.json();
}

function showRelease(id, version, publishedAt) {
  const row = byId(id);
  row.querySelector('strong').textContent = version;
  row.hidden = false;
  if (!publishedAt || !Number.isFinite(Date.parse(publishedAt))) return;
  const time = row.querySelector('time');
  // A date-only release has no known time or timezone.
  if (/^\d{4}-\d{2}-\d{2}$/.test(publishedAt)) {
    time.dateTime = publishedAt;
    time.textContent = `更新日期 ${publishedAt}`;
  } else {
    const date = new Date(publishedAt);
    const formatted = date.toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23'
    });
    time.dateTime = date.toISOString();
    time.textContent = `更新时间 ${formatted}（北京时间）`;
  }
  time.hidden = false;
}

manifest('release.json').then(release => {
  const version = `v${release.appVersion || release.upstreamVersion} ${release.revision}`;
  const build = release.bundleVersion ? ` · 构建 ${release.bundleVersion}` : '';
  showRelease('dr2-mac', summary ? `macOS ${version}` : version + build, release.publishedAt);
  if (summary) return;
  byId('size').textContent = `${(release.dmg.size / 1024 / 1024).toFixed(1)} MB`;
  // Large files come from object storage; checksums stay next to this page.
  const files = release.downloadBase ?? '.';
  link('dmg', release.dmg.file, files);
  link('archive', release.archive.file, files);
  link('source', release.source.file, files);
  link('checksum', `${release.dmg.file}.sha256`);
  byId('upstream').href = release.upstreamCommit
    ? `https://github.com/manaflow-ai/cmux/commit/${release.upstreamCommit}`
    : `https://github.com/manaflow-ai/cmux/releases/tag/v${release.upstreamVersion}`;
}).catch(() => {
  if (summary) return;
  byId('version').textContent = '版本信息暂时不可用';
  byId('load-error').textContent = '未能读取发布记录，请刷新页面后再下载。';
  byId('load-error').hidden = false;
});
byId('copy')?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(byId('install-command').textContent);
    byId('copy').textContent = '已复制';
  } catch {
    byId('copy').textContent = '请选中下方命令复制';
  }
});
// cmux DR2 for Windows is published separately, with its own metadata.
manifest('windows.json').then(windows => {
  const version = summary ? `Windows v${windows.version}` : `v${windows.version} · cmux ${windows.cmux.commit.slice(0, 7)}`;
  showRelease('dr2-windows', version, windows.publishedAt || windows.date);
  if (summary) return;
  const files = windows.downloadBase ?? '.';
  byId('windows-size').textContent = `${(windows.size / 1024 / 1024).toFixed(1)} MB`;
  byId('windows-command').textContent = `irm ${files}/${windows.installer.file} | iex`;
  link('windows-zip', windows.file, files);
  link('windows-checksum', `${windows.file}.sha256`);
  if (windows.source) link('windows-source', windows.source.file, files);
  byId('windows').hidden = false;
}).catch(() => {});
byId('windows-copy')?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(byId('windows-command').textContent);
    byId('windows-copy').textContent = '已复制';
  } catch {
    byId('windows-copy').textContent = '请选中下方命令复制';
  }
});
