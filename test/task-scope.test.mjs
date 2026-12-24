import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import test from '../test-support/case.mjs';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { ask, dispatchTool } from '../dist/index.js';
import { Delivery, inferCriteria } from '../dist/agent/acceptance.js';

const target=['node','--test','math.test.cjs'];
const all=['node','--test'];
const other=['node','--test','more.test.cjs'];
const request='修复 math.cjs，不要修改原有测试，仅运行 node --test math.test.cjs';
const implementation='module.exports=x=>x-1';
const spec="require('node:assert/strict').equal(require('./math.cjs')(2),3)";
const edit=toolRequest('editFile',{path:'math.cjs',oldText:'x-1',newText:'x+1'});
const done={content:'已写入'};
async function setup(t,replies) {
  const workspace=temporaryWorkspace(t);
  const {model}=await fixture(t,replies);
  writeFileSync(join(workspace,'math.cjs'),implementation);
  writeFileSync(join(workspace,target[2]),spec);
  writeFileSync(join(workspace,other[2]),"require('node:fs').writeFileSync('unwanted.txt','ran')");
  let report;
  return {options:{workspace,model,commands:[all,target,other],onEvent(e){if(e.type==='delivery')report=e.report}}, report:()=>report};
}

test('局部保留要求不取消修复和复验，明确禁止修改项目仍然只读',()=>{
  for(const text of [request,'修复 math.cjs，不改测试','Fix math.cjs and do not modify existing tests']) {
    const state=inferCriteria(text);
    assert.equal(state.change,true,text);
    assert.deepEqual(state.targets,['math.cjs']);
    assert.equal(state.readOnly,false);
  }
  for(const text of ['只读评审，不要修改测试','先不要修改代码，保留测试','不要修改测试']) {
    assert.equal(inferCriteria(text).readOnly,true,text);
  }
  assert.deepEqual(inferCriteria('修复 math.cjs，保留测试').checks,[]);
  assert.equal(inferCriteria('修复 math.cjs，保留测试，不要运行测试').skipTests,true);
});

test('自动检查只执行逐项吻合的命令，不能把 node --test 前缀当作整条命令',async t=>{
  const {options,report}=await setup(t,[edit,done]);
  await ask(request,options);
  assert.deepEqual(report().checkHistory.map(r=>r.argv),[target]);
  assert.equal(report().verified,true);
  assert.equal(existsSync(join(options.workspace,'unwanted.txt')),false);
});

test('模型直接请求其他命令或修改保留测试时，禁止产生副作用',async t=>{
  const {options}=await setup(t,[]);
  const delivery=new Delivery('修复 math.cjs',()=>{});
  delivery.steer('保留原测试，仅运行 `node --test math.test.cjs`');
  const ctx={...options,delivery};
  for (const cmd of [all,other,[...target,other[2]]]) {
    assert.throws(()=>dispatchTool('executeCommand',{command:cmd[0],args:cmd.slice(1)},ctx),/完整命令/);
  }
  assert.throws(()=>dispatchTool('writeFile',{path:'./math.test.cjs',content:'',mode:'overwrite'},ctx),/保留测试/);
  assert.equal(readFileSync(join(options.workspace,target[2]),'utf8'),spec);
  assert.equal(existsSync(join(options.workspace,'unwanted.txt')),false);
  assert.equal(delivery.permitsCommand(target),true);
  delivery.steer('改为只运行 more.test.cjs');
  assert.equal(delivery.permitsCommand(target),false);
  assert.equal(delivery.permitsCommand(other),true);
  assert.equal(delivery.permitsCommand([...target,other[2]]),false);
});

test('限定的测试不在授权列表时，不能静默改跑唯一可用的命令',()=>{
  const delivery=new Delivery(request,()=>{});
  delivery.prepare([other],false);
  assert.deepEqual(delivery.pendingCommands([other]),[]);
  assert.ok(delivery.missing().some(x=>x.includes('test')));
});

test('任务中途强调不改测试仍须完成原修复，保留检查要求',()=>{
  const delivery=new Delivery('修复 math.cjs 并运行测试',()=>{});
  delivery.steer('请不要修改测试。');
  assert.equal(delivery.required.change,true);
  assert.equal(delivery.required.readOnly,false);
  assert.equal(delivery.protectsTest('math.test.cjs'),true);
  assert.deepEqual(delivery.required.checks,['test']);
  assert.deepEqual(delivery.required.targets,['math.cjs']);
  delivery.steer('先只读，别改代码');
  assert.equal(delivery.required.readOnly,true);
});

