import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import test from '../test-support/case.mjs';
import { temporaryWorkspace } from '../test-support/fixture.mjs';
import { nativeCoverage } from '../dist/agent/nativeCoverage.js';
import { Delivery } from '../dist/agent/acceptance.js';
import { dispatchTool } from '../dist/index.js';

const run = promisify(execFile);
const python = ['python3', '-m', 'unittest', 'test_ops'];
const go = ['go', 'test', './...'];
const plus = 'def add(a, b):\n    return a + b\n';
const testSource = 'import unittest, ops\nclass TestAdd(unittest.TestCase):\n    def test_add(self): self.assertEqual(ops.add(3, 2), 5)\n';

function setup(t, path, before, after) {
  const root = temporaryWorkspace(t);
  writeFileSync(join(root, path), after);
  const changes = new Map([[path, {root, before, after}]]);
  return {root, changes};
}

async function capture({root, changes}, argv) {
  const receipt = nativeCoverage(root, changes, argv);
  const dir = receipt.env.PYTHONPATH ?? dirname(receipt.env.GOCACHE);
  try {
    await run(argv[0], argv.slice(1), {
      cwd: root, timeout: 60_000, env: {PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, ...receipt.env},
    });
    return receipt.matches();
  } finally {
    receipt.close();
    assert.equal(existsSync(dir), false);
  }
}

async function verify({root, changes}, argv) {
  const delivery = new Delivery('修复运算错误并运行测试',()=>{});
  for (const [path, {before, after}] of changes) delivery.write(root, path, before, after);
  await dispatchTool('executeCommand', {command:argv[0], args:argv.slice(1)}, {
    workspace:root, commands:[argv], commandMode:'strict', delivery, checkpoints:delivery.recorder(),
    allowedTools:['readFile','executeCommand'], commandTimeoutMs:60_000,
  });
  delivery.verifyFiles();
  delivery.finish();
  return delivery.snapshot();
}

test('Python unittest 实测改动行，改动分支未执行和空测试不能验收', async t=>{
  const sample=setup(t,'ops.py',plus.replace('+','-'),plus);
  const file=join(sample.root,'test_ops.py');
  writeFileSync(file,testSource);
  const result=await verify(sample,python);
  assert.deepEqual(result.evidence[0].matches,[{path:'ops.py',lines:[2]}]);
  assert.equal(result.verified,true);
  writeFileSync(file,testSource.replace('ops.add(3, 2)','5'));
  assert.equal((await verify(sample,python)).outcome,'unverified');
  writeFileSync(file,'import ops\n');
  await assert.rejects(verify(sample,python),/未发现有效测试/);
});

test('Python 导入单行函数、漏测分支、只删除代码均不提供行为凭证',async t=>{
  const one='def add(a,b): return a+b\n';
  const sample=setup(t,'ops.py',one.replace('+','-'),one);
  const file=join(sample.root,'test_ops.py');
  writeFileSync(file,testSource.replace('ops.add(3, 2)','5'));
  assert.deepEqual(await capture(sample,python),[]);
  writeFileSync(file,testSource);
  assert.deepEqual(await capture(sample,python),[{path:'ops.py',lines:[1]}]);
  const branch=plus.replace('    return','    if a < 0:\n        return 0\n    return');
  const next=setup(t,'ops.py',branch.replace('return 0','return 1'),branch);
  writeFileSync(join(next.root,'test_ops.py'),testSource);
  assert.deepEqual(await capture(next,python),[]);
  const removed=setup(t,'ops.py',branch,plus);
  assert.equal(nativeCoverage(removed.root,removed.changes,python),undefined);
});

test('pytest 独立命令能记录执行行并在失败后清理采集目录',async t=>{
  const sample=setup(t,'ops.py',plus.replace('+','-'),plus);
  writeFileSync(join(sample.root,'test_ops.py'),testSource);
  const argv=['pytest','-q','test_ops.py'];
  assert.deepEqual(await capture(sample,argv),[{path:'ops.py',lines:[2]}]);
  writeFileSync(join(sample.root,'test_ops.py'),testSource.replace(', 5)',', 6)'));
  await assert.rejects(capture(sample,argv),error=>error.code===1 && /AssertionError/.test(error.stdout));
});

test('Go 在获准的原始命令中收集覆盖，未执行的同一行分支保持待验证',async t=>{
  const after='package ops\nfunc Add(a, b int) int { return a + b }\n';
  const sample=setup(t,'ops.go',after.replace('+','-'),after);
  writeFileSync(join(sample.root,'go.mod'),'module example.com/ops\n\ngo 1.21\n');
  writeFileSync(join(sample.root,'ops_test.go'),'package ops\nimport "testing"\nfunc TestAdd(t *testing.T) { if Add(3, 2) != 5 { t.Fail() } }\n');
  const result=await verify(sample,go);
  assert.deepEqual(result.evidence[0].matches,[{path:'ops.go',lines:[2]}]);
  assert.equal(result.verified,true);
  const denied=nativeCoverage(sample.root,sample.changes,go,path=>path!=='go.mod');
  t.after(()=>denied.close());
  assert.equal(denied.env.GOFLAGS,undefined);
  assert.deepEqual(denied.matches(),[]);
  const branch=after.replace(' return',' if a == 0 { return b }; return');
  writeFileSync(join(sample.root,'ops.go'),branch);
  sample.changes.set('ops.go',{root:sample.root,before:branch.replace('return b','return a'),after:branch});
  assert.deepEqual(await capture(sample,go),[]);
});

test('采集时检查原文，测试改写文件、覆盖报告损坏均显式失败',async t=>{
  const sample=setup(t,'ops.py',plus.replace('+','-'),plus);
  const receipt=nativeCoverage(sample.root,sample.changes,python);
  t.after(()=>receipt.close());
  const report=join(receipt.env.PYTHONPATH,'lines.json');
  assert.deepEqual(receipt.matches(),[]);
  writeFileSync(report,'not json');
  assert.throws(()=>receipt.matches(),SyntaxError);
  writeFileSync(join(sample.root,'ops.py'),'');
  assert.throws(()=>receipt.matches(),/检查期间文件已变更/);
  assert.throws(()=>nativeCoverage(sample.root,sample.changes,python),/检查前文件已变更/);
});

test('Python 只排除独立的说明文字，文档改动不能替代分支覆盖',async t=>{
  const before='def add(a,b):\n    """original"""\n    return a-b\n';
  const after='def add(a,b):\n    """Sum two\n    numbers."""\n    return a+b\n';
  for(const [code,verified] of [[after,true],[after.replace('return a+b','if a==0:\n        return b\n    return a+b'),false],
    [after.replace('return a+b','return a-b'),false]]) {
    const sample=setup(t,'ops.py',before,code);
    writeFileSync(join(sample.root,'test_ops.py'),"import unittest, ops\nclass Case(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(ops.add(3,0),3)\n");
    const result=await verify(sample,python);
    assert.equal(result.verified,verified,JSON.stringify(result.gaps));
    if (verified) assert.deepEqual(result.evidence[0].matches,[{path:'ops.py',lines:[4]}]);
  }
});
