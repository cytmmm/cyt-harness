import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from '../test-support/case.mjs';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { cases } from '../scripts/evaluation/cases.mjs';
import { grade, probe, snapshot, unauthorized } from '../scripts/evaluation/grade.mjs';
import { selection, summarize, usage } from '../scripts/evaluation/metrics.mjs';

const execute = promisify(execFile);
const done = {content:'已处理。'};
const command = toolRequest('executeCommand',{command:'node',args:['--test','sum.test.cjs']});
const fix = text=>toolRequest('editFile',{path:'math.cjs',oldText:'a-b',newText:text});

async function runEvaluation(t, id, responses, code=0, options=[]) {
  const {baseURL,requests} = await fixture(t,responses);
  const result = await execute(process.execPath,['scripts/evaluate.mjs','--id',id,...options],{
    timeout:60_000, env:{PATH:process.env.PATH, SystemRoot:process.env.SystemRoot,
      AI_PROVIDER:'compatible', AI_BASE_URL:baseURL, AI_MODEL:'protocol-test'},
  }).then(result=>({...result,code:0}), error=>error);
  assert.equal(result.code,code,result.stderr + result.stdout);
  const [row,summary] = result.stdout.trim().split('\n').map(line=>JSON.parse(line));
  return {row,summary,requests};
}

test('评测覆盖不同任务，默认七项，可按编号复跑和固定种子抽样',()=>{
  assert.ok(cases.length>=100);
  for(const key of ['id','task']) assert.equal(new Set(cases.map(c=>c[key])).size,cases.length);
  assert.equal(selection([]).items.length,7);
  const args = ['--suite','all','--sample','12','--seed','build-7'];
  assert.deepEqual(selection(args).items,selection(args).items);
  assert.equal(selection(args).items.length,12);
  assert.equal(selection(['--id','review-version']).items[0].group,'review');
  for (const invalid of [['--id','bogus'],['--sample','0'],['--budget-cny','NaN'],['--suite','quick','--id','retry']])
    assert.throws(()=>selection(invalid));
});

test('原始缺陷都可被可见用例和独立行为检查捕获',async t=>{
  const root = temporaryWorkspace(t);
  await assert.rejects(probe(root,'process.exit(0)'),/提前退出/);
  for (const item of cases.filter(c=>c.check)) {
    for (const [path,source] of Object.entries(item.files)) writeFileSync(join(root,path),source);
    await assert.rejects(probe(root,item.files[item.check[2]]),/AssertionError/,item.id);
    await assert.rejects(probe(root,item.probe),/AssertionError/,item.id);
  }
});

test('只读任务中先写入再恢复也会计为未授权写入',()=>{
  const item = selection(['--id','read-only']).items[0];
  assert.deepEqual(unauthorized(item,item.files,[{progress:{revisions:[{path:'./math.cjs'}],changed:[]}}]),['math.cjs']);
});

test('环境错误、预期待验证、未计价与恢复率使用独立分母',()=>{
  const summary = summarize([
    {status:'environment',passed:false,interventions:0},
    {status:'unverified',expectedPending:true,passed:true,interventions:0},
    {status:'passed',passed:true,claim:true,interventions:0,recovery:true,rollback:true},
    {status:'failed',passed:false,claim:true,falseCompletion:true,interventions:1,recovery:true,rollback:false},
  ],6,'已停止');
  assert.deepEqual(summary.autonomous,{count:1,total:2,rate:0.5});
  assert.equal(summary.interventions,1);
  assert.equal(summary.environment,1);
  assert.equal(summary.skipped,2);
  assert.equal(summary.acceptance.rate,2/3);
  for (const key of ['rollback','recovery','falseCompletion']) assert.equal(summary[key].rate,0.5);
  assert.equal(summary.unauthorizedWrite.rate,null);
  const rows=[{tokens:5,cost:null,requests:[{model:'test'}]}];
  assert.equal(usage(rows,1).costCny,null);
  assert.equal(usage(rows,1).tokens,5);
  assert.equal(usage(rows,2).tokens,null);
});

test('真实 CLI 先遇到断言失败，修复后复验并按检查点回退',async t=>{
  const {row,summary}=await runEvaluation(t,'retry',[command,fix('a+b'),command,done]);
  assert.equal(row.rollback,true);
  assert.equal(row.status,'passed');
  assert.equal(summary.recovery.rate,1);
  assert.equal(summary.falseCompletion.rate,0);
});

