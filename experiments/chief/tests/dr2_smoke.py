"""An isolated, real DR2 workspace owner and two real Chief homes. No model or user account."""
import json
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile
import time

cli, chief = (Path(arg).resolve() for arg in sys.argv[1:])
assert cli.is_file() and chief.is_file()

def run(root):
    sock = root / "d.sock"
    user = root / "u"
    user.mkdir()
    info=plistlib.loads((cli.parents[2]/"Info.plist").read_bytes())
    env = dict(HOME=str(user), SHELL="/bin/sh", PATH="/usr/bin:/bin:/usr/sbin:/sbin",
               CMUX_TUI_CLI=str(cli), CMUX_TUI_SOCKET=str(sock), CMUX_BUNDLE_ID=info["CFBundleIdentifier"],
               CMUX_TAG=info.get("LSEnvironment",{}).get("CMUX_TAG","dr2-selfhost"), CMUX_TUI_STATE_DIR=str(root / "sessions"),
               CMUX_TUI_CONFIG=str(root / "no.json"), TMPDIR=str(root), LC_ALL="C", XDG_RUNTIME_DIR=str(root))
    owner = subprocess.Popen([cli,"--headless","--socket",sock,"--state",root/"state"],cwd=root,env=env,
                             stdout=subprocess.DEVNULL,stderr=root.joinpath('daemon.log').open('w'))
    def exec_cli(*args, extra=None, cwd=root):
        p=subprocess.run(args,env={**env,**(extra or {})},cwd=cwd,capture_output=True,text=True,timeout=22)
        if p.returncode: raise RuntimeError((args,p.returncode,p.stderr[:500]))
        return p.stdout.strip()

    def cm(*args): return json.loads(exec_cli(cli,"--socket",sock,"--json",*args))
    def ask(t,text):
        reply=exec_cli(chief,"-p",text,extra={'CMUX_TUI_TERMINAL_ID':t})
        print(text[:32],reply[:112],flush=True)
        return reply
    def ready_screen(workspace, original, expected):
        # Opening a terminal returns before its owner has replayed the page.
        end = time.monotonic() + 12
        last = ""
        while time.monotonic() < end:
            tabs = cm("tab", "list", "--workspace", workspace)
            assert len(tabs) <= 2, tabs
            new = next((t for t in tabs if t["content_id"] != original), None)
            if new:
                last = cm("terminal", new["content_id"], "screen", "read")["text"]
                if all(text in last for text in expected):
                    return last
            time.sleep(.15)
        raise AssertionError(("Chief did not render", expected, last))
    def binding(workspace):
        row=cm("tab","list","--workspace",workspace)[0]
        assert row['content_kind']=='terminal'
        return row['content_id']
    try:
        for _ in range(200):
            if sock.is_socket():break
            time.sleep(.04)
        if not sock.is_socket(): raise RuntimeError(root.joinpath("daemon.log").read_text()[-500:])
        ids=[]
        for _ in range(2):
            w=cm("workspace","create","--name","same-name","--","/bin/sleep","180")
            ids.append(w["value"]["workspace_id"])
        a,b=map(binding,ids)
        print("workspaces",ids)
        (root/"test.json").write_text('{"ok":true}')
        assert "工作区" in ask(a,"帮助")
        assert "-12.00%" in ask(b,"科研 复算 0.25 0.22")
        assert "本地会话" in ask(a,"现在谁有空？")
        assert "还没有任务" in ask(a,"任务进展怎么样？")
        assert "开启这个工作区" in ask(a,"帮我设计一个对照实验")
        assert "关闭 AI 对话" in ask(a,"取消")
        prepared=json.loads(exec_cli(chief,"prepare-chat",ids[0],str(root)))
        assert "现在谁有空？" in prepared["prompts"]
        folder=user/".cmux/dr2-chiefs"/prepared["key"]
        assert json.loads((folder/"workspace.json").read_bytes())["workspace"]==ids[0]
        assert "开启这个工作区" in ask(a,"你好")
        assert "关闭 AI 对话" in ask(a,"取消")
        assert "当前模型" in ask(a,"你用的是什么模型？")
        hello = ask(a,"怎么用")
        assert "现在谁有空" in hello and "我是车头" in hello, hello
        assert json.loads((folder/"workspace.json").read_bytes())["terminal"]==""
        assert "复算" in ask(a,"科研怎么分工？")
        assert {"记忆", "记忆帮助", "记忆状态", "待办", "整理记录", "跟进状态"} <= set(prepared["prompts"])
        assert "m1" in ask(a,"记住 项目代号是水星")
        assert "水星" in ask(a,"回忆 代号") and "m1" not in ask(b,"记忆")
        assert "m2" in ask(a,"待办 复核表格")
        assert "m2" in ask(a,"完成待办 m2")
        assert "m2" not in ask(a,"待办")
        assert "夜间整理 · 开" in ask(a,"记忆状态")
        assert "工作日" in ask(a,"跟进状态")
        assert "已关闭" in ask(a,"关闭跟进")
        assert "每天 09:00" in ask(a,"早间跟进")
        assert "22:00" in ask(a,"跟进静默 22:00-07:00")
        assert "1.2 美元" in ask(a,"跟进预算 1.2")
        assert "工作日" in ask(b,"跟进状态") and "22:00" not in ask(b,"跟进状态")
        assert "同意" in ask(a,"定时跟进 30m 复核")
        assert "同意" in ask(a,"确认定时派工 1h 测试 复核")
        assert "关闭" in ask(a,"关闭夜间整理")
        assert "本项目" in ask(a,"记忆状态")
        assert "同意" in ask(a,"整理记忆")
        exec_cli(chief,"shutdown",extra={"CMUX_TUI_TERMINAL_ID":a})
        assert "水星" in ask(a,"查看记忆 m1")
        assert "水星" in ask(a,"执行 科研 ^m1 测试显式引用")
        assert "已取消" in ask(a,"取消")
        assert "水星" not in ask(b,"执行 科研 ^m1 不能跨工作区")
        assert "已移除" in ask(a,"忘记 m1")
        assert "水星" not in ask(a,"回忆 代号")
        assert "待确认" in ask(a,"代码 检查 @test.json")
        assert "语法通过" in ask(a,"确认")
        assert "没有这个任务" in ask(a,"确认")
        ticket=re.search(r"#(\w+)",ask(a,"代码 检查 @test.json")).group(1)
        assert "没有这个任务" in ask(b,"确认 "+ticket)
        assert "语法通过" in ask(a,"确认 "+ticket)
        assert "未重复" in ask(a,"确认 "+ticket)
        assert "没有任务" in ask(b,"进度")
        rt=re.search(r"#(\w+)",ask(b,"科研 核查这组虚构数据 0.25→0.22")).group(1)
        assert "已取消" in ask(b,"取消 "+rt)
        assert rt not in ask(a,"进度")
        assert "0.25" not in ask(a,"进度")
        (root/"hello.mjs").write_text('export const n = 1;')
        js=re.search(r"#(\w+)",ask(b,"代码 检查 @hello.mjs")).group(1)
        assert "退出码 0" in ask(b,"确认 "+js)
        (root/"escape").symlink_to(root/"test.json")
        assert "链接" in ask(b,"代码 检查 @escape")
        pending=re.search(r"#(\w+)",ask(b,"代码 检查 @test.json")).group(1)
        (root/"test.json").write_text('{"changed":true}')
        assert "内容已变" in ask(b,"确认 "+pending)
        assert "没有可核实" in ask(b,"会话")
        assert "当前" not in exec_cli(chief,"stop",extra={'CMUX_TUI_TERMINAL_ID':b})
        exec_cli(chief,"shutdown",extra={'CMUX_TUI_TERMINAL_ID':a})
        assert "语法通过" in ask(a,"详情 "+ticket)
        print(exec_cli(chief,"open",extra={"CMUX_TUI_TERMINAL_ID":a}))
        view=ready_screen(ids[0], a, [ticket, "语法通过"])
        assert rt not in view,view
        assert len(cm("tab","list","--workspace",ids[1]))==1
        fresh=cm("workspace","create","--name","empty-project","--","/bin/sleep","120")["value"]
        exec_cli(chief,"open",extra={"CMUX_TUI_TERMINAL_ID":fresh["terminal_id"]})
        first=ready_screen(fresh["workspace_id"],fresh["terminal_id"],["科研","代码"])
        assert ticket not in first and rt not in first, first
        # Exercise the actual scheduler with local, manually fulfilled roles.
        plan = ask(b,"结构 科研")
        assert "车头派工" in plan and "原文 + 复算 → 综合" in plan, plan
        assert "实现 → 审查 + 验证 → 综合" in ask(a,"结构 代码")
        assert "甲 + 乙 → 丙" in ask(a,"编排 会审 甲+乙->丙")
        assert "没有这个结构" in ask(b,"结构 会审")
        assert "核对出处" in ask(a,"角色 甲 核对出处")
        for role in "甲乙丙":
            assert "手动交付" in ask(a,"绑定 "+role+" 手动")
        proposal=ask(a,"执行 会审 核查试验")
        assert "核对出处" in proposal and "仅在本地" in proposal
        key=re.search(r"#(\w+)",proposal).group(1)
        assert "丙 → 乙" in ask(a,"编排 会审 丙->乙")
        approved=ask(a,"确认 "+key)
        assert "甲 + 乙 → 丙" in approved and "等你交付" in approved
        assert "甲 + 乙 → 丙" in exec_cli(chief,"status",key,extra={"CMUX_TUI_TERMINAL_ID":a})
        assert key not in exec_cli(chief,"status",extra={"CMUX_TUI_TERMINAL_ID":b})
        assert "未等待交付" in ask(a,f"交付 {key} 3 过早")
        assert "没有这个任务" in ask(b,f"交付 {key} 1 越权")
        ask(a,f"交付 {key} 1 支持材料甲")
        exec_cli(chief,"shutdown",extra={'CMUX_TUI_TERMINAL_ID':a})
        after=ask(a,f"交付 {key} 2 反例乙")
        assert "支持材料甲" in after and "反例乙" in after and f"交付 {key} 3" in after
        assert "待验收" in ask(a,f"交付 {key} 3 只适用于部分样本")
        assert "支持材料甲" in ask(a,f"成果 {key} 1")
        assert "已记录" in ask(a,f"验收 {key} 保留限定条件")
        assert "保留限定条件" in ask(a,"记忆") and "保留限定条件" not in ask(b,"记忆")
        assert "没有这个任务" in ask(b,f"执行 科研 ^{key} 另一个工作区")
        assert "保留限定条件" not in ask(a,"执行 会审 新话题")
        assert "保留限定条件" in ask(a,f"执行 会审 ^{key} 新话题")
        assert "甲 ↔ 乙 → 丙" in ask(a,"编排 讨论 甲<->乙->丙")
        peer=re.search(r"#(\w+)",ask(a,"执行 讨论 开始")).group(1)
        ask(a,"确认 "+peer)
        ask(a,f"交付 {peer} 1 第一方原稿")
        incoming=ask(a,f"交付 {peer} 2 第二方原稿")
        assert "甲·互评" in incoming and "乙·互评" in incoming
        ask(a,f"交付 {peer} 3 甲修订")
        after=ask(a,f"交付 {peer} 4 乙修订")
        assert "甲修订" in after and "乙修订" in after and f"交付 {peer} 5" in after
        assert "待验收" in ask(a,f"交付 {peer} 5 总结")
        assert "第一方原稿" in ask(a,f"成果 {peer} 1")
    finally:
        errors=[]
        try:
            for home in (user/".cmux/dr2-chiefs").glob("*"):
                try:
                    if (home/"host.log").is_file():print((home/"host.log").read_text()[-320:])
                    subprocess.run([cli,"chief","shutdown","--chief-home",home],
                                   env={k:v for k,v in env.items() if k!="CMUX_TUI_SOCKET"},
                                   cwd=root,capture_output=True,timeout=15,check=True)
                except subprocess.SubprocessError as err:
                    errors.append(err)
        finally:
            if owner.poll() is None and sock.is_socket() and sock.parent == root:
                subprocess.run([cli, "daemon", "stop", "--socket", sock, "--end-terminals"],
                               env=env, cwd=root, timeout=15, capture_output=True)
            if owner.poll() is None:
                owner.terminate()
                owner.wait(7)
        if errors: raise errors[0]

with tempfile.TemporaryDirectory(dir="/tmp",prefix="dr2-") as tmp:
    run(Path(tmp).resolve())
print("PASS: isolated workspaces, editable plans, joins, peer exchange, checkpoints, memory, approvals and teardown")
