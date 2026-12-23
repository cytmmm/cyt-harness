import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { buildTool } from './buildTool.js';
import { workspacePath } from './workspace.js';

export const writeFile = buildTool({
  name: 'writeFile',
  description: '写入工作区 UTF-8 文本。默认 create 只新建文件，append 追加，overwrite 覆盖。仅在用户明确要求时覆盖。',
  schema: z.strictObject({
    path: z.string().min(1),
    content: z.string(),
    mode: z.enum(['create', 'append', 'overwrite']).optional(),
  }),
  execute({ path, content, mode = 'create' }, { workspace, checkpoints, restoring }) {
    const target = workspacePath(path, workspace);
    const before = (checkpoints?.tracking || checkpoints?.recording || restoring) && existsSync(target)
      ? new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(readFileSync(target)) : null;
    if (restoring) {
      if (before !== restoring.expected) throw new Error('文件已变更 · ' + path);
      if (restoring.remove) {
        unlinkSync(target);
        return { path, mode: 'removed', bytes: 0 };
      }
    }
    const flags = { create: 'wx', append: 'a', overwrite: 'w' };
    checkpoints?.check(workspace ?? process.cwd(), path, before);
    writeFileSync(target, content, { flag: flags[mode], encoding: 'utf8' });
    checkpoints?.record(workspace ?? process.cwd(), path, before, mode === 'append' ? (before ?? '') + content : content, mode);
    return { path, mode, bytes: Buffer.byteLength(content) };
  },
});
