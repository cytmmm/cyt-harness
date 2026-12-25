import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { writeFileSync, realpathSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ask, createSession, Profile } from '../dist/index.js';
import { formatReport, report } from '../dist/agent/acceptance.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { phase } from '../dist/tui/delivery.js';

const command = ['node','--test','price.test.cjs'];
const goal = '修复 price.cjs 的价格计算错误';
const edit = (oldText, newText) => toolRequest('editFile', { path: 'price.cjs', oldText, newText });
const fix = edit('x-1','x+1');
const done = { content:'已修复，测试通过' };
const spec = [
  "const test=require('node:test'), assert=require('node:assert/strict'), price=require('./price.cjs')",
  "test('issue',()=>assert.equal(price(3),4))",
  "test('existing',()=>assert.equal(price(0),1))",
].join('\n');

async function setup(t, replies, source = spec) {
  const workspace = realpathSync(temporaryWorkspace(t));
  const {model, requests} = await fixture(t, replies);
  const reports = [];
  writeFileSync(join(workspace, 'price.cjs'), 'module.exports=x=>x===0?1:x-1');
  writeFileSync(join(workspace, command[2]), source);
  const options = {model, workspace, commands:[command], session:createSession(),
    onEvent(e) { if (e.type==='delivery') reports.push(e.report); }};
  return {options, requests, reports, last:()=>report.parse(reports.at(-1))};
}

test('真实基线先失败再通过，保留原工作区，原先成功的用例逐一核对', async t=>{
  const {options,last} = await setup(t,[fix,done],spec+"\nrequire('fs').writeFileSync('side.txt','x')");
  assert.equal(await ask(goal,options),done.content);
  const result = last();
  assert.equal(phase(result),'已修复并验证');
  assert.equal(result.verified,true);
  assert.equal(result.reproduction.resolved,1);
  const [scenario] = result.reproduction.scenarios;
  assert.equal(scenario.before.failed.length,1);
  assert.equal(scenario.before.passed.length,1);
  assert.equal(scenario.after.passed.length,2);
  assert.match(formatReport(result),/同场景通过.*1 项回归对照/);
  assert.equal(existsSync(join(options.workspace,'side.txt')),false);
});

test('原有测试始终通过时不能凭覆盖率和模型口头结论宣布修复', async t=>{
  const {options,last} = await setup(t,[fix,done],"require('node:assert').ok(require('./price.cjs')(3)>0)");
  const answer = await ask(goal,options);
  assert.match(answer,/未能复现/);
  assert.doesNotMatch(answer,/已修复/);
  assert.equal(last().verified,false);
});

test('同一测试文件中原有用例转为失败，自动纠正后再重放', async t=>{
  const {options,last,reports,requests} = await setup(t,[
    edit('x===0?1:x-1','x===0?0:x+1'),done,edit('x===0?0:x+1','x+1'),done,
  ]);
  await ask(goal,options);
  assert.ok(reports.some(r=>r.reproduction?.regressions===1));
  assert.match(JSON.stringify(requests[2].messages),/新增回归失败/);
  assert.equal(last().verified,true);
  assert.equal(last().reproduction.regressions,0);
});

test('原失败用例被动态跳过，其他用例通过也不能验收', async t=>{
  const source = spec.replace("test('issue',","test('issue',{skip:price(3)===4},");
  const {options,last} = await setup(t,[fix,done],source);
  const answer = await ask(goal,options);
  assert.match(answer,/跳过|未通过/);
  assert.equal(last().verified,false);
});

test('恢复时重放原始断言，外部放宽断言不能当成原始修复', async t=>{
  const {options,last} = await setup(t,[fix,done]);
  const checkpoints = new Checkpoints(new Profile(options.workspace,temporaryWorkspace(t)));
  options.checkpoints=checkpoints;
  checkpoints.begin(goal);
  await assert.rejects(ask(goal,{...options,maxSteps:1}),/轮/);
  checkpoints.finish('中断');
  await checkpoints.restore(checkpoints.latest(),options);
  writeFileSync(join(options.workspace,command[2]),spec.replace('price(3),4','price(1),2'));
  checkpoints.begin('继续');
  assert.match(await ask('继续',options),/断言已变化/);
  assert.equal(last().verified,false);
});

test('只运行一次时不占用授权次数，不能据此宣称已复现',async t=>{
  const {options,last} = await setup(t,[fix,done]);
  const text = await ask(goal+'，仅运行一次 node --test price.test.cjs',options);
  assert.match(text,/未能复现/);
  assert.equal(last().checkHistory.length,1);
  assert.equal(last().checkHistory[0].writes,1);
  assert.equal(last().verified,false);
});

