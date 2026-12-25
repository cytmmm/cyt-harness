import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { temporaryWorkspace, fixture, toolRequest } from '../test-support/fixture.mjs';
import { ask } from '../dist/index.js';
import { checkKind, emptySuite } from '../dist/agent/checks.js';
import { selectTest } from '../dist/agent/evidence.js';
import { complexTask, assess, validateContract } from '../dist/agent/contract.js';
import { inferCriteria } from '../dist/agent/intent.js';

test('自动复验选择关联 Python 用例，先失败再修复，未触发的另一套测试没有写入',async t=>{
  const root=temporaryWorkspace(t);
  const testCommand=['python3','-B','-m','unittest','test_ops.py'];
  const unrelated=['python3','-m','unittest','test_other.py'];
  writeFileSync(join(root,'ops.py'),'def add(a,b):\n    return a-b\n');
  writeFileSync(join(root,'test_ops.py'),"import unittest,ops\nclass Tests(unittest.TestCase):\n    def test_add(self): self.assertEqual(ops.add(4,2),6)\n");
  writeFileSync(join(root,'test_other.py'),"open('unexpected','w').close()\n");
  const {model,requests}=await fixture(t,[
    toolRequest('executeCommand',{command:'python3',args:testCommand.slice(1)}),
    toolRequest('editFile',{path:'ops.py',oldText:'a-b',newText:'a+b'}),
    {content:'已改动'},
  ]);
  let report;
  await ask('修复 ops.py 并运行测试',{workspace:root,model,commands:[unrelated,testCommand],
    allowedTools:['readFile','editFile','executeCommand'],
    onEvent:e=>{if(e.type==='delivery')report=e.report}});
  assert.equal(requests.length,3);
  assert.equal(existsSync(join(root,'unexpected')),false);
  assert.equal(report.verified,true,JSON.stringify(report.gaps));
  assert.deepEqual(report.evidence[0].matches,[{path:'ops.py',lines:[2]}]);
  assert.deepEqual(report.checkHistory.map(r=>[r.passed,r.writes]),[[false,0],[true,1]]);
  assert.match(readFileSync(join(root,'ops.py'),'utf8'),/a\+b/);
});

test('禁止测试时连带 unittest 也不可运行，不能经命令绕过',async t=>{
  const root=temporaryWorkspace(t);
  const argv=['python3','-m','unittest','test_example'];
  writeFileSync(join(root,'test_example.py'),"open('unexpected','w').close()\n");
  const {model}=await fixture(t,[toolRequest('executeCommand',{command:argv[0],args:argv.slice(1)})]);
  await assert.rejects(ask('修改 example.py，禁止运行测试',{workspace:root,model,commands:[argv]}),/禁止运行测试/);
  assert.equal(existsSync(join(root,'unexpected')),false);
});

test('检查识别排除只列清单、空套件与全部跳过，保留正常发现和多包结果',()=>{
  const py=['python3','-m','unittest','discover','-s','tests'];
  assert.equal(checkKind(py),'test');
  assert.equal(checkKind(['python3','-m','pytest','--collect-only']),undefined);
  assert.equal(checkKind(['go','test','-list','.']),undefined);
  assert.equal(checkKind(['go','test','./...']),'test');
  assert.ok(emptySuite('Ran 0 tests in 0.1s\nOK',py));
  assert.ok(emptySuite('Ran 0 tests in 0.000s\n\nNO TESTS RAN\n',py,5));
  assert.ok(emptySuite('no tests ran in 0.01s',['pytest'],5));
  assert.ok(!emptySuite('ModuleNotFoundError: missing',py,5));
  assert.ok(!emptySuite('NO TESTS RAN',['node','--test'],5));
  assert.ok(emptySuite('Ran 2 tests in 0.1s\nOK (skipped=2)',py));
  assert.ok(!emptySuite('Ran 2 tests in 0.1s\nOK (skipped=1)',py));
  assert.ok(emptySuite('1 skipped in 0.02s',['pytest','-q']));
  assert.ok(!emptySuite('1 passed, 1 skipped in 0.02s',['pytest','-q']));
  assert.ok(emptySuite('ok\tmy/app\t0.3s [no tests to run]',['go','test']));
  assert.ok(!emptySuite('? app\t[no test files]\nok\tapp/sub\t1.1s',['go','test']));
  const commands=[['pytest','test_ops.py'],['go','test','./lib']];
  assert.deepEqual(selectTest(commands,['lib/ops.go']),commands[1]);
  assert.deepEqual(selectTest(commands,['ops.py']),commands[0]);
  assert.equal(selectTest([commands[0]],['lib/ops.go']),undefined);
  assert.deepEqual(selectTest([['pytest','pkg/test_ops.py'],['pytest','another/test_ops.py']],['pkg/ops.py']),['pytest','pkg/test_ops.py']);
});

