import { CheckFailure, checkKind, emptySuite } from '../agent/acceptance.js';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { buildTool } from './buildTool.js';
import { commandSchema, processOptions, takeCommand } from './commandPolicy.js';

const run = promisify(execFile);

export const executeCommand = buildTool({
  name: 'executeCommand',
  description: '在工作区运行程序，command 是程序名，args 是独立参数数组，不经过 shell。',
  schema: commandSchema,
  async execute(input, context) {
    const argv = [input.command, ...input.args ?? []];
    const revision = context.delivery?.revision ?? 0;
    const { program, args, workspace } = takeCommand(context);
    const timeout = context.commandTimeoutMs ?? 60_000;
    if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 2_147_483_647) {
      throw new Error('HARNESS_COMMAND_TIMEOUT_MS 须为 0 至 2147483647 的整数，0 表示禁用超时');
    }
    try {
      const options = processOptions(workspace);
      if (program === 'gh' && args.length === 6 && args[0] === 'run' && args[1] === 'list' &&
          args[2] === '--commit' && /^[a-f0-9]{40,64}$/.test(args[3]!) &&
          args[4] === '--json' && args[5] === 'workflowName,status,conclusion,url') {
        Object.assign(options.env, { HOME: homedir(), GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_PROMPT_DISABLED: '1' });
      }
      const task = run(program, args, {
        ...options, encoding: 'utf8', timeout, signal: context.signal,
      });
      task.child.stdin?.end();
      const { stdout, stderr } = await task;
      context.delivery?.record(argv, true, revision, stdout + '\n' + stderr);
      if (checkKind(argv) === 'test' && emptySuite(stdout + '\n' + stderr)) throw new CheckFailure(argv, 0, stdout + stderr);
      return { exitCode: 0, stdout, stderr };
    } catch (error) {
      context.signal?.throwIfAborted();
      const failure = error as NodeJS.ErrnoException & { signal?: string; stderr?: string; stdout?: string; killed?: boolean };
      if (failure.killed && timeout && failure.signal === 'SIGTERM') throw new Error('命令执行超时 · ' + timeout + 'ms');
      if (checkKind(argv) && typeof failure.code === 'number' && !failure.signal && !failure.killed) {
        const output = (failure.stderr ?? '') + (failure.stdout ?? '');
        context.delivery?.record(argv, false, revision, output);
        throw new CheckFailure(argv, failure.code, output);
      }
      if (typeof failure.code !== 'number' && !failure.signal) throw error;
      throw new Error('进程失败 · ' + (failure.signal ?? failure.code) + '\n' + failure.stderr + failure.stdout);
    }
  },
});
