import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

// Only project-level configuration is discoverable. Writes and automatic snapshots
// keep the original path policy even when the same path is readable by a user tool.
export const configDirectories = ['.github', '.gitlab', '.circleci'];
export const configFiles = new Set(['.gitignore', '.gitattributes', '.editorconfig', '.dockerignore',
  '.prettierignore', '.eslintignore', '.gitlab-ci.yml']);

export function credentialName(name: string) {
  return /(?:^|[-_.])(?:env|secrets?|credentials?|passwords?|private[-_]?keys?|api[-_]?keys?|tokens?|id_rsa|id_ed25519)(?:$|[-_.])|\.(?:pem|key|pfx|p12|kdbx)$/i.test(name);
}

export class WorkspaceError extends Error {
  constructor(readonly code: 'OUTSIDE' | 'HIDDEN' | 'LINK' | 'BAD_PATH' | 'DIRECTORY' | 'BAD_PATTERN', message: string) {
    super(message);
  }
}

export function visibleEntry(parent: string, name: string, directory: boolean) {
  if (/[:\\\x00-\x1f]|[. ]$/.test(name)) return false;
  const parts = parent.split(/[\\/]/).filter(part => part && part !== '.');
  if (name.startsWith('.')) {
    return !parts.length && (directory ? configDirectories.includes(name) : configFiles.has(name));
  }
  return !configDirectories.includes(parts[0]!) || !credentialName(name);
}

export function readablePath(path: string, root = process.cwd()) {
  return resolvePath(path, root, true);
}

export function workspacePath(path: string, root = process.cwd()) {
  return resolvePath(path, root, false);
}

function resolvePath(path: string, root: string, reading: boolean) {
  if (!path.trim() || isAbsolute(path) || /[:\x00-\x1f]/.test(path)) {
    throw new WorkspaceError('OUTSIDE', '请使用工作区相对路径');
  }
  let target = realpathSync(root);
  const parts = path.split(/[\\/]/).filter(part => part && part !== '.');
  const config = reading && configDirectories.includes(parts[0]!);
  for (const [index, part] of parts.entries()) {
    if (part === '..') throw new WorkspaceError('OUTSIDE', '路径不能包含上级目录');
    if (/[. ]$/.test(part)) throw new WorkspaceError('BAD_PATH', '路径不能以点或空格结尾');
    const rootConfig = index === 0 && reading && (config || (parts.length === 1 && configFiles.has(part)));
    if ((!rootConfig && part.startsWith('.')) || (config && credentialName(part))) {
      throw new WorkspaceError('HIDDEN', '受保护的隐藏项或凭据路径');
    }
    target = join(target, part);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (!stat) continue;
    if (rootConfig && (config ? !stat.isDirectory() : !stat.isFile())) {
      throw new WorkspaceError('HIDDEN', '隐藏项类型与项目配置不符');
    }
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1))) {
      throw new WorkspaceError('LINK', '不支持链接或特殊文件');
    }
  }
  return target;
}
