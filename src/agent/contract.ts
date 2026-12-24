import { z } from 'zod';
import type { Criteria } from './intent.js';
import { mergeCoverage, type PartialMatch } from './coverage.js';
import { sourceFile, testFile } from './evidence.js';
import { preserveTests, withoutPreservation } from './taskScope.js';
import { measurement, response } from './observations.js';

const label = z.string().trim().min(1);
const relative = label.refine(path => !/^(?:\/|[A-Za-z]:)|(?:^|\/)\.|\\|[\x00-\x1f]/.test(path), '请使用工作区相对路径');
export const requirement = z.strictObject({
  kind: z.enum(['file','preserve','behavior','api','performance','script','test','build','lint','typecheck']),
  expect: label, paths: z.array(relative),
});
export const contract = z.strictObject({
  goal: label, constraints: z.array(label), deliverables: z.array(label).min(1),
  acceptance: z.array(requirement).min(1),
  steps: z.array(z.strictObject({ task: label, dependsOn: z.array(z.int().positive()) })).min(1),
}).refine(plan => plan.steps.every((step, i) => step.dependsOn.every(n => n <= i)),
  '步骤只能依赖排在前面的步骤，编号从 1 开始');
export type Contract = z.infer<typeof contract>;

export const finding = z.strictObject({
  item: z.int().positive(), verdict: z.enum(['pass','fix','unknown']),
  reason: label, files: z.array(relative), checks: z.array(z.int().positive()), observation: z.string(),
});
export const review = z.strictObject({
  findings: z.array(finding), omissions: z.array(label),
});
export type Review = z.infer<typeof review>;
export const assessment = z.object({
  expect: label, state: z.enum(['已通过','已写入','待验证','需修正']),
  evidence: z.array(z.string()), reason: z.string(),
});
export type Assessment = z.infer<typeof assessment>;
export type Proof = {
  kind: 'test' | 'build' | 'lint' | 'typecheck'; argv: string[]; passed: boolean; current: boolean; output: string;
  matches: { path: string; lines: number[] }[];
  tests?: { path: string }[];
  partial?: PartialMatch[];
  supplements?: {path:string;lines:number[];current:boolean;passed:boolean}[];
};

const metric = /(?:低于|小于|少于|不超过|至少|[<>≤≥])\s*\d+(?:\.\d+)?\s*(?:ms|毫秒|秒|qps|rps)|性能|耗时|延迟|吞吐|加速|内存占用|百分位|p(?:50|90|95|99)\b|latency|throughput|performance|benchmark/i;
const endpoint = /(?:HTTP|REST|网络|服务端|后端|请求|响应)接口|(?:HTTP|API|请求|服务|路由)\s*端点|端点\s*(?:\/|返回|响应|状态码)|(?<![\w./-])(?:endpoint|http)\b(?![./-])|(?:GET|POST|PATCH|PUT|DELETE)\s+\/|接口.{0,10}(?:路径|返回|状态码|请求|响应)/i;
export function complexTask(goal: string, criteria: Criteria) {
  if (criteria.readOnly || !criteria.change) return false;
  // A link destination is data inside the document, not a second deliverable.
  goal = withoutPreservation(goal).replace(/(?:仅|只)?修改[^，。；,;\n]{0,16}(?:链接|网址|引用地址|跳转地址)\s*(?:改为|改成|指向|更新为|到)\s*[^，。；,;\s]+/g,'链接内容');
  const names = goal.match(/[\w/-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|py|go|rs|md|txt|css|html|json|toml|ini|csv|ya?ml|java)\b/gi) ?? [];
  const independentChanges = goal.split(/[,，；;。\n]|以及|并且|然后|\band\b/i)
    .filter(clause => !/^\s*(?:应|需要|要求|预期|希望)(?:能)?实现/.test(clause))
    .filter(clause => /修复|修改|实现|新增|增加|添加|更新|新建|创建|补充|补齐|优化|改造|编写|删除|调整|\b(?:add|update|create|fix|implement)\b/i.test(clause));
  return new Set(names.filter(path => !testFile(path))).size > 1 ||
    criteria.checks.length > 1 || /接口|\bAPI\b/.test(goal) || metric.test(goal) || endpoint.test(goal) ||
    /跨(?:模块|文件|目录)|多(?:模块|文件|阶段)|重构|迁移|端到端|兼容|全项目|整个项目|完整实现|验收条件|按.{0,10}方案|refactor|migrat(?:e|ion)|multi.file/i.test(goal) ||
    independentChanges.length > 1 || /(?:同时|并|另外|和)\s*(?:同步)?(?:修复|修改|实现|新增|增加|添加|更新|新建|创建|补充|补齐|优化|改造|编写|删除|调整|add\b|update\b|create\b|fix\b|implement\b)/i.test(goal);
}

