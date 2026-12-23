import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { temporaryWorkspace, fixture, toolRequest } from '../test-support/fixture.mjs';
import { ask, Profile, createSession } from '../dist/index.js';
import { Checkpoints } from '../dist/personal/checkpoint.js';
import { Delivery } from '../dist/agent/acceptance.js';
import { projectContext } from '../dist/agent/project.js';
import { experience } from '../dist/agent/experience.js';

const query = { query: '修复 sum', files: [], targets: [], remember: true };
function setup(t) {
  const workspace = temporaryWorkspace(t);
  const profile = new Profile(workspace, temporaryWorkspace(t));
  const notices = [];
  const ctx = { workspace:profile.root, profile, notify: n => notices.push(n) };
  const write = (file,text) => writeFileSync(join(workspace,file), text);
  mkdirSync(join(workspace, 'src'));
  write('src/math.ts', 'export const sum = (x:number, y:number) => x+y; // private comment');
  write('src/index.ts', "export {sum} from './math.js'");
  write('plus.test.ts', "import {sum} from './src/index.js'; sum(2,1)");
  const indexes = () => readdirSync(profile.project).filter(f => f.startsWith('project-index.')).map(f => join(profile.project,f));
  return { workspace, ctx, profile, notices, write, indexes };
}

test('首次索引按导出定位真实依赖，跨会话复用并识别内容、增删和重导出变化', async t => {
  const { workspace, ctx, profile, notices, write, indexes } = setup(t);
  const first = await projectContext(ctx, query);
  assert.deepEqual(first.knowledge.relatedTests, ['plus.test.ts']);
  const [index] = indexes();
  const timestamp = statSync(index).mtimeMs;
  const next = await projectContext({ ...ctx, profile: new Profile(workspace,profile.home) }, query);
  assert.deepEqual(next, first);
  assert.equal(statSync(index).mtimeMs, timestamp);
  assert.equal(notices.length, 1);
  const file = join(workspace, 'src/math.ts');
  const old = statSync(file);
  write('src/math.ts', readFileSync(file, 'utf8').replace('sum','add'));
  utimesSync(file, old.atime, old.mtime);
  const result = await projectContext(ctx, { ...query, query:'修改 add' });
  assert.deepEqual(result.knowledge.modules.map(m => m.path), ['src/math.ts']);
  assert.match(notices.at(-1), /更新 1 个文件/);
  unlinkSync(join(workspace, 'src/index.ts'));
  const removed = await projectContext(ctx, { ...query, query:'修改 add' });
  assert.deepEqual(removed.knowledge.relatedTests, []);
  assert.match(notices.at(-1), /移除 1 个文件/);
  write('src/index.ts', "export {add} from './math.js'");
  assert.deepEqual((await projectContext(ctx, { ...query, query:'修改 add' })).knowledge.relatedTests, ['plus.test.ts']);
});

test('只读、记忆关闭和权限拒绝时不落盘，权限域和工作区各自隔离', async t => {
  const { workspace, ctx, profile, indexes } = setup(t);
  const readonly = new Delivery('只读分析', () => {});
  await projectContext({ ...ctx, delivery: readonly }, query);
  await projectContext({ ...ctx, actor:'member' }, query);
  await projectContext({ ...ctx, allowedTools:['readFile','projectInfo','memoryRead'] }, query);
  await projectContext({ ...ctx, permission: ({name}) => name === 'memoryWrite' ? 'ask' : 'allow' }, query);
  assert.equal((await projectContext(ctx, { ...query, remember:false })).knowledge, undefined);
  assert.equal(existsSync(profile.project), false);
  await projectContext(ctx, query);
  const second = await projectContext({ ...ctx, allowedTools:['memoryRead','readFile','projectInfo','memoryWrite'] }, query);
  assert.ok(second.knowledge);
  assert.equal(indexes().length, 2);
  const outside = new Profile(temporaryWorkspace(t), profile.home);
  assert.equal((await projectContext({ ...ctx, profile:outside, workspace }, query)).knowledge, undefined);
  assert.equal(existsSync(outside.project), false);
  const denied = await projectContext({ ...ctx, permission: ({name}) => name === 'memoryRead' ? 'deny' : 'allow' }, query);
  assert.equal(denied.knowledge, undefined);
});

test('索引不保存源码、查询、敏感文件或无权读取的文件，索引损坏显式报错', async t => {
  const { workspace, ctx, write, indexes } = setup(t);
  write('secrets.ts','export const sensitiveName = 1');
  write('.ignored.ts','export const hiddenName = 1');
  write('internal.ts','export const internalName = 1');
  write('src/flags.ts', "export const label = 'sensitive value'");
  symlinkSync(join(workspace, 'internal.ts'), join(workspace, 'symlink.ts'));
  const restricted = { ...ctx, permission: ({name, input}) => name === 'readFile' && input.path === 'internal.ts' ? 'deny' : 'allow' };
  await projectContext(restricted, { ...query, query:'修复 sum 的私密需求' });
  const [index] = indexes();
  assert.equal(statSync(index).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(index,'utf8'), /private comment|sensitiveName|hiddenName|internalName|sensitive value|私密需求|symlink/);
  writeFileSync(index, '{');
  await assert.rejects(projectContext(restricted, query), SyntaxError);
});

test('历史自动召回核对实物，人工查询能看到旧版本状态', async t => {
  const workspace = temporaryWorkspace(t);
  const profile = new Profile(workspace, temporaryWorkspace(t));
  const checkpoints = new Checkpoints(profile);
  const goal = '修复 math.cjs 并运行测试';
  const delivery = new Delivery(goal, () => {});
  const path = join(workspace, 'math.cjs');
  writeFileSync(path, 'module.exports=(x,y)=>x-y');
  writeFileSync(join(workspace,'add.test.cjs'), "require('node:assert').equal(require('./math.cjs')(2,3),5)");
  const { model } = await fixture(t, [
    toolRequest('editFile', {path:'math.cjs', oldText:'x-y', newText:'x+y'}),
    toolRequest('executeCommand', {command:'node', args:['--test','add.test.cjs']}),
    {content:'已修复，测试通过'},
  ]);
  const ctx = { workspace:profile.root, profile, model, checkpoints, session:createSession(), commands:[['node','--test','add.test.cjs']] };
  checkpoints.begin(goal);
  await ask(goal,ctx);
  checkpoints.finish();
  const [match] = experience(checkpoints,{ ...ctx, delivery },goal);
  assert.equal(match.current, true);
  assert.equal(match.reason, undefined);
  assert.deepEqual(experience(checkpoints,{ ...ctx, delivery },'修复 other.cjs 并运行测试'), []);
  writeFileSync(path,'module.exports=(x,y)=>x*y');
  assert.deepEqual(experience(checkpoints,{ ...ctx, delivery },goal), []);
  assert.equal(experience(checkpoints,ctx,'math.cjs')[0].current, false);
});
