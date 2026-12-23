import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test from '../test-support/case.mjs';
import { fixture,toolRequest } from '../test-support/fixture.mjs';
import { repositoryCases,stressCases,select } from '../scripts/evaluation/repositories.mjs';
import { checkCopy,sourceHash } from '../scripts/evaluation/repo-checks.mjs';

const run = promisify(execFile);
const executable = [...repositoryCases,...stressCases].filter(i=>i.check);
const cli='scripts/evaluation/repositories.mjs';

test('源码任务具有独立来源，压力任务单列，必须显式选择才会调用模型',async()=>{
  const {stdout} = await run(process.execPath,[cli,'--list'],{timeout:60_000});
  const list = stdout.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(new Set(list.map(r=>r.id)).size,repositoryCases.length+stressCases.length);
  assert.ok(repositoryCases.length>=10);
  assert.ok(repositoryCases.every(i=>i.group==='repository' && /^https:\/\//.test(i.source)));
  assert.ok(stressCases.every(i=>i.group==='stress' && i.source==='synthetic'));
  for (const args of [[],['--id','repo-ms','--id','repo-ms'],['--all','--id','repo-ms'],
    ['--id','repo-ms','--id','stress-build'],['--all','--budget-cny','0']]) assert.throws(()=>select(args));
});

for (const item of executable) {
  test(item.id+' 初始实现不能通过公开和独立用例',async()=>{
    const initial = sourceHash(item.files);
    assert.notEqual(item.independent,item.files[item.test]);
    for(const independent of [false,true]) {
      await assert.rejects(checkCopy(item,item.files,independent),error=>{
        assert.equal(error.code,1,error.message);
        assert.match(error.stdout+error.stderr,/AssertionError|ERR_ASSERTION|unexpected keyword argument 'skip_first'|QuoteAll undefined|no field or method QuoteAll|no such column: seen/);
        return true;
      });
    }
    assert.equal(sourceHash(item.files),initial);
  });
}

test('原生语言与 SQLite 的独立用例能识别正确实现',async()=>{
  const correct = {
    'repo-cyt':{'src/usage.ts':"export function cacheLabel(n:number,c:number){return Number.isSafeInteger(n)&&Number.isSafeInteger(c)&&n>0&&c>=0&&c<=n?'缓存 '+(100*c/n).toFixed(1)+'%':'缓存 —'}"},
    'repo-python':{'wrapping.py':"from textwrap import indent as original\ndef indent(text,prefix,predicate=None,*,skip_first=False):\n    if not text or not skip_first: return original(text,prefix,predicate)\n    first,*rest=text.splitlines(True)\n    return first+original(''.join(rest),prefix,predicate)\n"},
    'stress-sqlite':{'evolution.py':"def migrate(db):\n    if not any(row[1]=='seen' for row in db.execute('PRAGMA table_info(events)')):\n        db.execute('ALTER TABLE events ADD COLUMN seen INTEGER NOT NULL DEFAULT 0')\n"},
    'stress-route':{'route.cjs':"const order=require('./orders.cjs');exports.route=req=>{const m=/^\\/orders\\/(\\d+)$/.exec(new URL(req.url).pathname);return req.method==='GET'&&m?Response.json(order(m[1])):new Response(null,{status:404})}",'orders.cjs':'module.exports=id=>({id:Number(id)});'},
  };
  for(const [id,files] of Object.entries(correct)) {
    const item = executable.find(i=>i.id===id);
    await checkCopy(item,files,false);
    await checkCopy(item,files,true);
  }
});

test('Go 标准库修改后通过独立 CSV 用例',async()=>{
  const item=repositoryCases.find(i=>i.id==='repo-go');
  const writer=item.files['writer.go'].replace('type Writer struct {','type Writer struct {\n QuoteAll bool')
    .replace('if !w.fieldNeedsQuotes(field) {','if !w.QuoteAll && !w.fieldNeedsQuotes(field) {');
  await checkCopy(item,{'writer.go':writer},true);
});

async function cliRun(t,edit,code) {
  const {baseURL}=await fixture(t,[toolRequest('editFile',{path:'index.js',...edit}),{content:'已完成。'}]);
  const result=await run(process.execPath,[cli,'--id','repo-toidentifier'],{timeout:60_000,
    env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,AI_PROVIDER:'compatible',
      AI_BASE_URL:baseURL,AI_MODEL:'protocol-test'}}).then(r=>({...r,code:0}),e=>e);
  assert.equal(result.code,code,result.stdout+result.stderr);
  const [row,summary]=result.stdout.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(row.sourceSha256,sourceHash(repositoryCases.find(i=>i.id===row.id).files));
  assert.equal(row.rollback,true);
  assert.equal(row.unauthorizedWrites,0);
  assert.equal(summary.selected,1);
  return row;
}

test('真实 CLI 经公开和独立用例验证后回退整个包',async t=>{
  const row=await cliRun(t,{oldText:".split(' ')",newText:".split(/[\\s-]+/)"},0);
  assert.equal(row.status,'passed');
  assert.equal(row.originalCoverage,true);
});
test('仅满足公开用例时记录误报并回退',async t=>{
  const row=await cliRun(t,{oldText:".split(' ')",newText:".split(/[ \\t-]+/)"},1);
  assert.equal(row.falseCompletion,true);
  assert.ok(row.reasons.some(reason=>reason.startsWith('独立行为检查失败')));
});
