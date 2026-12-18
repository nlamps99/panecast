# The phone's terminal tab row with many terminals

Run `node client/e2e/terminal-tabs/fixture.mjs` first. It starts a loopback broker on port 4483 with eight cmux windows. The first window has one workspace, 很多终端, that holds twelve terminals named 终端01–终端12; every other window has one workspace with one terminal. Each terminal's screen shows `SCREEN_<name>`.

Generate this XcodeGen project under a canonical `/private/tmp/` path, then run `PanecastTabsUITests` with the current app installed and no saved pairing.

The test runs these steps:

1. Drags the tab row to its far end and switches to 终端11.
2. Checks that the row stays where it was, with 终端11 still in view and 终端01 still off screen, instead of jumping back to the first tab.
3. Switches to 终端12, the tab next to it, and checks again.
4. Goes back to the list and opens 终端09 and then 终端02 from the workspace card. Each one's tab must be in view as soon as the terminal opens.
5. On the workspace list, drags the window chips to the end and picks 窗口 8. Its chip must stay in view after its workspaces load, and still after opening one of its terminals and coming back.
