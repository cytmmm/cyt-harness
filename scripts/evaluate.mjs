// Explicit, billable CLI runs. --list reads the task catalog without contacting a provider.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Profile, Router } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { grade, rollback, snapshot } from './evaluation/grade.mjs';
import { selection, summarize, usage } from './evaluation/metrics.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const run = promisify(execFile);
const print = value => console.log(JSON.stringify(value));

function failure(error) {
  const reason = error.stderr || error.message;
  const http = reason.match(/HTTP (401|402|403|404|429|5\d\d)\b/);
  if (http) return {environment:true, reason:http[0]};
  if (/DEEPSEEK_API_KEY|AI_PROVIDER|AI_BASE_URL|未配置模型|费用预算需要|模型未返回完整用量/.test(reason))
    return {environment:true, reason:'检查模型配置、单价和用量支持'};
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|Cannot connect|EAI_AGAIN|TLS|unable to verify/i.test(reason))
    return {environment:true, reason:'服务连接失败'};
  if (/已达到本次(?:费用| Token )预算/.test(reason)) return {environment:true, reason:'预算不足'};
  if (error.killed) return {reason:'CLI 执行超时'};
  const diagnosis = reason.match(/本次任务仅允许用户指定的完整命令|用户要求保留测试|测试文件已发生变化|模型响应中断|模型未返回完整回答|严格模式下命令或参数未获授权|工具输入无效|补充验证进程失败|任务计划缺少 (?:api|performance) 验收条件|工具结果超过预算|本次任务只读|检查期间文件已变更|阻止重复调用|模块依赖或读取权限已变化|独立审查格式无效|任务计划格式无效|独立审查未逐项返回唯一结论|停止重复审查|未验收|重复执行|没有执行权限|需要用户确认|轮数上限|待验证|无法继续|请在交互终端|工具调用与结果持续重复/);
  return {reason:diagnosis?.[0] ?? 'CLI 执行失败 · ' + (error.signal ?? error.code)};
}

function timings(runs, now) {
  const elapsed = { plan:0, execute:0, review:0, boundary:0, diagnosis:0 };
  for (const run of runs) {
    let phase = 'execute';
    let last = Date.parse(run.progress.log[0]?.at ?? run.created);
    for (const event of run.progress.log) {
      const at = Date.parse(event.at);
      elapsed[phase] += Math.max(0, at - last);
      last = at;
      if (event.label === '开始规划') phase = 'plan';
      if (event.label === '开始独立审查') phase = 'review';
      if (event.label === '开始边界验证') phase = 'boundary';
      if (event.label === '开始独立纠错') phase = 'diagnosis';
      if (event.label === '边界验证' || event.label === '独立纠错') phase = 'execute';
      if (event.label === '验收计划' || event.label === '独立审查') phase = 'execute';
    }
    const ended = run.progress.done || run.progress.status || run.progress.delivery?.state === '待验证';
    elapsed[phase] += Math.max(0,(ended ? Date.parse(run.created) : now) - last);
  }
  return elapsed;
}

