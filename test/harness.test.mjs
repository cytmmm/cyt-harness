import { fixture, toolRequest, temporaryWorkspace } from '../test-support/fixture.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from '../test-support/case.mjs';
import { ask, configuredModel, createSession, dispatchTool, getAllBaseTools, registerHook, runCommand, runSubAgent } from '../dist/index.js';

test('截断时先扩大输出，再保留已生成文字续写，截断的工具不执行', async t => {
  const workspace = temporaryWorkspace(t);
  const partial = toolRequest('writeFile', { path: 'bad.txt', content: '不能写入' });
  const { model, requests } = await fixture(t, [
    { ...partial, finish: 'length' }, { content: '前半', finish: 'length' }, { content: '后半' },
  ]);
  assert.equal(await ask('生成文本', { model, workspace, maxSteps: 1 }), '前半后半');
  assert.deepEqual(requests.map(r => r.max_tokens), [8192, 65536, 65536]);
  assert.deepEqual(requests[0].messages, requests[1].messages);
  assert.equal(requests[2].messages.at(-2).content, '前半');
  assert.deepEqual(dispatchTool('listDirectory', {}, { workspace }), []);
});

test('413 触发一次紧急压缩，不重放上一轮工具，第二次超限停止', async t => {
  const workspace = temporaryWorkspace(t);
  writeFileSync(join(workspace, 'document.txt'), 'z'.repeat(6000));
  const { model, requests } = await fixture(t, [
    toolRequest('readFile', { path: 'document.txt' }), { httpStatus: 413 }, { httpStatus: 413 },
  ]);
  const calls = [];
  await assert.rejects(ask('查看文件', { model, workspace, onTool: name => calls.push(name) }),
    error => error.statusCode === 413);
  assert.equal(requests.length, 3);
  assert.deepEqual(calls, ['readFile']);
  assert.match(requests[2].messages.at(-1).content, /中段已省略/);
  assert.equal(requests[2].messages.at(-1).tool_call_id, 'readFile-id');
});

test('429 后重试当前请求，文件只追加一次', async t => {
  const workspace = temporaryWorkspace(t);
  const { model, requests } = await fixture(t, [
    toolRequest('writeFile', { path: 'log.txt', mode: 'append', content: 'once' }),
    { httpStatus: 429 }, { content: '已完成' },
  ]);
  assert.equal(await ask('写入', { model, workspace }), '已完成');
  assert.deepEqual(requests[1].messages, requests[2].messages);
  assert.equal(dispatchTool('readFile', { path: 'log.txt' }, { workspace }), 'once');
});

test('连续三次 529 切换备用模型，保留原问题', async t => {
  const primary = await fixture(t, Array(3).fill({ httpStatus: 529 }));
  const backup = await fixture(t, [{ content: '恢复成功' }]);
  assert.equal(await ask('问题', { model: primary.model, fallbackModel: backup.model }), '恢复成功');
  assert.equal(primary.requests.length, 3);
  assert.deepEqual(backup.requests[0].messages, primary.requests[0].messages);
});

test('鉴权失败不重试，续写达到三次时显式失败', async t => {
  const auth = await fixture(t, [{ httpStatus: 401 }]);
  await assert.rejects(ask('问题', { model: auth.model }), error => error.statusCode === 401);
  assert.equal(auth.requests.length, 1);
  const truncated = await fixture(t, Array(5).fill({ content: '未完成', finish: 'length' }));
  await assert.rejects(ask('问题', { model: truncated.model }), /已续写 3 次/);
  assert.equal(truncated.requests.length, 5);
});

