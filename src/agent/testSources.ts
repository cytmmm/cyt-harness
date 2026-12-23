import { isUtf8 } from 'node:buffer';
import { lstatSync, readFileSync } from 'node:fs';
import { posix } from 'node:path';
import type { ToolContext } from '../tools/buildTool.js';
import { workspacePath } from '../tools/workspace.js';
import { permits, sensitivePath } from './projectFiles.js';
import { pythonRunner } from './checks.js';
import { testFile } from './evidence.js';

export type TestSource = { path: string; content: string };

// Only cite explicitly selected test files. A package script is not a list of inputs.
export function testSources(ctx: ToolContext, argv: string[]) {
  const files: TestSource[] = [];
  const python = pythonRunner(argv);
  const args = python ? python.args : argv[0] === 'node' ? argv.slice(argv.indexOf('--test') + 1) :
    argv[0] === 'go' ? argv.slice(2) : [];
  for (const argument of args) {
    const raw = python ? argument.split('::')[0]! : argument;
    if (raw.startsWith('-') || raw.split(/[\\/]/).includes('..')) continue;
    const path = posix.normalize(raw.replaceAll('\\','/'));
    if (!testFile(path) || !/\.(?:[cm]?[jt]sx?|py|go)$/.test(path) || sensitivePath(path) ||
        !permits(ctx, 'readFile', { path }) || path.startsWith('/') || path.includes(':')) continue;
    const target = workspacePath(path, ctx.workspace);
    if (!lstatSync(target, { throwIfNoEntry: false })?.isFile()) continue;
    const bytes = readFileSync(target);
    if (!isUtf8(bytes) || bytes.includes(0)) continue;
    files.push({ path, content: bytes.toString('utf8') });
  }
  return files;
}

export function sameTests(root: string, sources: TestSource[]) {
  for (const { path, content } of sources) {
    const file = workspacePath(path, root);
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile() || !readFileSync(file).equals(Buffer.from(content))) {
      throw new Error('测试文件已发生变化，原验证结果失效 · ' + path);
    }
  }
}
