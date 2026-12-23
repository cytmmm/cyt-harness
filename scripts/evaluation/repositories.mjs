import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { summarize } from './metrics.mjs';
import { sourceHash } from './repo-checks.mjs';
import { native } from './repo-native.mjs';
import { packages } from './repo-packages.mjs';
import { stressCases } from './repo-stress.mjs';

export const repositoryCases = [...packages,...native];
export { stressCases };

export function select(args) {
  const {values} = parseArgs({args,options:{
    all:{type:'boolean'},stress:{type:'boolean'},list:{type:'boolean'},
    id:{type:'string',multiple:true},'budget-cny':{type:'string'},
  }});
  const {all,stress,id,list} = values;
  if ([all,stress,id].filter(Boolean).length>1 || (!list && !all && !stress && !id)) {
    throw new Error('用 --list 查看任务，执行时选择 --all、--stress 或 --id');
  }
  const catalog = [...repositoryCases,...stressCases];
  const items = all ? repositoryCases : stress ? stressCases : id ? catalog.filter(c=>id.includes(c.id)) : catalog;
  if (id && items.length !== id.length) throw new Error('任务编号重复或不存在');
  if (!list && new Set(items.map(c=>c.group)).size>1) throw new Error('源码与合成压力任务须分开运行');
  const budget = values['budget-cny'] === undefined ? undefined : Number(values['budget-cny']);
  if (budget !== undefined && (!Number.isFinite(budget) || budget<=0)) throw new Error('--budget-cny 必须是正数');
  return {list,items,budget};
}

const print = item => console.log(JSON.stringify(item));

async function main() {
  const {list,items,budget}=select(process.argv.slice(2));
  if (list) {
    for(const {id,name,task,group,source} of items) print({id,name,task,group,source});
    return;
  }
  const {evaluate} = await import('../evaluate.mjs');
  const rows = [];
  let remaining = budget, stopped;
  for(const item of items) {
    const sourceSha256 = sourceHash(item.files);
    const row = {...await evaluate(item,remaining),source:item.source,sourceSha256};
    rows.push(row);
    print(row);
    if (!row.passed) process.exitCode=1;
    if (row.status==='environment') stopped=row.reasons[0];
    else if (remaining !== undefined) {
      if (row.costCny===null) stopped='无法核算剩余额度';
      else if ((remaining-=row.costCny)<=0 && rows.length<items.length) stopped='达到评测预算';
    }
    if (stopped) { process.exitCode=1; break; }
  }
  print(summarize(rows,items.length,stopped));
}

if (process.argv[1] && realpathSync(process.argv[1])===fileURLToPath(import.meta.url)) await main();
