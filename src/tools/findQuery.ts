import { configDirectories, configFiles, readablePath } from './workspace.js';

const switches = new Set(['!', '-not', '-a', '-and', '-o', '-or', '-empty', '-prune', '-print', '-print0', '-xdev']);
const patterns = new Set(['-name', '-iname', '-path', '-ipath']);
const depths = new Set(['-mindepth', '-maxdepth']);

// Parse each operand in its own position. No shell, link following, file outputs or subprocess actions.
export function findQuery(args: readonly string[], workspace: string) {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return;
  let i = args[0] === '-P' ? 1 : 0;
  const roots: string[] = [];
  while (i < args.length && !/^[-!()]/.test(args[i]!)) {
    const path = args[i++]!;
    if (path.includes('\\')) return;
    try {
      readablePath(path, workspace);
    } catch {
      return;
    }
    roots.push(path);
  }
  const start = i;
  let groups = 0;
  while (i < args.length) {
    const token = args[i++]!;
    if (switches.has(token)) continue;
    if (token === '(') { groups++; continue; }
    if (token === ')' && groups > 0) { groups--; continue; }
    const value = args[i++];
    if (!value) return;
    if (patterns.has(token)) continue;
    if (depths.has(token) && /^\d+$/.test(value)) continue;
    if (token === '-type' && /^[fdlbpcs]$/.test(value)) continue;
    if (/^-[acm]time$/.test(token) && /^[+-]?\d+$/.test(value)) continue;
    if (token === '-size' && /^[+-]?\d+[ckMG]?$/.test(value)) continue;
    return;
  }
  if (groups) return;
  const filter = args.slice(start);
  return ['-P', ...(roots.length ? roots : ['.']),
    '!', '(', '-name', '.*', '!', '-name', '.',
    ...[...configDirectories, ...configFiles].flatMap(name => ['!', '-path', './' + name, '!', '-path', name]),
    '-prune', ')',
    ...(filter.length ? ['(', ...filter, ')'] : [])];
}
