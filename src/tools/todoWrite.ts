import type { ModelMessage } from 'ai';
import { z } from 'zod';
import { buildTool } from './buildTool.js';

const todo = z.strictObject({
  content: z.string().trim().min(1),
  status: z.enum(['pending', 'in_progress', 'completed']),
  activeForm: z.string().trim().min(1).optional().describe('进行中的展示文案，例如“正在运行测试”'),
});

export type Todo = z.infer<typeof todo>;

export function createSession() {
  return { resumeDelivery: undefined as {
    report: import('../agent/acceptance.js').Report;
    revisions: import('../personal/changes.js').Revision[];
    pending: string[];
  } | undefined, todos: [] as Todo[], messages: [] as ModelMessage[], staleRounds: 0, turns: 0, scope: undefined as string | undefined, taskId: undefined as string | undefined };
}

export type Session = ReturnType<typeof createSession>;

export const todoWrite = buildTool({
  name: 'todoWrite',
  description: '更新本次会话的待办清单。提交完整的 todos 数组，保留未修改项，空数组清空清单。仅在实际完成后标记 completed。',
  schema: z.strictObject({ todos: z.array(todo) }),
  validate({ todos }) {
    for (const item of todos) {
      if (/[\u0000-\u001f\u007f]/.test(item.content + (item.activeForm ?? ''))) {
        throw new Error('待办内容必须是单行文本，不能包含控制字符');
      }
    }
  },
  execute({ todos }, { session = createSession() }) {
    session.todos = todos;
    session.staleRounds = 0;
    return { todos: structuredClone(todos) };
  },
});

export function formatTodos(todos: readonly Todo[]) {
  const labels = { pending: '待办', in_progress: '进行中', completed: '已完成' };
  return todos.map(({ status, content, activeForm }, i) => {
    const text = status === 'in_progress' && activeForm ? activeForm : content;
    return (i + 1) + '. [' + labels[status] + '] ' + text;
  }).join('\n') || '暂无待办';
}

export function editTodos(todos: readonly Todo[], args: string[]): Todo[] {
  const [action, ...rest] = args;
  if (action === 'add' && rest.length) {
    return [...todos, { content: rest.join(' '), status: 'pending' }];
  }
  if (action === 'clear' && !rest.length) return [];
  if ((action === 'start' || action === 'done') && rest.length === 1 && /^\d+$/.test(rest[0]!)) {
    const index = Number(rest[0]) - 1;
    if (!todos[index]) throw new Error('找不到第 ' + rest[0] + ' 项待办');
    return todos.map((item, i) => i !== index ? item : {
      ...item, status: action === 'start' ? 'in_progress' : 'completed',
    });
  }
  throw new Error('用法 /todo add 内容、/todo start 序号、/todo done 序号、/todo clear');
}
