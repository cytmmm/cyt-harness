import { report, type Report } from '../agent/acceptance.js';
import { applyChanges, revision } from './changes.js';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, lstatSync } from 'node:fs';
import { createTwoFilesPatch } from 'diff';
import { join } from 'node:path';
import { validateModelMessages, type ModelMessage } from 'ai';
import { z } from 'zod';
import type { ToolContext } from '../tools/buildTool.js';
import { publish, readJson, type Profile } from './profile.js';

const todos = z.array(z.object({ content: z.string(), status: z.enum(['pending','in_progress','completed']), activeForm: z.string().optional() }));
const event = z.object({
  at: z.iso.datetime(), label: z.string(), details: z.string().optional(),
  revision: z.int().nonnegative().optional(), todos: todos.optional(), payload: z.string().optional(),
  boundary: z.number().int().nonnegative().optional(),
});

const snapshot = z.object({
  created: z.iso.datetime(), scope: z.string(), messages: z.array(z.unknown()),
  turns: z.int(), staleRounds: z.int(), taskId: z.uuid().optional(),
  todos: z.array(z.object({ content: z.string(), status: z.enum(['pending','in_progress','completed']), activeForm: z.string().optional() })),
  progress: z.object({
    delivery: report.optional(), goal: z.string(), done: z.boolean(), changed: z.array(z.string()), pending: z.array(z.string()),
    revisions: z.array(revision).default([]), parent: z.string().optional(),
    log: z.array(event).default([]), patches: z.array(z.string()).default([]),
    runId: z.uuid().optional(), status: z.enum(['失败', '中断']).optional(),
    additions: z.array(z.string()).default([]),
  }).optional(),
  files: z.array(z.object({ path: z.string(), before: z.string().nullable(), after: z.string() })),
});