test('独立进程可复用记忆，精确去重，索引与原文分离', t => {
  const workspace = temporaryWorkspace(t);
  function cli(line) {
    const result = spawnSync(process.execPath, ['dist/cli.js', line], {
      env: { ...process.env, HARNESS_WORKSPACE: workspace, HARNESS_ALLOWED_TOOLS: 'memoryRead,memoryWrite,memorySearch' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trimEnd();
  }
  const command = '/memory save 默认模型 平时使用 DeepSeek Flash';
  const saved = JSON.parse(cli(command));
  assert.equal(JSON.parse(cli(command)).id, saved.id);
  assert.deepEqual(JSON.parse(cli('/memory search 模型')), [saved]);
  assert.equal(cli('/memory read ' + saved.id), '平时使用 DeepSeek Flash');
  assert.deepEqual(dispatchTool('memorySearch', {}, { workspace: temporaryWorkspace(t) }), []);
  writeFileSync(join(workspace, '.harness-memory', saved.id + '.md'), '内容被修改');
  assert.deepEqual(dispatchTool('memorySearch', {}, { workspace }), [saved]);
  assert.throws(() => dispatchTool('memoryRead', { id: saved.id }, { workspace }), /校验失败/);
});

test('新会话可见索引，非相关正文按编号读取，权限 Hook 可拒绝', async t => {
  const workspace = temporaryWorkspace(t);
  const data = { title: '上线约定', content: 'exact-marker  42\n保留末尾换行\n' };
  const writer = await fixture(t, [toolRequest('memoryWrite', data), { content: '已保存' }]);
  await ask('请记住约定', { model: writer.model, workspace, session: createSession(), allowedTools: ['memoryWrite'] });
  const [entry] = dispatchTool('memorySearch', { query: '约定' }, { workspace });
  const { model, requests } = await fixture(t, [
    toolRequest('memorySearch', { query: '约定' }),
    toolRequest('memoryRead', { id: entry.id }), { content: '已查到' },
  ]);
  await ask('查找以前的记录', { model, workspace, session: createSession(), allowedTools: ['memoryRead','memorySearch'] });
  assert.match(JSON.stringify(requests[0]), /上线约定/);
  assert.doesNotMatch(JSON.stringify(requests[0]), /exact-marker/);
  assert.match(JSON.stringify(requests[1]), /上线约定/);
  assert.doesNotMatch(JSON.stringify(requests[1]), /exact-marker/);
  assert.equal(requests[2].messages.at(-1).content, data.content);
  assert.throws(() => dispatchTool('memoryRead', { id: entry.id }, { workspace, allowedTools: [] }), /权限/);
  assert.throws(() => dispatchTool('memoryRead', { id: '../other' }, { workspace }), /id/);
});

test('系统提示按权限组装，命中缓存不会复用上次的问题或待办，编辑后自动刷新', async t => {
  const workspace = temporaryWorkspace(t);
  const promptFile = join(workspace, 'prompts.yaml');
  const config = [
    'sections:',
    '  - {id: base, roles: [parent], text: base-v1}',
    '  - {id: tasks, roles: [parent], tools: [todoWrite], text: todo-rules}',
    '  - {id: math, roles: [parent], tools: [calculate], text: math-rules}',
    'labels: {todos: todos, task: task, summary: summary}',
  ].join('\n');
  writeFileSync(promptFile, config);
  const { model, requests } = await fixture(t, Array.from({ length: 4 }, () => ({ content: '完成' })));
  const options = { promptFile, workspace, model, allowedTools: ['todoWrite'] };
  const session = createSession();
  runCommand('/todo add first-note', undefined, session);
  await ask('first-question', { ...options, session });
  await ask('second-question', options);
  assert.match(requests[0].messages.at(-1).content, /first-note/);
  assert.equal(requests[1].messages.at(-1).content, 'second-question');
  assert.doesNotMatch(JSON.stringify(requests[1]), /first-note|first-question/);
  await ask('third-question', { ...options, allowedTools: ['calculate'] });
  writeFileSync(promptFile, config.replace('base-v1', 'base-new-version'));
  await ask('fourth-question', options);
  const systems = requests.map(request => request.messages.find(m => m.role === 'system').content);
  assert.deepEqual(systems, [
    'base-v1\n\ntodo-rules', 'base-v1\n\ntodo-rules', 'base-v1\n\nmath-rules', 'base-new-version\n\ntodo-rules',
  ]);
  writeFileSync(promptFile, config.replace('id: math', 'id: base'));
  await assert.rejects(ask('配置错误', options), /ID 重复/);
  assert.equal(requests.length, 4);
});

test('子 Agent 只接收委派任务，待办和工具往返不进入父上下文', async t => {
  const session = createSession();
  runCommand('/todo add parent-only', undefined, session);
  const { model, requests } = await fixture(t, [
    toolRequest('subAgent', { task: '整理子任务' }),
    toolRequest('todoWrite', { todos: [{ content: 'child-only', status: 'pending' }] }),
    { content: '整理完毕' }, { content: '主任务完成' },
  ]);
  const calls = [];
  const answer = await ask('parent-prompt', {
    model, session, toolDiscovery: false, onTool: (...args) => calls.push(args),
  });
  assert.equal(answer, '主任务完成');
  assert.equal(requests.length, 4);
  const [parent, child, childEnd, parentEnd] = requests;
  assert.match(JSON.stringify(parent.messages), /parent-only/);
  assert.equal(child.messages.at(-1).content, '整理子任务');
  const childSystem = child.messages.find(message => message.role === 'system').content;
  assert.match(childSystem, /子 Agent/);
  assert.doesNotMatch(childSystem, /subAgent|memoryWrite|memoryRead|memorySearch/);
  assert.doesNotMatch(JSON.stringify([child.messages, childEnd.messages]), /parent-only|parent-prompt/);
  assert.ok(!child.tools.some(tool => tool.function.name === 'subAgent'));
  assert.ok(!child.tools.some(tool => tool.function.name.startsWith('memory')));
  assert.match(JSON.stringify(childEnd.messages), /child-only/);
  assert.doesNotMatch(JSON.stringify(parentEnd.messages), /child-only|todoWrite-id/);
  assert.equal(parentEnd.messages.at(-1).content, '整理完毕');
  assert.equal(parentEnd.messages.at(-1).tool_call_id, 'subAgent-id');
  assert.deepEqual(calls, [['subAgent', '整理完毕']]);
  assert.deepEqual(session.todos, [{ content: 'parent-only', status: 'pending' }]);
});

test('直接委派仍须授权，子 Agent 无法扩大工具权限', async t => {
  const { model, requests } = await fixture(t, [calculation(4)]);
  await assert.rejects(runSubAgent('计算', { model, allowedTools: [] }), /没有执行权限/);
  assert.equal(requests.length, 0);
  await assert.rejects(runSubAgent('计算', { model, allowedTools: ['subAgent'] }), /没有执行权限.*calculate/);
  assert.equal(requests.length, 1);
});

test('超过触发线时优先复用重复输出，原始问题和最近一轮保持完整', async t => {
  const workspace = temporaryWorkspace(t);
  const text = 'duplicate'.repeat(300);
  writeFileSync(join(workspace, 'notes.txt'), text);
  const first = toolRequest('readFile', { path: 'notes.txt' });
  first.tool_calls[0].id = 'earlier-read';
  const { model, requests } = await fixture(t, [
    first, toolRequest('readFile', { path: 'notes.txt' }), { content: '完成' },
  ]);
  await ask('读取两次', { model, workspace, contextBytes: 4200 });
  assert.equal(requests.length, 3);
  const messages = requests[2].messages;
  assert.equal(messages.find(m => m.role === 'user').content, '读取两次');
  assert.match(messages.find(m => m.tool_call_id === 'earlier-read').content, /重复结果/);
  assert.equal(messages.at(-1).content, text);
});

test('旧文件输出本地缩短后达标，保留调用配对且不请求摘要', async t => {
  const workspace = temporaryWorkspace(t);
  const text = 'HEAD' + 'x'.repeat(6000) + 'TAIL';
  writeFileSync(join(workspace, 'long.txt'), text);
  const { model, requests } = await fixture(t, [
    toolRequest('readFile', { path: 'long.txt' }), calculation(4), { content: '完成' },
  ]);
  await ask('处理长文本', { model, workspace, allowedTools: ['readFile','calculate','memoryWrite'], contextBytes: 4000 });
  assert.equal(requests.length, 3);
  assert.equal(requests[1].messages.at(-1).content, text);
  const old = requests[2].messages.find(m => m.tool_call_id === 'readFile-id');
  assert.match(old.content, /^HEAD.*\n.*省略.*\n.*TAIL$/);
  assert.equal(requests[2].messages.at(-1).content, '21');
  const entries = dispatchTool('memorySearch', { query: 'readFile' }, { workspace });
  assert.equal(entries.length, 1);
  const saved = JSON.parse(dispatchTool('memoryRead', { id: entries[0].id }, { workspace }));
  assert.equal(saved.at(-1).content[0].output.value, text);
});

test('本地压缩仍超限才请求一次独立摘要，摘要不含用户问题且下轮复用', async t => {
  const workspace = temporaryWorkspace(t);
  writeFileSync(join(workspace, 'long.txt'), 'evidence-'.repeat(800));
  const { model, requests } = await fixture(t, [
    toolRequest('readFile', { path: 'long.txt' }), calculation(4),
    toolRequest('currentTime', { timeZone: 'UTC' }), { content: '结束' },
  ]);
  const summary = await fixture(t, [{ content: '提取的事实' }]);
  await ask('保留原始用户任务', {
    model, summaryModel: summary.model, workspace, toolDiscovery: false, contextBytes: 1900,
  });
  assert.equal(summary.requests.length, 1);
  assert.doesNotMatch(summary.requests[0].messages[0].content, /subAgent|todoWrite|memoryRead/);
  const [archived] = dispatchTool('memorySearch', { query: '压缩归档' }, { workspace });
  const original = dispatchTool('memoryRead', { id: archived.id }, { workspace });
  assert.ok(original.includes('evidence-'.repeat(800)));
  assert.doesNotMatch(original, /保留原始用户任务|提取的事实/);
  assert.equal(summary.requests[0].tools, undefined);
  assert.doesNotMatch(JSON.stringify(summary.requests[0].messages), /保留原始用户任务|calculate/);
  assert.match(JSON.stringify(summary.requests[0].messages), /evidence/);
  assert.equal(requests.length, 4);
  for (const step of requests.slice(2)) {
    const history = JSON.stringify(step.messages);
    assert.match(history, /提取的事实/);
    assert.match(history, /保留原始用户任务/);
    assert.doesNotMatch(history, /evidence|readFile-id/);
    assert.equal(step.messages.find(m => m.tool_call_id === 'calc-1').content, '21');
  }
});

test('技能按需加载，首次请求只有目录，正文仅在使用它的提问中出现', async t => {
  const workspace = temporaryWorkspace(t);
  for (const name of ['first', 'second']) {
    const folder = join(workspace, 'skills', name);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), [
      '---', 'name: ' + name, 'description: >-', '  适用场景 ' + name, '---', 'BODY-' + name,
    ].join('\r\n'));
  }
  const { model, requests } = await fixture(t, [
    toolRequest('loadSkill', { name: 'second' }), { content: '完成' }, { content: '你好' },
  ]);
  const session = createSession();
  await ask('使用 second', { model, workspace, session });
  await ask('你好', { model, workspace, session });
  const catalog = requests[0].tools.find(entry => entry.function.name === 'loadSkill');
  assert.match(catalog.function.description, /适用场景 first/);
  assert.match(catalog.function.description, /适用场景 second/);
  assert.doesNotMatch(JSON.stringify(requests[0]), /BODY-/);
  assert.equal(requests[1].messages.at(-1).content, 'BODY-second');
  assert.doesNotMatch(JSON.stringify(requests[1]), /BODY-first/);
  assert.doesNotMatch(JSON.stringify(requests[2]), /BODY-/);
});

test('未选中技能时不检查正文，禁用时不披露目录，拒绝路径越界', async t => {
  const workspace = temporaryWorkspace(t);
  const folder = join(workspace, 'skills', 'empty');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'SKILL.md'), '---\nname: empty\ndescription: private-catalog\n---\n');
  assert.match(runCommand('/skills', undefined, undefined, { workspace }), /private-catalog/);
  assert.throws(() => dispatchTool('loadSkill', { name: 'empty' }, { workspace }), /正文为空/);
  assert.throws(() => dispatchTool('loadSkill', { name: '../empty' }, { workspace }), /name/);
  assert.throws(() => dispatchTool('loadSkill', { name: 'empty' }, { workspace, allowedTools: [] }), /权限/);
  const { model, requests } = await fixture(t, [{ content: '完成' }]);
  await ask('提问', { model, workspace, allowedTools: ['calculate'] });
  assert.deepEqual(requests[0].tools.map(entry => entry.function.name), ['calculate']);
  assert.doesNotMatch(JSON.stringify(requests[0]), /private-catalog|loadSkill/);
});

