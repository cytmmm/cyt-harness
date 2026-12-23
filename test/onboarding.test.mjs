import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { setup } from '../test-support/cli.mjs';
import { fixture, temporaryWorkspace } from '../test-support/fixture.mjs';
import { Profile, dispatchTool } from '../dist/index.js';
import { configureProject, inspectProject, projectOptions, projectSettings, resetProject } from '../dist/projectSetup.js';

function questions(...answers) {
  return {
    write() {},
    async ask(message) {
      assert.ok(answers.length, '未预期的询问 · ' + message);
      return answers.shift();
    },
  };
}

function example(t) {
  const state = setup(t);
  const profile = new Profile(state.workspace, state.home);
  writeFileSync(join(profile.root, 'sum.test.cjs'), "require('node:test')('sum', () => {})");
  return { ...state, profile };
}

test('本地检查保持离线，连接检查只发送固定提示，鉴权失败和空回复会失败', async t => {
  const { cli, env, workspace } = setup(t);
  const { baseURL, requests } = await fixture(t, [{ content: 'OK' }, { httpStatus: 401 }, { content: '' }]);
  Object.assign(env, { AI_BASE_URL: baseURL, AI_MODEL: 'test' });
  writeFileSync(join(workspace, 'project.txt'), 'do not transmit');
  assert.match(await cli('doctor'), /未发起模型请求/);
  assert.match(await cli('/doctor'), /未发起模型请求/);
  await assert.rejects(cli('doctor', '--unknown'), /用法/);
  assert.equal(requests.length, 0);
  assert.match(await cli('doctor', '--connect'), /模型连接检查通过/);
  assert.deepEqual(requests[0].messages, [{ role: 'user', content: 'Reply with OK.' }]);
  assert.equal(requests[0].tools, undefined);
  await assert.rejects(cli('/doctor', '--connect'), /HTTP 401/);
  await assert.rejects(cli('doctor', '--connect'), /模型连接检查失败/);
  assert.equal(requests.length, 3);
});

test('只查看项目，识别多语言、依赖、构建和测试，不运行脚本或授权构建', async t => {
  const { profile, workspace } = example(t);
  mkdirSync(join(workspace, 'tests'));
  writeFileSync(join(workspace, 'tests', 'test_sum.py'), '');
  writeFileSync(join(workspace, 'requirements.txt'), 'pytest>=7\n--index-url https://example.org\n');
  writeFileSync(join(workspace, 'go.mod'), 'module example');
  writeFileSync(join(workspace, 'Cargo.toml'), '[package]');
  writeFileSync(join(workspace, 'package.json'), JSON.stringify({
    scripts: { test: 'exit 1', build: 'exit 1', 'test:extra': 'exit 1' },
    dependencies: { lodash: '4' }, devDependencies: { typescript: '5' },
  }));
  const info = await inspectProject(profile, {});
  for (const label of ['JavaScript', 'Go', 'Rust', 'Python 依赖 pytest', 'npm run build', 'lodash', 'typescript', 'unittest discover -s tests']) {
    assert.ok(info.summary.includes(label), label);
  }
  assert.ok(info.scripts.every(argv => !argv.includes('build') && !argv.includes('test:extra')));
  assert.doesNotMatch(info.summary, /example.org/);
  await configureProject(profile, {}, questions('1'), {});
  assert.deepEqual(projectSettings(profile).commands, [['npm', 'run', 'test']]);
  assert.equal(projectSettings(profile).boundaryTests, false);
  assert.equal(await inspectProject(profile, { allowedTools: ['readFile'] }), undefined);
});

test('明确选择后可执行当前项目的测试，撤销立即使已有任务重新询问', async t => {
  const { profile, home, cli } = example(t);
  await configureProject(profile, {}, questions('1', 'y'), {});
  const options = await projectOptions(profile, {}, true, false, {});
  assert.equal(options.boundaryTests, true);
  assert.equal(options.commandMode, 'auto');
  const run = () => dispatchTool('executeCommand', { command: 'node', args: ['--test', 'sum.test.cjs'] },
    { workspace: profile.root, ...options });
  assert.equal((await run()).exitCode, 0);
  assert.equal(projectSettings(new Profile(temporaryWorkspace(t), home)), undefined);
  assert.match(await cli('/permissions', 'project'), /sum\.test\.cjs/);
  assert.doesNotMatch(await cli('/permissions'), /sum\.test\.cjs/);
  await assert.rejects(cli('/exec', 'node', '--test', 'sum.test.cjs'), /需要用户确认/);
  assert.match(await cli('/permissions', 'reset-project'), /已清除/);
  assert.equal(projectSettings(profile), undefined);
  await assert.rejects(async () => run(), /需要用户确认/);
});

test('清单变化会中止本次自动授权，替换测试清单也需要重新选择', async t => {
  const { profile } = example(t);
  await configureProject(profile, {}, questions('1', 'n'), {});
  const opts = await projectOptions(profile, {}, true, false, {});
  assert.equal(opts.boundaryTests, false);
  writeFileSync(join(profile.root, 'more.test.cjs'), '');
  assert.match((await projectOptions(profile, {}, true, false, {})).notice, /已变化/);
  writeFileSync(join(profile.root, 'package.json'), '{}');
  await assert.rejects(async () => dispatchTool('executeCommand', { command: 'node', args: ['--test', 'sum.test.cjs'] },
    { workspace: profile.root, ...opts }), /需要用户确认/);
});

test('私密、非交互、显式配置、容器或工具受限时保留用户设定，增强验证显式关闭优先', async t => {
  const { profile } = example(t);
  await configureProject(profile, {}, questions('1', 'yes'), {});
  for (const [policy, tty, privateMode] of [
    [{}, false, false], [{}, true, true], [{ commands: [] }, true, false], [{ commandMode: 'strict' }, true, false],
    [{ buildImage: 'node' }, true, false], [{ allowedTools: ['executeCommand'] }, true, false],
    [{ permission: ({ name }) => name === 'executeCommand' ? 'ask' : 'allow' }, true, false],
  ]) {
    const options = await projectOptions(profile, policy, tty, privateMode, {});
    assert.equal(options.commands, undefined);
    assert.equal(options.boundaryTests, false);
  }
  const off = { HARNESS_BOUNDARY_TESTS: '0' };
  assert.equal((await projectOptions(profile, {}, true, false, off)).boundaryTests, false);
  resetProject(profile);
  await configureProject(profile, {}, questions('1'), off);
  assert.equal(projectSettings(profile).boundaryTests, false);
  assert.equal((await projectOptions(profile, {}, false, false, { HARNESS_BOUNDARY_TESTS: '1' })).boundaryTests, true);
  assert.equal((await projectOptions(profile, {}, true, true, { HARNESS_BOUNDARY_TESTS: '1' })).boundaryTests, false);
});

test('不接受未列出的编号，回车跳过不会保存任何测试权限', async t => {
  const { profile } = example(t);
  await assert.rejects(configureProject(profile, {}, questions('1,99'), {}), /编号无效/);
  assert.equal(projectSettings(profile), undefined);
  await configureProject(profile, {}, questions(''), {});
  assert.deepEqual(projectSettings(profile).commands, []);
  assert.equal((await projectOptions(profile, {}, true, false, {})).commands, undefined);
});

test('工作区内的项目配置不能给自己的脚本授权', async t => {
  const { workspace } = example(t);
  const inside = new Profile(workspace, join(workspace, 'local-config'));
  await configureProject(inside, {}, questions(), {});
  assert.equal(projectSettings(inside), undefined);
});
