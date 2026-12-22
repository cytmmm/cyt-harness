import { memoryRead, memorySearch, memoryWrite } from './tools/memory.js';
import type { ToolContext } from './tools/buildTool.js';

export async function recall(prompt: string, ctx: ToolContext) {
  const entries = await memorySearch.execute({}, ctx);
  const query = prompt.toLowerCase();
  const ranked = entries.map(entry => {
    const title = entry.title.toLowerCase();
    const score = query.includes(title) ? 2 : title.startsWith('长期偏好') ||
      title.match(/[\p{Script=Han}]{2}|[a-z0-9]+/gu)?.some(word => query.includes(word)) ? 1 : 0;
    return { ...entry, score };
  }).sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const index = ranked.filter(({ title }) => {
    if (!title.startsWith('长期偏好')) return true;
    const key = title.toLowerCase().replace(/\s+/g, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 20).map(({ id, title }) => ({ id, title }));
  const selected = ranked.find(entry => entry.score && !entry.title.startsWith('压缩归档'));
  if (selected && (!ctx.allowedTools || ctx.allowedTools.includes('memoryRead'))) {
    const body = await memoryRead.execute({ id: selected.id }, ctx);
    return { index, selected: { id: selected.id, content: body.slice(0, 1024) } };
  }
  return { index };
}

// 原文保持可按 ID 读取，另存规范化后的偏好清单。
export async function consolidatePreferences(ctx: ToolContext) {
  const entries = await memorySearch.execute({ query: '长期偏好 · ' }, ctx);
  if (entries.length < 2) return;
  const unique = new Map<string, string>();
  for (const entry of entries) {
    const body = await memoryRead.execute({ id: entry.id }, ctx);
    const key = body.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!unique.has(key)) unique.set(key, body);
  }
  await memoryWrite.execute({ title: '偏好汇总', content: [...unique.values()].join('\n') }, ctx);
}