export type Run = Pick<z.infer<typeof snapshot>, 'created' | 'todos'> & {
  name: string; progress: NonNullable<z.infer<typeof snapshot>['progress']>; answer?: string;
};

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

  begin(goal: string, runId?: string, parent?: string) {
    this.autoName = 'run-' + randomUUID();
    this.pending.clear();
    this.progress = { goal, runId, parent, revisions: [], done: false, changed: [], pending: [], log: [], patches: [], additions: [] };
    this.note('开始');
  }

  note(label: string, details?: string, boundary?: number, payload?: string, list?: z.infer<typeof todos>) {
    this.progress?.log.push({ at: new Date().toISOString(), label, details, boundary, payload, todos: list && structuredClone(list), revision: this.progress.revisions.length });
  }

  inherit(revisions: z.infer<typeof revision>[]) {
    if (!this.progress) return;
    this.progress.revisions = structuredClone(revisions);
    this.progress.changed = [...new Set(revisions.map(r => r.path))];
    this.progress.patches = revisions.map(r => createTwoFilesPatch(r.before === null ? '/dev/null' : r.path,
      r.after === null ? '/dev/null' : r.path, r.before ?? '', r.after ?? ''));
  }

  delivery(value: Report) {
    if (this.progress) this.progress.delivery = value;
  }

  steer(text: string) {
    this.progress?.additions.push(text);
    this.note('补充要求', text);
  }

  finish(failure?: '失败' | '中断') {
    if (this.progress && this.autoName && failure && existsSync(this.path(this.autoName))) {
      const data = this.load(this.autoName);
      this.progress.status = failure;
      this.progress.done = false;
      this.note(failure);
      publish(this.path(this.autoName), { ...data, progress: this.progress, created: new Date().toISOString() });
    }
    this.autoName = undefined;
    this.progress = undefined;
    this.pending.clear();
  }

  persist(session: NonNullable<ToolContext['session']>, messages: ModelMessage[], done = false) {
    if (!this.autoName || !this.progress) return;
    this.progress.done = done;
    if (done) this.note('完成');
    this.progress.pending = [...this.pending.values()];
    const data = snapshot.parse({ ...session, messages, created: new Date().toISOString(),
      files: [], progress: this.progress });
    publish(this.path(this.autoName), data);
  }

  starting(id: string, tool: string, input: unknown) {
    if (!this.progress) return;
    const path = input && typeof input === 'object' && 'path' in input && typeof input.path === 'string'
      ? ' ' + input.path : '';
    const program = tool === 'executeCommand' && input && typeof input === 'object' &&
      'command' in input && typeof input.command === 'string' ? ' ' + input.command : '';
    this.pending.set(id, tool + path);
    this.note('调用', tool + path + program, undefined, JSON.stringify(input));
  }

  ended(id: string, tool: string, ok: boolean, output?: unknown) {
    this.note(ok ? '返回' : '工具失败', this.pending.get(id) ?? tool, undefined, JSON.stringify(output, (_, v) => v instanceof Error ? v.message : v));
    if (ok) this.pending.delete(id);
  }

  interrupted() {
    const pending = [...this.pending.values()];
    this.note('调整计划', pending.join('、'));
    this.pending.clear();
    return pending;
  }

  completed(messages?: ModelMessage[], list?: z.infer<typeof todos>) {
    this.pending.clear();
    if (messages) this.note('工具轮结束', undefined, messages.length, undefined, list);
  }

  compacted() {
    for (const item of this.progress?.log ?? []) delete item.boundary;
  }

  branch(name: string, step: number, ctx: ToolContext) {
    if (this.active) throw new Error('当前有手动检查点，请结束本次会话后再切换');
    const data = this.load(name);
    if (data.scope !== this.scope(ctx)) throw new Error('检查点权限变化');
    if (data.taskId) throw new Error('有绑定任务时请使用 /resume 恢复完整会话');
    const end = data.progress?.log[step - 1]?.boundary;
    if (!end || end > data.messages.length || !Number.isInteger(step)) throw new Error('请选择时间轴中可接续的工具轮');
    const messages = data.messages.slice(0, end) as ModelMessage[];
    if (messages.at(-1)?.role !== 'tool' || !validateModelMessages({ messages }).valid) throw new Error('该轮历史不完整');
    messages.push({ role: 'user', content: '从历史工具轮继续。当前文件和外部状态可能变化，请先核对，不要重复执行已完成的操作。' });
    Object.assign(ctx.session!, { messages, scope: data.scope, turns: data.turns, staleRounds: 0, todos: data.progress?.log[step - 1]?.todos ?? [], taskId: undefined });
    return '已接续第 ' + step + ' 步的对话，已读取当时的待办，文件保持现状。输入新要求继续。';
  }

  private names() {
    if (!existsSync(this.profile.project)) return [];
    const prefix = this.zone + '-run-';
    const runs = readdirSync(this.profile.project).filter(name => name.startsWith(prefix) &&
      /^[a-f0-9-]{36}\.json$/.test(name.slice(prefix.length)));
    return runs.map(file => ({ name: file.slice(this.zone.length + 1, -5),
      time: lstatSync(join(this.profile.project, file)).mtimeMs })).sort((a, b) => b.time - a.time);
  }

  latest() {
    return this.names()[0]?.name;
  }

  *history(ctx: ToolContext, target?: string): Generator<Run, void> {
    const scope = this.scope(ctx);
    for (const { name } of this.names()) {
      if (target && name !== target) continue;
      const data = this.load(name);
      if (!data.progress || data.scope !== scope) continue;
      const last = data.messages.at(-1) as ModelMessage | undefined;
      const answer = data.progress.done && last?.role === 'assistant' && typeof last.content === 'string'
        ? last.content : undefined;
      yield { name, created: data.created, progress: data.progress, todos: data.todos, answer };
    }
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
  get recording() { return !!this.progress; }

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
    if (this.progress && workspace === this.profile.root && before !== after) {
      if (!this.progress.changed.includes(path)) this.progress.changed.push(path);
      this.progress.revisions.push({ path, before, after });
      this.note('写入', path);
      this.progress.patches.push(createTwoFilesPatch(before === null ? '/dev/null' : path, path, before ?? '', after));
    }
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
    return snapshot.parse(readJson(this.path(target)));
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
    if (files && !ctx.approve && data.files.length) throw new Error('未批准文件恢复');
    const restored = files ? await applyChanges(
      data.files.map(({ path, before, after }) => ({ path, before: after, after: before })),
      { ...ctx, workspace: this.profile.root, checkpoints: undefined },
    ) : 0;
    const progress = data.progress;
    ctx.session!.resumeDelivery = progress && !progress.done && progress.delivery
      ? { report: progress.delivery, revisions: progress.revisions, pending: progress.pending } : undefined;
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
    return '已恢复会话 · ' + name + (files ? ' · 本次已恢复文件 ' + restored : ' · 文件保持当前状态');
  }
}
