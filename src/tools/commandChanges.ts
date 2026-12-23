import { isUtf8 } from 'node:buffer';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { Revision } from '../personal/changes.js';
import { permits, sensitivePath } from '../agent/projectFiles.js';
import type { ToolContext } from './buildTool.js';
import { workspacePath } from './workspace.js';

const excluded = new Set(['node_modules', 'dist', 'build', 'coverage', 'target', 'vendor', '__pycache__']);
export const commandScope = '仅记录工作区中可直接读取的 UTF-8 普通文本，排除隐藏项、依赖和构建目录、链接、二进制及识别出的凭据。权限、目录、Git 索引和外部操作无法回退。';
export type CommandChanges = { paths: string[]; detail: string; scope: string };

function outOfScope(name: string) {
  return sensitivePath(name) || /[:\\\x00-\x1f]|[. ]$/.test(name) || !name.trim() || excluded.has(name);
}

function scan(root: string, ctx: ToolContext) {
  const files = new Map<string, string>();
  const skipped = new Set<string>();
  const secrets = [process.env.DEEPSEEK_API_KEY, process.env.AI_API_KEY].filter(Boolean);
  function visit(dir: string) {
    for (const entry of readdirSync(workspacePath(dir, root), { withFileTypes: true })) {
      const name = entry.name;
      const path = posix.join(dir, name);
      if (outOfScope(name) || join(root, path) === ctx.profile?.home) continue;
      if (!entry.isFile() && !entry.isDirectory()) { skipped.add(path); continue; }
      try {
        if (entry.isDirectory()) { visit(path); continue; }
        if (!permits(ctx, 'readFile', { path })) {
          skipped.add(path);
          continue;
        }
        const stat = lstatSync(join(root, path));
        if (!stat.isFile() || stat.nlink !== 1) { skipped.add(path); continue; }
        const buffer = readFileSync(workspacePath(path, root));
        if (buffer.includes(0) || !isUtf8(buffer)) { skipped.add(path); continue; }
        const text = buffer.toString('utf8');
        if (/-----BEGIN (?:\w+ )?PRIVATE KEY-----/.test(text) || secrets.some(s => s && text.includes(s))) {
          skipped.add(path);
          continue;
        }
        files.set(path, text);
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        skipped.add(path);
      }
    }
  }
  visit('.');
  return { files, skipped };
}

// A skipped file (or a directory replaced by a link) is never evidence of deletion.
function omitted(skipped: Set<string>, path: string) {
  for (let name = path; name !== '.'; name = posix.dirname(name)) if (skipped.has(name)) return true;
  return false;
}

type Observation = { files: Map<string, string>; overlapping: boolean; ctx: ToolContext };
const pending = new Map<string, Set<Observation>>();

// Once a change has its own receipt it must not be attributed again to an open command.
export function recordedChange(root: string, path: string, after: string | null) {
  const observers = pending.get(root);
  if (!observers) return;
  const key = posix.normalize(path.replaceAll('\\', '/'));
  if (key.split('/').some(outOfScope)) return;
  for (const observer of observers) {
    const home = observer.ctx.profile?.home;
    if ((home && join(root, key).startsWith(home + '/')) || !permits(observer.ctx, 'readFile', { path: key })) continue;
    if (after === null) observer.files.delete(key);
    else observer.files.set(key, after);
  }
}

export function watchCommand(workspace: string, ctx: ToolContext, label: string) {
  const recorder = ctx.checkpoints;
  if (!ctx.delivery && !recorder?.recording && !recorder?.tracking && (!recorder?.bindChanges || process.env.HARNESS_AUTOSAVE === '0')) return;
  if (ctx.allowedTools && !ctx.allowedTools.includes('readFile')) {
    ctx.notify?.('缺少 readFile 权限，命令期间的文件变更无法回退');
    return;
  }
  const root = realpathSync(workspace);
  const bound = recorder?.bindChanges?.(ctx);
  const baseline = scan(root, ctx);
  const others = pending.get(root) ?? new Set<Observation>();
  const current = { files: baseline.files, overlapping: others.size > 0, ctx };
  for (const other of others) other.overlapping = true;
  others.add(current);
  pending.set(root, others);
  return (launched = true) => {
    others.delete(current);
    if (!others.size) pending.delete(root);
    if (!launched) return;
    const result = scan(root, ctx);
    const changes: Revision[] = [];
    for (const path of new Set([...baseline.files.keys(), ...result.files.keys()])) {
      if (omitted(baseline.skipped, path) || omitted(result.skipped, path)) continue;
      const before = baseline.files.get(path) ?? null;
      const after = result.files.get(path) ?? null;
      if (before === after) continue;
      changes.push({ path, before, after });
    }
    const detail = label + '期间观察到 ' + changes.length + ' 个文本文件变化' +
      (current.overlapping ? '，有并发命令，无法确定各自来源' : '') +
      (baseline.skipped.size || result.skipped.size ? '，另有未纳入快照的文件' : '');
    if (bound) bound(root, changes, detail);
    else for (const { path, before, after } of changes) {
      if (recorder?.recording || recorder?.tracking) recorder.record(root, path, before, after);
      else ctx.delivery?.write(root, path, before, after);
    }
    for (const change of changes) recordedChange(root, change.path, change.after);
    if (changes.length) ctx.notify?.(detail + '。' + commandScope);
    return { paths: changes.map(r => r.path), detail, scope: commandScope, overlapping: current.overlapping };
  };
}
