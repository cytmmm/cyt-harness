import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { Profile } from '../dist/index.js';
import { fixture, toolRequest } from '../test-support/fixture.mjs';

import { setup } from '../test-support/cli.mjs';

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
  const { baseURL, requests } = await fixture(t, [toolRequest('writeFile',{path:'login.txt',content:'登录'}), ...Array(3).fill({ content: '好' })]);
  Object.assign(env, { AI_BASE_URL: baseURL, AI_MODEL: 'test' });
  await cli('修改登录');
  await cli('分析缓存策略');
  assert.doesNotMatch(JSON.stringify(requests[0].messages), /固定前缀/);
  assert.match(JSON.stringify(requests[2].messages), /固定前缀/);
  assert.equal(requests[0].messages[0].content, requests[2].messages[0].content);
  const rule = new Profile(workspace, home).active().find(r => r.kind === 'failure');
  await cli('/dna disable ' + rule.id);
  await cli('分析缓存策略');
  assert.doesNotMatch(JSON.stringify(requests[3].messages), /固定前缀/);
  env.CYT_MODE = 'private';
  await assert.rejects(cli('/lessons'), /memoryRead/);
  await assert.rejects(cli('/parallel run 改进'), /私密/);
});