test('新建、追加、读取、列目录和显式覆盖在同一工作区生效', t => {
  const workspace = temporaryWorkspace(t);
  const command = line => runCommand(line, undefined, undefined, { workspace });
  command('/write "会议 笔记.txt" 第一行');
  assert.throws(() => command('/write "会议 笔记.txt" 冲突'), /EEXIST/);
  command('/append "会议 笔记.txt" 追加内容');
  assert.equal(command('/ls'), '会议 笔记.txt');
  assert.equal(command('/read 会议 笔记.txt'), '第一行追加内容');
  command('/overwrite "会议 笔记.txt" 已覆盖');
  assert.equal(command('/read 会议 笔记.txt'), '已覆盖');
});

test('权限拒绝后不写入，文件路径不能指向上层、隐藏项和链接', t => {
  const workspace = temporaryWorkspace(t);
  const call = path => dispatchTool('writeFile', { path, content: '测试' }, { workspace });
  assert.throws(() => runCommand('/write denied.txt 测试', [], undefined, { workspace }), /权限/);
  assert.deepEqual(dispatchTool('listDirectory', {}, { workspace }), []);
  assert.throws(() => call('../outside.txt'), /上级目录/);
  assert.throws(() => call('.env'), /隐藏项/);
  assert.throws(() => call(join(workspace, 'absolute.txt')), /相对路径/);
  const other = temporaryWorkspace(t);
  symlinkSync(other, join(workspace, 'link'), 'junction');
  assert.throws(() => call('link/outside.txt'), /链接/);
});

