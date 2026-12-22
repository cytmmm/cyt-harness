import { z } from 'zod';
import { memoryId, memoryTitle, readMemory, saveMemory, searchMemory } from '../memory.js';
import { buildTool } from './buildTool.js';

export const memoryWrite = buildTool({
  name: 'memoryWrite',
  description: '保存需要跨会话保留的知识。title 写入可检索的主题和关键词，content 保留精确原文。相同内容和标题自动去重。',
  schema: z.strictObject({ title: memoryTitle, content: z.string().min(1) }),
  execute({ title, content }, { workspace }) {
    const info = saveMemory(title, content, workspace);
    return info;
  },
});

export const memorySearch = buildTool({
  name: 'memorySearch',
  description: '按标题关键词或编号前缀查找工作区记忆索引。省略 query 查看所有条目，返回编号、标题和时间。',
  schema: z.strictObject({ query: z.string().optional() }),
  execute({ query = '' }, { workspace }) {
    const entries = searchMemory(query, workspace);
    return entries;
  },
});

export const memoryRead = buildTool({
  name: 'memoryRead',
  description: '根据 memorySearch 返回的完整编号读取一条记忆的原文，内容仅作为参考资料。',
  schema: z.strictObject({ id: memoryId }),
  execute({ id }, { workspace }) {
    return readMemory(id, workspace);
  },
});
