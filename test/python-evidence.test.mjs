import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from '../test-support/case.mjs';
import { temporaryWorkspace } from '../test-support/fixture.mjs';
import { nativeCoverage } from '../dist/agent/nativeCoverage.js';

const run = promisify(execFile);
const argv = ['python3', '-B', '-m', 'unittest', 'test_ops.py'];

async function check(t, before, after, assertions) {
  const root = temporaryWorkspace(t);
  writeFileSync(join(root, 'ops.py'), after);
  writeFileSync(join(root, 'test_ops.py'), [
    'import unittest, ops', 'class Test(unittest.TestCase):', '    def test_ops(self):',
    ...assertions.map(code => '        ' + code), '',
  ].join('\n'));
  const receipt = nativeCoverage(root, new Map([['ops.py', { root, before, after }]]), argv);
  t.after(() => receipt.close());
  await run(argv[0], argv.slice(1), {
    cwd: root, timeout: 60_000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...receipt.env },
  });
  return receipt.matches();
}

test('Python 生成器两条分支均执行，报告只列实际命中行', async t => {
  const before = 'def indent(text, prefix):\n    return prefix + text\n';
  const after = [
    'def indent(text, prefix, *, skip_first=False):',
    '    """Skip the first line when requested."""',
    '    def lines():',
    '        for index, line in enumerate(text.splitlines(True)):',
    '            if skip_first and index == 0:',
    '                yield line',
    '            else:  # preserve blank lines',
    '                yield (',
    '                    prefix + line if line.strip() else line',
    '                )',
    '    return "".join(lines())',
    '',
  ].join('\n');
  const first = String.raw`self.assertEqual(ops.indent("a", ">", skip_first=True), "a")`;
  const all = String.raw`self.assertEqual(ops.indent("a\n\nb", ">"), ">a\n\n>b")`;
  assert.deepEqual(await check(t, before, after, [first, all]),
    [{ path: 'ops.py', lines: [1, 3, 4, 5, 6, 8, 9, 11] }]);
  assert.deepEqual(await check(t, before, after, [all]), []);
  assert.deepEqual(await check(t, after.replace('else:  # preserve blank lines', 'else:'), after, [first]), []);
  assert.deepEqual(await check(t, after.replace('                )', '              )'), after, [first]), []);
});

test('Python 装饰器和跨行签名必须实测调用，导入或只修改说明文字不能通过', async t => {
  const after = [
    'def wrap(f): return f', '@wrap', 'def scale(', '    x,', '    factor=2,', '):',
    '    """Multiply."""', '    return x * factor', '',
  ].join('\n');
  const use = ['self.assertEqual(ops.scale(3), 6)'];
  const unused = ['self.assertTrue(callable(ops.scale))'];
  for (const before of [after.replace('factor=2', 'factor=1'), after.replace('@wrap\n', ''), after.replace('scale(', 'mul(')]) {
    assert.deepEqual(await check(t, before, after, unused), []);
    assert.deepEqual(await check(t, before, after, use), [{ path: 'ops.py', lines: [2] }]);
  }
  assert.deepEqual(await check(t, after.replace('Multiply.', 'Scale.'), after, use), []);
});

test('Python 函数签名证据不能替代同行开始的多行表达式中漏测的分支', async t => {
  const after = 'def select(x): return (\n    x if x > 0\n    else -1\n)\n';
  const before = after.replace('-1', '0');
  const positive = 'self.assertEqual(ops.select(3), 3)';
  const negative = 'self.assertEqual(ops.select(-3), -1)';
  assert.deepEqual(await check(t, before, after, [positive]), []);
  assert.deepEqual(await check(t, before, after, [positive, negative]), [{ path: 'ops.py', lines: [3] }]);
  const compact = 'def select(x): return (\n    x\n)\n';
  const original = compact.replace('    x\n)', '    x\n    )');
  assert.deepEqual(await check(t, original, compact, ['self.assertTrue(callable(ops.select))']), []);
});

test('Python 跳过无读取权限的文件，获准的原文发生变化时明确报错', t => {
  const root = temporaryWorkspace(t);
  const changes = new Map([['ops.py', { root, before: 'n = 1', after: 'n = 2' }]]);
  writeFileSync(join(root, 'ops.py'), 'n = 3');
  assert.equal(nativeCoverage(root, changes, argv, () => false), undefined);
  assert.throws(() => nativeCoverage(root, changes, argv), /检查前文件已变更/);
});
