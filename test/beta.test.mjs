import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { readFileSync, existsSync } from 'node:fs';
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