test('保留测试须有当前原文证据，已回退的临时改写也不能冒充未动',()=>{
  const paths=['test_ops.py'];
  const plan={acceptance:[{kind:'preserve',expect:'保留测试',paths}]};
  const review={findings:[{item:1,files:paths,checks:[1],verdict:'pass',reason:'保留原文'}]};
  const proof={kind:'test',current:true,passed:true,argv:['pytest',paths[0]],tests:[{path:paths[0]}]};
  const verify=(change,files=[])=>assess(plan,review,new Set(),[{...proof,...change}],new Set(files))[0].state;
  assert.equal(verify({}),'已通过');
  assert.equal(verify({tests:[]}),'待验证');
  assert.equal(verify({current:false}),'待验证');
  assert.equal(verify({},paths),'待验证');
});

test('配置值、时间换算、路径前缀和函数导出不触发 HTTP 或性能验收',()=>{
  const one='修改 limits.toml，把超时改为 12 秒，仍使用毫秒存储';
  assert.equal(complexTask(one,inferCriteria(one)),false);
  const plan={acceptance:[{kind:'behavior'}]};
  for (const goal of ['将重试时间由 10 毫秒改为 50 毫秒','路径前缀由 /api 改为 /v2','保留两个模块的导出结构']) {
    assert.equal(validateContract(plan,goal),plan);
  }
  for (const goal of ['GET /orders 返回 200','接口响应返回 204','P95 耗时低于 10ms']) {
    assert.throws(()=>validateContract(plan,goal),/验收条件/);
  }
});

test('泛指保留原测试时只采信唯一、当前、通过且未被写入的测试原文',()=>{
  const testPath='test_ops.py';
  const goal='修改 ops.py，保留原测试，运行测试';
  const proof={kind:'test',current:true,passed:true,argv:['pytest',testPath],tests:[{path:testPath}]};
  const assessTest=({request=goal,expect='原有测试文件保持不变',paths=[],files=[],checks=[proof],touched=[]}={})=>{
    const plan={acceptance:[{kind:'preserve',expect,paths}]};
    const review={findings:[{item:1,files,checks:[],verdict:'pass',reason:'保留原文'}]};
    return assess(plan,review,new Set(['ops.py']),checks,new Set(touched),request)[0];
  };
  const result=assessTest();
  assert.equal(result.state,'已通过');
  assert.deepEqual(result.evidence,[testPath,'pytest '+testPath]);
  for(const change of [
    {request:'修改 ops.py，运行测试'}, {request:'保留原测试 test_other.py'}, {expect:'保留原配置'},
    {expect:'保留测试 test_other.py'}, {paths:['test_other.py']}, {files:['test_other.py']},
    {touched:[testPath]}, {touched:['test_other.py']}, {checks:[]},
    {checks:[{...proof,tests:[]}]}, {checks:[{...proof,current:false}]},
    {checks:[{...proof,passed:false}]}, {checks:[{...proof,kind:'build'}]},
    {checks:[proof,{...proof,tests:[{path:'test_other.py'}]}]},
  ]) assert.equal(assessTest(change).state,'待验证',JSON.stringify(change));
});
