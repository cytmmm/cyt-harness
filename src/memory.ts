import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export const memoryId = z.string().regex(/^[a-f0-9]{64}$/);
export const memoryTitle = z.string().trim().min(1).regex(/^[^\x00-\x1f\x7f]+$/);
const entrySchema = z.strictObject({
  id: memoryId, title: memoryTitle, createdAt: z.iso.datetime(),
});

function repository(workspace = process.cwd(), create = false) {
  const dir = join(realpathSync(workspace), '.harness-memory');
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('记忆仓库必须是工作区内的真实目录');
  return stat ? dir : undefined;
}

function read(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('记忆文件不允许链接或特殊文件');
  return readFileSync(path, 'utf8');
}

// 每条记录独立发布索引，避免并发写入覆盖其他条目。
function publish(path: string, data: string) {
  const temp = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, data, { flag: 'wx', mode: 0o600, flush: true });
  renameSync(temp, path);
}

function digest(title: string, content: string) {
  return createHash('sha256').update(JSON.stringify([title, content])).digest('hex');
}

function entry(dir: string, id: string) {
  const info = entrySchema.parse(JSON.parse(read(join(dir, id + '.json'))));
  if (info.id !== id) throw new Error('记忆索引与文件名不匹配 · ' + id);
  return info;
}

export function searchMemory(query: string, workspace?: string) {
  const dir = repository(workspace);
  if (!dir) return [];
  const needle = query.trim().toLowerCase();
  return readdirSync(dir).filter(file => file.endsWith('.json'))
    .map(file => entry(dir, memoryId.parse(file.slice(0, -5))))
    .filter(info => info.title.toLowerCase().includes(needle) || info.id.startsWith(needle))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function readMemory(id: string, workspace?: string) {
  memoryId.parse(id);
  const dir = repository(workspace);
  if (!dir || !lstatSync(join(dir, id + '.json'), { throwIfNoEntry: false })) {
    throw new Error('找不到记忆 · ' + id);
  }
  const info = entry(dir, id);
  const content = read(join(dir, id + '.md'));
  if (digest(info.title, content) !== id) throw new Error('记忆原文校验失败 · ' + id);
  return content;
}

export function saveMemory(title: string, content: string, workspace?: string) {
  const dir = repository(workspace, true)!;
  const id = digest(title, content);
  const index = join(dir, id + '.json');
  if (lstatSync(index, { throwIfNoEntry: false })) {
    readMemory(id, workspace);
    return entry(dir, id);
  }
  const info = { id, title, createdAt: new Date().toISOString() };
  publish(join(dir, id + '.md'), content);
  publish(index, JSON.stringify(info, null, 2));
  return info;
}
