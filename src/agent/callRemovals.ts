import { createRequire } from 'node:module';
import type * as TS from 'typescript';

const load = createRequire(import.meta.url);

// A removal has no new character to probe. Only follow matching syntax trees
// to calls whose remaining arguments (or literal options) are an ordered subset.
// Adjacent statements and identically named calls elsewhere are not witnesses.
export function callRemovals(path: string, before: string, after: string) {
  const ts = load('typescript') as typeof TS;
  const parse = (source: string) => ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const prior = parse(before);
  const current = parse(after);
  const points: number[] = [];

  function subset(old: readonly TS.Node[], next: readonly TS.Node[]) {
    if (old.length <= next.length) return false;
    let i = 0;
    for (const node of next) {
      const text = node.getText(current);
      while (i < old.length && old[i]!.getText(prior) !== text) i++;
      if (i === old.length) return false;
      i++;
    }
    return true;
  }

  function children(node: TS.Node) {
    const result: TS.Node[] = [];
    ts.forEachChild(node, child=>{result.push(child);});
    return result;
  }

  function compare(old: TS.Node, next: TS.Node) {
    if (old.kind !== next.kind) return;
    if (ts.isCallExpression(old) && ts.isCallExpression(next) &&
        old.expression.getText(prior) === next.expression.getText(current)) {
      const a = old.arguments, b = next.arguments;
      const removed = subset(a,b) || a.length === b.length && b.some((arg,i)=>{
        const original = a[i]!;
        return ts.isObjectLiteralExpression(original) && ts.isObjectLiteralExpression(arg) &&
          subset(original.properties,arg.properties);
      });
      if (removed) {
        // Optional access can be skipped even when the receiver is evaluated.
        // Probe both the end of the callee and any optional-call operator.
        const token = next.expression.getLastToken(current) ?? next.expression;
        points.push(token.getStart(current));
        if (next.questionDotToken) points.push(next.questionDotToken.getStart(current));
      }
    }
    const a = children(old), b = children(next);
    if (a.length === b.length) b.forEach((child,i)=>compare(a[i]!,child));
  }

  compare(prior,current);
  return points;
}
