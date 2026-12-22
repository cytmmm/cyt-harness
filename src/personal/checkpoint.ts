import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { validateModelMessages, type ModelMessage } from 'ai';
import { z } from 'zod';
import type { ToolContext } from '../tools/buildTool.js';
import { dispatchTool } from '../tools.js';
import { publish, type Profile } from './profile.js';

const snapshot = z.object({
  created: z.iso.datetime(), scope: z.string(), messages: z.array(z.unknown()),
  turns: z.int(), staleRounds: z.int(), taskId: z.uuid().optional(),
  todos: z.array(z.object({ content: z.string(), status: z.enum(['pending','in_progress','completed']), activeForm: z.string().optional() })),
  progress: z.object({
    goal: z.string(), done: z.boolean(), changed: z.array(z.string()), pending: z.array(z.string()),
  }).optional(),
  files: z.array(z.object({ path: z.string(), before: z.string().nullable(), after: z.string() })),
});

export class Checkpoints {
  private active?: { file: string; data: z.infer<typeof snapshot> };
  constructor(private profile: Profile, private zone = 'regular') {}

  private path(name: string) {
    z.string().regex(/^[a-zA-Z0-9_-]+$/).parse(name);
    return join(this.profile.folder('project', true), this.zone + '-' + name + '.json');
  }

  private autoName?: string;
  private progress?: NonNullable<z.infer<typeof snapshot>['progress']>;
  private pending = new Map<string, string>();

  begin(goal: string) {
    this.autoName = 'run-' + randomUUID();
    this.pending.clear();
    this.progress = { goal, done: false, changed: [], pending: [] };
  }

  persist(session: NonNullable<ToolContext['session']>, messages: ModelMessage[], done = false) {
    if (!this.autoName || !this.progress) return;
    this.progress.done = done;
    this.progress.pending = [...this.pending.values()];
    const data = snapshot.parse({ ...session, messages, created: new Date().toISOString(),
      files: [], progress: this.progress });
    publish(this.path(this.autoName), data);
  }

  starting(id: string, tool: string, input: unknown) {
    if (!this.progress) return;
    const path = input && typeof input === 'object' && 'path' in input && typeof input.path === 'string'
      ? ' ' + input.path : '';
    this.pending.set(id, tool + path);
  }

  completed() {
    this.pending.clear();
  }

  latest() {
    if (!existsSync(this.profile.project)) return;
    const prefix = this.zone + '-run-';
    const runs = readdirSync(this.profile.project).filter(name => name.startsWith(prefix) &&
      /^[a-f0-9-]{36}\.json$/.test(name.slice(prefix.length)));
    let latest: { name: string; time: number } | undefined;
    for (const file of runs) {
      const time = statSync(join(this.profile.project, file)).mtimeMs;
      if (!latest || latest.time < time) latest = { name: file.slice(this.zone.length + 1, -5), time };
    }
    return latest?.name;
  }

  describe(name: string) {
    return this.summary(name, this.load(name));
  }

  private summary(name: string, data: z.infer<typeof snapshot>) {
    const info = data.progress;
    const lines = [name, data.created, data.turns + ' 轮', ...data.files.map(item => item.path)];
    if (info) {
      lines.push((info.done ? '已完成 · ' : '未完成 · ') + info.goal);
      if (info.changed.length) lines.push('改动文件 · ' + info.changed.join('、'));
      if (info.pending.length) lines.push('执行结果待核对 · ' + info.pending.join('、'));
      for (const todo of data.todos) if (todo.status !== 'completed') lines.push('待办 · ' + todo.content);
    }
    return lines.join('\n');
  }

  get tracking() { return !!this.active; }

  private scope(ctx: ToolContext) {
    return JSON.stringify([this.profile.root, 'lead', ctx.allowedTools?.slice().sort()]);
  }

  save(name: string, ctx: ToolContext) {
    if (name === 'auto' || /^run-[a-f0-9-]{36}$/.test(name)) throw new Error('该名称用于自动进度，请改用其他名称');
    const session = ctx.session!;
    const file = this.path(name);
    const data = snapshot.parse({ ...session, scope: session.scope ?? this.scope(ctx), created: new Date().toISOString(), files: [] });
    publish(file, data);
    this.active = { file, data };
    return '已创建检查点 · ' + name;
  }

  check(workspace: string, path: string, before: string | null) {
    if (!this.active || workspace !== this.profile.root) return;
    const old = this.active.data.files.find(item => item.path === path);
    if (old && old.after !== before) throw new Error('检查点发现并发修改 · ' + path);
  }

  record(workspace: string, path: string, before: string | null, after: string) {
    if (this.progress && !this.progress.changed.includes(path)) this.progress.changed.push(path);
    if (!this.active || workspace !== this.profile.root) return;
    const { file, data } = this.active;
    const old = data.files.find(entry => entry.path === path);
    if (old) {
      if (old.after !== before) throw new Error('检查点发现并发修改 · ' + path);
      old.after = after;
    } else data.files.push({ path, before, after });
    publish(file, data);
  }

  load(name: string) {
    const legacy = name === 'auto' && existsSync(this.path('auto'));
    const target = name === 'auto' && !legacy ? this.latest() : name;
    if (!target) throw new Error('本项目暂无自动进度');
    return snapshot.parse(JSON.parse(readFileSync(this.path(target), 'utf8')));
  }

  async restore(name: string, ctx: ToolContext, files = false) {
    const data = this.load(name);
    if (data.scope !== this.scope(ctx)) throw new Error('检查点权限变化');
    if (data.taskId) {
      const task = ctx.runtime?.state.tasks().find(t => t.id === data.taskId);
      if (task?.owner !== 'lead' || task.status !== 'in_progress') throw new Error('检查点任务已改变');
    }
    const messages = data.messages as ModelMessage[];
    if (messages.length && !validateModelMessages({ messages }).valid) throw new Error('检查点消息无效');
    if (data.progress && files) throw new Error('自动进度仅恢复对话，请使用 /resume ' + name);
    if (files && data.files.length) {
      if (!ctx.approve || !await ctx.approve({ name: 'restoreFiles', workspace: this.profile.root,
        input: data.files.map(f => ({ path: f.path, action: f.before === null ? '删除本次新建文件' : '恢复原文' })) })) {
        throw new Error('未批准文件恢复');
      }
      const restore = { ...ctx, workspace: this.profile.root, checkpoints: undefined };
      for (const item of data.files) {
        if (await dispatchTool('readFile', { path: item.path }, restore) !== item.after) {
          throw new Error('文件已变更，停止恢复 · ' + item.path);
        }
      }
      for (const item of data.files) {
        await dispatchTool('writeFile', { path: item.path, mode: 'overwrite', content: item.before ?? '' },
          { ...restore, restoring: { expected: item.after, remove: item.before === null } });
      }
    }
    if (data.progress?.pending.length) {
      messages.push({ role: 'user', content: '中断时这些操作结果不确定。先核对实际状态，禁止直接重放。' +
        JSON.stringify(data.progress.pending) });
    }
    Object.assign(ctx.session!, { messages, todos: data.todos, scope: data.scope, turns: data.turns,
      taskId: data.taskId, staleRounds: data.staleRounds });
    this.active = undefined;
    this.autoName = undefined;
    this.progress = undefined;
    if (data.progress) return '已恢复会话，输入下一条指令继续。\n' + this.summary(name, data);
    return '已恢复会话 · ' + name + (files ? ' · 已恢复文件 ' + data.files.length : ' · 文件保持当前状态');
  }
}
