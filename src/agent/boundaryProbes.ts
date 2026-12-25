import { createRequire } from 'node:module';
import type * as TS from 'typescript';
import type { PartialMatch } from './coverage.js';

const load = createRequire(import.meta.url);

// With no Inspector permission, record only expressions we can observe without
// changing their value or receiver. Uninstrumented offsets remain unverified.
export function boundaryProbes(part: PartialMatch, source: string) {
  const ts = load('typescript') as typeof TS;
  const tree = ts.createSourceFile(part.path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const name = '__cytRecordHit';
  const edits: { start: number; end: number; offset: number }[] = [];
  function visit(node: TS.Node) {
    if (ts.isIdentifier(node) && node.text === name) throw new Error('边界验证探针名称与源码冲突');
    const parent = node.parent;
    if (parent && ((ts.isConditionalExpression(parent) && (parent.whenTrue === node || parent.whenFalse === node)) ||
        ts.isReturnStatement(parent) && node === parent.expression ||
        ts.isArrowFunction(parent) && node === parent.body && !ts.isBlock(node) ||
        ts.isBinaryExpression(parent) && node === parent.right && [
          ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken,
        ].some(kind => kind === parent.operatorToken.kind))) {
      const start = node.getStart(tree);
      const end = node.end;
      for (const point of part.points) {
        if (point.hit) continue;
        // V8 attributes the leading ? or : to its corresponding branch.
        if (ts.isConditionalExpression(parent)) {
          const token = node === parent.whenTrue ? parent.questionToken : parent.colonToken;
          if (point.offset === token.getStart(tree)) edits.push({start, end, offset: point.offset});
        }
        if (point.offset < start || point.offset >= end) continue;
        // Only credit the expression itself, never a nested, possibly skipped operand.
        const direct = point.offset === start || ts.isLiteralExpression(node) ||
          ts.isIdentifier(node) || node.kind === ts.SyntaxKind.NullKeyword ||
          node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.TrueKeyword;
        if (direct) edits.push({start, end, offset: point.offset});
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  const inserts = new Map<number,string>();
  for (const {start,end,offset} of edits) {
    inserts.set(start, (inserts.get(start) ?? '') + '(' + name + '(' + offset + '),');
    inserts.set(end, ')' + (inserts.get(end) ?? ''));
  }
  for (const [at, value] of [...inserts].sort(([a],[b]) => b-a)) {
    source = source.slice(0,at) + value + source.slice(at);
  }
  return source;
}
