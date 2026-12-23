import { moduleGraph } from './boundaryModules.js';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { additionalHits, mergeCoverage, type PartialMatch } from './coverage.js';

export const examples = z.strictObject({
  cases: z.array(z.strictObject({ args: z.array(z.json()), expected: z.json() })),
  reason: z.string().trim().min(1),
});
export type Examples = z.infer<typeof examples>;

// compileFunction receives the original function body without a CommonJS prefix.
// No workspace, host objects, provider configuration or tool access in the context.
const runner = String.raw`
const {Session}=require('node:inspector');
const {createContext,runInContext,compileFunction}=require('node:vm');
const {graph,cases}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
function registerModules(){
  const modules=new Map();
  return (id,links,body,json)=>{
    const imports=new Map(JSON.parse(links));
    const module={exports:{}};
    const require=name=>{
      if(!imports.has(name)) throw Error('unsupported module');
      return modules.get(imports.get(name))();
    };
    let loaded=false;
    const load=()=>{
      if(!loaded){
        if(json) module.exports=JSON.parse(body);
        else body.call(module.exports,module.exports,require,module);
        loaded=true;
      }
      return module.exports;
    };
    modules.set(id,load);
    return load;
  };
}
const session=new Session();
session.connect();
const post=(method,params={})=>new Promise((resolve,reject)=>
  session.post('Profiler.'+method,params,(e,r)=>e?reject(e):resolve(r)));
(async()=>{
  await post('enable');
  await post('startPreciseCoverage',{callCount:true,detailed:true});
  const values=[];
  for(const sample of cases){
    const ctx=createContext(Object.create(null),{codeGeneration:{strings:false,wasm:false}});
    const register=runInContext('('+registerModules.toString()+')()',ctx);
    let entry;
    for(const {path,content,imports} of graph){
      const json=path.endsWith('.json');
      const filename=path===graph.at(-1).path?'cyt-boundary.cjs':'cyt-dependency/'+path;
      const body=json?content:compileFunction(content,['exports','require','module'],{parsingContext:ctx,filename});
      entry=register(path,JSON.stringify(imports),body,json);
    }
    ctx.runSample=entry();
    const args=JSON.stringify(JSON.stringify(sample.args));
    const output=runInContext('JSON.stringify(runSample(...JSON.parse('+args+')),(_k,v)=>{if(v===undefined || typeof v==="bigint" || typeof v==="function" || typeof v==="symbol" || typeof v==="number"&&!Number.isFinite(v) || v instanceof Promise)throw Error("non JSON result");return v})',ctx);
    values.push(JSON.parse(output));
  }
  const {result}=await post('takePreciseCoverage');
  const scripts=result.filter(s=>s.url==='cyt-boundary.cjs').map(s=>s.functions);
  process.stdout.write(JSON.stringify({values,scripts}));
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>session.disconnect());
`;

export async function verifyExamples(part: PartialMatch, source: string, proposed: Examples, signal?: AbortSignal, timeout=60_000,
    dependencies: {path:string;content:string}[] = []) {
  signal?.throwIfAborted();
  const allowed = new Map(dependencies.map(d=>[d.path,d.content]));
  const graph = moduleGraph(part.path,source,path=>allowed.get(path));
  if (!graph || graph.length!==dependencies.length+1) throw new Error('补充验证需要独立函数或已授权的静态本地依赖');
  const {cases} = examples.parse(proposed);
  if (!cases.length) throw new Error('未提供可执行的边界样例');
  const args = ['--permission', ...(process.allowedNodeEnvironmentFlags.has('--allow-inspector') ? ['--allow-inspector'] : []), '--input-type=commonjs', '-e', runner];
  const stdout = await new Promise<string>((resolve,reject) => {
    const child = execFile(process.execPath,args,{env:{SystemRoot:process.env.SystemRoot},timeout,signal,encoding:'utf8'},
      (err, out, stderr) => {
        if (signal?.aborted) reject(signal.reason);
        else if (err) reject(new Error('补充验证进程失败 · ' + (stderr.trim() || err.signal || err.code)));
        else resolve(out);
      });
    child.stdin!.on('error',error=>{if ((error as NodeJS.ErrnoException).code!=='EPIPE') reject(error);});
    child.stdin!.end(JSON.stringify({graph,cases}));
  });
  const {values,scripts} = z.object({values:z.array(z.json()),scripts:z.array(z.unknown())}).parse(JSON.parse(stdout));
  if (values.length !== cases.length || !scripts.length) throw new Error('补充验证没有完整的运行结果');
  const failures = cases.flatMap(({args,expected},i)=>isDeepStrictEqual(values[i],expected)?[]:[{args,expected,actual:values[i]}]);
  const matches = failures.length ? [] : mergeCoverage([part,...scripts.map(fn=>additionalHits(part,fn))]);
  return {failures,matches};
}
