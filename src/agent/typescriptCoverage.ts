import { lstatSync, readFileSync } from 'node:fs';
import { SourceMap, createRequire } from 'node:module';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { workspacePath } from '../tools/workspace.js';
import { sensitivePath } from './projectFiles.js';

const require = createRequire(import.meta.url);
export type Target = { path: string; offsets: number[]; text: string };

// Ignore erased declarations and annotations. V8's enclosing module range
// also covers the spaces left by stripping types.
export function runtimePoints(path: string, source: string, points: number[]) {
  const ts = require('typescript') as typeof import('typescript');
  const root = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const remaining = new Set(points);
  function visit(node: import('typescript').Node) {
    if (ts.isTypeNode(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) ||
        ts.isTypeParameterDeclaration(node) || ts.isImportDeclaration(node) && node.importClause?.isTypeOnly ||
        ts.isExportDeclaration(node) && node.isTypeOnly ||
        ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword)) {
      const start = node.getStart(root);
      for (const pos of remaining) if (start <= pos && pos < node.end) remaining.delete(pos);
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(root);
  return [...remaining];
}

const cachedMap = z.object({
  lineLengths: z.array(z.int().nonnegative()),
  data: z.object({
    version: z.literal(3), sources: z.array(z.string()),
    sourcesContent: z.array(z.string().nullable()), names: z.array(z.string()),
    sourceRoot: z.string().default(''), file: z.string().default(''), mappings: z.string(),
  }),
});

function lines(text: string) {
  const starts = [0];
  for (const match of text.matchAll(/\n/g)) starts.push(match.index + 1);
  return starts;
}

// Use the map cached by the executing Node process. Never load a map path or
// a sources[] entry supplied by a script. Only look up previously known targets.
export function mappedHits(
  root: string, url: string, cache: unknown, targets: ReadonlyMap<string, Target>,
  canRead: (path: string) => boolean, executed: (offset: number) => boolean,
  hit: (source: string, offset: number) => void,
) {
  if (!url.startsWith('file:') || !/\.[cm]?js$/.test(url)) return;
  const parsed = cachedMap.safeParse(cache);
  if (!parsed.success) return;
  const { data, lineLengths } = parsed.data;
  const candidates = new Map<string, { text: string; starts: number[]; points: Set<number> }>();
  for (const [i, source] of data.sources.entries()) {
    const target = targets.get(source);
    if (!target || target.text !== data.sourcesContent[i] || !/\.[cm]?tsx?$/.test(target.path) ||
        data.sources.indexOf(source) !== data.sources.lastIndexOf(source)) continue;
    candidates.set(source, { text: target.text, starts: lines(target.text), points: new Set(target.offsets) });
  }
  if (!candidates.size) return;
  const path = relative(root, fileURLToPath(url)).split(sep).join('/');
  if (sensitivePath(path) || !canRead(path)) return;
  const file = workspacePath(path, root);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const generated = readFileSync(file, 'utf8');
  const contents = generated.split('\n');
  if (contents.length !== lineLengths.length || contents.some((line,i) => line.length !== lineLengths[i])) return;

  const map = new SourceMap(data);
  let start = 0;
  for (const [line, text] of contents.entries()) {
    for (const token of text.matchAll(/[\p{L}\p{N}_$]+|[^\s]/gu)) {
      const col = token.index;
      const entry = map.findEntry(line, col);
      if (!('originalSource' in entry) || entry.generatedLine !== line) continue;
      const source = candidates.get(entry.originalSource);
      const row = source?.starts[entry.originalLine];
      if (!source || row === undefined) continue;
      // TypeScript maps operators to the end of their left operand.
      // Formatting may add a different amount of whitespace on either side.
      if (text.slice(entry.generatedColumn, col).trim()) continue;
      let origin = row + entry.originalColumn;
      while (/[ \t]/.test(source.text[origin] ?? '')) origin++;
      if (!source.text.startsWith(token[0], origin)) continue;
      if (/^[\p{L}\p{N}_$]/u.test(token[0]) &&
          /[\p{L}\p{N}_$]/u.test(source.text[origin + token[0].length] ?? '')) continue;
      for (let i = 0; i < token[0].length; i++) {
        if (source.points.has(origin+i) && executed(start+col+i)) hit(entry.originalSource, origin+i);
      }
    }
    start += text.length + 1;
  }
}
