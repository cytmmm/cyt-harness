import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { z } from 'zod';
import { buildTool, type ToolContext } from '../tools/buildTool.js';
import { workspacePath } from '../tools/workspace.js';
import { entries, permits, projectFiles, source } from './projectFiles.js';
import { projectKnowledge } from './projectMemory.js';

const manifest = z.object({
  name: z.string().optional(), main: z.string().optional(), module: z.string().optional(),
  bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
  scripts: z.record(z.string(), z.string()).default({}),
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

function inspect(ctx: ToolContext) {
  const root = entries(ctx);
  const files = root.filter(e => e.isFile()).map(e => e.name);
  const read = (name: string) => readFileSync(workspacePath(name, ctx.workspace), 'utf8');
  let pkg: z.infer<typeof manifest> | undefined;
  let manifestError: string | undefined;
  if (files.includes('package.json') && permits(ctx, 'readFile', { path: 'package.json' })) {
    const raw = read('package.json');
    try { pkg = manifest.parse(JSON.parse(raw)); }
    catch {
      manifestError = '无法解析 package.json，请检查 JSON 语法和字段类型';
      ctx.notify?.(manifestError);
    }
  }
  const manager = files.includes('pnpm-lock.yaml') ? 'pnpm' : files.includes('yarn.lock') ? 'yarn'
    : files.some(f => f.startsWith('bun.lock')) ? 'bun' : 'npm';
  const commands = Object.keys(pkg?.scripts ?? {}).filter(k => /^(test|lint|build|typecheck)(:|$)/.test(k))
    .map(name => [manager, 'run', name]);
  if (files.includes('Cargo.toml')) commands.push(['cargo','test'],['cargo','build']);
  if (files.includes('go.mod')) commands.push(['go','test','./...'],['go','build','./...']);
  if (files.includes('pyproject.toml') || files.includes('pytest.ini')) commands.push(['python','-m','pytest']);
  if (files.some(f => /^test_.*\.py$/.test(f))) commands.push(['python3','-m','unittest','discover']);
  if (files.some(f => /\.test\.[cm]?js$/.test(f))) commands.push(['node','--test']);
  for (const test of files.filter(f => /\.test\.[cm]?ts$/.test(f))) commands.push(['node','--test',test]);
  const modules = root.filter(e => e.isDirectory()).map(e => e.name);
  const entry = files.filter(f => /^(index|main|app|server|cli)\./.test(f));
  if (modules.includes('src')) {
    for (const e of entries(ctx, 'src')) if (e.isFile() && /^(index|main|app|server|cli|lib)\./.test(e.name)) entry.push('src/' + e.name);
  }
  return {
    manifests: files.filter(f => /^(package\.json|tsconfig.*\.json|pyproject\.toml|Cargo.toml|go.mod|pom.xml|Makefile|requirements.txt)$/.test(f)),
    manifestError, name: pkg?.name, modules, entry: [...new Set([...entry, pkg?.main, pkg?.module,
      ...Object.values(typeof pkg?.bin === 'string' ? [pkg.bin] : pkg?.bin ?? {})].filter(Boolean))],
    dependencies: Object.keys(pkg?.dependencies ?? {}), devDependencies: Object.keys(pkg?.devDependencies ?? {}),
    commands,
  };
}

async function relationships(ctx: ToolContext, symbol?: string, changed: string[] = []) {
  const ts = await import('typescript');
  const code = new Map<string, string>();
  const docs = new Map<string, string>();
  for (const path of projectFiles(ctx, true)) {
    (source.test(path) ? code : docs).set('/' + path, readFileSync(workspacePath(path, ctx.workspace), 'utf8'));
  }
  // Resolve imports against the permitted in-memory source set only.
  const options = { allowJs: true, noLib: true, types: [], jsx: ts.JsxEmit.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext };
  const program = ts.createProgram([...code.keys()], options, {
    fileExists: path => code.has(path), readFile: path => code.get(path),
    getSourceFile(path, version) {
      const text = code.get(path);
      return text === undefined ? undefined : ts.createSourceFile(path, text, version, true);
    },
    getDefaultLibFileName: () => '', writeFile: () => {}, getCurrentDirectory: () => '/',
    getCanonicalFileName: f => f, useCaseSensitiveFileNames: () => true, getNewLine: () => '\n',
  });
  const checker = program.getTypeChecker();
  const matches = new Set<string>();
  const names = new Set(changed.flatMap(p => [p, posix.basename(p).replace(source,'')]));
  if (symbol) names.add(symbol);
  for (const file of program.getSourceFiles()) {
    ctx.signal?.throwIfAborted();
    const path = file.fileName.slice(1);
    const location = (node: import('typescript').Node) => {
      const src = node.getSourceFile();
      return src.fileName.slice(1) + ':' + (src.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    };
    function visitNode(n: import('typescript').Node) {
      if (ts.isIdentifier(n)) {
        const sym = checker.getSymbolAtLocation(n);
        const resolved = sym && (sym.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(sym) : sym;
        for (const decl of resolved?.declarations ?? []) {
          const owner = decl.getSourceFile().fileName.slice(1);
          const name = resolved!.getName();
          const definition = (decl as import('typescript').NamedDeclaration).name === n;
          if (symbol ? name !== symbol && n.text !== symbol : !changed.includes(owner)) continue;
          if (definition) names.add(name);
          if (!symbol && owner === path) continue;
          const parent = ts.isPropertyAccessExpression(n.parent) ? n.parent.parent : n.parent;
          const kind = definition ? ts.SyntaxKind[decl.kind] : ts.isCallExpression(parent) ? '调用' : '引用';
          matches.add(kind + ' ' + name + ' · ' + location(n) + ' → ' + location(decl));
        }
      }
      ts.forEachChild(n, visitNode);
    }
    visitNode(file);
  }
  for (const [file, text] of docs) {
    for (const name of names) if (name && text.includes(name)) {
      matches.add('文档提及 · ' + file.slice(1) + ' · ' + name);
      break;
    }
  }
  return [...matches];
}

export const projectInfo = buildTool({
  name: 'projectInfo', description: '查看项目结构、入口、依赖和构建测试命令。指定 symbol 查询 JS/TS 定义、类型、引用和调用，指定 files 分析受影响代码、测试及文档。',
  schema: z.strictObject({ symbol: z.string().trim().min(1).optional(), files: z.array(z.string().min(1)).optional() }),
  async execute({ symbol, files }, ctx) {
    for (const path of files ?? []) workspacePath(path, ctx.workspace);
    return { ...inspect(ctx), references: symbol || files?.length ? await relationships(ctx, symbol, files) : [] };
  },
});

type ContextQuery = { files: string[]; targets: string[]; query: string; remember: boolean };

export async function projectContext(ctx: ToolContext, request: ContextQuery) {
  const info = await projectInfo.execute({ files: request.files }, ctx);
  const knowledge = request.remember ? await projectKnowledge(ctx, request) : undefined;
  return { ...info, knowledge };
}
