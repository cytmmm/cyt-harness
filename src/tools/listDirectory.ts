import { lstatSync, readdirSync } from 'node:fs';
import { z } from 'zod';
import { buildTool } from './buildTool.js';
import { join } from 'node:path';
import { readablePath, visibleEntry } from './workspace.js';

export function directoryEntries(path: string, workspace?: string) {
  const dir = readablePath(path, workspace);
  return readdirSync(dir, { withFileTypes: true }).filter(entry => {
    if (!entry.isDirectory() && !entry.isFile()) return false;
    if (!visibleEntry(path, entry.name, entry.isDirectory())) return false;
    return entry.isDirectory() || lstatSync(join(dir, entry.name), { throwIfNoEntry: false })?.nlink === 1;
  });
}

export const listDirectory = buildTool({
  name: 'listDirectory',
  description: '列出工作区相对目录下的文件和子目录，省略路径时列出根目录。可查看 .github 等项目配置，跳过私密隐藏项和链接。',
  schema: z.strictObject({ path: z.string().min(1).optional() }),
  execute({ path = '.' }, { workspace }) {
    return directoryEntries(path, workspace)
      .map(entry => entry.name + (entry.isDirectory() ? '/' : '')).sort();
  },
});
