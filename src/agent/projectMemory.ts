import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, posix } from 'node:path';
import type * as TS from 'typescript';
import { z } from 'zod';
import { publish, readJson } from '../personal/profile.js';
import type { ToolContext } from '../tools/buildTool.js';
import { workspacePath } from '../tools/workspace.js';
import { testFile } from './evidence.js';
import { permits, projectFiles, sensitivePath, source } from './projectFiles.js';

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const indexSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(z.strictObject({
    path: z.string(), hash: z.string().regex(/^[a-f0-9]{64}$/),
    imports: z.array(z.string()), symbols: z.array(z.string().regex(/^[\p{L}_$][\p{L}\p{N}_$]*$/u)),
  })),
});
type Entry = z.infer<typeof indexSchema>['entries'][number];
type Query = { files: string[]; targets: string[]; query: string };

// Persist only public identifiers and local import paths. Never store source,
// comments, module bodies, scripts, values, or the user's query in the index.
function analyze(ts: typeof TS, path: string, content: Buffer, hash: string): Entry {
  const file = ts.createSourceFile(path, content.toString('utf8'), ts.ScriptTarget.Latest);
  const imports = new Set<string>();
  const symbols = new Set<string>();
  function visit(node: TS.Node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
      ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(node.expression) && node.expression.text === 'require') ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteral(specifier) && /^\.\.?\//.test(specifier.text)) {
      const relative = posix.join(posix.dirname(path), specifier.text);
      if (/^[\p{L}\p{N}._/-]+$/u.test(relative) && !sensitivePath(relative)) imports.add(relative);
    }
    ts.forEachChild(node, visit);
  }
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const item of statement.exportClause.elements) if (ts.isIdentifier(item.name)) symbols.add(item.name.text);
    }
    if (!ts.canHaveModifiers(statement) || !ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) if (ts.isIdentifier(decl.name)) symbols.add(decl.name.text);
    } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) ||
      ts.isEnumDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) {
      if (statement.name) symbols.add(statement.name.text);
    }
  }
  visit(file);
  return { path, hash, imports: [...imports], symbols: [...symbols].filter(name =>
    /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name) && !sensitivePath(name)) };
}

// Resolve local candidates from this scan only. A newly added or removed
// destination can change the graph even if the importer itself is unchanged.
function related(entries: Entry[], request: Query) {
  const paths = new Set(entries.map(e => e.path));
  const matches = new Set([...request.files, ...request.targets]);
  const words = new Set(request.query.toLowerCase().match(/[\p{L}\p{N}._$/-]+/gu) ?? []);
  const dependents = new Map<string, string[]>();
  const dependencies = new Map<string, string[]>();
  for (const { path, symbols, imports } of entries) {
    const stem = posix.basename(path).replace(source, '').toLowerCase();
    if (request.query.includes(path) || words.has(stem) || words.has(posix.basename(path).toLowerCase()) ||
      symbols.some(s => words.has(s.toLowerCase()))) matches.add(path);
    for (const name of imports) {
      const base = name.replace(/\.[cm]?jsx?$/, '');
      const candidates = [name, ...['.ts','.tsx','.mts','.cts','.js','.jsx','.mjs','.cjs'].flatMap(s => [base + s, base + '/index' + s])];
      const target = candidates.find(candidate => paths.has(candidate));
      if (!target) continue;
      if (!dependents.has(target)) dependents.set(target, []);
      if (!dependencies.has(path)) dependencies.set(path, []);
      dependents.get(target)!.push(path);
      dependencies.get(path)!.push(target);
    }
  }
  const modules = entries.filter(e => matches.has(e.path)).map(({path, symbols}) => ({
    path, symbols, imports: dependencies.get(path) ?? [], importedBy: dependents.get(path) ?? [],
  }));
  if (!modules.length) return;
  const queue = new Set(modules.map(m => m.path));
  for (const path of queue) for (const caller of dependents.get(path) ?? []) queue.add(caller);
  return { source: '按当前 JS/TS 文件的导出和相对导入推测，需实际验证', modules, relatedTests: [...queue].filter(testFile) };
}

export async function projectKnowledge(ctx: ToolContext, request: Query) {
  const { profile } = ctx;
  if (!profile || ctx.candidate || ctx.actor && ctx.actor !== 'lead' || !permits(ctx, 'projectInfo', { files: request.files }) ||
      profile.root !== realpathSync(ctx.workspace ?? process.cwd()) ||
      ctx.allowedTools && !ctx.allowedTools.includes('readFile')) return;
  const id = digest(JSON.stringify([profile.root, 'lead', ctx.allowedTools?.slice().sort()]));
  if (!permits(ctx, 'memoryRead', { id })) return;
  const writable = !ctx.delivery?.required.readOnly && permits(ctx, 'memoryWrite', { title: '项目索引', content: id });
  for (const dir of [profile.home, join(profile.home, 'projects'), profile.project]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error('项目索引目录必须是真实目录 · ' + dir);
  }
  const file = join(profile.project, 'project-index.' + id + '.json');
  const raw = readJson(file);
  const previous = raw === undefined ? [] : indexSchema.parse(raw).entries;
  const known = new Map(previous.map(e => [e.path, e]));
  const entries: Entry[] = [];
  let updated = 0;
  let ts: typeof TS | undefined;
  for (const path of projectFiles(ctx, false)) {
    const content = readFileSync(workspacePath(path, ctx.workspace));
    const hash = digest(content);
    const cached = known.get(path);
    if (cached?.hash === hash) entries.push(cached);
    else {
      ts ??= await import('typescript');
      ctx.signal?.throwIfAborted();
      entries.push(analyze(ts, path, content, hash));
      updated++;
    }
    known.delete(path);
  }
  ctx.signal?.throwIfAborted();
  if (writable && (updated || known.size)) {
    profile.folder('project', true);
    publish(file, indexSchema.parse({ version: 1, entries }));
    ctx.notify?.('项目索引 · 更新 ' + updated + ' 个文件，移除 ' + known.size + ' 个文件');
  }
  return related(entries, request);
}
