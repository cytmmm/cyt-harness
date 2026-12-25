import { CheckFailure, checkKind, emptySuite } from '../agent/acceptance.js';
import { signature } from '../runLimits.js';
import { execFile } from 'node:child_process';
import { inspectCopy } from './inspection.js';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { buildTool } from './buildTool.js';
import { testSources, sameTests, suiteSources } from '../agent/testSources.js';
import { permits, sensitivePath } from '../agent/projectFiles.js';
import { watchCommand } from './commandChanges.js';
import { commandSchema, processOptions, takeCommand } from './commandPolicy.js';

const run = promisify(execFile);

export const executeCommand = buildTool({
  name: 'executeCommand',
  description: '在工作区运行程序，command 是程序名，args 是独立参数数组，不经过 shell。',
  schema: commandSchema,
  async execute(input, context) {
    const argv = [input.command, ...input.args ?? []];
    const revision = context.delivery?.revision ?? 0;
    const { program, args, workspace, findQuery } = takeCommand(context);
    const timeout = context.commandTimeoutMs ?? 60_000;
    if (!Number.isSafeInteger(timeout) || timeout < 0 || timeout > 2_147_483_647) {
      throw new Error('HARNESS_COMMAND_TIMEOUT_MS 须为 0 至 2147483647 的整数，0 表示禁用超时');
    }
    context.delivery?.beforeCommand(argv);
    const tests = context.delivery && program !== 'docker' && checkKind(argv) === 'test'
      ? testSources({ ...context, workspace }, argv) : [];
    const inputs = context.delivery?.reproduction && program !== 'docker' && checkKind(argv) === 'test'
      ? suiteSources({ ...context, workspace }, argv, tests) : tests;
    const sources = context.boundaryTests && tests.length && argv[0]==='node' && argv[1]==='--test' && tests.length===argv.length-2
      ? context.delivery?.boundarySources(path=>!sensitivePath(path) && permits(context,'readFile',{path}),
        path=>permits(context,'boundaryTests',{path})) : undefined;
    const isolated = context.baseline || context.delivery?.reproduction?.isolated(argv);
    const copy = (isolated || context.delivery?.required.readOnly) && !findQuery && program !== 'docker'
      ? inspectCopy(workspace, context) : undefined;
    const environment = context.delivery?.reproduction && checkKind(argv) === 'test'
      ? signature([workspace, !!copy, program, args, processOptions(workspace).env, process.version, process.platform, process.arch]) : undefined;
    const execution = { root: workspace, environment, baseline: context.baseline, inputs };
    let coverage: ReturnType<NonNullable<typeof context.delivery>['coverage']>;
    try {
      if (copy?.restricted && isolated) {
        if (!context.baseline) throw new Error('重放副本读取权限发生变化，无法复验');
        if (context.delivery?.reproduction) context.delivery.reproduction.reason = '读取受限，无法建立完整的复现副本';
        context.notify?.('读取受限，已跳过副本基线检查，原场景待验证。');
        return { skipped: true, reason: '读取受限' };
      }
      if (copy && isolated) sameTests(copy.root, inputs);
      if (checkKind(argv) === 'test' && program !== 'docker' && (!context.baseline || argv[0] === 'go')) coverage = context.delivery?.coverage(workspace, argv,
        path => !context.baseline && !sensitivePath(path) && permits(context, 'readFile', { path }), copy?.root);
      const options = processOptions(copy?.root ?? workspace);
      if (coverage) Object.assign(options.env, coverage.env);
      if (context.baseline && argv[0] === 'go' && permits(context, 'readFile', {path: 'go.mod'}))
        Object.assign(options.env, { GOFLAGS: '-count=1 -v' });
      if (program === 'gh' && args.length === 6 && args[0] === 'run' && args[1] === 'list' &&
          args[2] === '--commit' && /^[a-f0-9]{40,64}$/.test(args[3]!) &&
          args[4] === '--json' && args[5] === 'workflowName,status,conclusion,url') {
        Object.assign(options.env, { HOME: homedir(), GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_PROMPT_DISABLED: '1' });
      }
      const finish = copy || findQuery ? undefined : watchCommand(workspace, context, '前台命令');
      let closed: Promise<void> | undefined;
      let changes;
      let result;
      try {
        const task = run(program, args, {
          ...options, encoding: 'utf8', timeout, signal: context.signal,
        });
        // AbortError may reject the promise before the child finishes its signal handler.
        if (finish) closed = new Promise<void>(resolve => task.child.once('close', () => resolve()));
        task.child.stdin?.end();
        result = await task;
      } finally {
        if (closed) await closed;
        changes = finish?.(!!closed);
        if (copy && isolated) sameTests(copy.root, inputs);
      }
      const { stdout, stderr } = result;
      // Keep only literal script invocations. Inline code, options and extra arguments may contain private data.
      const script = args[0];
      const interpreter = program === process.execPath ? 'node' : program;
      if (changes && args.length === 1 && (interpreter === 'node' || interpreter === 'python' || interpreter === 'python3') &&
          script && /^(?!-)[\w./-]+\.(?:[cm]?js|py)$/.test(script) && !sensitivePath(script) &&
          !script.startsWith('/') && permits(context, 'readFile', { path: script })) {
        context.delivery?.recordScript(interpreter, script, changes);
      }
      const details = coverage && 'details' in coverage ? coverage.details() : undefined;
      context.delivery?.record(argv, true, revision, stdout + '\n' + stderr, details?.matches ?? coverage?.matches(), tests, details?.partial, sources, { ...execution, exitCode: 0 });
      if (checkKind(argv) === 'test' && emptySuite(stdout + '\n' + stderr, argv)) throw new CheckFailure(argv, 0, stdout + stderr);
      return { exitCode: 0, stdout, stderr, ...(changes && { changes }) };
    } catch (error) {
      context.signal?.throwIfAborted();
      const failure = error as NodeJS.ErrnoException & { signal?: string; stderr?: string; stdout?: string; killed?: boolean };
      if (failure.killed && timeout && failure.signal === 'SIGTERM') {
        const reason = '命令执行超时 · ' + timeout + 'ms';
        context.delivery?.record(argv, false, revision, reason, [], tests, [], sources, { ...execution, timeout: true });
        throw new Error(reason);
      }
      if (checkKind(argv) && typeof failure.code === 'number' && !failure.signal && !failure.killed) {
        const output = (failure.stderr ?? '') + (failure.stdout ?? '');
        context.delivery?.record(argv, false, revision, output, [], tests, [], sources, { ...execution, exitCode: failure.code });
        throw new CheckFailure(argv, failure.code, output);
      }
      if (typeof failure.code !== 'number' && !failure.signal) throw error;
      throw new Error('进程失败 · ' + (failure.signal ?? failure.code) + '\n' + failure.stderr + failure.stdout);
    } finally {
      copy?.close();
      coverage?.close();
    }
  },
});
