#!/usr/bin/env python3
"""Publish only cmux downloads and the reviewed Panecast index over SSH."""
import argparse
import hashlib
import json
import shlex
import subprocess
import tarfile
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--public', type=Path, required=True)
parser.add_argument('--host', default='note')
parser.add_argument('--directory', default='/var/lib/docker/volumes/card-note-web_static_vol/_data/panecast')
parser.add_argument('--previous-index-sha256', required=True)
parser.add_argument('--keep-previous', action='store_true', help='Keep earlier macOS downloads on COS for rollback')
args = parser.parse_args()
public = args.public.resolve()
manifest = json.loads((public / 'release.json').read_text())
if manifest.get('testFeedOnly'):
    raise SystemExit('Refusing a test-only feed')
artifacts = [manifest[key] for key in ['dmg', 'archive', 'source', 'installer']]


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


for item in artifacts:
    path = public / item['file']
    if path.parent != public or digest(path) != item['sha256'] or path.stat().st_size != item['size']:
        raise SystemExit('Artifact does not match the manifest: ' + item['file'])
if (public / 'install.sh').read_bytes() != (public / manifest['installer']['file']).read_bytes():
    raise SystemExit('Installer alias differs from versioned installer')
# Publish the immutable downloads to COS. The site keeps the pointers the
# existing clients read, including install.sh and the signed Sparkle enclosure.
offloaded = set()
if manifest.get('downloadBase'):
    import sys
    sys.path.insert(0, str(ROOT / 'distribution'))
    import cos
    from urllib.parse import urlparse
    location = urlparse(manifest['downloadBase'])
    if manifest['downloadBase'] != cos.public_url('panecast/cmux'):
        raise SystemExit('downloadBase must be the configured COS bucket over HTTPS')
    enclosure = ET.parse(public / 'appcast.xml').find('./channel/item/enclosure')
    archive_item = manifest['archive']
    if (enclosure is None or enclosure.get('url') != manifest['downloadBase'] + '/' + archive_item['file']
            or enclosure.get('length') != str(archive_item['size'])
            or enclosure.get('{http://www.andymatuschak.org/xml-namespaces/sparkle}edSignature')
            != manifest['update']['edSignature']):
        raise SystemExit('Sparkle must point to the verified COS archive and its signature')
    for item in artifacts:
        path = str(public / item['file'])
        print(cos.upload(location.path.strip('/'), path), item['file'])
        cos.verify(location.path.strip('/'), path)
        offloaded.add(item['file'])
ssh = ['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', args.host]
# Artifacts already published with the same content are not sent again; the
# server checks them in place against the manifest.
names = [item['file'] for item in artifacts if item['file'] not in offloaded]
query = ('import pathlib,hashlib,json; root=pathlib.Path(' + repr(args.directory) + ')/"cmux"; '
         'print(json.dumps({n:hashlib.sha256((root/n).read_bytes()).hexdigest() for n in ' + repr(names) + ' if (root/n).is_file()}))')
published = json.loads(subprocess.check_output([*ssh, 'python3 -c ' + shlex.quote(query)], text=True))
for item in artifacts:
    if item['file'] in published and published[item['file']] != item['sha256']:
        raise SystemExit('Refusing to replace an immutable artifact: ' + item['file'])
archive = public.parent / 'cmux-upload.tar'
with tarfile.open(archive, 'w') as tar:
    for path in sorted(public.iterdir()):
        if not path.is_file() or path.is_symlink():
            raise SystemExit('Only regular release files belong in the public directory')
        if path.name in published or path.name in offloaded:
            continue
        tar.add(path, arcname='cmux/' + path.name)
    tar.add(ROOT / 'distribution/site/index.html', arcname='index.html')
