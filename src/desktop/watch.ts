import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { z } from 'zod';

const eventSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('watching') }),
  z.object({ state: z.literal('paused'), reason: z.string() }),
  z.object({ state: z.literal('lines'), lines: z.array(z.string()) }),
]);

export class WeChatWatch {
  private child?: ChildProcessWithoutNullStreams;
  private state = '未监听';
  onNotice?: (text: string) => void;

  status() { return this.state; }

  stop() {
    const child = this.child;
    if (!child) return '未监听';
    this.child = undefined;
    this.state = '未监听';
    child.kill();
    return '已停止微信监听';
  }

  async start(recipient: string, args: string[], env: NodeJS.ProcessEnv, signal?: AbortSignal) {
    if (this.child) throw new Error('已在监听，请先用 /desktop unwatch 停止');
    if (!this.onNotice) throw new Error('请在交互终端中启动微信监听');
    signal?.throwIfAborted();
    const child = spawn('/usr/bin/swift', args, { env, stdio: 'pipe' });
    this.child = child;
    this.state = '正在定位微信会话';
    const prefix = '微信 · ' + recipient + ' · ';
    return new Promise<string>((resolve, reject) => {
      let active = false;
      let stderr = '';
      const abort = () => { child.kill(); };
      signal?.addEventListener('abort', abort, { once: true });
      const end = (error: Error) => {
        signal?.removeEventListener('abort', abort);
        if (this.child === child) {
          this.child = undefined;
          this.state = '未监听';
          if (active) this.onNotice?.(prefix + error.message);
        }
        if (!active) reject(error);
      };
      child.stderr.setEncoding('utf8').on('data', data => stderr += data);
      child.once('error', end);
      child.stdin.once('error', error => { child.kill(); end(error); });
      child.once('close', (code, reason) =>
        end(new Error(stderr.trim() || '监听进程已退出 · ' + (reason ?? code))));
      const lines = createInterface({ input: child.stdout });
      lines.on('line', line => {
        if (this.child !== child || signal?.aborted) return;
        try {
          const event = eventSchema.parse(JSON.parse(line));
          if (event.state === 'lines') {
            if (active) this.onNotice?.(prefix + '新增可见文字\n' + event.lines.join('\n'));
            return;
          }
          this.state = prefix + (event.state === 'paused' ? '暂停 · ' + event.reason : '监听中');
          if (active) this.onNotice?.(this.state);
          else {
            active = true;
            signal?.removeEventListener('abort', abort);
            resolve(this.state + ' · /desktop unwatch 停止');
          }
        } catch (error) {
          child.kill();
          end(new Error('微信监听返回无效数据', { cause: error }));
        }
      });
      child.stdin.end(JSON.stringify({ action: 'watch', recipient }));
    });
  }
}
