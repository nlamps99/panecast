#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
static void emit(char *event, const char *message) {
  int p[2], status = 0;
  if (pipe(p) != 0)
    exit(2);
  pid_t pid = fork();
  if (pid < 0)
    exit(3);
  if (!pid) {
    close(p[1]);
    dup2(p[0], 0);
    close(p[0]);
    if (getenv("TEST_CLASSIC")) {
      const char *action = !strcmp(event, "SessionStart") ? "session-start"
                           : !strcmp(event, "PreInvocation") ? "prompt-submit"
                                                             : "stop";
      execl(getenv("TEST_CLI"), "cmux", "--socket", getenv("CMUX_TUI_SOCKET"),
            "hooks", "enqueue", "antigravity", action, (char *)0);
    } else {
      execl(getenv("TEST_CLI"), "cmux", "__agent-hook", "antigravity", event,
            (char *)0);
    }
    _exit(81);
  }
  close(p[0]);
  dprintf(p[1],
          "{\"conversationId\":\"165fc52a-c979-4121-846f-0646008be6b6\","
          "\"terminationReason\":\"NO_TOOL_CALL\",\"fullyIdle\":true,"
          "\"message\":\"%s\"}\n",
          message);
  close(p[1]);
  waitpid(pid, &status, 0);
  if (status)
    fprintf(stderr, "Hook failed: %d\n", status);
}
int main(int n, char **argv) {
  if (n != 3)
    return 1;
  setenv("TEST_CLI", argv[1], 1);
  setenv("CMUX_TUI_SOCKET", argv[2], 1);
  struct termios a;
  tcgetattr(0, &a);
  cfmakeraw(&a);
  tcsetattr(0, TCSANOW, &a);
  printf("\033]2;agy\007\033[?2004h\033]7501;state=idle:app=antigravity\007");
  fflush(stdout);
  if (!getenv("TEST_NO_HOOK"))
    emit("SessionStart", "");
  // A new session has not yet completed a turn.
  printf("READY\r\n");
  fflush(stdout);
  char arr[120000];
  size_t off = 0;
  int paste = 0;
  const char *gate = getenv("TEST_EXIT_FILE");
  for (;;) {
    if (gate) {
      if (!access(gate, F_OK))
        return 0;
      struct pollfd input = {.fd = 0, .events = POLLIN};
      if (poll(&input, 1, 50) == 0)
        continue;
    }
    unsigned char b;
    if (read(0, &b, 1) != 1)
      return 0;
    if (off + 2 >= sizeof arr)
      return 2;
    arr[off++] = b;
    arr[off] = 0;
    if (off >= 6 && !memcmp(arr + off - 6, "\033[200~", 6)) {
      paste = 1;
      off -= 6;
      continue;
    }
    if (off >= 6 && !memcmp(arr + off - 6, "\033[201~", 6)) {
      paste = 0;
      off -= 6;
      continue;
    }
    if (paste || (b != '\r' && b != '\n'))
      continue;
    arr[off - 1] = 0;
    emit("PreInvocation", "");
    usleep(250000);
    char answer[300] = "";
    int k = 0;
    char *marker = strstr(arr, "[DR2-");
    if (marker && strchr(marker, ']'))
      k = (int)(strchr(marker, ']') - marker + 1);
    if (k > 80)
      k = 0;
    snprintf(answer, sizeof answer, "%.*s TEST-RESULT", k,
             marker ? marker : "");
    if (strstr(arr, "QUOTE-ONLY"))
      snprintf(answer, sizeof answer, "[DR2-other-1] UNRELATED\\nQuote %.*s",
               k, marker ? marker : "");
    if (strstr(arr, "EMPTY-RESULT"))
      snprintf(answer, sizeof answer, "%.*s", k, marker ? marker : "");
    printf("Printed text, not the result.\r\n");
    fflush(stdout);
    emit("Stop", answer);
    off = 0;
  }
}
