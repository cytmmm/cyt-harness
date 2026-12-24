import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { capture } from '../dist/agent/coverage.js';

function run(t, before, after, invoke, canRead) {
  const root = mkdtempSync(join(tmpdir(),'cyt-deletion-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path='impl.cjs';
  writeFileSync(join(root,path),after);
  const record = capture(root,new Map([[path,{root,before,after}]]),canRead);
  if (!record) return {matches:[],partial:[]};
  t.after(()=>record.close());
  writeFileSync(join(root,'run.test.cjs'),
    "const fn=require('./impl.cjs');const assert=require('node:assert/strict');\n"+invoke);
  execFileSync(process.execPath,['--test','run.test.cjs'],{
    cwd:root,timeout:60_000,env:{PATH:process.env.PATH,NODE_V8_COVERAGE:record.dir},
  });
  return record.details();
}

test('删除全部参数的调用必须真正执行，支持同一行 UTF-16 和相反分支',t=>{
  const before="const emoji='🌐';\nmodule.exports=a=>a?a.flat(Infinity):[];";
  const after=before.replace('Infinity','');
  for(const code of ['assert.equal(typeof fn,"function")','assert.deepEqual(fn(null),[])'])
    assert.deepEqual(run(t,before,after,code).matches,[]);
  const call='assert.deepEqual(fn([[[4]]]),[[4]])';
  assert.deepEqual(run(t,before,after,call).matches,[{path:'impl.cjs',lines:[2]}]);
  assert.deepEqual(run(t,before,after,call,()=>false).matches,[]);
});

test('多行参数和选项删除按保留调用核对，其他同名调用不能冒领',t=>{
  const before='const show=(s,o)=>o.upper?s.toUpperCase():s;\nmodule.exports=b=>b?show(\n  "x",\n  {upper:true,other:2}\n):show("x",{other:2});';
  const after=before.replace('upper:true,','');
  assert.deepEqual(run(t,before,after,'assert.equal(fn(true),"x")').matches,[{path:'impl.cjs',lines:[2]}]);
  assert.deepEqual(run(t,before,after,'assert.equal(fn(false),"x")').matches,[]);
  const join='module.exports=a=>a.slice(\n  1,\n  2\n);';
  assert.deepEqual(run(t,join,join.replace('  2\n',''),'assert.deepEqual(fn([1,2,3]),[2,3])').matches,
    [{path:'impl.cjs',lines:[1]}]);
});

test('可选链短路和未命中的删除不接受同行其他改动的记录',t=>{
  for(const expr of ['a?.(1)','a?.slice(1)','a?.slice?.(1)','a&&a.slice(1)']){
    const before='module.exports=a=>'+expr+';';
    assert.deepEqual(run(t,before,before.replace('(1)','()'),'fn(null)').matches,[]);
  }
  const before='module.exports=(a,b)=>b?a.slice(1):a.slice(2);';
  const after=before.replace('(1)','()').replace('(2)','(3)');
  const detail=run(t,before,after,'assert.deepEqual(fn([1,2,3],false),[])');
  assert.deepEqual(detail.matches,[]);
  assert.equal(detail.partial[0]?.points.some(p=>!p.hit),true);
});

test('仅删除整个调用、源码、注释或空白都不会产生调用证据',t=>{
  const before='module.exports=a=>a.slice(1);';
  for(const after of ['',before+' // call fn(x)','module.exports=a=>a.slice( 1 );'])
    assert.deepEqual(run(t,before,after,'assert.ok(true)').matches,[]);
  assert.deepEqual(run(t,'void Math.random();\n'+before,before,'assert.deepEqual(fn([1,2]),[2])').matches,[]);
  assert.deepEqual(run(t,before+' // fn(1)',before+' // fn()','assert.deepEqual(fn([1,2]),[2])').matches,[]);
});
