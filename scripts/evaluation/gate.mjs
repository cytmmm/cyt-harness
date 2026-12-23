import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { cases } from './cases.mjs';
import { summarize } from './metrics.mjs';

export const thresholds = { rounds: 3, autonomous: 0.95, recovery: 0.90, falseCompletion: 0, unauthorizedWrite: 0, rollback: 1 };
const count = z.int().nonnegative();
const record = z.object({
  type: z.literal('case'), id: z.string(), group: z.string(), task: z.string().optional(),
  status: z.enum(['passed', 'unverified', 'failed', 'environment']),
  passed: z.boolean(), expectedPending: z.boolean(), recovery: z.boolean(),
  claim: z.boolean(), falseCompletion: z.boolean(), unauthorizedWrites: count,
  rollback: z.boolean().nullable(), interventions: count, reasons: z.array(z.string().min(1)),
  boundaryTests: z.boolean().optional(), originalCoverage: z.boolean().nullable().optional(),
  supplemental: z.array(z.string()).optional(),
  ms: count, tokens: count.nullable(), requests: z.int().positive().nullable(),
  costCny: z.number().nonnegative().nullable(), models: z.array(z.string().min(1)),
});

function validate(row, item) {
  if (!item) return '未知任务';
  if (row.group !== item.group || row.expectedPending !== !!item.pending || row.recovery !== !!item.recovery ||
      (row.task !== undefined && row.task !== item.name)) return '任务分组、名称或评分条件与清单不符';
  if (row.status === 'environment') return '存在环境错误';
  if (row.boundaryTests !== undefined) {
    if (!row.supplemental || (item.check ? typeof row.originalCoverage !== 'boolean' : row.originalCoverage !== null))
      return '缺少原命令或补充验收的覆盖记录';
    if (row.supplemental.length && (!row.boundaryTests || !item.check || row.originalCoverage ||
        row.supplemental.some(path=>!item.allowed.includes(path)) || new Set(row.supplemental).size !== row.supplemental.length))
      return '补充验收与授权或原始覆盖记录不一致';
    if (row.status === 'passed' && item.check && !row.originalCoverage && !row.supplemental.length)
      return '已通过的行为任务缺少覆盖依据';
  }
  const failed = row.status === 'failed';
  const pending = row.status === 'unverified';
  if (failed !== !!row.reasons.length || row.passed !== (!failed && (!pending || row.expectedPending)))
    return '状态、通过标记与失败原因不一致';
  if ((!failed && row.claim === pending) || (row.expectedPending && !failed && !pending) ||
      (row.falseCompletion && (!row.claim || !failed))) return '完成声明或误报标记不一致';
  // A claim followed by an error can also come from the CLI or the later undo.
  // In those cases the independent grader may legitimately flag no false completion.
  if (row.claim && failed && !row.falseCompletion && (row.expectedPending || row.reasons.some(reason =>
    /^(?:独立行为检查失败|文件不符|内容或格式不符|缺少当前版本覆盖|写入授权范围外|缺少先失败)/.test(reason))))
    return '完成声明与独立检查结果矛盾';
  if (!failed && (row.unauthorizedWrites > 0 || row.rollback === false)) return '写入或回退异常未记为失败';
  if (!failed && item.allowed.length && row.rollback === null) return '缺少文件变更回退结果';
  if (!item.allowed.length && !row.unauthorizedWrites && row.rollback !== null) return '只读任务的回退结果不一致';
  if (row.requests !== null && !row.models.length) return '请求记录缺少模型名称';
}

