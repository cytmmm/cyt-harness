import { z } from 'zod';
import { buildTool } from './buildTool.js';

export const calculate = buildTool({
  name: 'calculate',
  description: '对两个数字执行一次加、减、乘或除运算。',
  schema: z.strictObject({
    left: z.number(),
    operator: z.enum(['+', '-', '*', '/']),
    right: z.number(),
  }),
  validate({ operator, right }) {
    if (operator === '/' && right === 0) throw new Error('除数不能为 0');
  },
  execute({ left, operator, right }) {
    const result = operator === '+' ? left + right
      : operator === '-' ? left - right
      : operator === '*' ? left * right
      : left / right;
    if (!Number.isFinite(result)) throw new Error('计算结果超出数值范围');
    return result;
  },
});
