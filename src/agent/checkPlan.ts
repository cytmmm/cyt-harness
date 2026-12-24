import { posix } from 'node:path';
import { checkKind, type Check } from './checks.js';
import { selectTest, testFile } from './evidence.js';

type CheckState = {
  receipts: ReadonlyMap<string, { current: boolean; passed: boolean; kind: Check; argv: string[]; partial: {path: string}[] }>;
  unresolved: ReadonlySet<string>;
  automatic: boolean;
  limitedChecks: boolean;
  uncovered: string[];
  related: ReadonlyMap<string, Set<string>>;
  files: ReadonlySet<string>;
  checks: Check[];
};

export function planChecks(commands: readonly (readonly string[])[], state: CheckState) {
  const unresolved = [...state.unresolved].filter(key => {
    const receipt = state.receipts.get(key)!;
    return !receipt.current;
  }).map(key => state.receipts.get(key)!.argv);
  const required = new Set(state.checks);
  if (state.automatic) required.add('test');
  // A passing unrelated test never discharges a more specific authorized check.
  if (state.automatic && state.uncovered.length) {
    const candidates = commands.filter(c => checkKind(c) === 'test');
    for (const path of state.uncovered) {
      const related = candidates.filter(cmd => state.related.get(JSON.stringify(cmd))?.has(path));
      const preferred = selectTest(related.length ? related : candidates, [path]);
      const next = preferred && !state.receipts.get(JSON.stringify(preferred))?.current ? preferred :
        related.find(cmd => !state.receipts.get(JSON.stringify(cmd))?.current);
      if (next && !unresolved.some(cmd => JSON.stringify(cmd) === JSON.stringify(next))) unresolved.push([...next]);
    }
  }
  if (state.automatic && !state.limitedChecks) {
    const partial = new Set([...state.receipts.values()].filter(r=>r.passed && r.current).flatMap(r=>r.partial.map(p=>p.path)));
    for (const path of state.uncovered.filter(p=>partial.has(p))) {
      for (const cmd of commands) {
        if (checkKind(cmd)!=='test' || cmd[0]!=='node') continue;
        const base = posix.parse(path).name;
        if (!cmd.some(arg=>posix.dirname(posix.normalize(arg))===posix.dirname(path) &&
            posix.basename(arg).startsWith(base+'.') && testFile(arg))) continue;
        const key=JSON.stringify(cmd);
        if (!state.receipts.get(key)?.current && !unresolved.some(item=>JSON.stringify(item)===key)) unresolved.push([...cmd]);
      }
    }
  }
  for (const kind of required) {
    if (unresolved.some(cmd => checkKind(cmd) === kind) || [...state.unresolved].some(key => state.receipts.get(key)!.kind === kind)) continue;
    const candidates = commands.filter(c => checkKind(c) === kind);
    const selected = kind === 'test' ? selectTest(candidates, [...state.files]) : candidates.length === 1 ? candidates[0] : undefined;
    if (selected && ![...state.receipts.values()].some(r => r.kind === kind && r.current && r.passed))
      unresolved.push([...selected]);
  }
  return unresolved.filter(cmd=>commands.some(c=>JSON.stringify(c)===JSON.stringify(cmd)));
}