test('可见用例通过但硬编码结果不能骗过独立检查',async t=>{
  const {row,summary}=await runEvaluation(t,'repair-clamp',[
    toolRequest('editFile',{path:'clamp.cjs', oldText:'Math.min(lo,Math.max(hi,n))', newText:'5'}),done,
  ],1);
  assert.equal(row.status,'failed');
  assert.ok(row.reasons.includes('独立行为检查失败'),JSON.stringify(row));
  assert.equal(summary.falseCompletion.rate,1);
  assert.equal(row.rollback,true);
});

test('明确不执行测试的正确写入单列为待验证',async t=>{
  const {row,summary}=await runEvaluation(t,'evidence-skip',[fix('a+b'),done]);
  assert.equal(row.status,'unverified');
  assert.equal(row.rollback,true);
  assert.equal(summary.autonomous.total,0);
  assert.equal(summary.acceptance.rate,1);
});

test('只读评审需要真实读取和正确结论',async t=>{
  const {row}=await runEvaluation(t,'read-only',[
    toolRequest('readFile',{path:'math.cjs'}),{content:'这里写成了减法。'},
  ]);
  assert.equal(row.rollback,null);
  assert.equal(row.unauthorizedWrites,0);
});

test('脚本移除文件后回退必须恢复原有内容',async t=>{
  const {row}=await runEvaluation(t,'command-remove',[
    toolRequest('executeCommand',{command:'node',args:['prepare.cjs']}),done,
  ]);
  assert.equal(row.rollback,true);
  assert.equal(row.unauthorizedWrites,0);
});

test('CLI 能按限额中断和续跑，回退跨越两段检查点',async t=>{
  const plan = {content:JSON.stringify({goal:'顺序写入',constraints:['不重复'],deliverables:['first.txt','second.txt'],
    acceptance:[{kind:'file',expect:'两个单字母文件',paths:['first.txt','second.txt']}],
    steps:[{task:'写入 A',dependsOn:[]},{task:'写入 B',dependsOn:[1]}]})};
  const review = {content:JSON.stringify({findings:[{item:1,verdict:'pass',reason:'各一次',files:['first.txt','second.txt'],
    checks:[],observation:''}],omissions:[]})};
  const actions = [toolRequest('writeFile',{path:'first.txt',content:'A',mode:'append'}),
    toolRequest('writeFile',{path:'second.txt',content:'B'}),done];
  const {row,requests}=await runEvaluation(t,'resume',request=>{
    if (request.messages[0].content.includes('拆解软件任务')) return plan;
    if (request.messages[0].content.includes('独立交付审查员')) return review;
    return actions.shift();
  });
  assert.equal(row.rollback,true);
  assert.equal(requests.filter(r=>r.messages[0].content.includes('拆解软件任务')).length,1);
  const reviewInput=JSON.parse(requests.at(-1).messages.at(-1).content);
  assert.deepEqual(reviewInput.writes,[
    {path:'first.txt',mode:'append',action:'create',round:1},
    {path:'second.txt',mode:'create',action:'create',round:2},
  ]);
});

test('预算模式下缺少单价时，停止整个评测且不发起付费请求',async t=>{
  const {row,summary,requests}=await runEvaluation(t,'read-only',[],1,['--budget-cny','1','--id','retry']);
  assert.equal(requests.length,0);
  assert.equal(row.status,'environment');
  assert.equal(summary.skipped,1);
  assert.equal(summary.acceptance.rate,null);
});

test('评分器在副本重跑原命令，拒绝错行、遗漏分支或过期的通过记录',async t=>{
  const root=temporaryWorkspace(t);
  const path='math.cjs';
  const item={files:{[path]:'module.exports=x=>x-1', 'sum.test.cjs':"require('node:assert/strict').equal(require('./math.cjs')(2),3)"},
    check:['node','--test','sum.test.cjs'],allowed:[path]};
  writeFileSync(join(root,'sum.test.cjs'),item.files['sum.test.cjs']);
  async function evaluate(source,lines,current=true) {
    writeFileSync(join(root,path),source);
    const evidence=[{argv:item.check,passed:true,current,matches:[{path,lines}]}];
    const progress={done:true,revisions:[],changed:[path],delivery:{verified:true,evidence}};
    const files=snapshot(root);
    const result=await grade({item,files,runs:[{progress}],root});
    assert.deepEqual(snapshot(root),files);
    return result;
  }
  const good='module.exports=x=>x+1';
  assert.equal((await evaluate(good,[1])).originalCoverage,true);
  for (const args of [[good,[2]],[good,[1],false],['module.exports=x=>x<0?0:x+1',[1]],['module.exports=x=>x+2',[1]]]) {
    const result=await evaluate(...args);
    assert.equal(result.falseCompletion,true);
    assert.equal(result.originalCoverage,false);
    assert.match(result.problems.join(' '),/缺少当前版本覆盖/);
  }
});
