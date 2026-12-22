import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildTool } from './buildTool.js';
import { commandSchema, processOptions, takeCommand } from './commandPolicy.js';

const run = promisify(execFile);

export const executeCommand = buildTool({
  name: 'executeCommand',
  description: '在工作区运行程序，command 是程序名，args 是独立参数数组，不经过 shell。',
  schema: commandSchema,
  async execute(_, context) {
    const { program, args, workspace } = takeCommand(context);
    const timeout = context.commandTimeoutMs ?? 60_000;
    if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 2_147_483_647) {
      throw new Error('HARNESS_COMMAND_TIMEOUT_MS 须为 0 至 2147483647 的整数，0 表示禁用超时');
    }
    try {
      const task = run(program, args, {
        ...processOptions(workspace), encoding: 'utf8', timeout, signal: context.signal,
      });
      task.child.stdin?.end();
      const { stdout, stderr } = await task;
      return { exitCode: 0, stdout, stderr };
    } catch (error) {
      context.signal?.throwIfAborted();
      const failure = error as NodeJS.ErrnoException & { signal?: string; stderr?: string; stdout?: string; killed?: boolean };
      if (failure.killed && timeout && failure.signal === 'SIGTERM') throw new Error('命令执行超时 · ' + timeout + 'ms');
      if (typeof failure.code !== 'number' && !failure.signal) throw error;
      throw new Error('进程失败 · ' + (failure.signal ?? failure.code) + '\n' + failure.stderr + failure.stdout);
    }
  },
});
