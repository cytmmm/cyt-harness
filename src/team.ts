import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { Task } from './state.js';
import { createSession, type Session } from './tools/todoWrite.js';

type Protocol = 'plan' | 'shutdown';
type Request = { request_id: string; kind: Protocol; from: string; to: string; text: string };
type Member = { status: 'idle' | 'working' | 'closed'; stopping: boolean; session: Session };
export type Worker = (input: string, session: Session, signal: AbortSignal, task?: Task) => Promise<string>;

export class Team {
  private members = new Map<string, Member>();
  private queues = new Map<string, string[]>([['lead', []]]);
  private requests = new Map<string, Request>();
  private loops = new Set<Promise<void>>();
  private controller = new AbortController();

  constructor(private pollMs = 5000, private idleMs = 60000) {}

  list() {
    return Array.from(this.members, ([name, member]) => ({ name, status: member.status }));
  }

  send(from: string, to: string, text: string) {
    const queue = this.queues.get(to);
    if (!queue || this.members.get(to)?.status === 'closed') throw new Error('收件人不存在或已关闭 · ' + to);
    queue.push(JSON.stringify({ from, text }));
    return { to };
  }

  drain(name: string) {
    const queue = this.queues.get(name);
    if (!queue) throw new Error('收件箱不存在');
    return queue.splice(0);
  }

  request(from: string, to: string, kind: Protocol, text: string) {
    if (from === to || (kind === 'shutdown' ? from !== 'lead' : to !== 'lead')) {
      throw new Error('请求方向错误');
    }
    const entry = { request_id: randomUUID(), from, to, kind, text };
    this.send(from, to, JSON.stringify(entry));
    this.requests.set(entry.request_id, entry);
    return entry;
  }

  reply(actor: string, id: string, kind: Protocol, approved: boolean, reason: string) {
    const request = this.requests.get(id);
    if (!request || request.kind !== kind || request.to !== actor) throw new Error('请求编号、类型或接收人不匹配');
    const reply = { request_id: id, kind, approved, reason };
    this.send(actor, request.from, JSON.stringify(reply));
    this.requests.delete(id);
    if (approved && kind === 'shutdown') this.members.get(actor)!.stopping = true;
    return reply;
  }

  spawn(name: string, initial: string, work: Worker, claim?: (session: Session) => Promise<Task | undefined>) {
    if (this.controller.signal.aborted) throw new Error('团队已关闭');
    if (this.queues.has(name)) throw new Error('队友名称重复');
    const member: Member = { status: 'idle', stopping: false, session: createSession() };
    this.members.set(name, member);
    this.queues.set(name, []);
    if (initial) this.send('lead', name, initial);
    const loop = this.run(name, member, work, claim).finally(() => this.loops.delete(loop));
    this.loops.add(loop);
    return { name };
  }

  private async run(name: string, member: Member, work: Worker, claim?: (session: Session) => Promise<Task | undefined>) {
    const { signal } = this.controller;
    let idleSince = Date.now();
    try {
      while (!signal.aborted && !member.stopping) {
        const mail = this.drain(name);
        const task = mail.length || member.session.taskId ? undefined : await claim?.(member.session);
        if (!mail.length && !task) {
          if (Date.now() - idleSince >= this.idleMs) break;
          member.status = 'idle';
          await wait(this.pollMs, undefined, { signal });
          continue;
        }
        member.status = 'working';
        const input = task ? '已认领任务，请完成后调用 taskComplete。' + JSON.stringify(task) : mail.join('\n');
        const answer = await work(input, member.session, signal, task);
        this.send(name, 'lead', answer);
        idleSince = Date.now();
      }
    } catch (error) {
      if (!signal.aborted) this.send(name, 'lead', '队友执行失败 · ' + String(error));
    } finally {
      member.status = 'closed';
      for (const pending of this.drain(name)) this.send(name, 'lead', '未处理消息 · ' + pending);
    }
  }

  async close() {
    this.controller.abort();
    await Promise.all(this.loops);
  }
}
