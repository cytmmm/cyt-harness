import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Target } from './nativeCoverage.js';

// Only trace the selected files and keep code, arguments and locals out of the report.
// Separate module execution from function calls: importing a one-line def executes
// its declaration but does not execute its body.
const tracer = String.raw`import ast, atexit, io, json, os, sys, threading, tokenize

def doc_lines(tree, lines):
    docs = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if ast.get_docstring(node, clean=False) is None:
            continue
        expr = node.body[0]
        first, last = expr.lineno, expr.end_lineno
        if lines[first-1][:expr.col_offset].strip() or lines[last-1][expr.end_col_offset:].strip():
            continue
        docs.extend(range(first, last + 1))
    return docs

def structure(data):
    # Link only syntax with no independent execution event. In particular a
    # branch header needs its own suite, never the preceding condition.
    links, headers, stack = {}, {}, []
    words = []
    pending = None
    for token in tokenize.tokenize(io.BytesIO(data).readline):
        if token.type in (tokenize.ENCODING, tokenize.COMMENT, tokenize.INDENT,
                          tokenize.DEDENT, tokenize.NL, tokenize.ENDMARKER):
            continue
        line = token.start[0]
        if token.type == tokenize.NEWLINE:
            if words in (["else", ":"], ["finally", ":"], ["try", ":"]):
                pending = start
            words = []
            continue
        if pending is not None:
            links[pending] = [line]
            pending = None
        if not words:
            start = line
        if len(words) < 3:
            words.append(token.string)
        if not stack and token.string == ":" and (words[:1] == ["def"] or words[:2] == ["async", "def"]):
            # A one-line suite can itself start a multiline expression.
            headers.setdefault(start, line)
        if token.type == tokenize.OP and token.string in ("(", "[", "{"):
            stack.append(line)
        elif token.type == tokenize.OP and token.string in (")", "]", "}"):
            opening = stack.pop()
            if all(char in ")]}, \t" for char in token.line.split("#", 1)[0].strip()):
                links.setdefault(line, []).append(opening)
    return links, headers

def evidence(name, hits, calls):
    with open(name, "rb") as source:
        data = source.read()
    tree = ast.parse(data, filename=name)
    links, headers = structure(data)
    # CPython attributes decorated calls to the first decorator. A decorator
    # evaluating at import time is insufficient to validate a changed def.
    functions = {}
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        first = node.decorator_list[0].lineno if node.decorator_list else node.lineno
        called = (first, node.name) in calls
        for line in range(first, headers[node.lineno] + 1):
            functions[line] = first if called else None
    return [name, sorted(hits), doc_lines(tree, data.splitlines()),
            list(links.items()), list(functions.items())]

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
            calls.add((code.co_firstlineno, code.co_name))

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
            json.dump([evidence(name, *values) for name, values in targets.items()], handle)

    atexit.register(save)
    threading.settrace(dispatch)
    sys.settrace(dispatch)

if os.environ.pop("CYT_TRACE_OWNER", None) == __file__:
    install()
`;

const line = z.int().positive();
const lines = z.array(line);
const report = z.array(z.tuple([z.string(), lines, lines,
  z.array(z.tuple([line, lines.min(1)])), z.array(z.tuple([line, line.nullable()]))]));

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
      const results = new Map(report.parse(JSON.parse(data)).map(([file, hits, docs, links, functions]) =>
        [file, { hits: new Set(hits), docs: new Set(docs), links: new Map(links), functions: new Map(functions) }]));
      return targets.flatMap(({ file, path, changed }) => {
        const result = results.get(file);
        if (!result) return [];
        const observed = new Set<number>();
        for (const { line, text } of changed) {
          if (/^\s*#/.test(text) || result.docs.has(line)) continue;
          const anchors = result.functions.has(line) ? [line] : result.links.get(line) ?? [line];
          for (const anchor of anchors) {
            // An opening parenthesis can share a line with a one-line def.
            // Importing that declaration must not count as running its body.
            const call = result.functions.get(anchor);
            if (call === null || (call === undefined && !result.hits.has(anchor))) return [];
            observed.add(call ?? anchor);
          }
        }
        return observed.size ? [{ path, lines: [...observed].sort((a, b) => a - b) }] : [];
      });
    },
  };
}
