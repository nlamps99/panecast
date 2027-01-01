#!/usr/bin/env python3
"""Package a verified tagged Release build of cmux DR2 on macOS."""
import argparse
import base64
import datetime
import hashlib
import json
import mmap
import os
import plistlib
import re
import shutil
import subprocess
import tempfile
import time
from email.utils import format_datetime
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

HERE = Path(__file__).resolve().parent
FEED_URL = 'https://ningzx.cn/panecast/cmux/appcast.xml'
# Installers, archives and source are served from object storage; pages and
# metadata stay on the web server.
DOWNLOAD_BASE = 'https://drink-1304262565.cos.ap-guangzhou.myqcloud.com/panecast/cmux'
# Updates are signed with the dr2 key. The private key never enters the
# repository, the source archive or the public directory.
DEFAULT_SPARKLE_KEY = Path.home() / '.cmuxremote/dr2-release/sparkle-ed25519-private.key'
DEFAULT_UPSTREAM_COMMIT = '2e047c0d4dadee6596b5e2ea27b4fce985d8f8da'
CEF_FRAMEWORK = 'Chromium Embedded Framework.framework'
CEF_SHIM = 'libcmux_cef_shim.dylib'
CEF_HELPER_KINDS = ('', ' (GPU)', ' (Renderer)', ' (Plugin)', ' (Alerts)')
# embed-cef.sh identifies helper N as `<app bundle id>.helper<suffix N>`.
CEF_HELPER_SUFFIXES = ('', '.gpu', '.renderer', '.plugin', '.alerts')
REMOTE_BROWSER_HOST = 'cmux-remote-browser-host.app'
# The pinned CEF artifact is private to Manaflow, so a dr2 build can come out
# without Chromium: the build only warns "CEF unavailable". Upstream's own
# builds of the same commit carry the pinned engine, signed by its team.
CHROMIUM_DONOR_REQUIREMENT = '=anchor apple generic and certificate leaf[subject.OU] = "7WLXT3NR37"'


def run(*command, **kwargs):
    return subprocess.run(list(map(str, command)), check=True, **kwargs)


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


VERIFY_SWIFT = """import CryptoKit
import Foundation
let arguments = CommandLine.arguments
guard arguments.count == 4, let raw = Data(base64Encoded: arguments[1]), let signature = Data(base64Encoded: arguments[2]),
      let key = try? Curve25519.Signing.PublicKey(rawRepresentation: raw),
      let data = try? Data(contentsOf: URL(fileURLWithPath: arguments[3]), options: .mappedIfSafe) else { exit(2) }
exit(key.isValidSignature(signature, for: data) ? 0 : 1)
"""


def verify_signature(path, signature, public_key, work):
    """Checks the EdDSA signature with the key the app trusts, using CryptoKit rather than Sparkle's tools."""
    script = Path(work) / 'verify-dr2-update.swift'
    script.write_text(VERIFY_SWIFT)
    run('/usr/bin/xcrun', 'swift', script, base64.b64encode(public_key).decode(), signature, path)


def find_sign_update(explicit, app_path, repo_path):
    if explicit:
        return explicit
    candidates = []
    resolved = app_path.resolve()
    for parent in list(resolved.parents)[:5]:
        candidates.extend(parent.glob('SourcePackages/artifacts/sparkle/Sparkle/bin/sign_update'))
        candidates.extend(parent.glob('*/SourcePackages/artifacts/sparkle/Sparkle/bin/sign_update'))
    candidates.extend((repo_path / 'build').glob('*/SourcePackages/artifacts/sparkle/Sparkle/bin/sign_update'))
    candidates.append(
        Path.home()
        / 'Library/Developer/Xcode/DerivedData/cmux-fleet/SourcePackages/artifacts/sparkle/Sparkle/bin/sign_update'
    )
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate
    return None


