import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from '../test-support/case.mjs';
import { temporaryWorkspace } from '../test-support/fixture.mjs';
import { nativeCoverage } from '../dist/agent/nativeCoverage.js';
import { repositoryCases } from '../scripts/evaluation/repositories.mjs';

const run = promisify(execFile);

async function check(t, files, changes) {
  const root = temporaryWorkspace(t);
  for (const [path, content] of Object.entries(files)) writeFileSync(join(root, path), content);
  const inputs = new Map(Object.entries(changes).map(([path, before]) => [path, {root, before, after:files[path]}]));
  const capture = nativeCoverage(root, inputs, ['go','test','-v','.']);
  t.after(()=>capture.close());
  const result = await run('go', ['test','-v','.'], {
    cwd:root, timeout:60_000, env:{ PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, ...capture.env },
  });
  assert.match(result.stdout,/^--- PASS:/m);
  const matches = capture.matches();
  assert.deepEqual(capture.matches(), matches);
  return matches;
}

test('Go CSV 的新字段通过真实接收者读取关联，凭证只报告实际执行的改动行',async t=>{
  const {files} = repositoryCases.find(c=>c.id==='repo-go');
  const before=files['writer.go'];
  const writer=before.replace('type Writer struct {','type Writer struct {\n QuoteAll bool')
    .replace('if !w.fieldNeedsQuotes(field) {','if !w.QuoteAll && !w.fieldNeedsQuotes(field) {');
  const line=writer.split('\n').findIndex(row=>row.includes('!w.QuoteAll'))+1;
  const result=await check(t,{...files,'writer.go':writer},{'writer.go':before});
  assert.deepEqual(result,[{path:'writer.go',lines:[line]}]);
});

test('同名字段、变量遮蔽、短路右侧、未执行分支、闲置声明不能证明改动',async t=>{
  const files={'go.mod':'module example.org/sample\n\ngo 1.21\n'};
  const changes={};
  const checks=[];
  const cases=[
    ['used','return a.Enabled'],
    ['unused','return true'],
    ['other','return b.Enabled'],
    ['shadowed','{ a:=b; return a.Enabled }'],
    ['short','return true || a.Enabled'],
    ['missed','if false { return a.Enabled }; return true'],
    ['partial','return a.Enabled','Enabled, Other bool'],
    ['unrelated','return a.Enabled','Enabled bool\n}\nvar Spare bool\ntype Empty struct {'],
  ];
  for (const [name,body,field='Enabled bool'] of cases) {
    const path=name+'.go';
    const header='package sample\ntype '+name+' struct {\n';
    const method='}\nfunc (a '+name+') run(b Other) bool {\n';
    changes[path]=header+method+' return false\n}\n';
    files[path]=header+' '+field+'\n'+method+' '+body+'\n}\n';
    checks.push('if !('+name+'{Enabled:true}).run(Other{true}) { t.Fail() }');
  }
  files['inline.go']='package sample\ntype Inline struct { Enabled bool }\nfunc InlineTrue() bool { return true }\n';
  changes['inline.go']='package sample\ntype Inline struct {}\nfunc InlineTrue() bool { return false }\n';
  checks.push('if !InlineTrue() { t.Fail() }');
  files['other_type.go']='package sample\ntype Other struct { Enabled bool }\n';
  files['test_test.go']='package sample\nimport "testing"\nfunc TestFields(t *testing.T){\n'+checks.join('\n')+'\n}\n';
  assert.deepEqual(await check(t,files,changes),[{path:'used.go',lines:[6]}]);
});

test('Go 字段对齐不增加待验证的旧声明，类型变化仍需关联实际读取',async t=>{
  const before='package field\ntype Item struct {\n\tLabel string\n}\nfunc (v Item) Enabled() bool { return false }\n';
  const files={'go.mod':'module example.org/field\n\ngo 1.21\n',
    'item_test.go':'package field\nimport "testing"\nfunc TestEnabled(t *testing.T){ if !(Item{Available:true}).Enabled(){t.Fatal()} }'};
  for(const typ of ['string','int']){
    const source=before.replace('Label string','Label     '+typ+'\n\tAvailable bool').replace('return false','return v.Available');
    const result=await check(t,{...files,'item.go':source},{'item.go':before});
    assert.deepEqual(result,typ==='string'?[{path:'item.go',lines:[6]}]:[]);
  }
});
