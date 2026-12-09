# Switching between computers on the phone

Run `node client/e2e/computer-switch/fixture.mjs`. It starts two loopback computers:

| Computer | Broker port | Workspace | Terminal screen |
|---|---|---|---|
| `qa-study` | 4486 | 书房项目 | `SCREEN_STUDY` |
| `qa-office` | 4487 | 办公室项目 | `SCREEN_OFFICE` |

`GET http://127.0.0.1:4485/notify-study` makes qa-study report a finished turn to every connection it has.

Generate this XcodeGen project under a canonical `/private/tmp/` path. Run `PanecastSwitchUITests` with the current app installed and no saved pairing.

The test runs these steps:

1. Pairs qa-study, opens its terminal, then adds qa-office through 当前电脑 → 添加电脑.
2. With two computers, checks the computer bar: a button for each computer, with the current one marked. The other computer's button must say 已连接, because the phone keeps an inbox-only connection to it while in the foreground.
3. Has qa-study finish a turn. A banner must name qa-study, and qa-study's button must count 1 个新结果.
4. Taps the banner. It must switch to qa-study and open its terminal.
5. Switches back with one tap on qa-office's button.
6. Opens qa-study's terminal straight from 最近访问.