test('第二次编辑才发现的关联测试使用初始代码建立基线',async t=>{
  const second = ['node','--test','fee.test.cjs'];
  const {options,last}=await setup(t,[fix,
    toolRequest('editFile',{path:'fee.cjs',oldText:'x-1',newText:'x+1'}),done]);
  writeFileSync(join(options.workspace,'fee.cjs'),'module.exports=x=>x-1');
  writeFileSync(join(options.workspace,second[2]),
    "const pricePath='./price.cjs', assert=require('node:assert'); assert.ok(require('./fee.cjs')(3)>0); assert.equal(require(pricePath)(3),4)");
  await ask(goal,{...options,commands:[command,second]});
  assert.equal(last().verified,true,JSON.stringify(last().gaps));
  assert.equal(last().reproduction.resolved,2);
  const fee = last().reproduction.scenarios.find(s => s.argv[2] === second[2]);
  assert.equal(fee.before.failed.length,1);
});

test('一条命令复现成功时，另一条无法识别的基线仍须隔离并报告', async t=>{
  const extra = ['node','--test','related.test.cjs'];
  const {options,last}=await setup(t,[fix,done]);
  writeFileSync(join(options.workspace,extra[2]), [
    "const price=require('./price.cjs'), assert=require('node:assert')",
    "require('fs').writeFileSync('extra.txt','side effect')",
    "if(price(3)!==4) throw new Error('startup failed')",
    "assert.equal(price(3),4)",
  ].join('\n'));
  const answer = await ask(goal,{...options,commands:[command,extra]});
  assert.equal(existsSync(join(options.workspace,'extra.txt')),false);
  assert.equal(last().verified,false);
  assert.match(answer,/related.test.cjs.*基线/);
  assert.equal(phase(last()),'已修改，部分验证');
});

test('后续禁止测试时保留基线，不再执行重放', async t=>{
  const {options,last}=await setup(t,[fix,done]);
  let stop=false;
  const record=options.onEvent;
  options.onEvent=e=>{
    record(e);
    if(e.type==='delivery' && e.report.files.length) stop=true;
  };
  let sent=false;
  const answer = await ask(goal,{...options,takeInput:()=> {
    if(!stop || sent) return [];
    sent=true;
    return ['禁止运行测试'];
  }});
  assert.equal(sent,true);
  assert.doesNotMatch(answer,/已修复|测试通过/);
  assert.equal(last().checkHistory.length,0);
  assert.equal(last().verified,false);
  assert.equal(last().reproduction.scenarios.length,1);
});

test('Python 自动发现和 pytest 使用原测试重放',async t=>{
  for(const command of [['python3','-B','-m','unittest','discover'],['pytest','-q','test_price.py']]) {
    const change=toolRequest('editFile',{path:'price.py',oldText:'x-1',newText:'x+1'});
    const {options,last} = await setup(t,[change,done]);
    writeFileSync(join(options.workspace,'price.py'),'def price(x):\n    return x-1\n');
    writeFileSync(join(options.workspace,'test_price.py'),"import unittest,price\nclass TestPrice(unittest.TestCase):\n    def test_price(self): self.assertEqual(price.price(3),4)\n");
    await ask('修复 price.py 的价格计算错误',{...options,commands:[command]});
    assert.equal(last().verified,true,JSON.stringify(last().gaps));
    assert.equal(last().reproduction.resolved,1);
  }
});

test('Go 以包为单位复现并验证原始用例', async t=>{
  const change=toolRequest('editFile',{path:'price.go',oldText:'x-1',newText:'x+1'});
  const {options,last}=await setup(t,[change,done]);
  writeFileSync(join(options.workspace,'go.mod'),'module example.com/shop\n\ngo 1.21\n');
  writeFileSync(join(options.workspace,'price.go'),'package shop\nfunc Price(x int) int {return x-1}\n');
  writeFileSync(join(options.workspace,'price_test.go'),'package shop\nimport "testing"\nfunc TestPrice(t *testing.T) { if Price(3)!=4 {t.Fail()} }\n');
  await ask('修复 price.go 的价格计算错误',{...options,commands:[['go','test','.']]});
  assert.equal(last().verified,true,JSON.stringify(last().gaps));
  assert.equal(last().reproduction.resolved,1);
});
