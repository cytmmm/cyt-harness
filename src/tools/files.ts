import { isUtf8 } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { matchesGlob, posix } from 'node:path';
import { z } from 'zod';
import { buildTool } from './buildTool.js';
import { directoryEntries } from './listDirectory.js';
import { readablePath, WorkspaceError, workspacePath } from './workspace.js';

export const editFile = buildTool({
  name: 'editFile',
  description: '将文件中唯一匹配的 oldText 原样替换为 newText。',
  schema: z.strictObject({ path: z.string().min(1), oldText: z.string().min(1), newText: z.string() }),
  execute({ path, oldText, newText }, { workspace, checkpoints }) {
    const target = workspacePath(path, workspace);
    const data = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(target));
    const at = data.indexOf(oldText);
    if (at < 0 || at !== data.lastIndexOf(oldText)) throw new Error('原文必须唯一匹配');
    const after = data.slice(0, at) + newText + data.slice(at + oldText.length);
    checkpoints?.check(workspace ?? process.cwd(), path, data);
    writeFileSync(target, after);
    checkpoints?.record(workspace ?? process.cwd(), path, data, after, 'editFile');
    return { path, replaced: 1 };
  },
});

export const glob = buildTool({
  name: 'glob',
  description: '按工作区相对 glob 模式查找文件，如 src/**/*.ts。',
  schema: z.strictObject({ pattern: z.string().min(1) }),
  execute({ pattern }, { workspace }) {
    return matchingFiles(pattern, workspace);
  },
});

function matchingFiles(pattern: string, workspace?: string, skipDependencies = false) {
  if (/^\/|[:\\\0]|(^|\/)\.\.?(\/|$)/.test(pattern)) throw new WorkspaceError('BAD_PATTERN', '请使用相对 glob 模式');
  const found: string[] = [];
  // Native glob matching excludes leading dots. Only visit configuration entries approved by directoryEntries.
  const configPattern = pattern.startsWith('**/') ? pattern.slice(3) : undefined;
  function visit(dir: string) {
    for (const entry of directoryEntries(dir, workspace)) {
      const path = posix.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDependencies || entry.name !== 'node_modules') visit(path);
      } else if (entry.isFile() && (matchesGlob(path, pattern) ||
          (path.startsWith('.') && configPattern !== undefined &&
            (matchesGlob(path.slice(1), pattern) || matchesGlob(path, configPattern))))) {
        found.push(path);
      }
    }
  }
  // A literal directory prefix lets scoped searches skip unrelated dependency trees.
  const parts = pattern.split('/');
  const prefix: string[] = [];
  for (const part of parts.slice(0, -1)) {
    if (!/^[\w.-]+$/.test(part)) break;
    prefix.push(part);
  }
  const start = prefix.join('/') || '.';
  try {
    visit(start);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (start === '.' || !['ENOENT','ENOTDIR'].includes(code ?? '') || (error as NodeJS.ErrnoException).path !== readablePath(start, workspace)) throw error;
  }
  return found.sort();
}

export const searchFiles = buildTool({
  name: 'searchFiles',
  description: '按字面关键词逐行搜索工作区 UTF-8 文件，返回路径、行号和原文。可指定 pattern 如 src/**/*.ts。默认跳过 node_modules。',
  schema: z.strictObject({
    query: z.string().min(1), pattern: z.string().min(1).optional(), caseSensitive: z.boolean().optional(),
  }),
  async execute({ query, pattern, caseSensitive = false }, { workspace, signal }) {
    signal?.throwIfAborted();
    const matches: { path: string; line: number; text: string }[] = [];
    const normalize = (s: string) => caseSensitive ? s : s.toLowerCase();
    const needle = normalize(query);
    for (const path of matchingFiles(pattern ?? '**/*', workspace, !pattern)) {
      signal?.throwIfAborted();
      const data = await readFile(readablePath(path, workspace), { signal });
      if (data.includes(0) || !isUtf8(data)) continue;
      const lines = data.toString('utf8').split(/\r\n?|\n/);
      lines.forEach((text, i) => {
        if (normalize(text).includes(needle)) matches.push({ path, line: i + 1, text });
      });
    }
    return matches;
  },
});
