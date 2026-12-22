import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export function workspacePath(path: string, root = process.cwd()) {
  if (!path.trim() || isAbsolute(path) || /[:\x00-\x1f]/.test(path)) {
    throw new Error('请使用工作区相对路径');
  }
  let target = realpathSync(root);
  for (const part of path.split(/[\\/]/)) {
    if (!part || part === '.') continue;
    if (part.startsWith('.') || /[. ]$/.test(part)) {
      throw new Error('路径不能包含上级目录、隐藏项或末尾的点和空格');
    }
    target = join(target, part);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (!stat) continue;
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink > 1))) {
      throw new Error('不支持链接或特殊文件');
    }
  }
  return target;
}
