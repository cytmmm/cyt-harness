import { z } from 'zod';
import { buildTool, type ToolContext } from './buildTool.js';
import { commandSchema } from './commandPolicy.js';

const id = z.uuid();
const text = z.string().trim().min(1);
const name = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const kind = z.enum(['plan', 'shutdown']);
const byId = z.strictObject({ id });
const empty = z.strictObject({});

function runtime(context: ToolContext) {
  if (!context.runtime) throw new Error('需要持续运行的 Runtime');
  return context.runtime;
}

export const runtimeTools = [
  buildTool({
    name: 'taskCreate', description: '创建持久任务，dependencies 为已有前置任务 ID。',
    schema: z.strictObject({ title: text, dependencies: z.array(id).optional() }),
    execute: ({ title, dependencies }, ctx) => runtime(ctx).state.create(title, dependencies),
  }),
  buildTool({
    name: 'taskList', description: '列出所有持久任务及其依赖、状态与负责人。', schema: empty,
    execute: (_, ctx) => runtime(ctx).state.tasks(),
  }),
  buildTool({
    name: 'taskClaim', description: '领取指定任务或下一项已解锁的任务，自动切换绑定的工作树。',
    schema: z.strictObject({ id: id.optional() }),
    execute({ id }, ctx) {
      if (ctx.session?.taskId) throw new Error('当前任务尚未完成或释放');
      const task = runtime(ctx).state.claim(ctx.actor ?? 'lead', id);
      if (task && ctx.session) {
        if (ctx.session.taskId !== task.id) ctx.session.staleRounds = 0;
        ctx.session.taskId = task.id;
      }
      return task ?? null;
    },
  }),
  ...(['complete', 'release'] as const).map(action => buildTool({
    name: action === 'complete' ? 'taskComplete' : 'taskRelease',
    description: action === 'complete' ? '完成自己的任务，解锁后续任务。' : '释放进行中的任务，允许重新认领。',
    schema: byId,
    execute({ id }, ctx) {
      const task = runtime(ctx).state.update(id, ctx.actor ?? 'lead', action);
      if (ctx.session?.taskId === id) ctx.session.taskId = undefined;
      return task;
    },
  })),
  buildTool({
    name: 'taskWorktree', description: '按任务创建 Git 工作树、保留、移除或查看事件。移除时保留分支。',
    schema: byId.extend({ action: z.enum(['bind', 'keep', 'remove', 'events']) }),
    execute({ id, action }, ctx) {
      const { state } = runtime(ctx);
      return action === 'events' ? state.events(id) : state.update(id, ctx.actor ?? 'lead', action);
    },
  }),
  buildTool({
    name: 'backgroundRun', description: '异步运行已授权命令，完成后通知。',
    schema: commandSchema,
    execute: (_, ctx) => runtime(ctx).jobs.start(ctx),
  }),
  buildTool({
    name: 'backgroundWait', description: '等待自己的后台任务退出并取得实际结果，避免反复查询。', schema: byId,
    execute: ({ id }, ctx) => runtime(ctx).jobs.wait(id, ctx.actor ?? 'lead', ctx.signal),
  }),
  buildTool({
    name: 'backgroundStop', description: '停止指定的后台进程。', schema: byId,
    execute: ({ id }, ctx) => runtime(ctx).jobs.stop(id, ctx.actor ?? 'lead'),
  }),
  buildTool({
    name: 'backgroundList', description: '查看当前会话自己的后台任务。', schema: empty,
    execute: (_, ctx) => runtime(ctx).jobs.list(ctx.actor ?? 'lead'),
  }),
  buildTool({
    name: 'backgroundStatus', description: '查询自己的后台命令及输出。', schema: byId,
    execute: ({ id }, ctx) => runtime(ctx).jobs.get(id, ctx.actor ?? 'lead'),
  }),
  buildTool({
    name: 'cronCreate', description: '创建五段 cron 提醒。persistent 为 true 时重启后继续。',
    schema: z.strictObject({ expression: text, prompt: text, persistent: z.boolean().optional() }),
    execute: ({ expression, prompt, persistent }, ctx) => runtime(ctx).state.schedule(expression, prompt, persistent),
  }),
  buildTool({
    name: 'cronList', description: '查看调度计划。', schema: empty,
    execute: (_, ctx) => runtime(ctx).state.schedules(),
  }),
  buildTool({
    name: 'cronDelete', description: '删除调度计划。', schema: byId,
    execute: ({ id }, ctx) => runtime(ctx).state.cancel(id),
  }),
  buildTool({
    name: 'teamSpawn', description: '启动常驻队友，优先处理消息，空闲时认领已解锁任务。',
    schema: z.strictObject({ name, task: text.optional() }),
    execute({ name, task }, ctx) {
      if (!ctx.spawnMember) throw new Error('仅主 Agent 可创建队友');
      return ctx.spawnMember(name, task ?? '');
    },
  }),
  buildTool({
    name: 'teamList', description: '查看队友工作、空闲或关闭状态。', schema: empty,
    execute: (_, ctx) => runtime(ctx).team.list(),
  }),
  buildTool({
    name: 'teamSend', description: '给指定队友或主 Agent lead 发送消息。',
    schema: z.strictObject({ to: name, text }),
    execute: ({ to, text }, ctx) => runtime(ctx).team.send(ctx.actor ?? 'lead', to, text),
  }),
  buildTool({
    name: 'teamRequest', description: '队友向 lead 请求计划审批，或 lead 向队友请求关闭。',
    schema: z.strictObject({ to: name, kind, text }),
    execute: ({ to, kind, text }, ctx) => runtime(ctx).team.request(ctx.actor ?? 'lead', to, kind, text),
  }),
  buildTool({
    name: 'teamReply', description: '按原请求编号与类型回复审批或关闭请求。',
    schema: z.strictObject({ request_id: id, kind, approved: z.boolean(), reason: text }),
    execute: ({ request_id, kind, approved, reason }, ctx) =>
      runtime(ctx).team.reply(ctx.actor ?? 'lead', request_id, kind, approved, reason),
  }),
  buildTool({
    name: 'mcpConnect', description: '连接指定已配置的 MCP 服务，返回工具名称。使用前按当前目录加载。',
    schema: z.strictObject({ server: name }),
    async execute({ server }, ctx) {
      const tools = await runtime(ctx).mcp.connect(server);
      return tools.filter(name => !ctx.allowedTools || ctx.allowedTools.includes(name));
    },
  }),
];
