import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { ask, dispatchTool, Profile } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { Delivery, inferCriteria } from '../dist/agent/acceptance.js';

const goal = '分析一下这个项目 有什么优化的点';
const args = ['.', '-maxdepth', '2', '-type', 'f', '-name', '*.ts'];
const find = toolRequest('executeCommand', {command:'find', args});
const read = toolRequest('readFile', {path:'source.ts'});
const unix = ['darwin','linux'].includes(process.platform);
const names = request => request.tools?.map(item => item.function.name) ?? [];

async function review(t, replies) {
  const workspace = temporaryWorkspace(t);
  writeFileSync(join(workspace,'source.ts'), 'export const count = 123;');
  const { model, requests } = await fixture(t, replies);
  const events = [];
  const checkpoints = new Checkpoints(new Profile(workspace,temporaryWorkspace(t)));
  checkpoints.begin(goal);
  return { workspace, requests, events, progress: () => checkpoints.load(checkpoints.latest()).progress,
    options: {workspace, model, checkpoints, onEvent:event => events.push(event)} };
}

test('询问优化点是只读评审，明确要求实施仍按修改处理', () => {
  for (const q of [goal, '分析一下这个项目，有什么优化的点？', '有哪些可以改进的地方？']) {
    assert.equal(inferCriteria(q).readOnly,true,q);
  }
  assert.equal(inferCriteria('分析一下这个项目，然后优化 source.ts').change,true);
});

test('原句触发只读评审，find 返回实际路径并继续读取源码', {skip:!unix}, async t => {
  const { workspace, requests, events, options, progress } = await review(t,[find,read,{content:'已分析源码'}]);
  mkdirSync(join(workspace,'.private'));
  writeFileSync(join(workspace,'.private','hidden.ts'),'hidden');
  const outside = temporaryWorkspace(t);
  writeFileSync(join(outside,'elsewhere.ts'),'outside');
  symlinkSync(outside,join(workspace,'link'));
  assert.equal(await ask(goal,options),'已分析源码');
  assert.ok(names(requests[0]).includes('executeCommand'));
  assert.ok(!names(requests[0]).includes('writeFile'));
  const output = JSON.parse(requests[1].messages.at(-1).content);
  assert.equal(output.stdout.trim(),'./source.ts');
  assert.match(requests[2].messages.at(-1).content,/count = 123/);
  assert.equal(events.some(e => e.type === 'toolEnd' && !e.success), false);
  assert.equal(progress().done,true);
});

test('find 支持组合、排除和带空格路径，严格模式只接受授权原文', {skip:!unix}, async t => {
  const workspace = temporaryWorkspace(t);
  mkdirSync(join(workspace,'my src'));
  writeFileSync(join(workspace,'my src','hello.js'),'content');
  writeFileSync(join(workspace,'ignore.ts'),'content');
  const context = {workspace, delivery:new Delivery(goal,()=>{})};
  const run = (args,ctx={}) => dispatchTool('executeCommand',{command:'find',args},{...context,...ctx});
  const filters = ['my src','-type','f','(','-name','*.js','-o','-name','*.ts',')','-print'];
  assert.equal((await run(filters)).stdout.trim(),'my src/hello.js');
  assert.equal((await run(['.','-name','my src','-prune','-o','-type','f','-print'])).stdout.trim(),'./ignore.ts');
  assert.throws(()=>run(filters,{commands:[]}),/未获授权/);
  assert.match((await run(filters,{commands:[['find',...filters]]})).stdout,/hello.js/);
  assert.throws(()=>run(filters,{permission:()=> 'deny'}),/权限/);
  assert.throws(()=>run(filters,{delivery:new Delivery('只分析，不要执行命令',()=>{})}),/只读/);
});

test('只读 find 拒绝写入、运行程序、工作区外路径和跟随链接，即使完整预授权', {skip:!unix}, async t => {
  const workspace = temporaryWorkspace(t);
  writeFileSync(join(workspace,'source.ts'),'unchanged');
  symlinkSync(temporaryWorkspace(t),join(workspace,'link'));
  const delivery = new Delivery(goal,()=>{});
  for (const args of [['.','-delete'],['.','-exec','echo','{}',';'],['.','-execdir','echo','{}',';'],
    ['.','-ok','echo','{}',';'],['.','-fprint','out'],['.','-fls','out'],['.','-fprintf','out','%p'],
    ['-L','.'],['.','-follow'],['..'],['/'],['link'],['.','../'],['.private'],['.','-files0-from','file']]) {
    const ctx = {workspace,delivery,commands:[['find',...args]],approve:()=>true};
    assert.throws(()=>dispatchTool('executeCommand',{command:'find',args},ctx),/只读/);
  }
  assert.equal(readFileSync(join(workspace,'source.ts'),'utf8'),'unchanged');
  assert.equal(existsSync(join(workspace,'out')),false);
});

test('严格模式拒绝 find 后改用允许的文件工具，保留真实读取和检查点', async t => {
  const { options, requests, events, progress } = await review(t,[find,read,{content:'count 为 123'}]);
  assert.equal(await ask(goal,{...options,commands:[],allowedTools:['readFile','executeCommand']}),'count 为 123');
  assert.deepEqual(names(requests[0]),['readFile']);
  assert.match(requests[1].messages.at(-1).content,/readFile/);
  assert.doesNotMatch(requests[1].messages.at(-1).content,/glob|listDirectory/);
  assert.match(requests[2].messages.at(-1).content,/count = 123/);
  assert.ok(events.some(e => e.text?.includes('改用文件工具')));
  assert.ok(!events.some(e => e.text?.includes('原因待核对')));
  assert.equal(progress().done,true);
  assert.deepEqual(progress().pending,[]);
});

test('无法获得文件时明确请求资料，保留进度，避免重复和未经核实的回答', async t => {
  for (const [replies,extra] of [[[find],{allowedTools:['executeCommand']}], [[find,find],{}],
      [[find,{content:'已经核实全部文件'}],{}],[[read],{permission:()=> 'deny'}]]) {
    const { options, progress, requests, events } = await review(t,replies);
    const answer = await ask(goal,{...options,commands:[],...extra});
    assert.match(answer,/请贴出相关文件/);
    assert.doesNotMatch(answer,/已经核实/);
    assert.equal(requests.length,replies.length);
    assert.equal(progress().done,false);
    assert.deepEqual(progress().pending,[]);
    assert.equal(progress().delivery.state,'等待确认');
    assert.equal(events.filter(e=>e.type==='delivery').at(-1).report.outcome,'unverified');
  }
});

test('首轮接收只读补充后，工具范围同步变化', async t => {
  const {options,requests}=await review(t,[read,{content:'已读'}]);
  const queue=['只读，先不要修改代码'];
  await ask('优化 source.ts',{...options,takeInput:()=>queue.splice(0)});
  assert.ok(!names(requests[0]).includes('editFile'));
  assert.match(JSON.stringify(requests[0].messages),/只读评审/);
});
