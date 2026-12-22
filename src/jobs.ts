import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { processOptions, takeCommand } from './tools/commandPolicy.js';
import type { ToolContext } from './tools/buildTool.js';

type Job = { id: string; owner: string; status: 'running' | 'completed' | 'failed'; stdout: string; stderr: string };

export class Jobs {
  private jobs = new Map<string, Job>();
  private processes = new Set<ReturnType<typeof spawn>>();
  constructor(private notify: (owner: string, message: string) => void) {}

  start(context: ToolContext) {
    const { program, args, workspace } = takeCommand(context);
    const job: Job = { id: randomUUID(), owner: context.actor ?? 'lead', status: 'running', stdout: '', stderr: '' };
    const child = spawn(program, args, { ...processOptions(workspace), stdio: ['ignore', 'pipe', 'pipe'] });
    this.processes.add(child);
    this.jobs.set(job.id, job);
    child.stdout.setEncoding('utf8').on('data', data => job.stdout += data);
    child.stderr.setEncoding('utf8').on('data', data => job.stderr += data);
    child.on('error', error => job.stderr += error.message);
    child.once('close', (code, signal) => {
      this.processes.delete(child);
      job.status = code === 0 ? 'completed' : 'failed';
      if (code !== 0) job.stderr += '\n进程失败 · ' + (signal ?? code);
      this.notify(job.owner, JSON.stringify({ ...job, stdout: job.stdout.slice(-1024), stderr: job.stderr.slice(-1024) }));
    });
    return { id: job.id, status: job.status };
  }

  get(id: string, owner: string) {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner) throw new Error('未找到后台任务');
    return { ...job };
  }

  close() { for (const child of this.processes) child.kill(); }
}
