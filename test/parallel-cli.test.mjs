import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { Profile, Router } from '../dist/index.js';
import { fixture, toolRequest } from '../test-support/fixture.mjs';

import { setup } from '../test-support/cli.mjs';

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
