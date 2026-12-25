import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { createElement } from 'react';
import { render } from 'ink';
import stringWidth from 'string-width';
import test from '../test-support/case.mjs';
import { fixture, toolRequest, temporaryWorkspace } from '../test-support/fixture.mjs';
import { ask, createSession, Profile, Runtime } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { actions } from '../dist/agent/actions.js';
import { App } from '../dist/tui/app.js';
import { clean } from '../dist/tui/display.js';
import { Journal, evidenceSummary, logRows, phase } from '../dist/tui/delivery.js';

const active = {
  stage: '检查通过', state: '执行中', goal: '修改数字', verified: false,
  criteria: {behavior:true, checks:['test']}, files: ['src/a.cjs'], checks: [], gaps: [], missing: [],
  impact: [], evidence: [{argv:['node','--test','a.test.cjs'], current:true, passed:true}],
};

test('区分命令成功、边界覆盖、审查缺项与过期证据，单独执行的脚本不计入测试', () => {
  const first = {...active, scripts:[{script:'copy.js'}], contract:{acceptance:[{},{}]},
    supplements:[{current:true,passed:true,cases:[{},{}]}], assessment:[{state:'已通过'},{state:'需修正'}],
    review:{omissions:['未检查文档']}};
  assert.doesNotMatch(phase(first), /已验收/);
  assert.match(evidenceSummary(first), /测试命令 1\/1.*边界用例 2 项通过.*独立审查 1\/2.*遗漏 1/);
  const stale = {...first, state:'待验证', outcome:'unverified',
    evidence:[{...active.evidence[0],current:false}], supplements:[{current:false,passed:true,cases:[{}]}]};
  assert.equal(phase(stale), '待验证');
  assert.match(evidenceSummary(stale), /测试命令 0\/1.*需重验.*边界用例需重验/);
  assert.doesNotMatch(evidenceSummary({...active,evidence:[],scripts:first.scripts}), /测试命令 1/);
  assert.match(evidenceSummary({...active, supplements:[{current:true,passed:false,cases:[{}]}]}), /1 项未验收/);
});

test('没有自动记录、任务不唯一或证据不全时不能通过快捷菜单提交', () => {
  const log = new Journal(active.goal,createSession());
  const data = {...active, stage:'已回读文件，结果待验证', state:'待验证', outcome:'unverified'};
  const run = {name:'run-00000000-0000-4000-8000-000000000000', done:false, goal:active.goal, created:new Date().toISOString()};
  log.delivery(data);
  log.ended=Date.now();
  assert.deepEqual(log.actions([run]),[]);
  log.notice(data.stage+' · src/a.cjs · 0 处相关引用 · /result 查看待验证项 · /result diff · /result undo');
  assert.deepEqual(log.actions([run]).map(row=>row.value),['show','diff','undo'].map(action=>'/result '+action+' '+run.name));
  assert.deepEqual(log.actions([run,run]),[]);
  assert.deepEqual(log.actions([{...run,goal:'其他任务'}]),[]);
  const old = {...run, created:new Date(log.started-1).toISOString()};
  assert.deepEqual(log.actions([old]),[]);
  log.delivery({...data,state:'完成',verified:true,outcome:'verified',gaps:['缺少记录']});
  assert.equal(log.actions([{...run, done:true}]).some(row=>row.value.includes('commit')),false);
});

test('日志分页不截断中英文、Emoji 和长路径', () => {
  const value = '文件夹/🧑‍💻/计费明细/结算记录.cjs';
  for (const width of [8,12,18,42]) {
    const lines = logRows([value],width);
    assert.equal(lines.join(''),value);
    assert.ok(lines.every(line=>stringWidth(line)<=width));
    assert.ok(lines.some(line=>line.includes('🧑‍💻')));
  }
});

async function terminal(t, respond, columns=80) {
  const profile = new Profile(temporaryWorkspace(t),temporaryWorkspace(t));
  const runtime = new Runtime({workspace:profile.root});
  const session = createSession();
  const checkpoints = new Checkpoints(profile);
  const context = {session, runtime, workspace:profile.root, checkpoints};
  const stdin = Object.assign(new PassThrough(),{isTTY:true,ref(){},unref(){},setRawMode(){}});
  const stdout = Object.assign(new PassThrough(),{columns,rows:24,isTTY:true});
  let output='';
  stdout.on('data',data=>{output+=data.toString()});
  const calls = [];
  const app = render(createElement(App,{
    runtime,session,budget:65536,model:'protocol-test',models:{},mode:()=>'auto',currentSession:()=>session,
    describe:error=>String(error),suggestion:()=>undefined,workflows:()=>[],buddy:()=>({enabled:false}),
    timeline:()=>[...checkpoints.history(context)].map(run=>({name:run.name,created:run.created,goal:run.progress.goal,done:run.progress.done,steps:[]})),
    async respond(line,controls) {
      calls.push(line);
      if (line.startsWith('/result ')) return actions(line.slice(8),checkpoints,{...context,...controls});
      return respond(line,{...context,...controls});
    },
  }),{stdin,stdout,patchConsole:false,exitOnCtrlC:false,debug:true});
  t.after(async()=>{app.unmount();await runtime.close()});
  await setImmediate();
  return {
    context,calls,
    output: () => clean(output),
    async press(...keys) {
      output='';
      for (const key of keys) {
        stdin.write(key);
        await setImmediate();
      }
    },
    async expect(pattern) {
      const start=Date.now();
      while (!pattern.test(clean(output)) && Date.now()-start<5000) await setTimeout(10);
      const content = clean(output);
      assert.match(content,pattern,content.slice(-1300));
    },
  };
}

