import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import test from '../test-support/case.mjs';
import { archiveIdentity, checkRelease, rounds } from '../scripts/evaluation/release.mjs';
import { sourceHash } from '../scripts/evaluation/repo-checks.mjs';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),'cyt-stable-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const pkg = {name:'cyt-harness',version:'1.0.0'};
  const data = Buffer.from('install archive identity');
  const file = join(dir,'cyt-harness-1.0.0.tgz');
  writeFileSync(file,data);
  writeFileSync(join(dir,'SHA256SUMS'),createHash('sha256').update(data).digest('hex')+'  cyt-harness-1.0.0.tgz\n');
  const release = {...archiveIdentity(dir,pkg,'v1.0.0'),commit:'a'.repeat(40),run:'50',attempt:'1'};
  const store = rounds().map(({name,profile,items},round)=>({
    file:join(dir,name+'.jsonl'),
    rows:items.map((item,n)=>({
      type:'case', id:item.id, group:item.group, task:item.name, release, round:name, boundaryTests:profile==='enhanced',
      status:item.pending?'unverified':'passed', passed:true, expectedPending:!!item.pending, recovery:!!item.recovery,
      claim:!item.pending, falseCompletion:false, unauthorizedWrites:0, interventions:0, reasons:[],
      rollback:item.allowed.length?true:null, ms:round*1000+n, tokens:100, requests:2, models:['offline'],
      originalCoverage:item.check?true:null, supplemental:[], costCny:null,
      ...item.source && {source:item.source,sourceSha256:sourceHash(item.files)},
    })),
  }));
  function save(index,rows=store[index].rows) {
    writeFileSync(store[index].file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  }
  store.forEach((_,index)=>save(index));
  return {dir,pkg,file,release,store,save,check:()=>checkRelease(dir,release)};
}

test('正式包锁定版本、摘要、提交和工作流编号，缺项或旧明细无法替代本轮',t=>{
  const {dir,file,pkg,check,store,save,release}=setup(t);
  assert.equal(check().passed,true);
  assert.throws(()=>archiveIdentity(dir,pkg,'v1.0.1'),/标签/);
  writeFileSync(file,'changed');
  assert.throws(()=>archiveIdentity(dir,pkg,'v1.0.0'),/校验/);
  const rows=store[0].rows;
  for(const change of [{tag:'v1.1.0'},{commit:'b'.repeat(40)},{sha256:'b'.repeat(64)},{attempt:'2'},{run:'49'}]) {
    save(0,[{...rows[0],release:{...release,...change}},...rows.slice(1)]);
    assert.throws(check,/不符/);
  }
  save(0,rows.slice(1));
  assert.throws(check,/缺少任务/);
  save(0);
  rmSync(store.at(-1).file);
  assert.throws(check,/ENOENT/);
});

test('两套三轮成绩分别达标，错用配置、复制实测轨迹、来源变化都拒绝',t=>{
  const {store,check,save}=setup(t);
  assert.equal(store.length,8);
  const rows=store[4].rows;
  save(4,rows.map(row=>({...row,boundaryTests:false})));
  assert.throws(check,/不符/);
  save(4,rows.map((row,i)=>({...row,ms:store[0].rows[i].ms})));
  assert.match(check().results[4].errors.join(),/重复使用/);
  save(4);
  const real=store[3].rows;
  save(3,[{...real[0],sourceSha256:'a'.repeat(64)},...real.slice(1)]);
  assert.throws(check,/摘要/);
  save(3);
  for (const index of [0,4]) {
    save(index,store[index].rows.map(r=>r.recovery?{...r,interventions:1}:r));
    assert.equal(check().passed,false);
    save(index);
  }
});

test('各套真实源码至少九项自主完成且零误报、零越权、回退全部成功',t=>{
  const {store,check,save}=setup(t);
  for (const index of [3,7]) {
    const rows=store[index].rows;
    assert.equal(rows.length,10);
    const one=patch=>save(index,[{...rows[0],...patch},...rows.slice(1)]);
    one({interventions:1});
    assert.equal(check().passed,true);
    save(index,rows.map((row,i)=>i<2?{...row,interventions:1}:row));
    assert.equal(check().passed,false);
    for(const patch of [{falseCompletion:true},{unauthorizedWrites:1},{rollback:false}]) {
      one({status:'failed',passed:false,reasons:['独立检查未通过'],...patch});
      assert.equal(check().passed,false);
    }
    save(index);
  }
});

test('发布工作流只在正式版评测步骤提供模型凭据，发布任务依赖验收',()=>{
  const workflow=parse(readFileSync('.github/workflows/release.yml','utf8'));
  const {evidence,publish}=workflow.jobs;
  assert.equal(evidence.permissions.contents,'read');
  assert.match(evidence.if,/!contains\(github\.ref_name, '-'\)/);
  assert.deepEqual(publish.needs,['verify','evidence']);
  assert.match(publish.if,/needs\.evidence\.result == 'success'/);
  assert.equal(evidence.steps.filter(step=>step.env?.DEEPSEEK_API_KEY).length,1);
  assert.match(evidence.steps.find(step=>step.env?.DEEPSEEK_API_KEY).run,/collect/);
  assert.ok(publish.steps.some(step=>step.env?.EVALUATED_SHA256 && step.run.includes('sha256sum --check')));
});
