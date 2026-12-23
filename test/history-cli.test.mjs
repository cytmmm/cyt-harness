import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { Router } from '../dist/index.js';
import { fixture, toolRequest } from '../test-support/fixture.mjs';

import { setup } from '../test-support/cli.mjs';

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