export function validateContract(plan: Contract, goal: string) {
  for (const [pattern, kind] of [[metric, 'performance'], [endpoint, 'api']] as const) {
    if (pattern.test(goal) && !plan.acceptance.some(item => item.kind === kind) &&
        !/只改文档|仅.*文档|文档|README|注释|排版/i.test(goal)) {
      throw new Error('任务计划缺少 ' + kind + ' 验收条件');
    }
  }
  // A literal utility invocation is not proof of a test suite.
  const commands = scriptCommands(goal);
  if (commands.length===1 && !testReference.test(goal) && !/--test\b|pytest|unittest/i.test(goal)) {
    return {...plan, acceptance:plan.acceptance.map(item=>
      item.kind==='test' && !testReference.test(item.expect) &&
      (item.expect.includes(commands[0]!) || /执行.*脚本|运行.*脚本/.test(item.expect))
        ? {...item,kind:'script' as const} : item)};
  }
  return plan;
}

type ScriptProof = { program:string; script:string; paths:string[]; overlapping:boolean };
function scriptCommands(text:string) {
  return [...text.matchAll(/(?:^|[^\w./-])(node|python3?)\s+((?:\.\/)?[\w/-]+(?:\.[\w-]+)*\.(?:[cm]?js|py))(?![\w./-])/g)]
    .map(([,program,path])=>program+' '+path!.replace(/^\.\//,''));
}

export function stepLabels(plan: Contract) {
  return plan.steps.map(({ task, dependsOn }, i) =>
    (i + 1) + '. ' + task + (dependsOn.length ? '（依赖 ' + dependsOn.join('、') + '）' : ''));
}

const testReference = /测试|用例|\btests?\b/i;

// Generic preservation can only refer to one unambiguous, explicitly tested file.
function originalTest(request: string, expect: string, checks: Proof[], touched: ReadonlySet<string>) {
  if (!preserveTests(request) || !testReference.test(expect) || [...touched].some(testFile)) return;
  const named = (request + '\n' + expect).match(/[\w/-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|py|go)\b/gi) ?? [];
  if (named.some(testFile) || /\.[cm]?[jt]sx?\b|\.(?:py|go)\b/i.test(expect)) return;
  const candidates = new Set(checks.flatMap(check => check.tests?.map(test => test.path) ?? []));
  if (candidates.size === 1) return [...candidates][0];
}

// A reviewer can veto a change, but cannot manufacture a receipt or promote a stale one.
export function assess(plan: Contract, result: Review, paths: Set<string>, proofs: Proof[], touched: ReadonlySet<string> = paths, request = '', scripts: ScriptProof[] = []): Assessment[] {
  const rows = new Map(result.findings.map(row => [row.item, row]));
  if (rows.size !== plan.acceptance.length || rows.size !== result.findings.length ||
      plan.acceptance.some((_, i) => !rows.has(i + 1))) throw new Error('独立审查未逐项返回唯一结论');
  return plan.acceptance.map(({kind, expect, paths: required}, i) => {
    const row = rows.get(i + 1)!;
    const evidence: string[] = [];
    const pending = (reason: string): Assessment => ({ expect, state: '待验证', reason, evidence });
    if (row.verdict === 'fix') return { expect, state: '需修正', reason: row.reason, evidence };
    if (row.verdict === 'unknown') return pending(row.reason);
    const cited: Proof[] = [];
    for (const id of row.checks) {
      const receipt = proofs[id - 1];
      if (!receipt?.passed || !receipt.current) return pending('引用的检查不存在、未通过或已过期');
      cited.push(receipt);
      evidence.push(receipt.argv.join(' '));
    }
    if (kind === 'script') {
      const named = [...new Set(scriptCommands(request))];
      const desired = [...new Set(scriptCommands(expect))];
      const command = desired.length ? desired[0] : named.length===1 ? named[0] : undefined;
      if (!command || desired.length>1 || !named.includes(command) || cited.length) return pending('缺少唯一匹配的用户指定脚本');
      const receipts = scripts.filter(s=>s.program+' '+s.script.replace(/^\.\//,'')===command && !s.overlapping);
      if (!receipts.length || /一次|once\b/i.test(request) && (scripts.length!==1 || receipts.length!==1))
        return pending('脚本执行记录缺失、重复或与其他命令重叠');
      const targets = [...new Set([...required,...row.files])].filter(path=>path!==command.split(' ')[1]);
      if (targets.some(path=>!paths.has(path) || !receipts.some(s=>s.paths.includes(path)))) return pending('缺少脚本产生文件变化的证据');
      return {expect,state:'已通过',evidence:[command],reason:row.reason};
    }
    if (kind === 'test' || kind === 'build' || kind === 'lint' || kind === 'typecheck') {
      if (!cited.some(receipt => receipt.kind === kind)) return pending('缺少当次 ' + kind + ' 通过记录');
      return { expect, state: '已通过', evidence, reason: row.reason };
    }
    if (kind === 'preserve') {
      const names = new Set([...required, ...row.files]);
      const checks = proofs.filter(p => p.kind === 'test' && p.passed && p.current);
      if (!names.size) {
        const path = originalTest(request, expect, checks, touched);
        if (!path) return pending('缺少可唯一确认的原测试文件名');
        names.add(path);
      }
      for (const path of names) {
        if (touched.has(path)) return pending('任务期间写入了要求保留的文件 · ' + path);
        const checked = checks.find(p => p.tests?.some(t => t.path === path));
        if (!checked) return pending('缺少原测试文件的回读记录 · ' + path);
        evidence.push(path, checked.argv.join(' '));
      }
      return { expect, state: '已通过', evidence: [...new Set(evidence)], reason: row.reason };
    }
    if (!row.files.length || row.files.some(path => !paths.has(path)) ||
        required.some(path => !row.files.includes(path))) return pending('缺少与需求对应的实际文件差异');
    evidence.push(...row.files);
    if (kind === 'file') return { expect, state: '已写入', evidence, reason: row.reason };
    const tests = cited.filter(receipt => receipt.kind === 'test');
    const hits = tests.flatMap(t => t.matches);
    const combined = kind === 'behavior' ? [
      ...mergeCoverage(tests.flatMap(t => t.partial ?? [])),
      ...tests.flatMap(t => t.supplements ?? []).filter(s => s.current && s.passed),
    ] : [];
    const targets = row.files.filter(path => sourceFile(path) && !testFile(path));
    if (!targets.length) return pending('缺少执行到对应改动的测试记录');
    for (const path of targets) {
      if (hits.some(hit => hit.path === path && hit.lines.length)) continue;
      if (!combined.some(hit => hit.path === path && hit.lines.length))
        return pending('缺少执行到对应改动的测试记录 · ' + path);
      evidence.push('联合覆盖 · ' + path);
    }
    if (kind === 'api' || kind === 'performance') {
      const line = row.observation.trim();
      if (!line || /[\r\n]/.test(line) || !tests.some(r => r.matches.some(hit => targets.includes(hit.path) && hit.lines.length) &&
          r.output.split(/\r?\n/).some(s => s.trim() === line)))
        return pending('未找到审查所引用的原始测量或接口输出');
      const problem = kind === 'api' ? response(expect, line) : measurement(expect, line);
      if (problem) return pending(problem);
      evidence.push(line);
    }
    return { expect, state: '已通过', evidence, reason: row.reason };
  });
}
