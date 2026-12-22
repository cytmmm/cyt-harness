import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { CronExpressionParser } from 'cron-parser';
import { z } from 'zod';
import { worktree } from './worktree.js';

export function stateDir(root: string) {
  const path = join(realpathSync(root), '.harness-state');
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw new Error('状态目录不能是链接');
  return path;
}

export const taskSchema = z.strictObject({
  id: z.uuid(), title: z.string().trim().min(1), owner: z.string().nullable(),
  status: z.enum(['pending', 'in_progress', 'completed']), dependencies: z.array(z.uuid()),
  tree: z.enum(['active', 'kept']).nullable(),
});
export type Task = z.infer<typeof taskSchema>;
type Schedule = { id: string; expression: string; prompt: string; next: number; persistent: boolean };

function nextTime(expression: string, currentDate: number) {
  if (expression.trim().split(/\s+/).length !== 5) throw new Error('cron 必须是五段表达式');
  return CronExpressionParser.parse(expression, { currentDate }).next().getTime();
}

export class State {
  private connection?: DatabaseSync;
  private temporary = new Map<string, Schedule>();
  constructor(readonly root: string) {}

  private get db() {
    if (!this.connection) {
      const path = join(stateDir(this.root), 'state.db');
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('状态文件不允许链接');
      const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
      const db = new DatabaseSync(path);
      db.exec(`PRAGMA busy_timeout=5000;
        CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS events(task TEXT, action TEXT, time INTEGER);
        CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, expression TEXT, prompt TEXT, next INTEGER);`);
      this.connection = db;
    }
    return this.connection;
  }

  private transaction<T>(run: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() { this.connection?.close(); this.connection = undefined; }

  tasks() {
    return this.db.prepare('SELECT data FROM tasks ORDER BY rowid').all()
      .map(row => taskSchema.parse(JSON.parse(String(row.data))));
  }

  private save(task: Task, action: string) {
    taskSchema.parse(task);
    this.db.prepare('INSERT OR REPLACE INTO tasks VALUES (?,?)').run(task.id, JSON.stringify(task));
    this.db.prepare('INSERT INTO events VALUES (?,?,?)').run(task.id, action, Date.now());
    return task;
  }

  events(id: string) {
    return this.db.prepare('SELECT action,time FROM events WHERE task=? ORDER BY rowid').all(id);
  }

  create(title: string, dependencies: string[] = []) {
    return this.transaction(() => {
      const existing = new Set(this.tasks().map(task => task.id));
      if (dependencies.some(id => !existing.has(id))) throw new Error('依赖任务不存在');
      return this.save({ id: randomUUID(), title, dependencies, owner: null, tree: null, status: 'pending' }, 'create');
    });
  }

  claim(owner: string, id?: string) {
    return this.transaction(() => {
      const tasks = this.tasks();
      const done = new Set(tasks.filter(task => task.status === 'completed').map(task => task.id));
      const next = tasks.find(task => (!id || task.id === id) && !task.owner &&
        task.status === 'pending' && task.dependencies.every(dep => done.has(dep)));
      if (!next) {
        if (id) throw new Error('任务不存在、已被领取或依赖未完成');
        return;
      }
      return this.save({ ...next, owner, status: 'in_progress' }, 'claim');
    });
  }

  update(id: string, actor: string, action: 'complete' | 'release' | 'bind' | 'keep' | 'remove') {
    return this.transaction(() => {
      const task = this.tasks().find(task => task.id === id);
      if (!task) throw new Error('任务不存在');
      if (task.owner && task.owner !== actor &&
          !(actor === 'lead' && (action === 'release' || (task.status === 'completed' && ['keep','remove'].includes(action))))) {
        throw new Error('仅负责人可操作');
      }
      if (action === 'complete' || action === 'release') {
        if (task.status !== 'in_progress') throw new Error('请先领取任务');
        task.status = action === 'complete' ? 'completed' : 'pending';
        if (action === 'release') task.owner = null;
      } else {
        if (action === 'bind' ? task.tree || task.status === 'completed' : !task.tree) {
          throw new Error('工作树状态不匹配');
        }
        worktree(this.root, task.id, action);
        task.tree = action === 'bind' ? 'active' : action === 'keep' ? 'kept' : null;
      }
      return this.save(task, action);
    });
  }

  schedule(expression: string, prompt: string, persistent = false, now = Date.now()) {
    const entry = { id: randomUUID(), expression, prompt, persistent, next: nextTime(expression, now) };
    if (persistent) this.db.prepare('INSERT INTO schedules VALUES (?,?,?,?)')
      .run(entry.id, expression, prompt, entry.next);
    else this.temporary.set(entry.id, entry);
    return entry;
  }

  schedules(): Schedule[] {
    const stored = this.db.prepare('SELECT * FROM schedules').all().map(row => ({
      id: String(row.id), expression: String(row.expression), prompt: String(row.prompt),
      next: Number(row.next), persistent: true,
    }));
    return [...stored, ...this.temporary.values()];
  }

  cancel(id: string) {
    if (!this.temporary.delete(id) && !this.db.prepare('DELETE FROM schedules WHERE id=?').run(id).changes) {
      throw new Error('定时任务不存在');
    }
    return id;
  }

  due(now = Date.now()) {
    if (!this.temporary.size && !this.connection &&
        !lstatSync(join(this.root, '.harness-state', 'state.db'), { throwIfNoEntry: false })) return [];
    const due: Schedule[] = [];
    for (const entry of this.schedules()) {
      if (entry.next > now) continue;
      const next = nextTime(entry.expression, now);
      if (entry.persistent) {
        const result = this.db.prepare('UPDATE schedules SET next=? WHERE id=? AND next=?').run(next, entry.id, entry.next);
        if (!result.changes) continue;
      } else this.temporary.set(entry.id, { ...entry, next });
      due.push(entry);
    }
    return due;
  }
}
