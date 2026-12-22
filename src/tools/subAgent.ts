import { z } from 'zod';
import { buildTool } from './buildTool.js';

export const subAgent = buildTool({
  name: 'subAgent',
  description: '委派一个可独立完成的子任务，只返回最终结论。给出明确目标和必要材料，省略无关对话与待办。',
  schema: z.strictObject({
    task: z.string().trim().min(1).describe('单一任务、必要背景和预期结果'),
  }),
  async execute({ task }, { delegate }) {
    if (!delegate) throw new Error('当前上下文没有子 Agent 运行器');
    const answer = await delegate(task);
    return answer;
  },
});
