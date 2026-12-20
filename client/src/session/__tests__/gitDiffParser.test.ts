import { parseUnifiedDiff, summarizeDiffFiles } from '../gitDiffParser';

describe('parseUnifiedDiff', () => {
  it('parses modified, added, deleted, renamed, UTF-8 escaped, and binary files', () => {
    const raw = [
      'diff --git a/src/app.ts b/src/app.ts',
      'index 1234567..89abcde 100644',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,3 +1,4 @@',
      ' const a = 1;',
      '-const b = 2;',
      '+const b = 3;',
      '+const c = 4;',
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,2 @@',
      '+export const x = 1;',
      '+export const y = 2;',
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-export const legacy = true;',
      'diff --git a/src/before.ts b/src/after.ts',
      'similarity index 95%',
      'rename from src/before.ts',
      'rename to src/after.ts',
      'diff --git "a/docs/\\344\\270\\255\\346\\226\\207.md" "b/docs/\\344\\270\\255\\346\\226\\207.md"',
      'Binary files "a/docs/\\344\\270\\255\\346\\226\\207.md" and "b/docs/\\344\\270\\255\\346\\226\\207.md" differ',
    ].join('\n');

    const files = parseUnifiedDiff(raw, 'working');
    expect(files).toHaveLength(5);

    expect(files[0]).toMatchObject({
      path: 'src/app.ts',
      oldPath: null,
      status: 'M',
      additions: 2,
      deletions: 1,
      binary: false,
    });
    expect(files[1]).toMatchObject({
      path: 'src/new.ts',
      status: 'A',
      additions: 2,
      deletions: 0,
    });
    expect(files[2]).toMatchObject({
      path: 'src/old.ts',
      status: 'D',
      additions: 0,
      deletions: 1,
    });
    expect(files[3]).toMatchObject({
      path: 'src/after.ts',
      oldPath: 'src/before.ts',
      status: 'R',
      additions: 0,
      deletions: 0,
    });
    expect(files[4]).toMatchObject({
      path: 'docs/中文.md',
      status: 'M',
      binary: true,
    });

    expect(summarizeDiffFiles(files)).toEqual({
      fileCount: 5,
      additions: 4,
      deletions: 2,
    });
  });

  it('returns empty array for clean working trees', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
    expect(parseUnifiedDiff('   \n  ')).toEqual([]);
  });
});
