import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { Profile, Router, dispatchTool } from '../dist/index.js';
import { fixture, temporaryWorkspace, toolRequest } from '../test-support/fixture.mjs';

function setup(t) {
  const workspace = temporaryWorkspace(t);
  const home = temporaryWorkspace(t);
  const env = { PATH: process.env.PATH, HOME: home, CYT_HOME: home, HARNESS_WORKSPACE: workspace };
  const cli = (...args) => promisify(execFile)(process.execPath, [resolve('dist/cli.js'), ...args],
    { env, cwd: workspace, timeout: 60000 }).then(result => result.stdout.trim());
  return { cli, env, workspace, home };
}

test('DNA 跨项目迁移个人规则，失败经验仅在当前项目命中关键词时提醒', async t => {
  const { cli, env, workspace, home } = setup(t);
  await cli('/dna add 回答请简洁');
  await cli('/lessons add 缓存 => 固定前缀');
  assert.match(await cli('/dna'), /个人习惯[\s\S]*回答请简洁[\s\S]*项目约定[\s\S]*固定前缀/);
  const exported = await cli('/dna export');
  assert.doesNotMatch(exported, /固定前缀/);
  const other = setup(t);
  await other.cli('/dna import ' + exported);
  assert.match(await other.cli('/dna'), /停用.*回答请简洁/);
  const { baseURL, requests } = await fixture(t, Array(3).fill({ content: '好' }));
  Object.assign(env, { AI_BASE_URL: baseURL, AI_MODEL: 'test' });
  await cli('修改登录');
  await cli('优化缓存');
  assert.doesNotMatch(JSON.stringify(requests[0].messages), /固定前缀/);
  assert.match(JSON.stringify(requests[1].messages), /固定前缀/);
  assert.equal(requests[0].messages[0].content, requests[1].messages[0].content);
  const rule = new Profile(workspace, home).active().find(r => r.kind === 'failure');
  await cli('/dna disable ' + rule.id);
  await cli('优化缓存');
  assert.doesNotMatch(JSON.stringify(requests[2].messages), /固定前缀/);
  env.CYT_MODE = 'private';
  await assert.rejects(cli('/lessons'), /memoryRead/);
  await assert.rejects(cli('/parallel run 改进'), /私密/);
});

test('平行世界隔离写入，真实测试失败的方案不可应用，跨进程核对后保留选中方案', async t => {
  const { cli, env, workspace, home } = setup(t);
  const target = join(workspace, 'value.txt');
  writeFileSync(target, 'base');
  writeFileSync(join(workspace, 'check.test.cjs'),
    "const v = require('node:fs').readFileSync('value.txt','utf8'); if (v.endsWith('C')) throw Error('方案 C 错误')");
  const { baseURL, requests } = await fixture(t, req => {
    const task = req.messages.find(m => m.role === 'user').content;
    const key = task.includes('最小改动') ? 'A' : task.includes('可维护性') ? 'B' : 'C';
    const response = req.messages.some(m => m.role === 'tool') ? { content: '完成 ' + key } :
      toolRequest('writeFile', { path: 'value.txt', content: key, mode: 'append' });
    return { ...response, usage: { prompt_tokens: 10, completion_tokens: 2 } };
  });
  Object.assign(env, { AI_BASE_URL: baseURL, AI_MODEL: 'test', HARNESS_COMMANDS: '[["node","--test"]]' });
  await cli('/dna add 先给结论');
  await cli('/lessons add 改进 => 保持兼容');
  const result = await cli('/parallel run 改进');
  assert.match(result, /A · .*测试通过.*24 tokens/);
  assert.match(result, /C · .*测试未通过/);
  assert.equal(new Router(new Profile(workspace, home), env).rows()[0].tokens, 72);
  assert.equal(requests.length, 6);
  assert.ok(requests.every(req => /先给结论.*保持兼容/.test(JSON.stringify(req.messages))));
  assert.ok(requests.every(req => !req.tools.some(item => item.function.name === 'executeCommand')));
  assert.equal(readFileSync(target, 'utf8'), 'base');
  assert.match(await cli('/parallel diff B'), /\+baseB/);
  await assert.rejects(cli('/parallel apply C'), /未成功/);
  writeFileSync(target, 'external');
  await assert.rejects(cli('/parallel apply B'), /文件已变更/);
  assert.equal(readFileSync(target, 'utf8'), 'external');
  writeFileSync(target, 'base');
  await assert.rejects(cli('/parallel apply B'), /需要用户确认/);
  env.HARNESS_ASK_TOOLS = '';
  assert.match(await cli('/parallel apply B'), /已应用 B/);
  assert.equal(readFileSync(target, 'utf8'), 'baseB');
  await assert.rejects(cli('/parallel diff B'), /暂无候选/);
});

