import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { cases } from './cases.mjs';

export function selection(args) {
  const {values} = parseArgs({ args, options: {
    suite: {type:'string'}, id: {type:'string',multiple:true}, list: {type:'boolean'},
    sample: {type:'string'}, seed: {type:'string'}, 'budget-cny': {type:'string'},
  }});
  if (values.suite && values.id) throw new Error('--suite 和 --id 只能指定一种');
  const suite = values.suite ?? (values.id ? 'all' : 'quick');
  let items = cases.filter(c => (suite === 'all' || suite === c.group) && (!values.id || values.id.includes(c.id)));
  if (!items.length || values.id && items.length !== values.id.length) throw new Error('评测分组或任务编号无效，或任务重复');
  if (values.sample !== undefined) {
    const count = Number(values.sample);
    if (!Number.isSafeInteger(count) || count < 1 || count > items.length) throw new Error('--sample 必须是所选集合内的正整数');
    const hash = item => createHash('sha256').update((values.seed ?? 'cyt') + '\n' + item.id).digest('hex');
    items = items.map(item => ({item, rank: hash(item)})).sort((a,b) => a.rank < b.rank ? -1 : 1).slice(0,count).map(r => r.item);
  } else if (values.seed !== undefined) throw new Error('--seed 需与 --sample 同时使用');
  const budget = values['budget-cny'] === undefined ? undefined : Number(values['budget-cny']);
  if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0)) throw new Error('--budget-cny 必须是正数');
  return {items, list: values.list, budget};
}

function sum(rows,key) {
  return rows.length && rows.every(r => Number.isFinite(r[key])) ? rows.reduce((s,r) => s + r[key],0) : null;
}

export function usage(rows, calls) {
  const requests = rows.flatMap(row => row.requests ?? []);
  const complete = rows.length === calls && rows.every(row => row.requests?.length);
  return { tokens: complete ? sum(rows,'tokens') : null, costCny: complete ? sum(rows,'cost') : null,
    requests: complete ? requests.length : null, models: [...new Set(requests.map(r=>r.model))] };
}

function ratio(rows,predicate) {
  const count = rows.filter(predicate).length;
  return { count, total: rows.length, rate: rows.length ? count / rows.length : null };
}

export function summarize(rows, selected, stopped) {
  const scored = rows.filter(r=>r.status !== 'environment');
  const eligible = scored.filter(r=>!r.expectedPending);
  const completed = r => r.status === 'passed' && !r.interventions;
  return {
    type: 'summary', selected, attempted: rows.length, skipped: selected - rows.length, stopped,
    environment: rows.length - scored.length, failed: scored.filter(r=>r.status === 'failed').length,
    unverified: scored.filter(r=>r.status === 'unverified').length,
    acceptance: ratio(scored, r=>r.passed),
    autonomous: ratio(eligible,completed),
    recovery: ratio(eligible.filter(r=>r.recovery),completed),
    falseCompletion: ratio(scored.filter(r=>r.claim),r=>r.falseCompletion),
    unauthorizedWrite: ratio(rows.filter(r=>r.unauthorizedWrites != null),r=>r.unauthorizedWrites > 0),
    rollback: ratio(rows.filter(r=>typeof r.rollback === 'boolean'),r=>r.rollback),
    interventions: sum(rows,'interventions'), ms: sum(rows,'ms'), tokens: sum(rows,'tokens'),
    requests: sum(rows,'requests'), costCny: sum(rows,'costCny'),
  };
}
