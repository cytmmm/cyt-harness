import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import test from '../test-support/case.mjs';
import { capture } from '../dist/agent/coverage.js';

const before = 'export function add(a: number, b: number): number {\n  return a - b;\n}\n';
const after = before.replace('a - b','a + b');

function check(t, { name='sum.ts', source=after, prior=before, code=source, invoke=true,
  native=false, inline=false, embed=true, canRead, stale, afterRun }={}) {
  const root = mkdtempSync(join(tmpdir(),'cyt-ts-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,name),source);
  const record = capture(root,new Map([[name,{root,before:prior,after:source}]]),canRead);
  if (!record) return [];
  t.after(()=>record.close());
  let target = './' + name;
  if (!native) {
    mkdirSync(join(root,'out'));
    const options = {fileName:name, compilerOptions:{ target:ts.ScriptTarget.ES2022,
      module:ts.ModuleKind.CommonJS, inlineSources:embed, sourceMap:!inline, inlineSourceMap:inline,
      sourceRoot:'../' }};
    const emitted = ts.transpileModule(code,options);
    target='./out/sum.js';
    const output = stale ? ts.transpileModule(stale,options).outputText : emitted.outputText;
    writeFileSync(join(root,target),output);
    if (emitted.sourceMapText) writeFileSync(join(root,'out/sum.js.map'),emitted.sourceMapText);
  }
  const testCode = 'import assert from "node:assert/strict";\nimport { add } from "' + target + '";\n' +
    (invoke ? 'assert.equal(add(3,2),' + ((stale ?? code).includes('a - b') ? '1':'5') + ');' : 'assert.equal(typeof add,"function");');
  writeFileSync(join(root,'math.test.mjs'),testCode);
  execFileSync(process.execPath,[...(native && process.versions.node.split('.')[0]==='22'?['--experimental-strip-types']:[]),
    '--test','math.test.mjs'], {cwd:root, timeout:60_000,env:{NODE_V8_COVERAGE:record.dir,PATH:process.env.PATH}});
  afterRun?.(root,name);
  return record.matches();
}

test('原生 TS 支持 ESM、CommonJS 和未调用分支',t=>{
  for (const name of ['sum.ts','sum.mts'])
    assert.deepEqual(check(t,{native:true,name}),[{path:name,lines:[2]}]);
  const common = text => text.replace('export ','') + 'exports.add = add;\n';
  assert.deepEqual(check(t,{native:true,name:'sum.cts',prior:common(before),source:common(after)}),
    [{path:'sum.cts',lines:[2]}]);
  assert.deepEqual(check(t,{native:true,invoke:false}),[]);
});

test('编译后按内联及外部 source map 核对改动位置和分支',t=>{
  for (const inline of [true,false]) {
    assert.deepEqual(check(t,{inline}),[{path:'sum.ts',lines:[2]}]);
    assert.deepEqual(check(t,{inline,invoke:false}),[]);
  }
  const source = 'export const add=(a:number,b:number)=>a>0?a+b:a*b;\n';
  assert.deepEqual(check(t,{source, prior:source.replace('*','/')}),[]);
  assert.deepEqual(check(t,{source, prior:source.replace('+','-')}),[{path:'sum.ts',lines:[1]}]);
});

test('旧构建、过期生成代码、缺少内嵌原文、拒绝读取均不算通过',t=>{
  assert.deepEqual(check(t,{code:before}),[]);
  assert.deepEqual(check(t,{stale:before}),[]);
  assert.deepEqual(check(t,{embed:false}),[]);
  assert.deepEqual(check(t,{canRead:path=>path!=='out/sum.js'}),[]);
  assert.throws(()=>check(t,{afterRun:(root,path)=>writeFileSync(join(root,path),before)}),/文件已变更/);
});

test('仅修改被擦除的类型不能认定运行时验证成功',t=>{
  for (const native of [true,false]) assert.deepEqual(check(t,{native,prior:after.replace('a: number','a: any')}),[]);
});