stage = '/tmp/cmux-dr2-publish-' + uuid.uuid4().hex
subprocess.run([*ssh, 'mkdir -m 700 ' + shlex.quote(stage)], check=True)
subprocess.run(['scp', '-q', str(archive), args.host + ':' + stage + '/upload.tar'], check=True)
remote = r'''
import hashlib,json,os,pathlib,shutil,sys,tarfile
stage,root=map(pathlib.Path,sys.argv[1:3]); previous=sys.argv[3]
def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
    return h.hexdigest()
unpacked=stage/'unpacked';unpacked.mkdir()
with tarfile.open(stage/'upload.tar') as tar:
    for m in tar.getmembers():
        p=pathlib.PurePosixPath(m.name)
        if not m.isfile() or p.is_absolute() or '..' in p.parts:
            raise SystemExit('Unsafe upload entry')
    tar.extractall(unpacked)
source=unpacked/'cmux'; target=root/'cmux'
release=json.loads((source/'release.json').read_text())
artifacts=[release[k] for k in ['dmg','archive','source','installer']]
if release.get('downloadBase'):
    if any((source/item['file']).exists() for item in artifacts):
        raise SystemExit('Unexpected copy of a COS download in the website staging area')
    if digest(source/'install.sh')!=release['installer']['sha256']:
        raise SystemExit('Installer alias does not match the COS installer')
    artifacts=[]
if digest(root/'index.html') not in [previous,digest(unpacked/'index.html')]:
    raise SystemExit('Live download index changed; review before publishing')
for item in artifacts:
    p=source/item['file'] if (source/item['file']).exists() else target/item['file']
    if p.parent not in (source, target) or digest(p)!=item['sha256'] or p.stat().st_size!=item['size']:
        raise SystemExit('Uploaded artifact mismatch')
    if (target/p.name).exists() and digest(target/p.name)!=item['sha256']:
        raise SystemExit('Refusing to replace an immutable artifact: '+p.name)
if target.exists():
    backup=stage/'previous-cmux';backup.mkdir()
    for p in target.iterdir():
        if p.is_file() and (p.suffix in ['.html','.css','.js','.json','.sh','.txt','.xml'] or p.name=='SHA256SUMS'):
            shutil.copy2(p,backup/p.name)
shutil.copy2(root/'index.html',stage/'previous-index.html')
target.mkdir(exist_ok=True)
immutable={item['file'] for item in artifacts}
def publish(p,destination):
    temporary=destination.with_name('.'+destination.name+'.new')
    shutil.copyfile(p,temporary);os.chmod(temporary,0o644);os.replace(temporary,destination)
uploaded = sorted(p for p in source.iterdir() if p.is_file() and p.name in immutable)
for p in uploaded:
    publish(p, target/p.name)
# Publish metadata only after every referenced artifact exists.
for p in sorted(source.iterdir()):
    if p.name not in immutable and p.name not in ['index.html','release.json','appcast.xml']:
        publish(p,target/p.name)
publish(source/'release.json',target/'release.json')
publish(source/'index.html',target/'index.html')
if digest(unpacked/'index.html') != digest(root/'index.html'):
    publish(unpacked/'index.html',root/'index.html')
if (source/'appcast.xml').is_file():
    publish(source/'appcast.xml',target/'appcast.xml')
# Keep the previous site and manifests, never the duplicate package payloads.
for p in uploaded:
    p.unlink()
(stage/'upload.tar').unlink()
print(json.dumps({'published':str(target),'backup':str(stage),'sourceCommit':release['sourceCommit']}))
'''
command = 'python3 - ' + ' '.join(shlex.quote(value) for value in [stage, args.directory, args.previous_index_sha256])
subprocess.run([*ssh, command], input=remote, text=True, check=True)
if manifest.get('downloadBase') and not args.keep_previous:
    prefix = location.path.strip('/')
    active_mac = {manifest[key]['file'] for key in ['dmg', 'archive', 'source']}
    for key, size in cos.list_objects(prefix):
        name = Path(key).name
        is_mac_release = (
            name.startswith('cmux-dr2-')
            and 'windows' not in name
            and (name.endswith('.dmg') or name.endswith('.zip') or name.endswith('-source.tar.gz'))
        )
        if is_mac_release and name not in active_mac:
            cos.delete_object(key)
            print(f'pruned old COS artifact: {key} ({size / 1048576:.1f} MiB)')
print('Public URL: https://ningzx.cn/panecast/cmux/')
