"""Exercise the actual cmux hooks and paste transport with a local agy double.
Usage: python3 tests/antigravity_smoke.py /path/to/cmux /path/to/optchat-chief
No user agent, project, account or live socket is used.
"""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import shlex
import subprocess as sp
import sys
import tempfile
import time

CLI, CHIEF = (Path(p).resolve() for p in sys.argv[1:3])
PEER = Path("/Applications/cmux RC.app/Contents/Resources/bin/cmux")
FIXTURE = Path(__file__).with_name("agy_fixture.c")


@contextmanager
def daemon(root, cli, tag, project):
    sock = root / f"cmux-app-{tag}.sock"
    state = root / ("d" if tag == "dr2-selfhost" else "r")
    home = state / "u"
    home.mkdir(parents=True)
    env = dict(PATH="/usr/bin:/bin:/usr/sbin:/sbin", HOME=str(home),
               CMUX_TUI_SOCKET=str(sock), CMUX_TUI_CLI=str(cli),
               CMUX_TUI_STATE_DIR=str(state / "sessions"), CMUX_TUI_CONFIG=str(state / "no.json"),
               CMUX_BUNDLE_ID="com.cmuxterm.app.debug." + tag, CMUX_TAG=tag, SHELL="/bin/sh",
               TMPDIR=str(root), XDG_RUNTIME_DIR=str(state), LC_ALL="C")
    proc = sp.Popen([cli, "--headless", "--socket", sock, "--state", state / "state"],
                    cwd=project, env=env, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        for _ in range(200):
            if sock.is_socket():
                break
            time.sleep(.05)
        assert sock.is_socket() and proc.poll() is None

        def cm(*args):
            assert sock.is_socket() and proc.poll() is None
            return json.loads(sp.check_output([cli, "--socket", sock, "--json", *args],
                                              cwd=project, env=env, timeout=20))
        yield sock, cm, env
    finally:
        # The disposable daemon owns only the test processes above. A normal
        # keep-sessions quit would leave the fake agy running in cmux-holder.
        if proc.poll() is None and sock.is_socket() and sock.parent == root:
            sp.run([cli, "daemon", "stop", "--socket", sock, "--end-terminals"],
                   env=env, cwd=project, timeout=15, capture_output=True)
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(8)
            except sp.TimeoutExpired:
                proc.kill()
                proc.wait()


def run(root):
    project = root / "project"
    project.mkdir()
    with daemon(root, CLI, "dr2-selfhost", project) as (sock, cm, env):
        agy = Path(env["HOME"]) / ".local/bin/agy"
        agy.parent.mkdir(parents=True)
        sp.run(["xcrun", "clang", FIXTURE, "-o", agy], check=True)
        # The CLI normally resolves the login account's home from getpwuid.
        # Give the test brain its own executable search path, never the real agy.
        wrapper = root / "test-host"
        wrapper.write_text("#!/bin/sh\nexport HOME=" + shlex.quote(env["HOME"]) +
                           "\nexec " + shlex.quote(str(CHIEF)) + ' "$@"\n')
        wrapper.chmod(0o700)

        def create(client, *argv):
            return client("workspace", "create", "--name", "QA", "--cwd", project, "--", *argv)["value"]

        def ask(workspace, text):
            ws = workspace["workspace_id"]
            meta = json.loads(sp.check_output([CHIEF, "prepare-chat", ws, project],
                                               env=env, cwd=project, timeout=12))
            directory = Path(env["HOME"]) / ".cmux/dr2-chiefs" / meta["key"]
            ctx = dict(env, CMUX_CHIEF_BRAIN_BIN=str(wrapper), CMUX_NEXT_MUX_HOST=str(wrapper),
                       CMUX_CHIEF_HOME=str(directory), CMUX_NEXT_CHIEF_HOME=str(directory),
                       CMUX_CHIEF_OWN_ACPMUX="1")
            ctx.pop("CMUX_TUI_SOCKET")
            return sp.check_output([CLI, "chief", "-p", text, "--chief-home", directory],
                                   env=ctx, cwd=project, timeout=45, text=True)

        def check(workspace, label):
            for _ in range(6):
                roster = ask(workspace, "成员")
                if label in roster and "空闲" in roster:
                    break
                time.sleep(.4)
            assert label in roster and "空闲" in roster, roster
            preview = ask(workspace, "派给 agy 仅返回测试编号与合成结果")
            assert "待确认" in preview and "Antigravity" in preview, preview
            code = re.search(r"#([0-9a-f]+)", preview).group(1)
            reply = ask(workspace, "确认 " + code)
            assert "TEST-RESULT" in reply and "已收齐" in reply and "Printed text" not in reply, reply
            assert "未重复" in ask(workspace, "确认 " + code)
            print("PASS", label, "hook reply and no replay")

        try:
            other = create(cm, "/bin/sleep", "180")
            direct = create(cm, agy, CLI, sock)
            check(direct, "本地终端")
            assert "没有可核实" in ask(other, "成员")
            assert "未改派" in ask(other, "派给 agy 不允许改派")
            print("PASS same-name workspace separation")
            offer = ask(direct, "派给 agy 测试状态变更")
            ticket = re.search(r"#([0-9a-f]+)", offer).group(1)
            terminal = direct["terminal_id"]
            event = json.dumps(dict(conversationId="165fc52a-c979-4121-846f-0646008be6b6"))
            sp.run([CLI, "__agent-hook", "antigravity", "PreInvocation"], text=True,
                   input=event, env=dict(env, CMUX_TUI_TERMINAL_ID=terminal), cwd=project,
                   check=True, timeout=10)
            time.sleep(.3)
            assert "忙碌" in ask(direct, "成员")
            assert "TEST-RESULT" not in ask(direct, "确认 " + ticket)
            assert cm("agent", "list", "--terminal", terminal)[0]["state"] == "working"
            print("PASS busy at confirmation was not sent")
            if PEER.exists():
                with daemon(root, PEER, "rc", project) as (source, peer, _):
                    original = create(peer, agy, PEER, source)
                    attached = create(cm, PEER, "attach", "--socket", source,
                                      "--terminal", original["terminal_id"])
                    check(attached, "接入终端")
            else:
                print("SKIP RC bridge (cmux RC not installed)")
        finally:
            for f in (Path(env["HOME"]) / ".cmux/dr2-chiefs").glob("*/workspace.json"):
                sp.run([CLI, "chief", "shutdown", "--chief-home", f.parent],
                       cwd=project, env=env, timeout=12, capture_output=True)


with tempfile.TemporaryDirectory(prefix="da-", dir="/tmp") as base:
    run(Path(base).resolve())
