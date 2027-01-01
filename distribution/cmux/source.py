#!/usr/bin/env python3
"""Archive committed cmux source and its native source submodules."""
import argparse
import hashlib
import io
import json
import re
import subprocess
import tarfile
from pathlib import Path

SKIP_SUBMODULES = {'homebrew-cmux'}

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--repo', type=Path, required=True)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--gateway', type=Path, help='Same verified gateway-public directory passed to package.py')
parser.add_argument('--gateway-source-root', type=Path, help='Reuse selfhost/panecast from the matching source release')
parser.add_argument('--workspace-chief', action='store_true', help='Include the committed DR2 workspace Chief')
parser.add_argument('--base-ref', default='v2.0.0-upstream-base')
parser.add_argument('--upstream-version', default='2.0.0')
parser.add_argument('--upstream-commit', default='2e047c0d4dadee6596b5e2ea27b4fce985d8f8da')
args = parser.parse_args()
repo = args.repo.resolve()
commit = subprocess.check_output(['git', '-C', str(repo), 'rev-parse', 'HEAD'], text=True).strip()
if subprocess.check_output(['git', '-C', str(repo), 'status', '--porcelain'], text=True).strip():
    raise SystemExit('Commit the reviewed source before archiving it')

submodule_names = []
gitmodules = repo / '.gitmodules'
if gitmodules.is_file():
    raw = subprocess.check_output(
        ['git', '-C', str(repo), 'config', '--file', '.gitmodules', '--get-regexp', r'^submodule\..*\.path$'],
        text=True,
    )
    for line in raw.splitlines():
        parts = line.strip().split(maxsplit=1)
        if len(parts) == 2 and parts[1] not in SKIP_SUBMODULES:
            submodule_names.append(parts[1])

prefix = 'cmux-dr2-source/'
distribution = Path(__file__).resolve().parent
root = distribution.parents[1]
chief = None
if args.workspace_chief:
    def git(*args):
        return subprocess.check_output(['git', '-C', str(root), *args], text=True).strip()
    if git('status', '--porcelain', '--', 'experiments/chief'):
        raise SystemExit('Commit the reviewed Chief sources first')
    chief = root / 'experiments/chief'
    chief_commit = git('rev-parse', 'HEAD')
    chief_version = re.search(r'^version = "([0-9.]+)"$', (chief / 'Cargo.toml').read_text(), re.M).group(1)
if args.gateway_source_root:
    root = args.gateway_source_root.resolve()
    if not args.gateway or args.gateway.resolve() != root / 'gateway-public':
        raise SystemExit('Pass the gateway-public directory from the same source release')