test('在临时工作区运行授权的 Node 文件，拒绝额外参数并报告非零退出码', async t => {
  const workspace = temporaryWorkspace(t);
  const options = { workspace, commands: [['node', 'hello.cjs']] };
  const run = line => runCommand(line, undefined, undefined, options);
  run('/write hello.cjs console.log("运行成功")');
  const result = JSON.parse(await run('/exec node hello.cjs'));
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.trim(), '运行成功');
  assert.throws(() => run('/exec node hello.cjs extra'), /未获授权/);
  run('/overwrite hello.cjs process.exit(7)');
  await assert.rejects(run('/exec node hello.cjs'), /进程失败 · 7/);
});

test('模型写入后再读取同一文件，内容随正确的调用 ID 返回', async t => {
  const workspace = temporaryWorkspace(t);
  const path = 'example.txt';
  const call = (name, input) => ({
    content: null, tool_calls: [{ id: name + '-id', type: 'function',
      function: { name, arguments: JSON.stringify(input) } }],
  });
  const { model, requests } = await fixture(t, [
    call('writeFile', { path, content: '测试内容' }), call('readFile', { path }), { content: '写入并读回' },
  ]);
  await ask('写入再读回', { model, workspace });
  assert.equal(requests[2].messages.at(-1).tool_call_id, 'readFile-id');
  assert.equal(requests[2].messages.at(-1).content, '测试内容');
});

