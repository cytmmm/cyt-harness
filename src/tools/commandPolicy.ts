import { resolve } from 'node:path';
import { z } from 'zod';
import type { ToolContext } from './buildTool.js';
import { findQuery } from './findQuery.js';
import { workspacePath } from './workspace.js';

const argument = z.string().refine(value => !value.includes('\0'), '参数不能含空字符');
export const commandSchema = z.strictObject({ command: z.string().min(1).pipe(argument), args: z.array(argument).optional() });
export const commandList = z.array(z.array(argument).min(1));
export const commandMode = z.enum(['strict', 'auto', 'trusted']);
export const defaultCommands = [['node', '--version']] as const;

export function modeOf(ctx: ToolContext) {
  return commandMode.parse(ctx.commandMode ?? (ctx.commands === undefined ? 'auto' : 'strict'));
}

export function canQueryFind(ctx: ToolContext) {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return false;
  const delivery = ctx.delivery;
  if (delivery && [delivery.goal, ...delivery.additions].some(text =>
    /(?:不要|禁止|不允许|别)(?:执行|运行)(?:任何)?(?:命令|脚本|find)|只(?:允许|能)?用.{0,12}文件工具|do not run commands/i.test(text))) return false;
  return modeOf(ctx) !== 'strict' || !!ctx.commands?.some(argv => argv[0] === 'find' &&
    findQuery(argv.slice(1), ctx.workspace ?? ctx.runtime?.root ?? process.cwd()));
}

export function describeCommands(ctx: ToolContext) {
  const mode = modeOf(ctx);
  if (ctx.delivery?.required.readOnly) {
    const available = ctx.commands?.filter(argv => ctx.delivery?.explicitlyRequested(argv) ||
      (argv[0] === 'find' && canQueryFind(ctx) && findQuery(argv.slice(1), ctx.workspace ?? ctx.runtime?.root ?? process.cwd())));
    return '只读任务。' + (mode !== 'strict' && canQueryFind(ctx) ?
      '允许 find 查询工作区相对路径，支持 -name、-type、-maxdepth 等，跳过私密隐藏项，禁止跟随链接、执行或写入。' : '') +
      (available?.length ? '允许的完整命令 ' + JSON.stringify(available) : '');
  }
  const allowed = JSON.stringify(ctx.commands ?? defaultCommands);
  if (mode === 'strict') return '严格模式，仅允许完整命令 ' + allowed;
  return mode + ' 模式。工作区内的 pwd、ls、只读 find 查询和常用 git status 可直接执行，其他命令按需请求授权。' +
    (mode === 'trusted' ? '项目构建、测试和本地脚本可直接运行。' : '') +
    (ctx.buildImage ? '常用构建和测试在临时容器内运行。' : '') + ' 预授权命令 ' + allowed;
}

function isBuild(argv: string[]) {
  return ['npm', 'pnpm', 'yarn', 'bun'].includes(argv[0]!) &&
    [['test'], ['run', 'test'], ['run', 'build'], ['run', 'lint'], ['run', 'typecheck']]
      .some(parts => parts.length === argv.length - 1 && parts.every((part, i) => argv[i + 1] === part)) ||
    (argv.length === 2 && argv[0] === 'node' && argv[1] === '--test');
}

function lowRisk(command: string, args: string[], workspace: string) {
  if (command === 'node' && args.length === 1 && ['-v', '--version'].includes(args[0]!)) return true;
  if (process.platform === 'win32') return false;
  if (command === 'pwd') return !args.length;
  if (command === 'ls') return args.every(arg => {
    if (arg.startsWith('-')) return /^-[alhAtSr1]+$/.test(arg);
    workspacePath(arg, workspace);
    return true;
  });
  return command === 'git' && args[0] === 'status' && args.slice(1).every(arg =>
    ['-s', '-b', '-sb', '--short', '--branch', '--porcelain', '--porcelain=v1', '--porcelain=v2'].includes(arg));
}

function localScript(command: string, args: string[], workspace: string) {
  const path = args[0];
  if (!path || path.startsWith('-')) return false;
  const script = command === 'node' && /\.(?:[cm]?js|ts)$/.test(path) ||
    ['python', 'python3'].includes(command) && path.endsWith('.py');
  if (script) workspacePath(path, workspace);
  return script;
}

export type Launch = { program: string; args: string[]; workspace: string; findQuery?: boolean };
type Plan = Launch & { reason?: string; mode: z.infer<typeof commandMode> };

export function planCommand(raw: unknown, ctx: ToolContext): Plan {
  const { command, args = [] } = commandSchema.parse(raw);
  const mode = modeOf(ctx);
  const workspace = resolve(ctx.workspace ?? ctx.runtime?.root ?? process.cwd());
  const argv = [command, ...args];
  const plan = { mode, workspace, program: command === 'node' ? process.execPath : command, args };
  const listed = (ctx.commands ?? defaultCommands).some(entry =>
    entry.length === argv.length && entry.every((part, i) => part === argv[i]));
  if (mode === 'strict' && !listed) throw new Error('严格模式下命令或参数未获授权，请检查 HARNESS_COMMANDS');
  if (command === 'find' && canQueryFind(ctx)) {
    const query = findQuery(args, workspace);
    if (query) return { ...plan, program: '/usr/bin/find', args: query, findQuery: true };
  }
  if (mode === 'strict') return plan;
  if (lowRisk(command, args, workspace)) {
    // Pin system tools so a workspace executable on PATH cannot shadow a read-only command.
    if (command === 'git') return { ...plan, program: '/usr/bin/git',
      args: ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...args, '--ignore-submodules=all'] };
    if (command === 'pwd' || command === 'ls') return { ...plan, program: '/bin/' + command };
    return plan;
  }
  const build = isBuild(argv);
  if (build && ctx.buildImage) {
    const image = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]*$/, 'HARNESS_BUILD_IMAGE 无效').parse(ctx.buildImage);
    if (workspace.includes(',') || workspace.includes('"')) throw new Error('容器挂载路径不支持逗号或双引号');
    return { ...plan, program: 'docker', args: [
      'run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
      '--security-opt=no-new-privileges', '--tmpfs', '/tmp:exec',
      '--mount', 'type=bind,source=' + workspace + ',target=/source,readonly',
      '--env', 'HOME=/tmp', '--entrypoint', '/bin/sh', image, '-ec',
      'mkdir /tmp/project && cp -R /source/. /tmp/project/ && cd /tmp/project && exec "$@"', 'build', ...argv,
    ] };
  }
  if (listed || (mode === 'trusted' && (build || localScript(command, args, workspace)))) return plan;
  return { ...plan, reason: build
    ? '未配置构建容器，将在本机运行项目脚本，可读写本机文件。'
    : '将以当前用户权限在本机运行，可访问工作区外的文件。' };
}

export function processOptions(workspace: string) {
  return { cwd: workspace, shell: false, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } };
}

// Launch exactly the argv reviewed by the user, once. Later hooks cannot swap it.
const launches = new WeakMap<ToolContext, Launch>();
export function takeCommand(context: ToolContext) {
  context.signal?.throwIfAborted();
  const launch = launches.get(context);
  if (!launch) throw new Error('命令缺少执行授权');
  launches.delete(context);
  return launch;
}

export function authorizeLaunch(context: ToolContext, plan: Launch) {
  launches.set(context, plan);
}