gateway = None
if args.gateway:
    gateway = json.loads((args.gateway / 'releases.json').read_text())['mac']
    version = gateway['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version) or gateway['file'] != f'panecast-cli-{version}.tgz':
        raise SystemExit('Unexpected gateway name')
    payload = args.gateway / gateway['file']
    if payload.is_symlink() or hashlib.sha256(payload.read_bytes()).hexdigest() != gateway['sha256']:
        raise SystemExit('Unverified gateway payload')

components = [{'path': '.', 'commit': commit}]
for name in submodule_names:
    tree = subprocess.check_output(['git', '-C', str(repo), 'ls-tree', 'HEAD', name], text=True).strip()
    if not tree:
        continue
    expected = tree.split()[2]
    actual = subprocess.check_output(['git', '-C', str(repo / name), 'rev-parse', 'HEAD'], text=True).strip()
    if actual != expected:
        raise SystemExit('Submodule is not at its pinned revision: ' + name)
    components.append({'path': name, 'commit': actual})

args.output.parent.mkdir(parents=True, exist_ok=True)
with tarfile.open(args.output, 'w:gz') as destination:
    for component in components:
        path = component['path']
        subprefix = prefix if path == '.' else prefix + path + '/'
        process = subprocess.Popen(
            ['git', '-C', str(repo / path), 'archive', '--format=tar', '--prefix=' + subprefix, component['commit']],
            stdout=subprocess.PIPE,
        )
        with tarfile.open(fileobj=process.stdout, mode='r|') as source:
            for member in source:
                destination.addfile(member, source.extractfile(member) if member.isfile() else None)
        if process.wait() != 0:
            raise SystemExit('git archive failed')
    revisions = {
        'upstreamVersion': args.upstream_version,
        'upstreamBaseRef': args.base_ref,
        'upstreamCommit': args.upstream_commit,
        'components': components,
    }
    if chief:
        directory = 'selfhost/panecast/experiments/chief/'
        revisions['workspaceChief'] = {'path': directory, 'version': chief_version, 'panecastCommit': chief_commit}
        files = ['Cargo.toml', 'Cargo.lock', 'README.md', 'tests/dr2_smoke.py', 'tests/antigravity_smoke.py', 'tests/agy_fixture.c', 'src/templates.json', 'src/prices.json']
        files.extend(str(p.relative_to(chief)) for p in sorted((chief / 'src').rglob('*.rs')))
        files.extend(str(p.relative_to(chief)) for p in sorted((chief / 'src/memory').glob('*.sql')))
        core = chief / 'vendor/optchat-core'
        files.extend('vendor/optchat-core/' + name for name in ('Cargo.toml', 'UPSTREAM.md', 'LICENSE'))
        for subtree in ('src', 'tests'):
            files.extend(str(p.relative_to(chief)) for p in sorted((core / subtree).rglob('*.rs')))
        for name in files:
            path = chief / name
            if path.is_symlink() or not path.resolve().is_relative_to(chief):
                raise SystemExit('Unexpected symlink in Chief source: ' + name)
            destination.add(path, arcname=prefix + directory + name, recursive=False)
    if gateway:
        # This is the exact npm archive with readable JS, dependency licenses
        # and vendor executables. Include the native helper sources separately.
        revisions['gateway'] = {k: gateway[k] for k in ('file', 'version', 'sha256')}
        directory = prefix + 'selfhost/panecast/'
        destination.add(payload, arcname=directory + 'gateway-public/' + payload.name)
        destination.add(args.gateway / 'releases.json', arcname=directory + 'gateway-public/releases.json')
        files = ['LICENSE', 'distribution/mac-helper.mjs', 'relay/Package.swift', 'relay/Package.resolved',
                 'client/modules/terminal-input/Package.swift', 'client/modules/file-peer/peer/go.mod',
                 'client/modules/file-peer/peer/go.sum', 'client/modules/file-peer/ios/FilePeerNotices.txt']
        for subtree, pattern in [('relay/Sources', '*.swift'), ('client/modules/terminal-input/macos', '*.swift'),
                                 ('client/modules/terminal-input/ios/LampDeskStream', '*.swift'),
                                 ('client/modules/file-peer/peer', '*.go')]:
            files.extend(str(p.relative_to(root)) for p in sorted((root / subtree).rglob(pattern)))
        for name in files:
            path = root / name
            if path.is_symlink() or not path.resolve().is_relative_to(root):
                raise SystemExit('Unexpected symlink in gateway source: ' + name)
            destination.add(path, arcname=directory + name, recursive=False)
        config = root.parent / 'release.json' if args.gateway_source_root else distribution.parent / 'release.json'
        destination.add(config, arcname=prefix + 'selfhost/release.json')
    data = (json.dumps(revisions, indent=2) + '\n').encode()
    info = tarfile.TarInfo(prefix + 'SOURCE-REVISIONS.json')
    info.size = len(data)
    info.mode = 0o644
    destination.addfile(info, io.BytesIO(data))
    patch = subprocess.check_output(['git', '-C', str(repo), 'diff', '--binary', args.base_ref, 'HEAD'])
    info = tarfile.TarInfo(prefix + 'DR2.patch')
    info.size, info.mode = len(patch), 0o644
    destination.addfile(info, io.BytesIO(patch))
    for name in [
        'package.py',
        'source.py',
        'publish.py',
        'install.sh.in',
        'README.md',
        'site/index.html',
        'site/style.css',
        'site/app.js',
    ]:
        destination.add(distribution / name, arcname=prefix + 'selfhost/distribution/' + name)

print(json.dumps({'sourceCommit': commit, 'archive': str(args.output), 'bytes': args.output.stat().st_size}))