function calculation(right) {
  return {
    content: null,
    tool_calls: [{
      id: 'calc-1', type: 'function',
      function: { name: 'calculate', arguments: JSON.stringify({ left: 84, operator: '/', right }) },
    }],
  };
}

test('模型写入的待办回传给模型，同一会话下一次提问仍能读取', async t => {
  const session = createSession();
  const todos = [{ content: '编写测试', status: 'in_progress', activeForm: '正在编写测试' }];
  const { model, requests } = await fixture(t, [
    { content: null, tool_calls: [{ id: 'todo-1', type: 'function',
      function: { name: 'todoWrite', arguments: JSON.stringify({ todos }) } }] },
    { content: '已记录' }, { content: '正在编写测试' },
  ]);
  await ask('记录正在做的任务', { model, session });
  assert.deepEqual(JSON.parse(requests[1].messages.at(-1).content), { todos });
  assert.match(runCommand('/todo', undefined, session), /正在编写测试/);
  await ask('当前进度如何', { model, session });
  assert.match(requests[2].messages.at(-1).content, /编写测试/);
  assert.deepEqual(createSession().todos, []);
});

test('本地待办切换状态，权限拒绝和非法写入保留原清单', () => {
  const session = createSession();
  const command = (line, allowed) => runCommand(line, allowed, session);
  assert.match(command('/todo add 写文档'), /待办/);
  assert.match(command('/todo start 1'), /进行中/);
  assert.throws(() => command('/todo clear', ['calculate']), /没有执行权限/);
  assert.throws(() => dispatchTool('todoWrite', {
    todos: [{ content: '  ', status: 'pending' }],
  }, { session }), /content/);
  assert.deepEqual(session.todos, [{ content: '写文档', status: 'in_progress' }]);
  assert.match(command('/todo done 1'), /已完成/);
  assert.equal(command('/todo clear'), '暂无待办');
});

