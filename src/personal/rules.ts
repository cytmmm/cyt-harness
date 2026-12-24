import { checkKind } from '../agent/checks.js';
import { posix } from 'node:path';
import type { ToolContext } from '../tools/buildTool.js';
import type { Candidate } from './profile.js';

export function checkWrite(name: string, input: unknown, ctx: ToolContext) {
  if (!['writeFile', 'editFile'].includes(name)) return;
  const raw = (input as { path?: unknown })?.path;
  if (typeof raw !== 'string') return;
  const normalize = (s: string) => posix.normalize(s.replaceAll('\\', '/')).normalize('NFC').toLowerCase();
  const path = normalize(raw);
  for (const rule of ctx.profile?.active() ?? []) {
    const target = normalize(rule.value);
    if (rule.kind === 'denyWrite' && (path === target || path.startsWith(target + '/'))) {
      throw new Error('规则禁止写入 · ' + rule.id.slice(0, 8) + ' · ' + raw);
    }
  }
}

export function allowedTests(context: ToolContext) {
  return (context.commands ?? []).filter(argv =>
    argv.every(arg => !/\s/.test(arg)) && checkKind(argv) === 'test');
}

export function testCommand(rule: Pick<Candidate, 'value'>, context: ToolContext) {
  const allowed = allowedTests(context);
  const matches = rule.value ? allowed.filter(argv => argv.join(' ') === rule.value) : allowed;
  if (matches.length !== 1) throw new Error('测试规则需要在 HARNESS_COMMANDS 中指定唯一的测试命令');
  return [...matches[0]!];
}

export async function verifyChanges(context: ToolContext) {
  if (context.delivery?.required.skipTests) return;
  const rule = context.profile?.active().findLast(item => item.kind === 'test');
  if (!rule) return;
  const argv = testCommand(rule, context);
  if (context.delivery && !context.delivery.permitsCommand(argv)) {
    context.notify?.('本次任务限定了检查命令，已跳过项目默认测试');
    return;
  }
  const [command, ...args] = argv;
  const { executeCommand } = await import('../tools/executeCommand.js');
  // A parallel worker can run the confirmed verification hook without exposing a shell tool to the model.
  const verify = context.allowTestCommand && context.allowedTools
    ? { ...context, allowedTools: [...context.allowedTools, 'executeCommand'] } : context;
  await executeCommand.execute({ command, args }, verify);
  context.notify?.('测试通过 · ' + [command, ...args].join(' '));
}