def find_app_dsym(app_path, repo_path):
    candidates = [
        app_path.resolve().parent / 'CmuxNextApp.framework.dSYM/Contents/Resources/DWARF/CmuxNextApp',
    ]
    candidates.extend(
        (repo_path / 'build').glob(
            '*/Build/Products/Release/CmuxNextApp.framework.dSYM/Contents/Resources/DWARF/CmuxNextApp'
        )
    )
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def chromium_helpers(frameworks):
    """The five Chromium helper apps, named after the one base `<Name> Helper.app` as CEF does."""
    bases = sorted(path.name for path in frameworks.glob('* Helper.app'))
    if len(bases) != 1:
        return None
    product = bases[0][: -len(' Helper.app')]
    return [f'{product} Helper{kind}.app' for kind in CEF_HELPER_KINDS]


def chromium_runtime_problems(app):
    """The parts of the Chromium runtime (scripts/cmux-next/embed-cef.sh plus the remote
    browser host) that the app lacks; empty when it has them all."""
    contents = app / 'Contents'
    frameworks = contents / 'Frameworks'
    cef = frameworks / CEF_FRAMEWORK
    required = [
        cef / 'Chromium Embedded Framework',
        cef / 'Resources/resources.pak',
        cef / 'Resources/icudtl.dat',
        cef / 'Resources/v8_context_snapshot.arm64.bin',
        # en (en-US) is Chromium's fallback catalog and always stays in the framework.
        # Other languages are in Resources/ChromiumLocales or download on first use.
        cef / 'Resources/en.lproj/locale.pak',
        frameworks / CEF_SHIM,
        contents / 'Helpers' / REMOTE_BROWSER_HOST / 'Contents/MacOS/cmux-remote-browser-host',
    ]
    problems = []
    helpers = chromium_helpers(frameworks)
    if helpers is None:
        problems.append('Frameworks/<Name> Helper.app (exactly one base Chromium helper)')
    else:
        required += [frameworks / name / 'Contents/MacOS' / name[: -len('.app')] for name in helpers]
    problems += [str(path.relative_to(contents)) for path in required if not path.is_file() or not path.stat().st_size]
    return problems


def has_chromium(app):
    frameworks = app / 'Contents/Frameworks'
    return (
        (frameworks / CEF_FRAMEWORK).exists()
        or (frameworks / CEF_SHIM).exists()
        or any(frameworks.glob('* Helper*.app'))
        or (app / 'Contents/Helpers' / REMOTE_BROWSER_HOST).exists()
    )


def verify_chromium_pin(app, pin):
    """The embedded engine is the arm64 CEF build pinned in scripts/cmux-next/cef-manifest.json."""
    cef = app / 'Contents/Frameworks' / CEF_FRAMEWORK
    version = str(plistlib.loads((cef / 'Resources/Info.plist').read_bytes()).get('CFBundleShortVersionString', ''))
    binary = cef / 'Chromium Embedded Framework'
    archs = subprocess.run(
        ['/usr/bin/lipo', '-archs', str(binary)], check=True, capture_output=True, text=True
    ).stdout.split()
    # The library records its Chromium version and the commit of the CEF fork it was built from.
    with binary.open('rb') as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
        missing = [value for value in (pin['fork_ref'], pin['chromium']) if data.find(value.encode()) < 0]
    if not version.startswith(pin['cef'] + '.') or 'arm64' not in archs or missing:
        raise SystemExit(
            f'{cef} is not the pinned arm64 {pin["version"]} '
            f'(Chromium {pin["chromium"]}, fork {pin["fork_ref"][:12]})'
        )


def check_chromium_donor(donor, upstream_commit, pin):
    """An official cmux build of the dr2 upstream commit, whose Chromium runtime the app lacks."""
    info = plistlib.loads((donor / 'Contents/Info.plist').read_bytes())
    commit = str(info.get('CMUXCommit', ''))
    if len(commit) < 7 or not upstream_commit.startswith(commit):
        raise SystemExit(f'The Chromium donor is built from {commit or "an unknown commit"}, not upstream {upstream_commit}')
    # Upstream's signature covers every file that is copied; the copies are re-signed with the app.
    run('/usr/bin/codesign', '--verify', '--deep', '--strict', '-R', CHROMIUM_DONOR_REQUIREMENT, donor)
    problems = chromium_runtime_problems(donor)
    if problems:
        raise SystemExit('The Chromium donor lacks:\n  - ' + '\n  - '.join(problems))
    verify_chromium_pin(donor, pin)
    return {
        'bundleIdentifier': info['CFBundleIdentifier'],
        'version': info['CFBundleShortVersionString'],
        'commit': commit,
    }


