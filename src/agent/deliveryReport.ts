import { z } from 'zod';
import { contract, assessment, review } from './contract.js';
import { reproduction, scenarioLines } from './reproduction.js';
import { criteria } from './intent.js';
import { examples } from './boundaries.js';

const attempt = z.object({
  argv: z.array(z.string()), passed: z.boolean(), writes: z.int().nonnegative(),
  round: z.int().positive().optional(), revision: z.int().nonnegative().optional(),
  digest: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  result: z.enum(['passed','failed','empty','changed','timeout']).optional(),
  exitCode: z.int().optional(),
});
export type Attempt = z.infer<typeof attempt>;

const writeReceipt = z.object({
  path: z.string(), action: z.enum(['create','edit','delete']),
  mode: z.enum(['create','overwrite','append','editFile','command']).optional(),
  round: z.int().positive().optional(),
});
export type WriteReceipt = z.infer<typeof writeReceipt>;
const scriptReceipt = z.object({
  program: z.enum(['node','python','python3']), script: z.string(), paths: z.array(z.string()),
  overlapping: z.boolean(), round: z.int().positive().optional(),
});
const supplement = examples.extend({ path:z.string(), argv:z.array(z.string()), passed:z.boolean(), current:z.boolean(),
  lines:z.array(z.int().positive()), issue:z.string() });
export const report = z.object({
  reproduction: reproduction.optional(),
  supplements:z.array(supplement).optional(),
  scripts: z.array(scriptReceipt).optional(),
  checkHistory: z.array(attempt).optional(),
  writes: z.array(writeReceipt).optional(), tools: z.array(z.string()).optional(),
  state: z.enum(['执行中','等待确认','待验证','完成','失败','中断']).optional(),
  contract: contract.optional(), assessment: z.array(assessment).optional(), review: review.optional(),
  additions: z.array(z.string()).optional(),
  evidence: z.array(z.object({
    argv: z.array(z.string()), current: z.boolean(), passed: z.boolean(),
    matches: z.array(z.object({ path: z.string(), lines: z.array(z.int().positive()) })),
  })).optional(),
  gaps: z.array(z.string()).default([]),
  outcome: z.enum(['unverified','verified','written','blocked','answer']).optional(),
  unresolvedTools: z.array(z.string()).optional(),
  pendingChecks: z.array(z.array(z.string())).default([]), impact: z.array(z.string()).default([]),
  goal: z.string(), criteria, stage: z.string(), files: z.array(z.string()), checks: z.array(z.string()),
  missing: z.array(z.string()), recoveries: z.number(), verified: z.boolean(), plan: z.array(z.string()),
});
export type Report = z.infer<typeof report>;
export type Supplement = z.infer<typeof supplement>;
export type ScriptReceipt = z.infer<typeof scriptReceipt>;

function attempts(r: Report) {
  const failed = new Map<string, number>();
  const labels = { passed: '通过', failed: '失败', changed: '检查期间有改动', empty: '未发现有效测试', timeout: '超时' };
  return (r.checkHistory ?? []).map((item, index) => {
    const key = JSON.stringify(item.argv);
    const prior = failed.get(key);
    const valid = item.passed && item.result !== 'changed';
    const result = item.result ? labels[item.result] : item.passed ? '通过' : '失败';
    if (valid) failed.delete(key);
    else failed.set(key, index + 1);
    return ['检查 #' + (index + 1), item.argv.join(' '), item.round && '第 ' + item.round + ' 轮',
      '累计写入 ' + item.writes + ' 次', result, item.exitCode ? '退出码 ' + item.exitCode : '',
      valid && prior && '复验 #' + prior + ' 通过', item.digest?.slice(0, 12)].filter(Boolean).join(' · ');
  });
}

export function formatReport(r: Report) {
  const details = r.contract ? ['目标 · ' + r.contract.goal,
    ...r.contract.constraints.map(s => '约束 · ' + s), ...r.contract.deliverables.map(s => '交付 · ' + s),
    ...(r.assessment?.map(row => [row.state, row.expect, row.reason, ...row.evidence].filter(Boolean).join(' · ')) ??
      r.contract.acceptance.map(item => '待验收 · ' + item.expect)),
    ...(r.review?.omissions.map(item => '遗漏 · ' + item) ?? [])] : [];
  return [r.stage + ' · ' + r.goal, ...details, ...(!r.evidence ? ['旧记录未保存检查与改动位置的关联'] : []), ...r.plan, '文件 · ' + (r.files.join('、') || '未记录写入'),
    ...(r.reproduction ? ['修复验收 · ' + r.reproduction.status, ...scenarioLines(r.reproduction)] : []),
    ...attempts(r), ...r.checks, ...r.gaps.map(item => '待验证 · ' + item), ...r.impact, ...r.missing.map(reason => '待核对 · ' + reason),
    '调整策略 ' + r.recoveries + ' 次'].join('\n');
}
