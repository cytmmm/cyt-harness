import { readFileSync } from 'node:fs';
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
  files: z.array(z.object({ path: z.string(), before: z.string().nullable(), after: z.string() })),
});

export class Checkpoints {
  private active?: { file: string; data: z.infer<typeof snapshot> };
  constructor(private profile: Profile, private zone = 'regular') {}

  private path(name: string) {
    z.string().regex(/^[a-zA-Z0-9_-]+$/).parse(name);
    return join(this.profile.folder('project', true), this.zone + '-' + name + '.json');
  }

  get tracking() { return !!this.active; }

  private scope(ctx: ToolContext) {
    return JSON.stringify([this.profile.root, 'lead', ctx.allowedTools?.slice().sort()]);
  }

  save(name: string, ctx: ToolContext) {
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
    return snapshot.parse(JSON.parse(readFileSync(this.path(name), 'utf8')));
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
    Object.assign(ctx.session!, { messages, todos: data.todos, scope: data.scope, turns: data.turns,
      taskId: data.taskId, staleRounds: data.staleRounds });
    this.active = undefined;
    return '已恢复会话 · ' + name + (files ? ' · 已恢复文件 ' + data.files.length : ' · 文件保持当前状态');
  }
}
