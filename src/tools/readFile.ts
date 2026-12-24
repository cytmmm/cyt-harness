import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import { buildTool } from './buildTool.js';
import { readablePath, WorkspaceError } from './workspace.js';

export const readFile = buildTool({
  name: 'readFile',
  description: '读取工作区内的 UTF-8 文本文件，path 为相对路径。',
  schema: z.strictObject({ path: z.string().min(1) }),
  execute({ path }, { workspace }) {
    const target = readablePath(path, workspace);
    if (!statSync(target).isFile()) throw new WorkspaceError('DIRECTORY', '请指定文件路径');
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(target));
  },
});