test('首屏 Tab 只填入示例，用户可以修改再发送，任务结束后不会重现示例', async t => {
  const ui = await terminal(t, async line => '收到 ' + line);
  await ui.expect(/Tab 填入示例/);
  await ui.press('\t');
  await ui.expect(/Enter 发送/);
  assert.deepEqual(ui.calls, []);
  await ui.press(' 说明依赖');
  await ui.expect(/CYT Harness/);
  await ui.press('\r');
  await ui.expect(/收到 .*说明依赖/);
  assert.deepEqual(ui.calls, ['只读分析这个项目，怎么启动？ 说明依赖']);
  assert.doesNotMatch(ui.output(), /Tab 填入示例/);
});

test('默认保留工具失败提示，详细用量按需展开且不重复执行', async t => {
  const ui = await terminal(t, async (_, ctx) => {
    ctx.onEvent({type:'request',model:'protocol-test',contextBytes:10,prefix:''});
    ctx.onEvent({type:'usage',tokens:145,input:120,cached:60});
    ctx.onEvent({type:'toolStart',id:'one',name:'readFile',input:{path:'a.ts'}});
    ctx.onEvent({type:'toolEnd',id:'one',success:false});
    return '无法读取 a.ts';
  });
  await ui.press('查看文件','\r');
  await ui.expect(/无法读取 a.ts/);
  assert.match(ui.output(), /×.*读取/);
  assert.doesNotMatch(ui.output(), /145 tokens|工具成功 0\/1/);
  await ui.press('\x0f');
  await ui.expect(/工具成功 0\/1.*145 tokens/);
  assert.deepEqual(ui.calls, ['查看文件']);
});

test('Ink 真实按键暂停、补充、继续和停止，展开日志不会重发任务',async t=>{
  let controls;
  const ui = await terminal(t,async (_line,ctx)=>{
    controls=ctx;
    ctx.onEvent({type:'delivery',report:active});
    for (let i=0;i<10;i++) ctx.onEvent({type:'request',model:'protocol-test',contextBytes:10,prefix:''});
    return new Promise((_,reject)=>ctx.signal.addEventListener('abort',()=>reject(ctx.signal.reason),{once:true}));
  },52);
  await ui.press('修改数字','\r');
  await ui.expect(/测试命令 1\/1/);
  await ui.press('\x0f');
  await ui.expect(/请求 10 · protocol-test/);
  await ui.press('\x1b[5~');
  await ui.expect(/请求 1 · protocol-test/);
  await ui.press('\x0f','\x10');
  await ui.expect(/已暂停/);
  assert.equal(controls.steering.waiting,true);
  await ui.press('保留原测试','\r');
  assert.deepEqual(controls.takeInput(),['保留原测试']);
  assert.equal(controls.steering.waiting,false);
  await ui.press('\x10','\x10');
  assert.equal(controls.steering.waiting,false);
  await ui.press('\x1b');
  await ui.expect(/已中断/);
  assert.ok(controls.signal.aborted);
  assert.deepEqual(ui.calls,['修改数字']);
});

test('交付菜单绑定真实检查点，查看差异、填写提交说明、拒绝和批准回退均走原操作',async t=>{
  const {model}=await fixture(t,[toolRequest('writeFile',{path:'out.txt',content:'terminal-result',mode:'create'}),{content:'已写入'}]);
  const ui = await terminal(t,async (line,ctx)=>{
    ctx.checkpoints.begin(line);
    try {return await ask(line,{...ctx,model})}
    finally {ctx.checkpoints.finish()}
  },100);
  await ui.press('创建 out.txt','\r');
  await ui.expect(/Ctrl\+G 本次结果/);
  const id=ui.context.checkpoints.latest();
  const file=join(ui.context.workspace,'out.txt');
  const down='\x1b[B';
  await ui.press('\x07',down,'\r');
  await ui.expect(/\+terminal-result/);
  assert.equal(ui.calls.at(-1),'/result diff '+id);
  await ui.press('\x07',down,down,down,'\r');
  await ui.expect(/填写提交说明/);
  assert.equal(ui.calls.length,2);
  await ui.press('\x15','\x07',down,down,'\r');
  await ui.expect(/需要授权/);
  await ui.press('n');
  await ui.expect(/未批准|取消|拒绝/);
  assert.equal(readFileSync(file,'utf8'),'terminal-result');
  await ui.press('\x07',down,down,'\r');
  await ui.expect(/需要授权/);
  await ui.press('y');
  await ui.expect(/已回退 1 个文件/);
  assert.equal(existsSync(file),false);
  assert.deepEqual(ui.calls.slice(2),['/result undo '+id,'/result undo '+id]);
});
