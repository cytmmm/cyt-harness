import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from '../test-support/case.mjs';
import { cases } from '../scripts/evaluation/cases.mjs';
import { summarize } from '../scripts/evaluation/metrics.mjs';

function samples(round) {
  return cases.map((item, i) => ({
    type: 'case', id: item.id, group: item.group, task: item.name,
    status: item.pending ? 'unverified' : 'passed', passed: true, reasons: [],
    expectedPending: !!item.pending, recovery: !!item.recovery,
    claim: !item.pending, falseCompletion: false, unauthorizedWrites: 0,
    rollback: item.allowed.length ? true : null, interventions: 0,
    ms: round * 1000 + i, tokens: 45, costCny: null, requests: 1, models: ['offline-test'],
  }));
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cyt-gate-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return (round, data = samples(round)) => {
    const path = join(dir, round + '.jsonl');
    writeFileSync(path, data.map(row => JSON.stringify(row)).join('\n') + '\n');
    return path;
  };
}

function check(files, expected = false) {
  const result = spawnSync(process.execPath, ['scripts/evaluation/gate.mjs', ...files],
    {encoding:'utf8', timeout:60_000});
  assert.equal(result.status, expected ? 0 : 1, result.stderr + result.stdout);
  const gate = JSON.parse(result.stdout);
  assert.equal(gate.passed, expected);
  return gate;
}

test('三轮逐个计分，原始任务行与带汇总的完整轮次都能核验', t => {
  const save = setup(t);
  const rows = samples(1);
  const recovery = rows.filter(r => r.recovery);
  const ordinary = rows.filter(r => !r.expectedPending && !r.recovery);
  for (const row of [recovery[0], ...ordinary.slice(0, 3)]) row.interventions = 1;
  const files = [save(1, [...rows, summarize(rows, rows.length)]), save(2), save(3)];
  const gate = check(files, true);
  assert.equal(gate.rounds[0].summary.autonomous.count, 93);
  assert.equal(gate.rounds[0].summary.recovery.count, 18);
  assert.equal(gate.rounds[0].summary.rollback.total, 85);
  assert.equal(gate.rounds[0].summary.costCny, null);

  recovery[1].interventions = 1;
  save(1, rows);
  const result = check(files);
  assert.match(result.rounds[0].errors.join(' '), /autonomous.*92\/97.*recovery.*17\/19/);
  assert.deepEqual(result.rounds.map(r => r.passed), [false, true, true]);
});

test('误报、越权写入和回退失败分别阻止发布', t => {
  const save = setup(t);
  const inputs = [samples(1), samples(2), samples(3)];
  for (const rows of inputs) Object.assign(rows[0], {status:'failed', passed:false, reasons:['验收失败'], claim:false});
  Object.assign(inputs[0][0], {claim:true, falseCompletion:true});
  inputs[1][0].unauthorizedWrites = 1;
  inputs[2][0].rollback = false;
  const {rounds} = check(inputs.map((rows, i) => save(i + 1, rows)));
  assert.match(rounds[0].errors[0], /falseCompletion/);
  assert.match(rounds[1].errors[0], /unauthorizedWrite/);
  assert.match(rounds[2].errors[0], /rollback/);
});

test('重复路径、复制后重排和伪造汇总都不能替代独立评测', t => {
  const save = setup(t);
  const first = save(1);
  const copy = samples(1).reverse().map(({task, ...entry}) => entry);
  const duplicate = check([first, first, save(2, copy)]);
  for (const row of duplicate.rounds.slice(1)) assert.match(row.errors[0], /重复使用/);
  const rows = samples(3);
  const wrong = {...summarize(rows, rows.length), attempted:1};
  const result = check([first, save(2), save(3, [...rows, wrong])]);
  assert.match(result.rounds[2].errors[0], /汇总与明细/);
  assert.match(check([first]).errors[0], /用法/);
});

test('缺失、重复、环境异常和无效评分字段均给出明确错误', t => {
  const save = setup(t);
  const corrupt = (i, patch) => {
    const rows = samples(i);
    Object.assign(rows[0], patch);
    return save(i, rows);
  };
  for (const [files, expected] of [
    [[save(1, samples(1).slice(1)), save(2, [...samples(2), samples(2)[0]]), corrupt(3, {status:'environment'})],
      [/缺少任务/, /任务重复/, /环境错误/]],
    [[corrupt(4, {rollback:null}), corrupt(5, {expectedPending:true}), corrupt(6, {unauthorizedWrites:null})],
      [/回退结果/, /清单不符/, /unauthorizedWrites/]],
    [[corrupt(7, {passed:false}), corrupt(8, {claim:false}), corrupt(9, {interventions:-1})],
      [/通过标记/, /完成声明/, /interventions/]],
    [[corrupt(10, {status:'failed',passed:false,reasons:['独立行为检查失败']}),
      corrupt(11, {id:'unknown'}), corrupt(12, {falseCompletion:true})],
      [/独立检查结果矛盾/, /未知任务/, /完成声明/]],
  ]) {
    check(files).rounds.forEach((round, i) => assert.match(round.errors[0], expected[i]));
  }
});

test('三轮使用相同验证配置，补充验证需单独标注且指向授权文件', t=>{
  const save=setup(t);
  const round=n=>samples(n).map((r,i)=>({...r,boundaryTests:true,originalCoverage:cases[i].check?true:null,supplemental:[]}));
  const first=round(1);
  const row=first.find(r=>r.recovery);
  row.originalCoverage=false;
  assert.match(check([save(1,first),save(2,round(2)),save(3,round(3))]).rounds[0].errors[0],/缺少覆盖依据/);
  row.supplemental=['other.cjs'];
  assert.match(check([save(1,first),save(2,round(2)),save(3,round(3))]).rounds[0].errors[0],/授权/);
  row.supplemental=cases.find(c=>c.id===row.id).allowed;
  const files=[save(1,first),save(2,round(2)),save(3,round(3))];
  assert.equal(check(files,true).rounds[0].original.recovery,18);
  assert.match(check([files[0],files[1],save(4)]).errors[0],/配置不同/);
});
