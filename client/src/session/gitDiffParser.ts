export type DiffSection = 'working' | 'staged';
export type DiffFileStatus = 'M' | 'A' | 'D' | 'R';
export type DiffLineKind = 'add' | 'del' | 'hunk' | 'context' | 'meta';

export type DiffHunkLine = {
  kind: DiffLineKind;
  text: string;
};

export type DiffHunk = {
  header: string;
  lines: DiffHunkLine[];
};

export type ParsedDiffFile = {
  key: string;
  section: DiffSection;
  path: string;
  oldPath: string | null;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  hunks: DiffHunk[];
  raw: string;
};

export type DiffSummary = {
  fileCount: number;
  additions: number;
  deletions: number;
};

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    const inner = trimmed.slice(1, -1);
    // Decode octal UTF-8 byte escapes (\344\270\255) and standard C escapes that Git emits.
    const bytes: number[] = [];
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '\\' && i + 1 < inner.length) {
        const oct = /^[0-7]{3}/.exec(inner.slice(i + 1));
        if (oct) {
          bytes.push(Number.parseInt(oct[0], 8));
          i += 3;
          continue;
        }
        const next = inner[++i];
        const esc = next === 'n' ? 10 : next === 't' ? 9 : next === 'r' ? 13 : next.charCodeAt(0);
        bytes.push(esc);
        continue;
      }
      for (const b of new TextEncoder().encode(inner[i])) bytes.push(b);
    }
    try {
      return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
    } catch {
      return inner;
    }
  }
  return trimmed;
}

function stripDiffPrefix(raw: string, prefix: 'a/' | 'b/'): string {
  const unquoted = unquoteGitPath(raw);
  if (unquoted === '/dev/null') return unquoted;
  return unquoted.startsWith(prefix) ? unquoted.slice(2) : unquoted;
}

function parseDiffGitHeader(headerLine: string): { oldPath: string; newPath: string } | null {
  const rest = headerLine.replace(/^diff --git\s+/, '').trim();
  if (!rest) return null;
  if (rest.startsWith('"')) {
    const match = /^("(?:[^"\\]|\\.)*")\s+("(?:[^"\\]|\\.)*"|\S+)$/.exec(rest);
    if (match) {
      return {
        oldPath: stripDiffPrefix(match[1], 'a/'),
        newPath: stripDiffPrefix(match[2], 'b/'),
      };
    }
  }
  const bSplit = rest.indexOf(' b/');
  if (bSplit > 0) {
    return {
      oldPath: stripDiffPrefix(rest.slice(0, bSplit), 'a/'),
      newPath: stripDiffPrefix(rest.slice(bSplit + 1), 'b/'),
    };
  }
  const space = rest.indexOf(' ');
  if (space > 0) {
    return {
      oldPath: stripDiffPrefix(rest.slice(0, space), 'a/'),
      newPath: stripDiffPrefix(rest.slice(space + 1), 'b/'),
    };
  }
  return null;
}

/**
 * Parses `git diff` output into structured per-file records with status (`M`,
 * `A`, `D`, `R`), `+additions / -deletions` counts, binary markers, and hunks.
 */
export function parseUnifiedDiff(rawDiff: string, section: DiffSection = 'working'): ParsedDiffFile[] {
  if (!rawDiff || !rawDiff.trim()) return [];
  const normalized = rawDiff.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: string[][] = [];
  let current: string[] | null = null;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current) blocks.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) blocks.push(current);

  // Fallback if an unusual diff omits `diff --git` headers.
  if (!blocks.length && normalized.trim()) {
    return [
      {
        key: `${section}:0:diff`,
        section,
        path: '改动内容',
        oldPath: null,
        status: 'M',
        additions: lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
        deletions: lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
        binary: false,
        hunks: [
          {
            header: '@@',
            lines: lines.map((text): DiffHunkLine => ({
              kind: text.startsWith('@@')
                ? 'hunk'
                : text.startsWith('+') && !text.startsWith('+++')
                ? 'add'
                : text.startsWith('-') && !text.startsWith('---')
                ? 'del'
                : 'context',
              text,
            })),
          },
        ],
        raw: normalized,
      },
    ];
  }

  return blocks.map((blockLines, index): ParsedDiffFile => {
    while (blockLines.length > 1 && blockLines[blockLines.length - 1] === '') {
      blockLines.pop();
    }
    const headerPaths = parseDiffGitHeader(blockLines[0]);
    let oldPath = headerPaths?.oldPath ?? '';
    let newPath = headerPaths?.newPath ?? '';
    let status: DiffFileStatus = 'M';
    let binary = false;
    let additions = 0;
    let deletions = 0;
    const hunks: DiffHunk[] = [];
    let activeHunk: DiffHunk | null = null;

    for (let i = 1; i < blockLines.length; i++) {
      const line = blockLines[i];
      if (!activeHunk) {
        if (line.startsWith('new file mode ')) {
          status = 'A';
        } else if (line.startsWith('deleted file mode ')) {
          status = 'D';
        } else if (line.startsWith('rename from ')) {
          status = 'R';
          oldPath = unquoteGitPath(line.slice('rename from '.length));
        } else if (line.startsWith('rename to ')) {
          status = 'R';
          newPath = unquoteGitPath(line.slice('rename to '.length));
        } else if (line.startsWith('--- ')) {
          const parsed = stripDiffPrefix(line.slice(4), 'a/');
          if (parsed === '/dev/null') status = 'A';
          else if (!oldPath) oldPath = parsed;
        } else if (line.startsWith('+++ ')) {
          const parsed = stripDiffPrefix(line.slice(4), 'b/');
          if (parsed === '/dev/null') status = 'D';
          else newPath = parsed;
        } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
          binary = true;
        } else if (line.startsWith('@@')) {
          activeHunk = { header: line, lines: [{ kind: 'hunk', text: line }] };
          hunks.push(activeHunk);
        }
        continue;
      }

      if (line.startsWith('@@')) {
        activeHunk = { header: line, lines: [{ kind: 'hunk', text: line }] };
        hunks.push(activeHunk);
      } else if (line.startsWith('+')) {
        additions++;
        activeHunk.lines.push({ kind: 'add', text: line });
      } else if (line.startsWith('-')) {
        deletions++;
        activeHunk.lines.push({ kind: 'del', text: line });
      } else if (line.startsWith('\\ ')) {
        activeHunk.lines.push({ kind: 'meta', text: line });
      } else {
        activeHunk.lines.push({ kind: 'context', text: line });
      }
    }

    const displayPath = status === 'D' ? (oldPath || newPath || `file-${index + 1}`) : (newPath || oldPath || `file-${index + 1}`);
    const renamedFrom = status === 'R' && oldPath && oldPath !== displayPath ? oldPath : null;
    return {
      key: `${section}:${index}:${displayPath}`,
      section,
      path: displayPath,
      oldPath: renamedFrom,
      status,
      additions,
      deletions,
      binary,
      hunks,
      raw: blockLines.join('\n'),
    };
  });
}

export function summarizeDiffFiles(files: readonly ParsedDiffFile[]): DiffSummary {
  const uniquePaths = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    uniquePaths.add(`${file.section}:${file.path}`);
    additions += file.additions;
    deletions += file.deletions;
  }
  return {
    fileCount: uniquePaths.size,
    additions,
    deletions,
  };
}
