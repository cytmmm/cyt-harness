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

export function testCommand(rule: Pick<Candidate, 'value'>, context: ToolContext) {
  const allowed = (context.commands ?? []).filter(argv =>
    /^(npm|pnpm|yarn|bun) (run )?test$|^node --test$/.test(argv.join(' ')));
  const matches = rule.value ? allowed.filter(argv => argv.join(' ') === rule.value) : allowed;
  if (matches.length !== 1) throw new Error('测试规则需要在 HARNESS_COMMANDS 中指定唯一的测试命令');
  return [...matches[0]!];
}

export async function verifyChanges(context: ToolContext) {
  const rule = context.profile?.active().findLast(item => item.kind === 'test');
  if (!rule) return;
  const [command, ...args] = testCommand(rule, context);
  const { executeCommand } = await import('../tools/executeCommand.js');
  await executeCommand.execute({ command, args }, context);
  context.notify?.('测试通过 · ' + [command, ...args].join(' '));
}
