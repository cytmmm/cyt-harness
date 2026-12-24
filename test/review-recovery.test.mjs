import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { ask, dispatchTool, Profile } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';

const goal = '析一下这个项目 有什么优化的点';
const list = path => toolRequest('listDirectory', {path});
const read = path => toolRequest('readFile', {path});
const workflow = '.github/workflows/ci.yml';

function project(t) {
  const workspace = temporaryWorkspace(t);
  mkdirSync(join(workspace, '.github/workflows'), {recursive:true});
  writeFileSync(join(workspace, workflow), 'name: project-ci');
  writeFileSync(join(workspace, 'main.js'), 'const entry = 47');
  return workspace;
}

test('目录、读取、搜索、glob 和 find 在项目配置上保持一致，写入和敏感路径仍受限', async t => {
  const workspace = project(t);
  const call = (name,input) => dispatchTool(name,input,{workspace});
  for (const file of ['.env','.github/.env','.github/credentials.yml','.github/workflows/private-key.pem']) {
    writeFileSync(join(workspace,file),'project-ci');
    assert.throws(()=>call('readFile',{path:file}), /隐藏项|凭据/);
  }
  symlinkSync(temporaryWorkspace(t),join(workspace,'.github/alias'),'junction');
  assert.throws(()=>call('listDirectory',{path:'.github/alias'}),/链接/);
  assert.throws(()=>call('listDirectory',{path:'.github/../'}),/上级目录/);
  assert.ok(call('listDirectory',{}).includes('.github/'));
  assert.deepEqual(call('listDirectory',{path:'./.github'}),['workflows/']);
  assert.equal(call('readFile',{path:workflow}),'name: project-ci');
  assert.deepEqual(call('glob',{pattern:'.github/**/*.yml'}),[workflow]);
  assert.deepEqual(call('glob',{pattern:'**/*.yml'}),[workflow]);
  assert.deepEqual(await call('searchFiles',{query:'project-ci'}),[{path:workflow,line:1,text:'name: project-ci'}]);
  assert.throws(()=>call('editFile',{path:workflow,oldText:'project-ci',newText:'changed'}),/隐藏项/);
  if (['darwin','linux'].includes(process.platform)) {
    for (const root of ['.', '.github']) {
      const result=await call('executeCommand',{command:'find',args:[root,'-name','ci.yml']});
      assert.equal(result.stdout.trim().replace(/^\.\//,''),workflow);
    }
  }
});

test('原提问可读取工作流，35 份读取结果不因一处可选路径失败而丢失', async t => {
  const workspace = project(t);
  const calls = [list('.github'),read(workflow)];
  for (let i=0;i<33;i++) {
    writeFileSync(join(workspace,i+'.js'),'marker-'+i);
    calls.push(read(i+'.js'));
  }
  calls.push(list('.private'));
  const all = calls.map((call,index)=>({...call.tool_calls[0],id:'tool-'+index}));
  const {model,requests} = await fixture(t, [{content:null,tool_calls:all},{content:'基于已有文件分析，建议为 CI 增加缓存。'}]);
  const checkpoints = new Checkpoints(new Profile(workspace,temporaryWorkspace(t)));
  checkpoints.begin(goal);
  const events = [];
  const answer = await ask(goal,{workspace,model,checkpoints,onEvent:e=>events.push(e)});
  assert.match(answer,/增加缓存/);
  const messages = requests[1].messages.filter(m=>m.role==='tool');
  assert.equal(messages.length,36);
  assert.match(messages[0].content,/workflows/);
  assert.match(messages[1].content,/project-ci/);
  for(let i=0;i<33;i++) assert.equal(messages[i+2].content,'marker-'+i);
  assert.match(messages[35].content,/受保护/);
  assert.equal(events.filter(e=>e.type==='toolEnd' && e.success).length,35);
  assert.ok(!events.some(e=>e.text?.includes('原因待核对')));
  const progress=checkpoints.load(checkpoints.latest()).progress;
  assert.equal(progress.done,true);
  assert.deepEqual(progress.pending,[]);
  assert.ok(progress.log.some(e=>e.label==='工具失败'));
  assert.equal(requests.length,2);
});

test('缺失、错用目录和非文本资料均可纠正，重复失败后用已有结果收尾',async t=>{
  const workspace = project(t);
  writeFileSync(join(workspace,'blob.bin'),Buffer.from([255,254]));
  for (const problem of [list('missing'),list('main.js'),read('.github'),read('blob.bin'),list('.git')]) {
    const {model,requests} = await fixture(t,[read('main.js'),problem,problem,{content:'入口值为 47'}]);
    assert.match(await ask(goal,{model,workspace}),/47/);
    assert.equal(requests.at(-1).tools?.length ?? 0,0);
    assert.match(requests.at(-1).messages.at(-1).content,/停止重复查询/);
  }
});

test('指定资料缺失时不采纳虚构结论，目录误用纠正后可以完成',async t=>{
  const workspace = project(t);
  let report;
  const options={workspace,onEvent(e){if(e.type==='delivery') report=e.report}};
  const missing=await fixture(t,[read('main.js'),list('.gitlab'),{content:'已核实流水线正常'}]);
  const answer=await ask('只分析 .gitlab 的流水线',{...options,model:missing.model});
  assert.match(answer,/指定资料尚未核实.*\.gitlab/);
  assert.doesNotMatch(answer,/流水线正常/);
  assert.equal(report.outcome,'unverified');
  const recovered=await fixture(t,[read('.github'),list('.github'),read(workflow),{content:'已找到 project-ci'}]);
  assert.equal(await ask('分析 .github',{...options,model:recovered.model}),'已找到 project-ci');
});
