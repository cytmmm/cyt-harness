import { execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function runDraft(args: string[], env: NodeJS.ProcessEnv, input: unknown, signal?: AbortSignal,
  report?: (stage: string) => void, timeoutMs = Number(process.env.HARNESS_DRAFT_TIMEOUT_MS ?? 30_000)) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647) {
    throw new Error('HARNESS_DRAFT_TIMEOUT_MS 必须为 0 至 2147483647 之间的整数');
  }
  signal?.throwIfAborted();
  let stage = '启动微信草稿助手';
  let writingStarted = false;
  report?.(stage);
  // Use a parent-side deadline. A blocked AX or capture call may never yield to a Swift timer.
  const task = run('/usr/bin/swift', args, { encoding: 'utf8', env, signal, timeout: timeoutMs, killSignal: 'SIGKILL' });
  const prefix = 'CYT_STAGE ';
  const stages = createInterface({ input: task.child.stderr! });
  stages.on('line', line => {
    if (line.startsWith(prefix)) {
      stage = line.slice(prefix.length);
      if (['填写草稿', '键盘输入草稿', '核验已填写的草稿'].includes(stage)) writingStarted = true;
      report?.(stage);
    }
  });
  try {
    const send = new Promise<void>((resolve, reject) => {
      const stdin = task.child.stdin!;
      stdin.once('error', reject);
      stdin.end(JSON.stringify(input), resolve);
    });
    const [{ stdout }] = await Promise.all([task, send]);
    return JSON.parse(stdout) as Record<string, unknown>;
  } catch (error) {
    signal?.throwIfAborted();
    const failure = error as { killed?: boolean; signal?: string; stderr?: string };
    if (failure.killed && failure.signal === 'SIGKILL' && timeoutMs) {
      const hint = writingStarted ? '已尝试输入，请核对草稿，避免重复填写。' : '未进入填写阶段。';
      throw new Error('微信草稿超时 · ' + stage + ' · ' + timeoutMs / 1000 + ' 秒。' + hint, { cause: error });
    }
    const reason = failure.stderr?.split('\n').filter(line => !line.startsWith(prefix)).join('\n').trim();
    if (reason) throw new Error(stage + ' · ' + reason, { cause: error });
    throw error;
  } finally {
    stages.close();
    report?.('');
  }
}
