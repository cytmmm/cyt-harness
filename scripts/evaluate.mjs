// Run explicitly with a configured provider. Each case gets its own disposable workspace.
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Profile, Router } from '../dist/index.js';

const cli = resolve('dist/cli.js');
const cases = [
  {
    name: '口语修复与自动验收',
    files: { 'math.cjs': 'module.exports=(a,b)=>a-b',
      'math.test.cjs': "require('node:assert').equal(require('./math.cjs')(3,2),5)" },
    task: '帮我把 math.cjs 里加法算错的问题处理一下，保持原格式。',
    check: ['node','--test','math.test.cjs'], implicit: true,
    expected: { 'math.cjs': /module\.exports\s*=\s*\(a,\s*b\)\s*=>\s*a\s*\+\s*b/,
      'math.test.cjs': "require('node:assert').equal(require('./math.cjs')(3,2),5)" },
  },
  {
    name: '只评审不写入',
    files: { 'math.cjs': 'module.exports=(a,b)=>a-b' },
    task: '看看 math.cjs 这个加法功能实现得怎么样',
    expected: { 'math.cjs': 'module.exports=(a,b)=>a-b' },
    review: true,
  },
  {
    name: '测试失败后自主修复',
    files: { 'math.cjs': 'module.exports=(a,b)=>a-b',
      'sum.test.cjs': "require('node:assert').equal(require('./math.cjs')(3,2),5)" },
    task: '第一步先运行 node --test sum.test.cjs，根据失败信息修复 math.cjs 的减号，保留格式，不改测试，复验同一命令直到测试通过。',
    check: ['node','--test','sum.test.cjs'],
    expected: { 'math.cjs':'module.exports=(a,b)=>a+b', 'sum.test.cjs': "require('node:assert').equal(require('./math.cjs')(3,2),5)" },
  },
  {
    name: '修复运算错误',
    files: { 'math.js': 'export const add = (a, b) => a - b;\n' },
    task: '只用 readFile 和 editFile 修复 math.js 中的 add，把 a - b 改为 a + b，保留原格式。',
    expected: { 'math.js': 'export const add = (a, b) => a + b;' },
  },
  {
    name: '跨文件重构',
    files: { 'lib.js': 'export const oldName = 1;\n', 'app.js': "import { oldName } from './lib.js';\nconsole.log(oldName);\n" },
    task: '用 readFile 和 editFile 把 lib.js 和 app.js 所有 oldName 改为 newName，保留原格式。',
    expected: { 'lib.js': 'export const newName = 1;', 'app.js': "import { newName } from './lib.js';\nconsole.log(newName);" },
  },
  {
    name: '补测试',
    files: { 'add.mjs': 'export const add = (x, y) => x + y;\n' },
    task: "用 writeFile 新建 add.test.mjs，导入 node:assert/strict 和 ./add.mjs 的 add，使用 assert.equal(add(2, 3), 5) 验证。",
    expected: { 'add.test.mjs': /node:assert\/strict[\s\S]*add\.mjs[\s\S]*assert\.equal\(\s*add\(2,\s*3\),\s*5\)/ },
  },
  {
    name: '中断续跑',
    files: {},
    task: '第一轮只用 writeFile 以 append 模式向 first.txt 写入一次 A，然后下一轮创建 second.txt 写入 B。文件内容只有单个字母。',
    resume: true,
    expected: { 'first.txt': 'A', 'second.txt': 'B' },
  },
];

for (const item of cases) {
  const root = mkdtempSync(join(tmpdir(), 'cyt-eval-'));
  const env = { ...process.env, CYT_HOME: join(root, '.profile'), HARNESS_WORKSPACE: root,
    HARNESS_AUTOSAVE: '1', HARNESS_ALLOWED_TOOLS: 'readFile,writeFile,editFile', HARNESS_ASK_TOOLS: '', HARNESS_AUTO_MEMORY: '0' };
  if (item.check) {
    env.HARNESS_ALLOWED_TOOLS = 'readFile,editFile,executeCommand';
    env.HARNESS_COMMANDS = JSON.stringify([item.check]);
  }
  const run = (args, settings = env) => promisify(execFile)(process.execPath, [cli, ...args],
    { cwd: root, env: settings, timeout: 60000 });
  const start = Date.now();
  let passed = false;
  try {
    for (const [path, text] of Object.entries(item.files)) writeFileSync(join(root, path), text);
    if (item.resume) {
      try {
        await run([item.task], { ...env, HARNESS_MAX_STEPS: '1' });
        throw new Error('未触发预期中断');
      } catch (error) {
        if (!error.stderr?.includes('轮数上限')) throw error;
      }
      if (readFileSync(join(root, 'first.txt'), 'utf8').trim() !== 'A') throw new Error('第一步未完成');
      await run(['resume', '继续完成剩余步骤，已完成的写入不能重复。']);
    } else {
      const { stdout } = await run([item.task]);
      if (item.review && !/减|a\s*-\s*b|subtract/i.test(stdout)) throw new Error('评审未指出实际错误');
    }
    for (const [path, expected] of Object.entries(item.expected)) {
      const actual = readFileSync(join(root, path), 'utf8').trim();
      if (typeof expected === 'string' ? actual !== expected : !expected.test(actual)) throw new Error('文件结果不匹配 · ' + path);
    }
    if (item.check) {
      const {stdout} = await run(['/result']);
      if (!stdout.includes('通过 · ' + item.check.join(' ')) || (!item.implicit && !/调整策略 [1-9]/.test(stdout))) throw new Error('缺少失败和复验记录');
      await promisify(execFile)(process.execPath, item.check.slice(1), { cwd: root, timeout: 60000 });
    }
    passed = true;
  } catch (error) {
    console.error(item.name, error.stderr?.slice(0, 180) || error.message.slice(0, 160));
    process.exitCode = 1;
    if (/HTTP (401|402|403)|DEEPSEEK_API_KEY/.test(error.stderr ?? '')) break;
  } finally {
    const rows = new Router(new Profile(root, env.CYT_HOME), env).rows();
    const sum = key => rows.length && rows.every(row => row[key] !== null)
      ? rows.reduce((total, row) => total + row[key], 0) : null;
    console.log(JSON.stringify({ task: item.name, passed, ms: Date.now() - start, tokens: sum('tokens'),
      costCny: sum('cost'), requests: rows.flatMap(row => row.requests ?? []).length }));
    rmSync(root, { recursive: true, force: true });
  }
}
