import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { stateDir } from '../state.js';
import { buildTool, type ToolContext } from './buildTool.js';

function resultDirectory({profile,workspace}: ToolContext) {
  return stateDir(profile ? profile.folder('project',true) : workspace ?? process.cwd());
}

export function storeLargeResult(value: unknown, context: ToolContext) {
  const limit = context.resultBytes ?? 16384;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!limit || Buffer.byteLength(text) <= limit) return value;
  if (context.allowedTools && !context.allowedTools.includes('resultRead')) {
    throw new Error('工具结果超过预算，需要 resultRead 权限分段取回');
  }
  const id = randomUUID();
  writeFileSync(join(resultDirectory(context), id + '.txt'), text,
    { flag: 'wx', mode: 0o600 });
  return { id, bytes: Buffer.byteLength(text), tool: 'resultRead' };
}

export const resultRead = buildTool({
  name: 'resultRead', description: '按编号分段取回超长结果，从 offset 字符开始，next 为 null 表示已结束。',
  schema: z.strictObject({ id: z.uuid(), offset: z.int().nonnegative().optional() }),
  execute({ id, offset = 0 }, context) {
    const { resultBytes } = context;
    const path = join(resultDirectory(context), id + '.txt');
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1) throw new Error('结果文件不能是链接');
    const text = readFileSync(path, 'utf8');
    if (offset > text.length) throw new Error('offset 超出结果范围');
    let end = Math.min(text.length, offset + Math.max(2, Math.floor((resultBytes || 16384) / 4)));
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
    return { text: text.slice(offset, end), next: end === text.length ? null : end };
  },
});

export const compactTool = buildTool({
  name: 'compact', description: '在下一次请求前立即压缩历史消息。',
  schema: z.strictObject({}),
  execute(_, { compact }) {
    if (!compact) throw new Error('未启用上下文压缩');
    compact();
    return '已请求压缩';
  },
});
