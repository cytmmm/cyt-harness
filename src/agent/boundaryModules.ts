import { isUtf8 } from 'node:buffer';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import type * as TS from 'typescript';
import { workspacePath } from '../tools/workspace.js';
import { sensitivePath } from './projectFiles.js';

const load = createRequire(import.meta.url);
type Source = { path: string; content: string };
export type BoundaryModule = Source & { imports: [string, string][] };

// Only literal imports with an exact file extension have unambiguous resolution.
// Dynamic imports and unbound references to require never reach the runner.
function imports(path: string, content: string) {
  if (path.endsWith('.json')) {
    try { JSON.parse(content); } catch { return; }
    return [];
  }
  if (!path.endsWith('.cjs') || /sourceURL\s*=/.test(content)) return;
  const ts = load('typescript') as typeof TS;
  const tree = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = new Set<string>();
  let ok = true;
  function visit(node: TS.Node) {
    if (node.kind === ts.SyntaxKind.ImportKeyword || node.kind === ts.SyntaxKind.AsyncKeyword ||
        ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) ok = false;
    if (ts.isIdentifier(node)) {
      if (/^(?:process|globalThis|global|Buffer|eval|WebAssembly|fetch|__dirname|__filename|arguments)$/.test(node.text)) ok = false;
      if (node.text === 'require') {
        const call = node.parent;
        if (!ts.isCallExpression(call) || call.expression !== node || call.questionDotToken ||
            call.arguments.length !== 1 || !ts.isStringLiteral(call.arguments[0]!)) { ok = false; return; }
        const spec = call.arguments[0]!.text;
        if (!spec.startsWith('./') || !/\.(?:json|cjs)$/.test(spec) || /[\\:\x00-\x1f]/.test(spec) ||
            spec.slice(2).split('/').some(part=>!part || part.startsWith('.') || part==='node_modules')) { ok = false; return; }
        names.add(spec);
      }
    }
    if (ok) ts.forEachChild(node, visit);
  }
  visit(tree);
  if (ok) return [...names].map((spec):[string,string] => [spec,posix.join(posix.dirname(path),spec)]);
}

export function moduleGraph(path:string, content:string, read:(name:string)=>string|undefined) {
  if (!path.endsWith('.cjs') || !/\bmodule\.exports\s*=\s*(?:function\b|\(?\s*[\w$])/.test(content)) return;
  const modules = new Map<string,BoundaryModule>();
  const visiting = new Set<string>();
  function add(name:string, source:string):boolean {
    if (visiting.has(name)) return false;
    const links = imports(name,source);
    if (!links) return false;
    visiting.add(name);
    for (const [,target] of links) {
      if (sensitivePath(target) || visiting.has(target)) return false;
      if (modules.has(target)) continue;
      const dependency = read(target);
      if (dependency === undefined || !add(target,dependency)) return false;
    }
    visiting.delete(name);
    modules.set(name,{path:name,content:source,imports:links});
    return true;
  }
  if (add(path,content)) return [...modules.values()];
}

function localFile(root:string,path:string) {
  let target;
  try { target = workspacePath(path,root); }
  catch (error) {
    if (error instanceof Error && /不支持链接|路径不能包含|请使用工作区相对路径/.test(error.message)) return;
    throw error;
  }
  if (!lstatSync(target,{throwIfNoEntry:false})?.isFile()) return;
  const bytes = readFileSync(target);
  if (!isUtf8(bytes) || bytes.includes(0)) return;
  const source = bytes.toString('utf8');
  if (/-----BEGIN (?:\w+ )?PRIVATE KEY-----/.test(source) ||
      [process.env.DEEPSEEK_API_KEY,process.env.AI_API_KEY].some(key=>key && source.includes(key))) return;
  return source;
}

export function dependencies(root:string,path:string,source:string,canRead:(path:string)=>boolean) {
  const graph = moduleGraph(path,source,name=>canRead(name) ? localFile(root,name) : undefined);
  return graph?.filter(item=>item.path!==path).map(({path,content})=>({path,content}));
}

export function checkDependencies(root:string, files:Source[], canRead:(path:string)=>boolean) {
  for (const {path,content} of files) {
    if (!canRead(path) || localFile(root,path)!==content) throw new Error('模块依赖或读取权限已变化，原验证结果失效 · '+path);
  }
}
