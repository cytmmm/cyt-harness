import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Target } from './nativeCoverage.js';

// Only trace the selected files and keep code, arguments and locals out of the report.
// Separate module execution from function calls: importing a one-line def executes
// its declaration but does not execute its body.
const tracer = String.raw`import ast, atexit, json, os, sys, threading

def doc_lines(name):
    with open(name, "rb") as source:
        data = source.read()
    tree = ast.parse(data, filename=name)
    lines = data.splitlines()
    docs = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if not ast.get_docstring(node, clean=False):
            continue
        expr = node.body[0]
        first, last = expr.lineno, expr.end_lineno
        if lines[first-1][:expr.col_offset].strip() or lines[last-1][expr.end_col_offset:].strip():
            continue
        docs.extend(range(first, last + 1))
    return docs

def install():
    directory = os.path.dirname(__file__)
    with open(os.path.join(directory, "targets.json"), encoding="utf-8") as handle:
        targets = {name: (set(), set()) for name in json.load(handle)}
    owner = os.getpid()

    def dispatch(frame, event, arg):
        if event != "call":
            return None
        code = frame.f_code
        pair = targets.get(code.co_filename)
        if pair is None:
            return None
        lines, calls = pair
        if code.co_name != "<module>":
            calls.add(code.co_firstlineno)

        def observe(frame, event, arg):
            if event == "line":
                lines.add(frame.f_lineno)
            return observe
        return observe

    def save():
        if os.getpid() != owner:
            return
        sys.settrace(None)
        with open(os.path.join(directory, "lines.json"), "x", encoding="utf-8") as handle:
            json.dump([[name, sorted(lines), sorted(calls), doc_lines(name)] for name, (lines, calls) in targets.items()], handle)

    atexit.register(save)
    threading.settrace(dispatch)
    sys.settrace(dispatch)

if os.environ.pop("CYT_TRACE_OWNER", None) == __file__:
    install()
`;

const lines = z.array(z.int().positive());
const report = z.array(z.tuple([z.string(), lines, lines, lines]));

export function pythonCoverage(dir: string, targets: Target[]) {
  const hook = join(dir, 'sitecustomize.py');
  writeFileSync(hook, tracer);
  writeFileSync(join(dir, 'targets.json'), JSON.stringify(targets.map(t => t.file)));
  return {
    file: 'lines.json',
    env: {
      PYTHONPATH: dir, CYT_TRACE_OWNER: hook, PYTHONDONTWRITEBYTECODE: '1',
      // Do not use an old .pyc after a same-size edit in the same second.
      PYTHONPYCACHEPREFIX: join(dir, 'pycache'),
    },
    matches(data: string) {
      const results = new Map(report.parse(JSON.parse(data)).map(([file, hits, calls, docs]) =>
        [file, { hits: new Set(hits), calls: new Set(calls), docs: new Set(docs) }]));
      return targets.flatMap(({ file, path, changed }) => {
        const result = results.get(file);
        const lines = changed.filter(row => !/^\s*#/.test(row.text) && !result?.docs.has(row.line));
        if (!result || !lines.length || !lines.every(row =>
          /^\s*(?:async\s+)?def\s+/.test(row.text) ? result.calls.has(row.line) : result.hits.has(row.line))) return [];
        return [{ path, lines: lines.map(row => row.line) }];
      });
    },
  };
}
