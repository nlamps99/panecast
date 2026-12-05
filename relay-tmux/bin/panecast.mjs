#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve } from 'node:path';
import { configPath, setup, lanAddress } from '../src/installation.mjs';
import { service, serviceStatus, clearStaleSocket } from '../src/service.mjs';
import { captureCmuxCapability } from '../src/hub/cmux-managed.mjs';

const args = process.argv.slice(2);
const command = args[0] ?? 'help';
const root = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;

async function main() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Panecast 需要 Node.js 22 或更新版本。');
  if (['--version', '-v', 'version'].includes(command)) { console.log(version); return; }
  if (['help', '--help', '-h'].includes(command)) {
    console.log(`Panecast ${version} · 电脑终端网关

  panecast setup                         首次配置：登录账号，自动分配电脑凭据（保留已有配置）
  panecast start | stop | restart         管理后台服务（macOS、Windows，登录后自动运行）
  panecast status                        查看运行状态
  panecast logs                          持续查看错误日志
  panecast pair                          显示手机配对二维码
  panecast serve                         在前台运行
  panecast sources list                  查看已接入的来源（tmux、cmux、Codex 自动接入，全部权限）
  panecast desktop prepare | check       Codex 桌面桥接
  panecast weixin login --browser        扫码绑定本人微信
  panecast weixin status | logout        查看微信通道或停用
  panecast supervisor start              创建 cmux「监工」并接入微信
  panecast supervisor status | pause | resume
  panecast share create 名称 [--dir 目录]  在 cmux 新开一个受限的 Claude 窗口，并生成给别人的分享密钥
  panecast share create 名称 --net        文件只限分享目录，网络放开（新网站第一次访问时确认）
  panecast share create 名称 --full       完整权限：不受限、无沙箱的 Claude（拿到密钥的人能操作整台电脑）
  panecast share create 名称 --full --tasks  再加任务接口：程序用密钥提交任务，排队送进窗口，回答完返回结果
  panecast share add 分享 --agent agy [--model 模型]  在完整权限分享的工作区里加一个 agy（或 codex）终端，访客也能用
  panecast share add 分享 --existing      把你在分享工作区里自己开的终端也给访客用（或 --surface 终端）
  panecast share key 分享 [--guest 名字]   给同一个窗口再发一把密钥
  panecast share reopen 分享               重新打开分享窗口（旧窗口打开后才能用退格等编辑键）
  panecast share lock 分享 | unlock 分享    不让访客新建终端 | 重新允许（马上生效，不用重新打开窗口）
  panecast share list | tasks 分享 [--keep-days 天数] | revoke 分享 [--guest 名字或序号]

cmux 只允许自己终端里的程序连接时，在 cmux 终端里运行一次 panecast restart 即可授权网关；
也可以在 cmux 设置中把「套接字控制模式」改为「自动化模式」。

所有网关命令支持 --config /absolute/path/hub-relay.json。
自动配置：setup --broker-url HTTPS_URL --username NAME --password-file PATH
          [--register] [--name 电脑名称] [--lan]
手动凭据：setup --broker-url HTTPS_URL --relay-id ID --token-file PATH
配对：pair [--lan-host PRIVATE_IP] [--url-only]
安装与更新：https://ningzx.cn/panecast/`); return;
  }
  const path = configPath(args);
  if (command === 'supervisor') { const { supervisorCLI } = await import('../src/hub/supervisor.mjs'); await supervisorCLI(args.slice(1).filter((arg, index, all) => arg !== '--config' && all[index - 1] !== '--config'), path); return; }
  if (command === 'share') { const { shareCLI } = await import('../src/hub/share.mjs'); await shareCLI(args.slice(1).filter((arg, index, all) => arg !== '--config' && all[index - 1] !== '--config'), path); return; }
  if (command === 'weixin') { const { weixinCLI } = await import('../src/weixin/cli.mjs'); await weixinCLI(args.slice(1), path); return; }
  if (['setup', 'start', 'restart'].includes(command)) {
    // Inside a cmux terminal, cmux hands out a capability that lets the gateway's relay connect.
    const saved = await captureCmuxCapability(path).catch(() => false);
    if (saved) console.log('已保存 cmux 的连接授权。');
    if (saved && command === 'start' && (await serviceStatus(path)).loaded) console.log('后台服务已在运行，运行 panecast restart 让 cmux 授权生效。');
  }
  if (command === 'setup') { await setup(args.slice(1)); return; }
  if (['start', 'stop', 'restart', 'status'].includes(command)) {
    await service(command, path, process.env.PANECAST_LAUNCHER ?? resolve(process.argv[1])); return;
  }
  if (command === 'logs') {
    const log = join(dirname(path), 'hub-log', 'stderr.log');
    const child = process.platform === 'win32'
      ? spawn('powershell.exe', ['-NoProfile', '-Command', 'Get-Content -LiteralPath $env:PANECAST_LOG -Tail 60 -Wait -Encoding UTF8'], { stdio: 'inherit', env: { ...process.env, PANECAST_LOG: log } })
      : spawn('tail', ['-n', '60', '-f', log], { stdio: 'inherit' });
    child.once('error', () => { console.error('无法读取日志。请先运行 panecast start。'); process.exitCode = 1; });
    child.once('exit', (code) => { process.exitCode = code ?? 0; }); return;
  }
  if (command === 'desktop') {
    process.argv = [process.execPath, join(root, 'src/hub/desktop-setup.mjs'), ...args.slice(1)];
    await import('../src/hub/desktop-setup.mjs'); return;
  }
  if (!['serve', 'pair', 'sources', 'notify'].includes(command)) throw new Error('未知命令。运行 panecast --help 查看用法。');
  let config;
  try { config = JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') throw new Error('尚未配置。请先运行 panecast setup。'); throw error; }
  if (command === 'serve') await clearStaleSocket(config);
  const forwarded = [...args];
  const configIndex = forwarded.indexOf('--config');
  if (configIndex >= 0) forwarded.splice(configIndex, 2);
  if (command === 'pair' && config.lan?.pairing_code && !args.includes('--lan-host')) {
    const host = lanAddress(); if (host) forwarded.push('--lan-host', host);
  }
  process.argv = [process.execPath, join(root, 'src/hub/cli.mjs'), ...forwarded, '--config', path];
  await import('../src/hub/cli.mjs');
}

main().catch((error) => { console.error(`Panecast: ${error.code === 'EEXIST' ? '配置已存在，未覆盖。' : error.message}`); process.exitCode = 1; });