test('普通提问直接返回文本', async t => {
  const { model, requests } = await fixture(t, [{ content: '你好' }]);
  assert.equal(await ask('你好', { model, workspace: temporaryWorkspace(t) }), '你好');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].messages.at(-1).content, '你好');
});

test('工具调用后带原调用 ID 和运算结果再次请求模型', async t => {
  const { model, requests } = await fixture(t, [calculation(4), { content: '商是 21' }]);
  const calls = [];
  const answer = await ask('84 除以 4', { model, toolDiscovery: false, workspace: temporaryWorkspace(t), onTool: (...args) => calls.push(args) });
  assert.equal(requests[0].url, '/v1/chat/completions');
  const names = requests[0].tools.map(x => x.function.name);
  assert.ok(names.includes('calculate') && names.includes('subAgent'));
  assert.ok(!names.includes('loadSkill'));
  assert.deepEqual(calls, [['calculate', 21]]);
  assert.equal(requests.length, 2);
  const last = requests[1].messages.at(-1);
  assert.equal(last.role, 'tool');
  assert.equal(last.tool_call_id, 'calc-1');
  assert.equal(last.content, '21');
  assert.equal(answer, '商是 21');
});

test('工具分发拒绝未知名称和不合法参数，工具对象也遵守权限', () => {
  const input = { left: 84, operator: '/', right: 4 };
  const calculator = getAllBaseTools().find(entry => entry.name === 'calculate');
  assert.equal(dispatchTool('calculate', input), 21);
  assert.throws(() => dispatchTool('constructor', {}), /未知工具/);
  assert.throws(() => dispatchTool('calculate', { ...input, allowedTools: ['calculate'] }), /allowedTools/);
  assert.throws(() => calculator.execute(input, { allowedTools: [] }), /没有执行权限/);
  assert.throws(() => runCommand('/time UTC', ['calculate']), /没有执行权限/);
});

test('未授权时优先拒绝调用，跳过工具内部的结构校验和业务校验', () => {
  assert.throws(() => dispatchTool('calculate', {}, { allowedTools: [] }), /没有执行权限/);
  assert.throws(() => runCommand('/calc 84 / 0', ['currentTime']), /没有执行权限/);
  assert.throws(() => runCommand('/calc 84 / 0', ['calculate']), /除数不能为 0/);
});

test('模型请求未获授权的工具时，停止执行且不发送下一轮请求', async t => {
  const { model, requests } = await fixture(t, [calculation(0)]);
  await assert.rejects(ask('算一下', {
    model, allowedTools: ['currentTime'],
  }), /没有执行权限/);
  assert.equal(requests.length, 1);
});

test('注册表按工具名筛选，拒绝后不运行后续 Hook，注销后恢复', t => {
  const events = [];
  const remove = registerHook('beforeToolUse', {
    name: 'blockCalculation', toolName: 'calculate',
    run({ tool }) { events.push(tool.name); return false; },
  });
  t.after(remove);
  t.after(registerHook('beforeToolUse', {
    name: 'last',
    run({ tool }) { events.push('last:' + tool.name); return true; },
  }));
  assert.throws(() => runCommand('/calc 84 / 4', []), /没有执行权限/);
  assert.deepEqual(events, []);
  runCommand('/time UTC');
  assert.throws(() => runCommand('/calc 84 / 0'), /blockCalculation/);
  assert.deepEqual(events, ['last:currentTime', 'calculate']);
  remove();
  assert.equal(runCommand('/calc 84 / 4'), '21');
  assert.equal(events.at(-1), 'last:calculate');
});