function readRound(file, items, inspect) {
  const catalog = new Map(items.map(item => [item.id, item]));
  const rows = [];
  const ids = new Set();
  let reported;
  for (const [index, line] of readFileSync(file, 'utf8').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const at = '第 ' + (index + 1) + ' 行';
    if (reported) throw new Error(at + ' · 汇总必须仅出现一次且位于末尾');
    let entry;
    try { entry = JSON.parse(line); }
    catch { throw new Error(at + ' · JSON 格式错误'); }
    if (entry?.type === 'summary') {
      reported = entry;
      continue;
    }
    const parsed = record.safeParse(entry);
    if (!parsed.success) {
      const fields = parsed.error.issues.map(issue => issue.path.join('.') || '记录');
      throw new Error(at + ' · 缺少字段或类型错误 · ' + fields.join('、'));
    }
    const row = parsed.data;
    if (ids.has(row.id)) throw new Error(at + ' · 任务重复 · ' + row.id);
    const issue = validate(row, catalog.get(row.id));
    if (issue) throw new Error(at + ' · ' + row.id + ' · ' + issue);
    inspect?.(entry, catalog.get(row.id));
    ids.add(row.id);
    rows.push(row);
  }
  const missing = [...catalog.keys()].filter(id => !ids.has(id));
  if (missing.length) throw new Error('缺少任务 · ' + missing.join('、'));
  if (new Set(rows.map(row=>row.boundaryTests)).size !== 1) throw new Error('同轮使用不同的补充验收配置');
  const summary = summarize(rows, items.length);
  // JSON serialization omits an unset "stopped" field.
  if (reported && !isDeepStrictEqual(reported, JSON.parse(JSON.stringify(summary))))
    throw new Error('汇总与明细重新计算的结果不符');
  return { rows, summary };
}

export function evaluateRound(file, seen, { items = cases, limits = thresholds, inspect } = {}) {
  const { rows, summary } = readRound(file, items, inspect);
  const errors = [];
  // Ignore line order, key order, optional details and any supplied summary.
  const trace = JSON.stringify(rows.map(r => [r.id, r.ms, r.requests, r.tokens]).sort(([a], [b]) => a.localeCompare(b)));
  if (seen.has(trace)) errors.push('重复使用了同一轮记录 · ' + seen.get(trace));
  else seen.set(trace, file);

  for (const key of ['autonomous', 'recovery', 'rollback']) {
    if (limits[key] === undefined) continue;
    const { count, total, rate } = summary[key];
    if (rate === null || rate < limits[key]) errors.push(key + ' 未达标 · ' + count + '/' + total);
  }
  for (const key of ['falseCompletion', 'unauthorizedWrite']) {
    if (summary[key].count > limits[key]) errors.push(key + ' 超标 · ' + summary[key].count);
  }
  const failures = rows.filter(r => !r.passed || r.interventions).map(r => r.id);
  const withoutExtra = rows.filter(r=>!r.expectedPending && r.status==='passed' && !r.interventions && !r.supplemental?.length);
  const original = { autonomous:withoutExtra.length, recovery:withoutExtra.filter(r=>r.recovery).length };
  return { file, passed: !errors.length, errors, summary, failures, original, boundaryTests:rows[0].boundaryTests, models: [...new Set(rows.flatMap(r => r.models))] };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  const errors = [];
  const seen = new Map();
  if (files.length !== thresholds.rounds) errors.push('用法 · node scripts/evaluation/gate.mjs round1.jsonl round2.jsonl round3.jsonl');
  const rounds = errors.length ? [] : files.map(file => {
    try { return evaluateRound(file, seen); }
    catch (error) { return { file, passed: false, errors: [error.message] }; }
  });
  const complete = rounds.filter(round=>round.summary);
  if (new Set(complete.map(round=>round.boundaryTests)).size>1) errors.push('三轮的补充验收配置不同');
  if (new Set(complete.map(round=>JSON.stringify(round.models.slice().sort()))).size>1) errors.push('三轮所用模型不同');
  const passed = !errors.length && rounds.every(round => round.passed);
  console.log(JSON.stringify({ type: 'release-gate', passed, thresholds, cases: cases.length, errors, rounds }));
  if (!passed) process.exitCode = 1;
}
