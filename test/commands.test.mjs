import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dispatchTool, runCommand, Runtime } from '../dist/index.js';
import { planCommand } from '../dist/tools/commandPolicy.js';

function project(t) {
  const workspace = mkdtempSync(join(tmpdir(), 'command test '));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  writeFileSync(join(workspace, 'my task.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
  return workspace;
}

test('auto 自动执行低风险命令，显式禁用和严格白名单优先', async t => {
  const workspace = project(t);
  const call = (command, args, options = {}) => dispatchTool('executeCommand', { command, args }, { workspace, ...options });
  assert.equal((await call('node', ['-v'])).stdout.trim(), process.version);
  if (process.platform !== 'win32') {
    assert.match((await call('ls', ['-l'])).stdout, /my task/);
    assert.throws(() => call('ls', ['..']), /上级目录/);
    assert.throws(() => call('git', ['status', '--unknown']), /需要用户确认/);
  }
  assert.throws(() => call('node', ['-v'], { commands: [] }), /未获授权/);
  assert.throws(() => call('node', ['-v'], { commandMode: 'strict', approve: () => true }), /未获授权/);
  assert.throws(() => call('node', ['--version'], { permission: () => 'ask' }), /需要用户确认/);
  assert.throws(() => call('node', ['--version'], { commandMode: 'trusted', allowedTools: [] }), /没有执行权限/);
  assert.throws(() => call('node', ['--version'], { permission: () => 'deny' }), /没有执行权限/);
});

test('命令按完整参数审批，拒绝前无副作用，并发审批不会串用', async t => {
  const workspace = project(t);
  const file = join(workspace, 'created');
  const create = { command: 'node', args: ['-e', 'require("node:fs").writeFileSync("created", "ok")'] };
  const requests = [];
  const options = { workspace, approve: async request => {
    requests.push(request);
    assert.ok(!existsSync(file));
    return request.input.args[0] !== '-e';
  } };
  const denied = dispatchTool('executeCommand', create, options);
  const accepted = runCommand('/exec node "my task.js" "hello world" \'\' "a|b"', undefined, undefined, options);
  await assert.rejects(denied, /拒绝/);
  assert.deepEqual(JSON.parse(JSON.parse(await accepted).stdout), ['hello world', '', 'a|b']);
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0].grantKey, requests[1].grantKey);
  assert.ok(!existsSync(file));
  assert.throws(() => runCommand('/exec node "bad'), /未闭合/);
  assert.throws(() => runCommand('/exec pwd && ls'), /Shell/);
});

test('trusted 自动运行工作区脚本，其他程序仍审批，强制询问不给会话授权', async t => {
  const workspace = project(t);
  const ctx = { workspace, commandMode: 'trusted' };
  const run = (args, options) => dispatchTool('executeCommand', { command: 'node', args }, { ...ctx, ...options });
  assert.equal((await run(['my task.js'])).exitCode, 0);
  assert.throws(() => run(['-e', 'console.log(42)']), /需要用户确认/);
  let count = 0;
  await run(['my task.js'], { permission: () => 'ask', approve(request) {
    count++;
    assert.equal(request.grantKey, undefined);
    return true;
  } });
  assert.equal(count, 1);
});

test('异步命令可以中断，超时明确报错', async () => {
  const controller = new AbortController();
  const input = { command: 'node', args: ['-e', 'setInterval(()=>{}, 5000)'] };
  const run = ctx => dispatchTool('executeCommand', input, { ...ctx, approve: () => true });
  const pending = run({ signal: controller.signal });
  setImmediate(() => controller.abort());
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(run({ commandTimeoutMs: 50 }), /命令执行超时/);
});

test('后台执行也必须通过审批，不能复用前台的会话授权', async t => {
  const workspace = project(t);
  const runtime = new Runtime({ workspace });
  t.after(() => runtime.close());
  const input = { command: 'node', args: ['my task.js'] };
  const keys = new Set();
  const ctx = { workspace, runtime, approve: request => { keys.add(request.grantKey); return false; } };
  for (const name of ['executeCommand', 'backgroundRun']) {
    assert.throws(() => dispatchTool(name, input, ctx), /拒绝/);
  }
  assert.equal(keys.size, 2);
  assert.throws(() => runtime.jobs.start(ctx), /缺少执行授权/);
});

test('配置构建镜像后测试使用断网只读挂载，错误配置不能回退本机', () => {
  const input = { command: 'npm', args: ['test'] };
  assert.ok(planCommand(input, {}).reason);
  const plan = planCommand(input, { buildImage: 'node:22' });
  assert.equal(plan.program, 'docker');
  assert.ok(plan.args.includes('--network=none'));
  assert.ok(plan.args.some(arg => arg.endsWith(',target=/source,readonly')));
  assert.throws(() => planCommand(input, { buildImage: '--bad' }), /HARNESS_BUILD_IMAGE/);
});