test('历史、文件回忆和胶囊共享主任务记录，按权限隔离且随自动进度清理', async t => {
  const { cli, workspace, env } = setup(t);
  const { baseURL } = await fixture(t, [
    toolRequest('writeFile', { path: 'a b.txt', content: 'first' }),
    toolRequest('writeFile', { path: './a b.txt', content: 'second', mode: 'append' }),
    toolRequest('writeFile', { path: 'other', content: 'known' }),
    { content: '保留原文并追加' },
  ]);
  Object.assign(env, { AI_BASE_URL: baseURL, AI_MODEL: 'test' });
  await cli('编写说明');
  const timeline = await cli('/timeline');
  assert.match(timeline, /编写说明[\s\S]+2 个文件/);
  assert.match(await cli('/echo ./a b.txt'), /编写说明[\s\S]*other × 1/);
  assert.match(await cli('/brief'), /最近.*编写说明/);
  assert.match(await cli('/blackbox'), /调用.*writeFile[\s\S]*写入.*other[\s\S]*完成/);
  await cli('/pack 工作记录');
  const path = join(workspace, '工作记录.cyt');
  assert.match(readFileSync(path, 'utf8'), /firstsecond/);
  assert.match(await cli('/unpack 工作记录'), /保留原文并追加/);
  await assert.rejects(cli('/pack 工作记录'), /EEXIST/);
  env.HARNESS_ALLOWED_TOOLS = 'readFile';
  assert.doesNotMatch(await cli('/timeline'), /编写说明/);
  delete env.HARNESS_ALLOWED_TOOLS;
  await cli('/data clear auto --confirm');
  assert.match(await cli('/echo other'), /暂无文件/);
  assert.match(await cli('/timeline'), /暂无自动/);
});

test('无密钥可读帮助、检查配置和初始化兼容服务，异常 URL 不覆盖原配置', async t => {
  const { cli, home } = setup(t);
  assert.match(await cli('--help'), /cyt init/);
  await assert.rejects(cli('doctor'), /DEEPSEEK_API_KEY/);
  await cli('init', 'compatible', 'local', 'http://localhost:11434/v1');
  await assert.rejects(cli('init', 'compatible', 'test', 'https://example.org/?key=value'), /无凭据/);
  assert.match(await cli('doctor'), /localhost/);
  assert.equal(existsSync(join(home, 'usage.jsonl')), false);
});

test('中断后新进程恢复完整工具记录，权限变化会阻止恢复，手动检查点独立', async t => {
  const { cli, env, workspace } = setup(t);
  const { baseURL, requests } = await fixture(t, [
    toolRequest('writeFile', { path: 'note', content: 'once', mode: 'append' }), { content: '已完成' },
  ]);
  Object.assign(env, { AI_BASE_URL: baseURL, AI_MODEL: 'test', HARNESS_MAX_STEPS: '1',
    HARNESS_ALLOWED_TOOLS: 'writeFile,readFile' });
  await cli('/checkpoint');
  await assert.rejects(cli('写一次'), /轮数上限/);
  assert.match(await cli('/checkpoint show auto'), /改动文件 · note/);
  env.HARNESS_ALLOWED_TOOLS = 'readFile';
  await assert.rejects(cli('resume', '继续'), /权限变化/);
  env.HARNESS_ALLOWED_TOOLS = 'readFile,writeFile';
  assert.equal(await cli('resume', '继续'), '已完成');
  assert.ok(requests[1].messages.some(m => m.role === 'tool' && m.tool_call_id === 'writeFile-id'));
  assert.equal(readFileSync(join(workspace, 'note'), 'utf8'), 'once');
  assert.match(await cli('/checkpoint show latest'), /0 轮/);
  assert.match(await cli('/data clear auto'), /将永久删除 2/);
  await cli('/data clear auto --confirm');
  await assert.rejects(cli('/resume auto'), /暂无自动进度/);
  assert.match(await cli('/checkpoint show latest'), /0 轮/);
});

test('子任务的用量进入主任务，配置缺失时明确标出未计价', async t => {
  const { cli, env, workspace, home } = setup(t);
  const usage = { prompt_tokens: 10, completion_tokens: 2 };
  const { baseURL } = await fixture(t, [{ ...toolRequest('subAgent', { task: '求值' }), usage },
    { content: '完成', usage }, { content: '收到', usage }]);
  Object.assign(env, { AI_BASE_URL: baseURL, AI_MODEL: 'test' });
  await cli('委派');
  const [row] = new Router(new Profile(workspace, home), env).rows();
  assert.equal(row.tokens, 36);
  assert.equal(row.cost, null);
  assert.deepEqual(row.requests.map(r => r.source), ['main', 'subAgent', 'main']);
});

test('清理记忆需要明确确认，清理后仍保留项目设置', async t => {
  const { cli, workspace } = setup(t);
  dispatchTool('memoryWrite', { title: '案例', content: 'abc' }, { workspace });
  await cli('/data retain 7');
  assert.match(await cli('/data clear memory'), /将永久删除 2/);
  assert.match(await cli('/memory search'), /案例/);
  await cli('/data clear memory --confirm');
  assert.doesNotMatch(await cli('/memory search'), /案例/);
  assert.match(await cli('/data'), /7 天/);
});
