import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { signature } from '../runLimits.js';
import { pythonRunner } from './checks.js';
import type { TestSource } from './testSources.js';

export const observation = z.object({
  tests: z.string(), environment: z.string(), output: z.string(),
  status: z.enum(['passed', 'assertion', 'failed', 'unknown']),
  passed: z.array(z.string()), failed: z.array(z.string()),
});
export type Observation = z.infer<typeof observation>;

type Cases = { passed: string[]; failed: string[] };
function nodeCases(text: string, cases: Cases) {
  for (const line of text.split('✖ failing tests:')[0]!.split('\n')) {
    const tap = /^\s*(not ok|ok) \d+ - (.+)$/.exec(line);
    const spec = /^\s*([✔✖]) (.+?) \([\d.]+m?s\)$/.exec(line);
    const row = tap ?? spec;
    if (!row || /# (?:SKIP|TODO)/i.test(line)) continue;
    (row[1] === 'ok' || row[1] === '✔' ? cases.passed : cases.failed).push(row[2]!);
  }
}

function pythonCases(text: string, cases: Cases, unittest: boolean) {
  if (unittest) {
    for (const match of text.matchAll(/^(test\S* \([^)]+\)) \.\.\. (ok|FAIL|ERROR)$/gm)) {
      (match[2] === 'ok' ? cases.passed : cases.failed).push(match[1]!);
    }
    if (cases.passed.length || cases.failed.length) return;
    const count = Number(text.match(/^Ran (\d+) tests? in /m)?.[1]);
    const summary = text.match(/^([.FEsux]+)$/m)?.[1] ?? (count === 1 && /^OK$/m.test(text) ? '.' : undefined);
    if (summary?.length === count) [...summary].forEach((status, i) => {
      if (status === '.' || status === 'F') (status === '.' ? cases.passed : cases.failed).push('#' + i);
    });
    return;
  }
  for (const row of text.matchAll(/^(.+?::\S+) (PASSED|FAILED)\b/gm)) {
    (row[2] === 'PASSED' ? cases.passed : cases.failed).push(row[1]!);
  }
  if (cases.passed.length || cases.failed.length) return;
  for (const row of text.matchAll(/^(?:(\S+\.py) +)?([.FsExX]+)\s*(?:\[\s*\d+%\])?\s*$/gm)) {
    [...row[2]!].forEach((status, i) => {
      if (status === '.' || status === 'F') (status === '.' ? cases.passed : cases.failed).push((row[1] ?? '') + '#' + i);
    });
  }
}

// Persist identities and digests, never raw failure output or parameterized test names.
export function observe(argv: readonly string[], tests: TestSource[], output: string, passed: boolean, environment: string): Observation {
  const text = stripVTControlCharacters(output).replaceAll('\r', '');
  const cases: Cases = { passed: [], failed: [] };
  const python = pythonRunner(argv);
  if (python) pythonCases(text, cases, python.name === 'unittest');
  else if (argv[0] === 'go') {
    for (const row of text.matchAll(/^\s*--- (PASS|FAIL): (\S+)/gm))
      (row[1] === 'PASS' ? cases.passed : cases.failed).push(row[2]!);
  } else {
    nodeCases(text, cases);
    if (argv[0] !== 'node' && !cases.failed.length && !cases.passed.length) {
      for (const row of text.matchAll(/^\s*(✓|×|✕|FAIL|PASS|✔|✘)\s+(.+?)\s*$/gm)) {
        const name = row[2]!.replace(/\s*(?:\(\d+\s*m?s\)|\d+\s*ms)$/, '');
        (['✓','PASS','✔'].includes(row[1]!) ? cases.passed : cases.failed).push(name);
      }
    }
  }
  const assertion = /ERR_ASSERTION|AssertionError|^E +assert |^Expected:|^expected .+ to |^assertion .+ failed/im.test(text)
    || argv[0] === 'go' && cases.failed.length > 0;
  const invalid = !tests.length || /MODULE_NOT_FOUND|ModuleNotFoundError|Cannot find module|SyntaxError:|command not found|no tests (?:ran|found)|\[build failed\]/i.test(text);
  const status = invalid ? 'unknown' : passed ? cases.passed.length && !cases.failed.length ? 'passed' : 'unknown'
    : assertion && cases.failed.length ? 'assertion' : 'failed';
  return { tests: signature(tests), environment, output: signature(output), status,
    passed: cases.passed.map(signature), failed: cases.failed.map(signature) };
}

export function missingCases(before: Observation, after: Observation) {
  const counts = new Map<string, number>();
  for (const id of after.passed) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...before.passed, ...before.failed].filter(id => {
    const count = counts.get(id) ?? 0;
    if (!count) return true;
    counts.set(id, count - 1);
    return false;
  }).length;
}
