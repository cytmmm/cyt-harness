import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffLines } from 'diff';
import { workspacePath } from '../tools/workspace.js';
import type { Change, Match } from './coverage.js';
import { pythonRunner } from './checks.js';
import { goCoverage } from './goCoverage.js';
import { pythonCoverage } from './pythonCoverage.js';

export type Target = {
  file: string; path: string; text: string;
  changed: { line: number; text: string }[];
};

function alignedFields(source:string) {
  if (source.replace(/\x60[^\x60\n]*\x60/g,'').includes('\x60') || source.includes('/*')) return source;
  return source.replace(/^type[ \t]+\w+[ \t]+struct[ \t]*\{[ \t]*\r?\n([^{}]*?)^}/gm, block=>
    block.replace(/^([ \t]*[\p{L}_][\p{L}\p{N}_]*)[ \t]+(\*?[\w.]+)[ \t]*(?=\/\/|$)/gmu,'$1 $2'));
}

function targetsFor(root: string, changes: ReadonlyMap<string, Change>, suffix: string, canRead: (path: string) => boolean) {
  const targets: Target[] = [];
  for (const [path, { root: source, before, after }] of changes) {
    if (!path.endsWith(suffix) || after === null || !canRead(path) || realpathSync(source) !== root) continue;
    const file = workspacePath(path, root);
    if (!readFileSync(file).equals(Buffer.from(after))) throw new Error('检查前文件已变更 · ' + path);
    const changed: Target['changed'] = [];
    let line = 1;
    // Keep positions and all literal data intact. gofmt realigns neighbouring
    // fields on insertion, even though their names and types are unchanged.
    const comparable = (source:string) => suffix!=='.go' ? source : alignedFields(source);
    for (const hunk of diffLines(comparable(before ?? ''), comparable(after))) {
      if (hunk.removed) continue;
      if (hunk.added) hunk.value.split(/\r?\n/).forEach((text, i) => {
        if (text.trim()) changed.push({ line: line + i, text });
      });
      line += hunk.count;
    }
    if (changed.length) targets.push({ file, path, text: after, changed });
  }
  return targets;
}

export function nativeCoverage(workspace: string, changes: ReadonlyMap<string, Change>, argv: readonly string[],
    canRead: (path: string) => boolean = () => true) {
  const go = argv[0] === 'go' && argv[1] === 'test';
  if (!go && !pythonRunner(argv)) return;
  const root = realpathSync(workspace);
  const targets = go && !canRead('go.mod') ? [] : targetsFor(root, changes, go ? '.go' : '.py', canRead);
  if (!targets.length && !go) return;
  const dir = mkdtempSync(join(tmpdir(), 'cyt-native-'));
  const close = () => rmSync(dir, { recursive: true, force: true });
  try {
    const capture = go ? goCoverage(dir, root, targets, argv) : pythonCoverage(dir, targets);
    const env: Record<string, string> = capture.env;
    const file = join(dir, capture.file);
    return {
      env, close,
      matches(): Match[] {
        const stat = lstatSync(file, { throwIfNoEntry: false });
        if (!stat) return [];
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('测试覆盖记录不是普通文件');
        for (const { path, text } of targets) {
          if (!readFileSync(workspacePath(path, root)).equals(Buffer.from(text)))
            throw new Error('检查期间文件已变更 · ' + path);
        }
        return capture.matches(readFileSync(file, 'utf8'));
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
