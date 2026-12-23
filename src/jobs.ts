import { addAbortListener } from 'node:events';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { processOptions, takeCommand } from './tools/commandPolicy.js';
import { watchCommand, type CommandChanges } from './tools/commandChanges.js';
import type { ToolContext } from './tools/buildTool.js';

type Job = { id: string; owner: string; status: 'running' | 'completed' | 'failed'; stdout: string; stderr: string;
  changes?: CommandChanges };

export class Jobs {
  private jobs = new Map<string, Job>();
  private processes = new Map<string, ReturnType<typeof spawn>>();
  private pending = new Map<string, Promise<void>>();
  constructor(private notify: (owner: string, message: string) => void) {}

  start(context: ToolContext) {
    const { program, args, workspace } = takeCommand(context);
    const job: Job = { id: randomUUID(), owner: context.actor ?? 'lead', status: 'running', stdout: '', stderr: '' };
    const options = processOptions(workspace);
    if (program === 'gh' && args.length === 4 && args[0] === 'run' && args[1] === 'watch' &&
        /^\d+$/.test(args[2]!) && args[3] === '--exit-status') {
      Object.assign(options.env, { HOME: homedir(), GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_PROMPT_DISABLED: '1' });
    }
    const finish = watchCommand(workspace, context, '后台命令 ' + job.id);
    let child;
    try { child = spawn(program, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (error) { finish?.(false); throw error; }
    this.processes.set(job.id, child);
    let complete!: () => void;
    this.pending.set(job.id, new Promise<void>(resolve => { complete = resolve; }));
    this.jobs.set(job.id, job);
    child.stdout.setEncoding('utf8').on('data', data => job.stdout += data);
    child.stderr.setEncoding('utf8').on('data', data => job.stderr += data);
    child.on('error', error => job.stderr += error.message);
    child.once('close', (code, signal) => {
      this.processes.delete(job.id);
      job.status = code === 0 ? 'completed' : 'failed';
      if (code !== 0) job.stderr += '\n进程失败 · ' + (signal ?? code);
      try { job.changes = finish?.(); }
      catch (error) {
        job.status = 'failed';
        job.stderr += '\n后台变更核对失败 · ' + String(error);
      }
      this.pending.delete(job.id);
      complete();
      this.notify(job.owner, JSON.stringify({ ...job, stdout: job.stdout.slice(-1024), stderr: job.stderr.slice(-1024) }));
    });
    return { id: job.id, status: job.status };
  }

  get(id: string, owner: string) {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner) throw new Error('未找到后台任务');
    return { ...job };
  }

  list(owner: string) {
    return [...this.jobs.values()].filter(j => j.owner === owner).map(({ id, status }) => ({ id, status }));
  }

  async wait(id: string, owner: string, signal?: AbortSignal) {
    this.get(id, owner);
    signal?.throwIfAborted();
    const done = this.pending.get(id);
    if (done) {
      if (!signal) await done;
      else await new Promise<void>((resolve, reject) => {
        const abort = addAbortListener(signal, () => reject(signal.reason));
        void done.then(() => { abort[Symbol.dispose](); resolve(); });
      });
    }
    return this.get(id, owner);
  }

  stop(id: string, owner: string) {
    this.get(id, owner);
    const child = this.processes.get(id);
    if (!child || !child.kill()) throw new Error('后台进程已经结束或无法停止');
    return { id, status: '已发送终止请求' };
  }

  close() { for (const child of this.processes.values()) child.kill(); }
}