def graft_chromium_runtime(app, donor, bundle_id):
    """Copies the donor's engine, shim, helper apps and remote browser host into the staged app,
    leaving out their extended attributes, ACLs and quarantine flag, and identifies the helpers
    by the app's bundle id as embed-cef.sh would have. sign-cmux-bundle.sh signs the copies."""
    contents = donor / 'Contents'
    helpers = chromium_helpers(contents / 'Frameworks')
    pieces = [Path('Frameworks') / CEF_FRAMEWORK, Path('Frameworks') / CEF_SHIM]
    pieces += [Path('Frameworks') / name for name in helpers]
    pieces.append(Path('Helpers') / REMOTE_BROWSER_HOST)
    for piece in pieces:
        run('/usr/bin/ditto', '--norsrc', '--noextattr', '--noacl', '--noqtn', contents / piece, app / 'Contents' / piece)
    # The donor's helpers carry the donor's bundle id. Sharing it would also share the
    # Alerts helper's notification identity with the official app.
    for name, suffix in zip(helpers, CEF_HELPER_SUFFIXES):
        path = app / 'Contents/Frameworks' / name / 'Contents/Info.plist'
        data = path.read_bytes()
        info = plistlib.loads(data)
        if not str(info.get('CFBundleIdentifier', '')).endswith('.helper' + suffix):
            raise SystemExit(f'Unexpected Chromium helper identifier in {name}: {info.get("CFBundleIdentifier")}')
        info['CFBundleIdentifier'] = f'{bundle_id}.helper{suffix}'
        fmt = plistlib.FMT_BINARY if data.startswith(b'bplist') else plistlib.FMT_XML
        path.write_bytes(plistlib.dumps(info, fmt=fmt))


def appcast(*, title, bundle_version, display_version, notes, url, length, signature):
    """A single-item Sparkle feed for the newest dr2 revision."""
    description = '<ul>' + ''.join(f'<li>{escape(line)}</li>' for line in notes) + '</ul>'
    return f'''<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>cmux DR2</title>
    <link>https://ningzx.cn/panecast/cmux/</link>
    <language>zh-CN</language>
    <item>
      <title>{escape(title)}</title>
      <pubDate>{format_datetime(datetime.datetime.now(datetime.timezone.utc))}</pubDate>
      <sparkle:version>{escape(bundle_version)}</sparkle:version>
      <sparkle:shortVersionString>{escape(display_version)}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>14.0</sparkle:minimumSystemVersion>
      <sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>
      <description><![CDATA[{description}]]></description>
      <enclosure url={quoteattr(url)} length="{length}" type="application/octet-stream" sparkle:edSignature={quoteattr(signature)}/>
    </item>
  </channel>
</rss>
'''