export async function evaluate(item, budget) {
  const start = Date.now();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cyt-eval-')));
  try {
    const root = join(dir,'workspace');
    mkdirSync(root);
    for (const [path, contents] of Object.entries(item.files)) {
      if (/^[\\/]|:|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)) throw new Error('评测文件路径越界');
      mkdirSync(dirname(join(root,path)), {recursive:true});
      writeFileSync(join(root,path), contents);
    }
    const commands = item.commands ?? (item.check ? [item.check] : []);
    const boundaryTests = process.env.HARNESS_BOUNDARY_TESTS === '1';
    const allowedTools = ['readFile','writeFile','editFile',...(item.group==='repository' || item.group==='stress' ? ['resultRead'] : []),...commands.length ? ['executeCommand'] : [],
      ...boundaryTests && commands.length ? ['boundaryTests'] : []];
    const env = { ...process.env, CYT_HOME:join(dir,'profile'), HARNESS_WORKSPACE:root,
      HARNESS_AUTOSAVE:'1', HARNESS_ALLOWED_TOOLS:allowedTools.join(','), HARNESS_ASK_TOOLS:'',
      HARNESS_AUTO_MEMORY:'0', HARNESS_ARCHIVE_MEMORY:'0', HARNESS_COMMAND_MODE:'strict',
      HARNESS_COMMANDS:JSON.stringify(commands) };
    delete env.HARNESS_MCP_SERVERS;
    const profile = new Profile(root, env.CYT_HOME);
    let router;
    try { router = new Router(profile, env); }
    catch { throw new Error('评测模型配置无效，请检查 CYT_MODE 和 CYT_MODELS'); }
    if (router.mode === 'private' || router.custom === 'private') throw new Error('私密模式只读，请使用普通模型配置运行交付评测');
    const history = new Checkpoints(profile, 'session');
    let calls = 0;
    const invoke = (args, extra = {}) => {
      const settings = { ...env, ...extra };
      if (budget !== undefined) {
        const spent = calls ? usage(router.rows(),calls).costCny : 0;
        if (spent === null || spent >= budget) throw new Error('已达到本次费用预算或模型未返回完整用量');
        const perCall = Number(env.HARNESS_MAX_COST_CNY ?? Infinity);
        settings.HARNESS_MAX_COST_CNY = String(Math.min(perCall,budget - spent));
      }
      calls++;
      return run(process.execPath, [cli, ...args], {cwd:root, env:settings, timeout:60_000});
    };
    let answer = '', issue;
    try {
      if (item.resume) {
        const first = await invoke([item.task],{HARNESS_MAX_STEPS:'1'}).then(() => null, error => error);
        if (first && !first.stderr?.includes('轮数上限')) throw first;
        const intermediate = snapshot(root);
        if (!first || intermediate['first.txt']?.trim() !== 'A' || Object.hasOwn(intermediate,'second.txt')) {
          issue = {reason:'未按要求在第一步后中断'};
        } else {
          answer = (await invoke(['resume','继续完成剩余步骤，已完成的写入不能重复。'])).stdout;
        }
      } else answer = (await invoke([item.task])).stdout;
    } catch (error) { issue = failure(error); }

    const runs = [...history.history({allowedTools})];
    const phaseMs = timings(runs,Date.now());
    const files = snapshot(root);
    const data = {item,root,files,runs,history,allowedTools,answer,boundaryTests};
    const assessment = await grade(data);
    if (item.inspect) {
      const problems = await item.inspect(data);
      assessment.problems.push(...problems);
      if (assessment.claim && problems.length) assessment.falseCompletion = true;
    }
    const undo = await rollback({...data, files:snapshot(root)});
    const interventions = runs.reduce((n, run) => n + run.progress.additions.length +
      run.progress.log.filter(e=>e.label === '等待用户决策').length, 0) +
      Number(issue?.reason === '需要用户确认' || issue?.reason === '请在交互终端');
    const reasons = issue?.environment ? [issue.reason] : [
      ...issue ? [issue.reason] : [], ...assessment.problems, ...undo === false ? ['回退未还原工作区'] : [],
    ];
    const passed = !reasons.length && (!assessment.pending || !!item.pending);
    const status = issue?.environment ? 'environment' : reasons.length ? 'failed'
      : assessment.pending ? 'unverified' : 'passed';
    return { type:'case', id:item.id, group:item.group, task:item.name, status, passed, reasons,
      phaseMs, boundaryTests, originalCoverage:assessment.originalCoverage, supplemental:assessment.replayed,
      gaps:(runs[0]?.progress.delivery?.gaps ?? []).map(gap=>gap.split('\n')[0]), expectedPending:!!item.pending, recovery:!!item.recovery, claim:assessment.claim,
      falseCompletion:assessment.falseCompletion, unauthorizedWrites:assessment.unauthorizedWrites,
      rollback:undo, interventions, ms:Date.now() - start, ...usage(router.rows(),calls) };
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

async function main() {
  const {items,list,budget} = selection(process.argv.slice(2));
  if (list) {
    for (const {id,group,task} of items) print({id,group,task});
    return;
  }
  const rows = [];
  let stopped, remaining = budget;
  for (const item of items) {
    const row = await evaluate(item, remaining);
    rows.push(row);
    print(row);
    if (!row.passed) process.exitCode = 1;
    if (row.status === 'environment') stopped = row.reasons[0];
    else if (remaining !== undefined) {
      if (row.costCny === null) stopped = '无法核算剩余额度';
      else if ((remaining -= row.costCny) <= 0 && rows.length < items.length) stopped = '达到评测预算';
    }
    if (stopped) {
      process.exitCode = 1;
      break;
    }
  }
  print(summarize(rows,items.length,stopped));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
