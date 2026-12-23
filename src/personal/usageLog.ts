import { appendFileSync, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { z } from 'zod';

const recordSchema = z.object({
  runId: z.uuid().optional(), supplement: z.boolean().optional(),
  name: z.string(), category: z.string(), ok: z.boolean(), ms: z.number(),
  tokens: z.number().nullable(), cost: z.number().nullable(),
  requests: z.array(z.object({
    source: z.string().optional(), model: z.string(), systemHash: z.string(), toolsHash: z.string(), compacted: z.boolean(),
    input: z.int().nonnegative().optional(), output: z.int().nonnegative().optional(),
    cached: z.int().nonnegative().optional(), missed: z.int().nonnegative().optional(),
  })).optional(),
});
export type RecordRow = z.infer<typeof recordSchema>;

function parseRow(line: string) {
  try {
    return recordSchema.safeParse(JSON.parse(line)).data;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function readUsageLog(path: string) {
  const rows: RecordRow[] = [];
  const invalid: number[] = [];
  const runs = new Map<string, RecordRow>();
  if (!existsSync(path)) return { rows, warning: '' };
  for (const [index, line] of readFileSync(path, 'utf8').split('\n').entries()) {
    if (!line.trim()) continue;
    const row = parseRow(line);
    if (!row) {
      invalid.push(index + 1);
      continue;
    }
    const parent = row.runId && runs.get(row.runId);
    if (row.supplement && parent) {
      parent.requests?.push(...(row.requests ?? []));
      parent.tokens = parent.tokens === null || row.tokens === null ? null : parent.tokens + row.tokens;
      parent.cost = parent.cost === null || row.cost === null ? null : parent.cost + row.cost;
    } else {
      rows.push(row);
      if (row.runId) runs.set(row.runId, row);
    }
  }
  const warning = invalid.length ? '统计不完整 · usage.jsonl 第 ' + invalid.join('、') + ' 行损坏，已跳过并保留原文' : '';
  return { rows, warning };
}

// 从末尾按换行符分隔字节，完整拼好一行再解码，避免截断多字节字符。
function* reverseLines(path: string) {
  if (!existsSync(path)) return;
  const fd = openSync(path, 'r');
  try {
    let offset = fstatSync(fd).size;
    const tail: Buffer[] = [];
    while (offset > 0) {
      const size = Math.min(offset, 16 * 1024);
      offset -= size;
      const block = Buffer.allocUnsafe(size);
      if (readSync(fd, block, 0, size, offset) !== size) throw new Error('读取期间用量日志发生变化');
      let end = size;
      for (let i = size - 1; i >= 0; i--) {
        if (block[i] !== 10) continue;
        tail.push(block.subarray(i + 1, end));
        yield Buffer.concat(tail.reverse()).toString('utf8');
        tail.length = 0;
        end = i;
      }
      tail.push(block.subarray(0, end));
    }
    if (tail.length) yield Buffer.concat(tail.reverse()).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function recentFailures(path: string, category: string, name: string, warn: (message: string) => void) {
  let failures = 0;
  let warned = false;
  for (const line of reverseLines(path)) {
    if (!line.trim()) continue;
    const row = parseRow(line);
    if (!row) {
      if (!warned) warn('usage.jsonl 存在损坏记录，已跳过。用 /stats 查看行号。');
      warned = true;
      continue;
    }
    if (row.supplement || row.category !== category) continue;
    if (row.ok || row.name !== name) return false;
    if (++failures === 2) return true;
  }
  return false;
}

export function appendUsage(path: string, row: RecordRow) {
  const line = JSON.stringify(recordSchema.parse(row)) + '\n';
  const fd = openSync(path, 'a+', 0o600);
  try {
    const size = fstatSync(fd).size;
    const last = Buffer.alloc(1);
    if (size && readSync(fd, last, 0, 1, size - 1) !== 1) throw new Error('无法读取用量日志末尾');
    // 异常退出可能留下半行，下一条记录必须另起一行。
    appendFileSync(fd, size && last[0] !== 10 ? '\n' + line : line);
  } finally {
    closeSync(fd);
  }
}
