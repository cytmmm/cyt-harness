import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';
import { ask } from '../dist/index.js';
import { inferCriteria } from '../dist/agent/intent.js';

const question = '你来点评一下这个项目，哪里值得优化？';
const reply = (kind, evidence = question) => ({content:JSON.stringify({kind,evidence,behavior:false})});
const edit = toolRequest('writeFile',{path:'note.md',content:'changed',mode:'overwrite'});
const done = {content:'已分析'};
const names = req => req.tools?.map(item=>item.function.name) ?? [];

async function setup(t,responses) {
  const workspace=temporaryWorkspace(t);
  const file=join(workspace,'note.md');
  writeFileSync(file,'initial');
  const {model,requests}=await fixture(t,responses);
  const events=[];
  return {options:{workspace,model,onEvent:e=>events.push(e)},requests,events,content:()=>readFileSync(file,'utf8')};
}

test('四种项目评价表达在同步预判和实际模型请求中都不开放写入',async t=>{
  for (const text of ['评价一下这个项目','帮我看看这个项目','你来点评一下这个项目',question]) {
    const result=inferCriteria(text);
    assert.equal(result.readOnly,true,text);
    assert.equal(result.change,false,text);
    const {options,requests,content}=await setup(t,req=>req.tools ? edit : reply('review',text));
    await assert.rejects(ask(text,options),/只读/);
    assert.ok(!names(requests.at(-1)).includes('writeFile'));
    assert.equal(content(),'initial');
  }
});

test('语义判断仅接收本轮输入，无工具、无工作区数据，主请求仍能实际读取',async t=>{
  const {options,requests,content}=await setup(t,[reply('review'),toolRequest('readFile',{path:'note.md'}),done]);
  assert.equal(await ask(question,options),'已分析');
  assert.equal(requests.length,3);
  assert.deepEqual(names(requests[0]),[]);
  assert.deepEqual(JSON.parse(requests[0].messages.at(-1).content),{text:question});
  assert.doesNotMatch(JSON.stringify(requests[0]),/initial|note\.md/);
  assert.equal(requests[2].messages.at(-1).content,'initial');
  assert.equal(content(),'initial');
});

test('伪造依据、格式错误、越权字段和不确定判定只能收窄权限',async t=>{
  for (const result of [reply('change','优化'),reply('change','修改 note.md'),reply('clarify'),
    {content:'invalid'},{content:JSON.stringify({...JSON.parse(reply('change').content),commands:['touch']})}]) {
    const {options,content,requests,events}=await setup(t,[result,done]);
    await ask(question,{...options,approve(){assert.fail('无有效依据不得申请写入')}});
    assert.ok(!names(requests[1]).includes('editFile'));
    assert.ok(events.some(e=>e.type==='notice' && e.text.includes('只读')));
    assert.equal(content(),'initial');
  }
});

test('错误的修改分类不能独立获得授权，拒绝或非交互模式均保持只读',async t=>{
  for (const approve of [undefined,request=>{assert.equal(request.name,'confirmProjectChange');return false}]) {
    const {options,content}=await setup(t,[reply('change'),edit]);
    await assert.rejects(ask(question,{...options,approve}),/只读/);
    assert.equal(content(),'initial');
  }
});

test('用户确认后仍需遵守工具权限与实际写入验收',async t=>{
  const text='这个项目的说明帮我润色一遍';
  const {options,content,requests}=await setup(t,[reply('change',text),edit,{content:'完成'}]);
  await ask(text,{...options,approve:r=>r.name==='confirmProjectChange'});
  assert.ok(names(requests[1]).includes('writeFile'));
  assert.equal(content(),'changed');
  const denied=await setup(t,[reply('change',text),edit]);
  await assert.rejects(ask(text,{...denied.options,approve:()=>true,permission:r=>r.name==='writeFile'?'deny':'allow'}),/权限/);
  assert.equal(denied.content(),'initial');
});

test('分类期间收到的只读要求优先于已确认的变更',async t=>{
  const {options,requests,content}=await setup(t,[reply('change'),edit]);
  const queue=[];
  await assert.rejects(ask(question,{...options,approve:()=>{queue.push('只读，禁止修改');return true},
    takeInput:()=>queue.splice(0)}),/只读/);
  assert.ok(!names(requests[1]).includes('writeFile'));
  assert.equal(content(),'initial');
});

test('中途点评先收回原任务写权限，明确禁止修改不会进入模型授权判断',async t=>{
  const {options,content,requests}=await setup(t,[reply('review'),edit]);
  const queue=[question];
  await assert.rejects(ask('修改 note.md',{...options,takeInput:()=>queue.splice(0)}),/只读/);
  assert.deepEqual(names(requests[0]),[]);
  assert.equal(content(),'initial');
  const no=await setup(t,[edit]);
  await assert.rejects(ask(question+'，禁止修改文件',{...no.options,approve:()=>true}),/只读/);
  assert.equal(no.requests.length,1);
  assert.equal(no.content(),'initial');
});