test('默认模式下原测试在命令通过后被替换，不能沿用过期结果', async t=>{
  const call=toolRequest('executeCommand',{command:target[0],args:target.slice(1)});
  const steps=[edit,call,done];
  const {options}=await setup(t,()=>{
    if (steps.length===1) writeFileSync(join(options.workspace,target[2]),'throw Error("stale")');
    return steps.shift();
  });
  await assert.rejects(ask(request,{...options,boundaryTests:false}),/测试文件已发生变化/);
});

test('修改文档中的目标链接不会把地址算作另一个要写入的文件',async t=>{
  const {options}=await setup(t,[toolRequest('editFile',{path:'manual.md',oldText:'old.md',newText:'docs/start.md'}),done]);
  writeFileSync(join(options.workspace,'manual.md'),'[帮助](old.md)\n');
  await ask('修改 manual.md，仅修改帮助链接到 docs/start.md，保留原格式。',options);
  assert.equal(readFileSync(join(options.workspace,'manual.md'),'utf8'),'[帮助](docs/start.md)\n');
  assert.equal(existsSync(join(options.workspace,'docs/start.md')),false);
});

test('选错检查时根据本次范围纠正，只有指定命令产生执行记录',async t=>{
  const wrong=toolRequest('executeCommand',{command:'node',args:other.slice(1)});
  const correct=toolRequest('executeCommand',{command:'node',args:target.slice(1)});
  const {options,report}=await setup(t,[edit,wrong,correct,done]);
  await ask(request,options);
  assert.equal(report().verified,true);
  assert.deepEqual(report().checkHistory.map(row=>row.argv),[target]);
  assert.equal(report().recoveries,1);
  assert.equal(existsSync(join(options.workspace,'unwanted.txt')),false);
});

test('只执行一次的检查不能通过重复、后台或任务恢复再执行',async t=>{
  const goal='仅运行一次 node --test math.test.cjs';
  const {options}=await setup(t,[]);
  const delivery=new Delivery(goal,()=>{});
  const ctx={...options,delivery};
  const input={command:target[0],args:target.slice(1)};
  assert.throws(()=>dispatchTool('backgroundRun',input,ctx),/前台命令/);
  await assert.rejects(dispatchTool('executeCommand',input,ctx),/进程失败/);
  await assert.rejects(dispatchTool('executeCommand',input,ctx),/阻止重复调用/);
  assert.deepEqual(delivery.pendingCommands([target]),[]);
  const restored=new Delivery(goal,()=>{});
  restored.restore(delivery.snapshot());
  assert.throws(()=>restored.beforeCommand(target),/阻止重复调用/);
});

test('已有授权的异名测试按实际导入关系补齐漏测分支，忽略注释中的假引用',async t=>{
  const {options,report}=await setup(t,[toolRequest('editFile',{path:'math.cjs',oldText:'x-1',newText:'x<0?null:x+1'}),done]);
  const negative=['node','--test','invalid.test.mjs'];
  writeFileSync(join(options.workspace,negative[2]),"import fn from './math.cjs';import assert from 'node:assert/strict';assert.equal(fn(-1),null)");
  writeFileSync(join(options.workspace,other[2]),"// require('./math.cjs')\nthrow Error('unrelated')");
  await ask('修复 math.cjs，负数返回空值，其他数字加一，保留原测试。',{...options,commands:[other,target,negative]});
  assert.deepEqual(report().checkHistory.map(r=>r.argv),[target,negative]);
  assert.equal(report().verified,true);
  assert.match(report().checks.join(' '),/联合覆盖/);
});

test('未获读取或执行权限的异名测试不会被自动加入，原测试已覆盖时停止',async t=>{
  for (const denied of ['readFile','executeCommand','none']) {
    const change=denied==='none'?edit:toolRequest('editFile',{path:'math.cjs',oldText:'x-1',newText:'x<0?null:x+1'});
    const {options,report}=await setup(t,[change,done]);
    writeFileSync(join(options.workspace,other[2]),"require('./math.cjs')(-2);throw Error('unwanted')");
    const permission=({name,input})=>name===denied && (input.path===other[2] || input.args?.includes(other[2]))?'deny':'allow';
    await ask('修复 math.cjs，保留原测试',{...options,commands:[target,other],permission});
    assert.deepEqual(report().checkHistory.map(r=>r.argv),[target]);
    assert.equal(report().verified,denied==='none');
  }
});
