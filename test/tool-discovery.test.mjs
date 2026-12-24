import assert from 'node:assert/strict';
import test from '../test-support/case.mjs';
import { ask, Runtime, createSession } from '../dist/index.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';

const select = (...names) => toolRequest('loadTools', {names});
const names = request => request.tools?.map(tool => tool.function.name) ?? [];
const calc = toolRequest('calculate', {left: 7, operator: '*', right: 6});
const done = {content: '完成'};
const system = request => request.messages.find(row => row.role === 'system').content;

test('同一任务按用途查找、批量加载，再次提问恢复精简目录', async t => {
  const workspace = temporaryWorkspace(t);
  const runtime = new Runtime({workspace});
  t.after(() => runtime.close());
  const { model, requests } = await fixture(t, [
    toolRequest('loadTools', {query:'计算'}), select('calculate','currentTime','calculate'), calc, done, done, done,
  ]);
  const options = {model, runtime, session:createSession()};
  await ask('计算时间', options);
  await ask('再聊聊', options);
  await ask('再聊聊', {model, runtime, toolDiscovery:false});
  const [first, found, loaded, result, fresh, full] = requests;
  assert.ok(names(first).includes('loadTools'));
  assert.ok(names(first).includes('readFile'));
  assert.doesNotMatch(system(first), /currentTime|webFetch|calculate/);
  assert.ok(!names(first).includes('calculate'));
  assert.match(found.messages.at(-1).content, /calculate/);
  assert.deepEqual(found.tools, first.tools);
  assert.deepEqual(names(loaded).filter(x => !names(first).includes(x)).sort(), ['calculate','currentTime']);
  assert.match(system(loaded), /currentTime/);
  assert.equal(result.messages.at(-1).content, '42');
  assert.deepEqual(fresh.tools, first.tools);
  assert.doesNotMatch(system(fresh), /currentTime/);
  assert.ok(!names(full).includes('loadTools'));
  assert.ok(Buffer.byteLength(JSON.stringify(first.tools)) < Buffer.byteLength(JSON.stringify(full.tools)));
  t.diagnostic('首轮工具数量 ' + names(first).length + '/' + names(full).length + '，工具定义字节数 ' +
    Buffer.byteLength(JSON.stringify(first.tools)) + '/' + Buffer.byteLength(JSON.stringify(full.tools)));
});

test('同轮加载和调用不提前执行，下一轮的委派使用独立目录', async t => {
  const workspace = temporaryWorkspace(t);
  const load = select('calculate','subAgent');
  const { model, requests } = await fixture(t, [
    { content:null, tool_calls:[...load.tool_calls, ...calc.tool_calls] },
    calc, toolRequest('subAgent', {task:'只返回结论'}), done, done,
  ]);
  const calls = [];
  await ask('求值', {workspace, model, onTool:name => calls.push(name)});
  assert.deepEqual(calls, ['loadTools','calculate','subAgent']);
  assert.ok(names(requests[1]).includes('calculate'));
  assert.equal(requests[2].messages.at(-1).content, '42');
  assert.ok(!names(requests[3]).includes('calculate'));
  assert.doesNotMatch(JSON.stringify(requests[3].tools), /subAgent|memoryWrite/);
});

test('白名单内按需选择，错误批次不部分生效，真正调用仍会被拒绝', async t => {
  const { model, requests } = await fixture(t, [select('calculate','memoryWrite'), select('calculate'), calc]);
  const workspace = temporaryWorkspace(t);
  await assert.rejects(ask('求值', {model, workspace, allowedTools:['loadTools','calculate','readFile'],
    permission: ({name}) => name === 'calculate' ? 'deny' : 'allow'}), /没有执行权限/);
  assert.doesNotMatch(JSON.stringify(requests[0]), /memoryWrite|webSearch/);
  assert.ok(!names(requests[1]).includes('calculate'));
  assert.match(requests[1].messages.at(-1).content, /未加载/);
  assert.ok(names(requests[2]).includes('calculate'));
});

test('只读任务的目录和加载结果都不开放写入及委派', async t => {
  const { model, requests } = await fixture(t, [select('memoryWrite','subAgent'),done]);
  await ask('只读分析项目，不要修改文件', {model, workspace:temporaryWorkspace(t)});
  assert.doesNotMatch(JSON.stringify(requests[0].tools), /memoryWrite|subAgent|writeFile/);
  assert.match(requests[1].messages.at(-1).content, /未加载/);
});

test('提前调用延迟工具不会执行，提示加载后仅执行一次', async t => {
  const { model, requests } = await fixture(t, [calc, select('calculate'),calc,done]);
  const calls = [];
  await ask('求值', {model,workspace:temporaryWorkspace(t),onTool: name => calls.push(name)});
  assert.match(requests[1].messages.at(-1).content, /loadTools/);
  assert.deepEqual(calls, ['loadTools','calculate']);
  assert.equal(requests[3].messages.at(-1).content, '42');
});