def embed_gateway(app, directory, runtime, node):
    """Stage the verified CLI and arm64 Node runtime before signing DR2."""
    resources = app / 'Contents/Resources'
    release = json.loads((directory / 'releases.json').read_text())['mac']
    version = release['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version) or release['file'] != f'panecast-cli-{version}.tgz':
        raise SystemExit('Unexpected gateway version')
    archive = directory / release['file']
    if sha256(archive) != release['sha256'] or sha256(runtime) != node['darwin-arm64']:
        raise SystemExit('Gateway or Node checksum mismatch')
    pkg = resources / 'panecast'
    pkg.mkdir()
    run('/usr/bin/tar', '-xzf', archive, '--strip-components=1', '-C', pkg)
    if not (pkg / 'src/updates/runner.mjs').is_file():
        raise SystemExit('The gateway does not support push updates')
    binary = resources / 'bin/panecast-node'
    root = 'node-v' + node['version'] + '-darwin-arm64'
    with binary.open('xb') as stream:
        run('/usr/bin/tar', '-xOzf', runtime, root + '/bin/node', stdout=stream)
    binary.chmod(0o755)
    with (resources / 'panecast-node-LICENSE.txt').open('wb') as stream:
        run('/usr/bin/tar', '-xOf', runtime, root + '/LICENSE', stdout=stream)
    if subprocess.check_output([binary, pkg / 'bin/panecast.mjs', '--version'], text=True).strip() != version:
        raise SystemExit('Bundled gateway version check failed')
    return {'version': version, 'sha256': release['sha256'], 'node': node['version']}


def embed_chief(app, binary):
    """Install the workspace command and DR2 host together, before bundle signing."""
    folder = app / 'Contents/Resources/bin'
    host, cli = folder / 'optchat-chief', folder / 'dr2-chief'
    if any(path.exists() or path.is_symlink() for path in (host, cli)):
        raise SystemExit('The input app already contains a Chief host or command')
    run('/usr/bin/lipo', '-verify_arch', 'arm64', binary)
    shutil.copyfile(binary, host)
    host.chmod(0o755)
    cli.symlink_to(host.name)
    # The workspace helper links the upstream GPL OptChat memory engine.
    # Support both a normal checkout and the unpacked DR2 source archive.
    roots = (HERE.parents[1], HERE.parent / 'panecast')
    source = next((path for base in roots
                   if (path := base / 'experiments/chief/vendor/optchat-core').is_dir()), None)
    if source is None:
        raise SystemExit('Missing optchat-core license and upstream notice')
    for name in ('LICENSE', 'UPSTREAM.md'):
        shutil.copyfile(source / name, folder.parent / ('optchat-core-' + name))


def check_chief(app):
    cli = app / 'Contents/Resources/bin/dr2-chief'
    run('/usr/bin/codesign', '--verify', '--strict', cli.resolve())
    result = subprocess.check_output([cli, '--version'], text=True).strip()
    match = re.fullmatch(r'DR2 Workspace Chief (\d+\.\d+\.\d+)', result)
    if not match:
        raise SystemExit('Unexpected workspace Chief version')
    return {'version': match[1], 'sha256': sha256(cli)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, required=True)
    parser.add_argument('--repo', type=Path, required=True)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--source-commit', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--revision', default='r1')
    parser.add_argument('--chief', type=Path, help='Release optchat-chief executable built from experiments/chief')
    parser.add_argument('--gateway', type=Path, help='Verified gateway-public directory for a DR2 build with embedded gateway support')
    parser.add_argument('--upstream-version', help='Upstream release version (default: CFBundleShortVersionString)')
    parser.add_argument('--upstream-commit', default=DEFAULT_UPSTREAM_COMMIT)
    parser.add_argument('--notes', action='append', default=[], help='Release note line shown by the updater (repeatable)')
    parser.add_argument('--sparkle-key', type=Path, default=DEFAULT_SPARKLE_KEY)
    parser.add_argument('--sign-update', type=Path, help='Sparkle sign_update binary')
    parser.add_argument(
        '--chromium-donor',
        type=Path,
        help='Official cmux app of the same upstream commit; its pinned Chromium runtime is copied in',
    )
    parser.add_argument(
        '--test-feed-url',
        help='Local verification only: point the packaged app at another feed. Never publish such output.',
    )
    args = parser.parse_args()
    if not re.fullmatch(r'[0-9a-f]{40}', args.source_commit) or not re.fullmatch(r'r[1-9][0-9]*', args.revision):
        parser.error('Expected a source commit SHA and rN revision')
    if not re.fullmatch(r'[0-9a-f]{40}', args.upstream_commit):
        parser.error('Expected a 40-char upstream commit SHA')
    repo, output = args.repo.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        parser.error('Use a new empty output directory; published artifacts are immutable')
    original = plistlib.loads((args.app / 'Contents/Info.plist').read_bytes())
    bundle_id = original['CFBundleIdentifier']
    if bundle_id != 'com.cmuxterm.app.debug.dr2.selfhost':
        parser.error('Only the independent dr2-selfhost app can be packaged')
    version = original['CFBundleShortVersionString']
    upstream_version = args.upstream_version or version
    profile = original['CMUXSelfHostedConfiguration']
    if profile.get('panecastBrokerURL') and not args.gateway:
        parser.error('This DR2 build requires --gateway with the verified gateway-public directory')
    if args.gateway and not profile.get('panecastBrokerURL'):
        parser.error('The selected app must support embedded Panecast')
    if profile['origin'] != 'https://cmux.drinklake.com':
        parser.error('Unexpected self-hosted service origin')
    # Usernames map to <username>@users.drinklake.com in both cmux DR2 and the Panecast broker.
    if profile.get('usernameDomain') != 'users.drinklake.com':
        parser.error('The app must sign in with usernames shared with Panecast')
    if original.get('SUFeedURL') != FEED_URL:
        parser.error('The app must update from the dr2 feed')
    public_key = base64.b64decode(original.get('SUPublicEDKey', ''), validate=True)
    if len(public_key) != 32:
        parser.error('The app must embed the dr2 EdDSA public key')
    if not args.sparkle_key.is_file() or args.sparkle_key.stat().st_mode & 0o077:
        parser.error('The Sparkle private key must be an owner-only file')
    sign_update = find_sign_update(args.sign_update, args.app, repo)
    if not sign_update:
        parser.error('Pass --sign-update; Sparkle tools were not found next to the app build')
    revision_number = int(args.revision[1:])
    # Sparkle compares CFBundleVersion. Each dr2 revision of an upstream build
    # sorts after the previous one and before the next upstream build.
    base_bundle_version = str(original['CFBundleVersion']).split('.')[0]
    bundle_version = f'{base_bundle_version}.{revision_number}'
    if not args.notes:
        parser.error('Pass at least one --notes line for the updater')
    chromium_pin = json.loads((repo / 'scripts/cmux-next/cef-manifest.json').read_text())
    donor_path, donor = None, None
    if args.chromium_donor:
        if has_chromium(args.app):
            parser.error('The app already embeds a Chromium runtime; package it without --chromium-donor')
        donor_path = args.chromium_donor.resolve()
        donor = check_chromium_donor(donor_path, args.upstream_commit, chromium_pin)
    chromium_origin = f'，取自同一上游提交的官方 cmux {donor["version"]}' if donor else ''

    bundled_cmux = args.app / 'Contents/Resources/bin/cmux'
    bundled_acpmux = args.app / 'Contents/Resources/bin/acpmux'
    if not bundled_cmux.is_file() or not bundled_acpmux.is_symlink() or os.readlink(bundled_acpmux) != 'cmux':
        parser.error('Bundled Contents/Resources/bin/cmux or acpmux symlink is missing')
    helper_version_file = args.app / 'Contents/Resources/bin/cmux-tui.version'
    helper_meta = {}
    if helper_version_file.is_file():
        for line in helper_version_file.read_text().splitlines():
            if '=' in line:
                k, v = line.split('=', 1)
                helper_meta[k.strip()] = v.strip()
            elif line.strip():
                helper_meta.setdefault('raw', line.strip())
    helper_commit = helper_meta.get('commit') or helper_meta.get('tree') or args.upstream_commit

    stem = f'cmux-dr2-{upstream_version}-{args.revision}'
    base = 'https://ningzx.cn/panecast/cmux'
    gateway_help = ('登录后内置网关自动启动。发布新版时自动下载，空闲时切换。已有独立网关的电脑继续沿用原配置。'
                    if args.gateway else '从「Panecast 手机访问」安装或启动网关，手机登录同一账号即可连接。')
    chief_help = '''工作区助手「车头」
右键本机工作区选择「新建车头」，或将鼠标移到工作区名称上，点击皇冠。已有车头标签时会切回它。
终端里也可以运行 dr2-chief open。在车头中输入「结构」查看分工。
输入「结构 代码」或「结构 科研」查看预设。输入「编排 会审 甲 + 乙 → 丙」可定义自己的协作顺序。
每个工作区单独保存任务、成员和验收结论。输入「记忆帮助」查看如何保存笔记、查找原文和跟进待办。同意 AI 对话后默认自动学习、整理和跟进，可能产生模型费用。输入「关闭夜间整理」「关闭跟进」可分别停用。
点击车头头像可选择 Codex 或 Claude Code。只读角色在任务确认后会将相关材料发给所选模型。手动交付无需模型。
从手机使用 Codex 时，请在 Panecast 选中的 Mac 上安装并登录 Codex CLI。车头会在询问授权前检查能否运行。安装或更新后，重发原问题即可。
在当前项目的终端运行 agy，启用 cmux 的 Antigravity 钩子。在车头里输入「成员」，再发「派给 agy 核对表格」，核实目标和权限后回复「确认」。
顶部终端标签和成员列表会显示对应会话的标题，手动命名优先。重启 agy 后请重新选择目标。
已有 Codex、Claude 或 Antigravity 会话保留原有工具和文件权限。

''' if args.chief else ''
    readme = f'''cmux DR2 {upstream_version} / {args.revision}

适用于 macOS 14 或更新版本，Apple Silicon（M 系列芯片）。
这是基于 cmux {upstream_version} 原生架构制作的独立自建发行版，应用名称为 cmux DR2。
账号服务已指向 https://cmux.drinklake.com，与 Panecast 共用同一套用户名与密码。

主要特性
- 多工作区终端、Agent 对话面板、内置 Chromium 浏览器。
- 与 Panecast 共用一套用户名和密码（无需单独注册第二套账号）。
- 在左下角头像菜单的「Panecast 手机访问」中查看网关状态。

安装
1. 将 cmux DR2 拖到「应用程序」。
2. 此包使用 ad-hoc 签名，尚未经过 Apple 公证。
   如果提示「已损坏」或「移到废纸篓」，打开「终端」并粘贴：
   curl -fsSL {base}/install.sh | bash
   安装器校验固定 SHA-256、应用标识、版本和签名完整性，
   然后仅移除本应用的下载隔离标记；不会关闭系统 Gatekeeper。
3. 打开 cmux DR2，点击左下角登录，直接输入你的 Panecast 用户名和密码即可。
4. {gateway_help}

{chief_help}升级
从 macOS 菜单栏的「cmux DR2」菜单选择「检查更新」，按提示下载并重启。也可以点击侧栏的更新提示。
更新源为 {FEED_URL}。
旧版 cmux DR2（0.65.2 r3–r7）也会自动检测并升级至 2.0.0。
独立应用标识：{bundle_id}
此发行版与官方 cmux 完全隔离，不会通过官方更新渠道覆盖自身。

更换自建服务器
先退出账号，再退出 cmux DR2。将完整服务配置存为
~/.config/cmux-dr2/server.json，然后重新打开应用。
JSON 必须含 origin、projectID、publishableClientKey、environment 四项（可选 usernameDomain）。
删除该文件即可恢复随安装包附带的默认配置。

源码及许可
上游提交：https://github.com/manaflow-ai/cmux/commit/{args.upstream_commit}
自建源码提交：{args.source_commit}
对应源代码：{DOWNLOAD_BASE}/{stem}-source.tar.gz
源码包包含完整修改补丁、构建说明、子模块版本信息及许可证。
原生客户端遵循 GPL-3.0-or-later；仓库其他部分遵循各自许可证。
内置的 Chromium 引擎是 {chromium_pin['version']}（Chromium {chromium_pin['chromium']}）{chromium_origin}；
第三方许可见应用内 Contents/Frameworks/{CEF_FRAMEWORK}/Resources/CREDITS.html.gz。
本包不是 cmux 官方发行版；账号与网关服务由自建部署提供。
'''
    app_dsym = find_app_dsym(args.app, repo)
    with tempfile.TemporaryDirectory(prefix='cmux-dr2-package-', dir=output.parent) as work:
        stage = Path(work)
        app = stage / 'cmux DR2.app'
        run('/usr/bin/ditto', args.app, app)
        if donor_path:
            graft_chromium_runtime(app, donor_path, bundle_id)
        problems = chromium_runtime_problems(app)
        if problems:
            raise SystemExit(
                'The app lacks the Chromium runtime; its build only warned "CEF unavailable". '
                'Rebuild with the pinned CEF artifact or pass --chromium-donor:\n  - ' + '\n  - '.join(problems)
            )
        verify_chromium_pin(app, chromium_pin)
        info_path = app / 'Contents/Info.plist'
        info = plistlib.loads(info_path.read_bytes())
        # Tagged builds contain developer-machine paths and debug env keys.
        # The distributable keeps only its independent identity.
        info['LSEnvironment'] = {
            'CMUX_BUNDLE_ID': bundle_id,
            'CMUX_TAG': 'dr2-selfhost',
            'CMUX_AUTH_CALLBACK_SCHEME': 'cmux-dev-dr2-selfhost',
        }
        info.pop('CMUXCloudDogfoodEnabled', None)
        # cmux 2.0 (CmuxNextUpdater) requires SUAllowsAutomaticUpdates=False so
        # Sparkle uses the app-owned sidebar update driver instead of silent replacement.
        info['CFBundleVersion'] = bundle_version
        info['CMUXDR2WorkspaceChief'] = bool(args.chief)
        info['SUEnableAutomaticChecks'] = True
        info['SUAllowsAutomaticUpdates'] = False
        info['SUAutomaticallyUpdate'] = False
        if args.test_feed_url:
            info['SUFeedURL'] = args.test_feed_url
        info_path.write_bytes(plistlib.dumps(info))
        run(repo / 'scripts/thin-app-bundle.sh', app, 'arm64')
        strip_env = dict(os.environ)
        if app_dsym:
            strip_env['CMUX_APP_DSYM'] = str(app_dsym)
        run(repo / 'scripts/strip-release-bundle.sh', app, env=strip_env)
        gateway = None
        if args.gateway:
            node = json.loads((HERE.parent / 'release.json').read_text())['node']
            runtime = HERE.parents[1] / 'build/distribution/cache' / ('node-v' + node['version'] + '-darwin-arm64.tar.gz')
            gateway = embed_gateway(app, args.gateway.resolve(), runtime, node)
        if args.chief:
            embed_chief(app, args.chief.resolve())
        entitlements = plistlib.loads((repo / 'cmux.entitlements').read_bytes())
        for key in ['keychain-access-groups', 'com.apple.developer.web-browser.public-key-credential']:
            entitlements.pop(key, None)
        entitlement_path = stage / 'dr2.entitlements'
        entitlement_path.write_bytes(plistlib.dumps(entitlements))
        run(
            repo / 'scripts/sign-cmux-bundle.sh',
            app,
            entitlement_path,
            '-',
            cwd=repo,
            env={**os.environ, 'CMUX_TIMESTAMP': 'none'},
        )
        run('/usr/bin/codesign', '--verify', '--deep', '--strict', app)
        # Upstream's release gate: Chromium's real credits, not the sample page.
        run('/bin/bash', repo / 'scripts/cmux-next/check-cef-credits.sh', app)
        run('/bin/bash', repo / 'scripts/cmux-next/check-cef-helper-jit.sh', app)
        run(app / 'Contents/Resources/bin/cmux', '--version')
        chief = check_chief(app) if args.chief else None
        if gateway:
            resources = app / 'Contents/Resources'
            run(resources / 'bin/panecast-node', resources / 'panecast/bin/panecast.mjs', '--version')
        zip_path = output / f'{stem}-macos-arm64.zip'
        run('/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', '--keepParent', app, zip_path)
        signature = subprocess.run(
            [str(sign_update), '--ed-key-file', str(args.sparkle_key), '-p', str(zip_path)],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        verify_signature(zip_path, signature, public_key, stage)
        dmg_root = stage / 'disk'
        dmg_root.mkdir()
        run('/usr/bin/ditto', app, dmg_root / app.name)
        (dmg_root / 'Applications').symlink_to('/Applications')
        (dmg_root / '安装说明.txt').write_text(readme)
        shutil.copyfile(repo / 'LICENSE', dmg_root / 'LICENSE.txt')
        dmg_path = output / f'{stem}-macos-arm64.dmg'
        run(
            '/usr/bin/hdiutil',
            'create',
            '-volname',
            f'cmux DR2 {version}',
            '-srcfolder',
            dmg_root,
            '-format',
            'UDZO',
            '-imagekey',
            'zlib-level=9',
            dmg_path,
        )
        for _ in range(6):
            verified = subprocess.run(['/usr/bin/hdiutil', 'verify', str(dmg_path)])
            if verified.returncode == 0:
                break
            time.sleep(5)
        else:
            raise SystemExit('DMG verification failed')
    source_path = output / f'{stem}-source.tar.gz'
    shutil.copyfile(args.source, source_path)
    installer = (HERE / 'install.sh.in').read_text()
    values = {
        'VERSION': version,
        'ARCH': 'arm64',
        'ARCHIVE': zip_path.name,
        'SHA256': sha256(zip_path),
        'BASE_URL': DOWNLOAD_BASE,
        'BUNDLE_ID': bundle_id,
    }
    for key, value in values.items():
        installer = installer.replace(f'@{key}@', value)
    if re.search(r'@[A-Z_]+@', installer):
        raise SystemExit('Unresolved installer placeholder')
    script_path = output / f'install-{stem}-macos-arm64.sh'
    script_path.write_text(installer)
    run('/bin/bash', '-n', script_path)
    shutil.copyfile(script_path, output / 'install.sh')
    (output / 'README.txt').write_text(readme)
    for path in (HERE / 'site').iterdir():
        shutil.copyfile(path, output / path.name)
    artifacts = {}
    for name, path in [('dmg', dmg_path), ('archive', zip_path), ('source', source_path), ('installer', script_path)]:
        artifacts[name] = {'file': path.name, 'size': path.stat().st_size, 'sha256': sha256(path)}
        (output / (path.name + '.sha256')).write_text(artifacts[name]['sha256'] + '  ' + path.name + '\n')
    manifest = {
        'upstreamVersion': upstream_version,
        'appVersion': version,
        'revision': args.revision,
        'sourceCommit': args.source_commit,
        'nativeBuild': {
            'commit': original.get('CMUXCommit'),
            'dirty': original.get('CMUXCommitDirty'),
        },
        'upstreamCommit': args.upstream_commit,
        'publishedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'architecture': 'arm64',
        'minimumMacOS': '14.0',
        'bundleIdentifier': bundle_id,
        'serverOrigin': profile['origin'],
        'signing': 'ad-hoc',
        'notarized': False,
        **artifacts,
    }
    manifest['bundledTerminalHelperCommit'] = helper_commit
    if helper_meta:
        manifest['bundledTerminalHelper'] = helper_meta
    manifest['chromium'] = {
        'cef': chromium_pin['version'],
        'chromium': chromium_pin['chromium'],
        'forkRef': chromium_pin['fork_ref'],
    }
    if donor:
        manifest['chromium']['donor'] = donor
    manifest['bundleVersion'] = bundle_version
    if chief:
        manifest['workspaceChief'] = chief
    if gateway:
        manifest['gateway'] = gateway
    manifest['downloadBase'] = DOWNLOAD_BASE
    manifest['update'] = {'feed': args.test_feed_url or FEED_URL, 'edSignature': signature, 'notes': args.notes}
    if args.test_feed_url:
        manifest['testFeedOnly'] = True
    (output / 'appcast.xml').write_text(
        appcast(
            title=f'cmux DR2 {version} {args.revision}',
            bundle_version=bundle_version,
            display_version=f'{version} {args.revision}',
            notes=args.notes,
            url=f'{DOWNLOAD_BASE}/{zip_path.name}',
            length=zip_path.stat().st_size,
            signature=signature,
        )
    )
    (output / 'release.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    (output / 'SHA256SUMS').write_text(
        ''.join(item['sha256'] + '  ' + item['file'] + '\n' for item in artifacts.values())
    )
    print(json.dumps(manifest, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