test('模型调用同样经过注册表，默认权限 Hook 不能被同名注册覆盖', async t => {
  assert.throws(() => registerHook('beforeToolUse', { name: 'checkPermission', run: () => true }), /名称重复/);
  t.after(registerHook('beforeToolUse', {
    name: 'rejectModelCalculation', toolName: 'calculate', run: () => false,
  }));
  const { model, requests } = await fixture(t, [calculation(4)]);
  await assert.rejects(ask('算一下', { model, allowedTools: ['calculate'] }), /rejectModelCalculation/);
  assert.equal(requests.length, 1);
});

test('除零时中止并报告工具错误', async t => {
  const { model, requests } = await fixture(t, [calculation(0)]);
  await assert.rejects(ask('84 除以 0', { model, allowedTools: ['calculate'] }), /除数不能为 0/);
  assert.equal(requests.length, 1);
});

test('调用轮数用尽时不会返回未完成的回答', async t => {
  const { model } = await fixture(t, [calculation(4)]);
  await assert.rejects(ask('84 除以 4', { model, maxSteps: 1 }), /未完成回答/);
});

test('命令行从标准输入读取并返回运算结果', () => {
  const result = spawnSync(process.execPath, ['dist/cli.js'], { input: '/calc -2.5 * 4\n', encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '-10');
  assert.equal(result.stderr, '');
});

test('时区、非法表达式和配置校验', async () => {
  assert.match(runCommand('/time Asia/Shanghai'), /\d{2}:\d{2}:\d{2} \(Asia\/Shanghai\)/);
  assert.throws(() => runCommand('/time Invalid/Zone'), RangeError);
  assert.throws(() => runCommand('/calc 1 + 2 garbage'), /用法/);
  assert.throws(() => configuredModel({}), /DEEPSEEK_API_KEY/);
  assert.throws(() => configuredModel({ AI_PROVIDER: 'compatible' }), /AI_BASE_URL/);
  assert.throws(() => configuredModel({ AI_PROVIDER: 'typo' }), /AI_PROVIDER/);
  await assert.rejects(ask('  '), /请输入问题/);
});

test('DeepSeek 默认模型按官方格式鉴权，工具调用后带回思考字段', async () => {
  const key = randomUUID();
  const requests = [];
  const model = configuredModel({ DEEPSEEK_API_KEY: key }, async (url, init) => {
    const request = new Request(url, init);
    assert.equal(request.url, 'https://api.deepseek.com/chat/completions');
    assert.equal(request.headers.get('authorization'), 'Bearer ' + key);
    requests.push(await request.json());
    const message = requests.length === 1
      ? { ...toolRequest('loadTools', { names: ['calculate'] }), reasoning_content: 'load-marker' }
      : requests.length === 2 ? { ...calculation(4), reasoning_content: 'protocol-marker' }
      : { content: '结果为 21' };
    return Response.json({
      choices: [{
        index: 0, message: { role: 'assistant', ...message },
        finish_reason: message.tool_calls ? 'tool_calls' : 'stop',
      }],
      usage: { prompt_tokens: 32, completion_tokens: 12, total_tokens: 44 },
    });
  });
  assert.equal(await ask('84 除以 4', { model }), '结果为 21');
  assert.equal(requests.length, 3);
  assert.equal(requests[0].model, 'deepseek-flash');
  assert.ok(!requests[0].tools.some(item => item.function.name === 'calculate'));
  assert.ok(requests[1].tools.some(item => item.function.name === 'calculate'));
  assert.equal(requests[1].messages.at(-2).reasoning_content, 'load-marker');
  const { messages } = requests[2];
  assert.equal(messages.at(-2).reasoning_content, 'protocol-marker');
  assert.equal(messages.at(-1).tool_call_id, 'calc-1');
  assert.equal(messages.at(-1).content, '21');
});
