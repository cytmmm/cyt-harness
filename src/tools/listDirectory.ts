import { readdirSync } from 'node:fs';
import { z } from 'zod';
import { buildTool } from './buildTool.js';
import { workspacePath } from './workspace.js';

export const listDirectory = buildTool({
  name: 'listDirectory',
  description: '列出工作区相对目录下的文件和子目录，省略路径时列出根目录。',
  schema: z.strictObject({ path: z.string().min(1).optional() }),
  execute({ path = '.' }, { workspace }) {
    const target = workspacePath(path, workspace);
    return readdirSync(target, { withFileTypes: true })
      .filter(entry => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isFile()))
      .map(entry => entry.name + (entry.isDirectory() ? '/' : '')).sort();
  },
});
