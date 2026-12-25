import { z } from 'zod';
import { missingCases, observation, type Observation } from './scenarioResults.js';

const scenario = z.object({
  argv: z.array(z.string()), isolated: z.boolean(), before: observation, after: observation.optional(),
  linked: z.boolean().optional(), current: z.boolean().optional(),
});
export const reproduction = z.object({
  scenarios: z.array(scenario), reason: z.string().optional(),
  status: z.enum(['等待处理', '未能复现', '已修改，部分验证', '修复失败', '已修复并验证']),
  regressions: z.number(), resolved: z.number(),
});
type Scenario = z.infer<typeof scenario>;
type Summary = z.infer<typeof reproduction>;

function regressions(s: Scenario) {
  if (!s.current || !s.after || s.before.tests !== s.after.tests || s.before.environment !== s.after.environment) return 0;
  const failed = new Set(s.after.failed);
  return s.before.passed.filter(id => failed.has(id)).length;
}

function problem(s: Scenario) {
  if (s.before.status === 'failed' || s.before.status === 'unknown') return '原始基线缺少可核对的断言或用例';
  if (!s.after || !s.current) return '尚未在最新改动上重放';
  if (s.before.tests !== s.after.tests) return '测试文件或断言已变化';
  if (s.before.environment !== s.after.environment) return '运行环境已变化';
  if (s.after.status === 'unknown') return '无法确认原用例实际执行';
  const count = regressions(s);
  if (count) return '新增回归失败 ' + count + ' 项';
  if (s.after.status !== 'passed') return '重放仍失败';
  if (missingCases(s.before, s.after)) return '原用例被跳过、移除或未通过';
  if (s.before.status === 'assertion' && !s.linked) return '重放未关联到实现改动';
}

export function scenarioLines(summary: Summary) {
  return summary.scenarios.map(s => {
    const label = s.before.status === 'assertion' ? '原断言失败 ' + s.before.failed.length + ' 项' :
      s.before.status === 'passed' ? '原先通过' : '原始检查结果无法确认';
    return [s.argv.join(' '), label, problem(s) ?? '同场景通过', s.before.passed.length + ' 项回归对照'].join(' · ');
  });
}

export class Reproduction {
  private rows = new Map<string, Scenario>();
  reason?: string;

  restore(previous: Summary) {
    this.reason = previous.reason;
    for (const s of previous.scenarios) this.rows.set(JSON.stringify(s.argv), { argv: [...s.argv], isolated: s.isolated, before: structuredClone(s.before) });
  }
  invalidate() {
    for (const s of this.rows.values()) s.current = false;
  }
  has(argv: readonly string[]) { return this.rows.has(JSON.stringify(argv)); }
  isolated(argv: readonly string[]) { return this.rows.get(JSON.stringify(argv))?.isolated ?? false; }
  get pending() { return [...this.rows.values()].filter(s => !s.current).map(s => s.argv); }
  baseline(argv: string[], before: Observation, isolated: boolean) {
    // Keep inconclusive runs too. They retain their isolation requirement and
    // cannot disappear behind another command's successful replay.
    const key = JSON.stringify(argv);
    if (!this.rows.has(key)) this.rows.set(key, { argv: [...argv], isolated, before });
  }
  replay(argv: string[], after: Observation, linked: boolean, current: boolean) {
    const row = this.rows.get(JSON.stringify(argv));
    if (row) Object.assign(row, { after, linked, current });
  }
  get gaps() {
    const gaps: string[] = [];
    if (![...this.rows.values()].some(s => s.before.status === 'assertion'))
      gaps.push('未能复现 · ' + (this.reason ?? '缺少修改前可确认的失败断言'));
    else if (this.reason) gaps.push(this.reason);
    for (const s of this.rows.values()) {
      const issue = problem(s);
      if (issue) gaps.push(s.argv.join(' ') + ' · ' + issue);
    }
    return gaps;
  }
  summary(verified: boolean, waiting: boolean, failed: boolean): Summary {
    const scenarios = [...this.rows.values()];
    const reproduced = scenarios.filter(s => s.before.status === 'assertion');
    const failures = scenarios.reduce((sum, s) => sum + regressions(s), 0);
    const resolved = reproduced.filter(s => !problem(s)).length;
    const status = waiting ? '等待处理' : failed || failures || scenarios.some(s => s.current && s.after && ['failed','assertion'].includes(s.after.status))
      ? '修复失败' : !reproduced.length ? '未能复现' : verified && !this.gaps.length ? '已修复并验证' : '已修改，部分验证';
    return { status, scenarios: structuredClone(scenarios), reason: this.reason, resolved, regressions: failures };
  }
}
