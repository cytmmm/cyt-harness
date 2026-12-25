import { emptySuite, pythonRunner } from './checks.js';
import { posix } from 'node:path';
import type * as TS from 'typescript';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const sourceFile = (path: string) => /\.(?:[cm]?[jt]sx?|py|go|rs|java|c|cpp|cs|rb|php|swift|kt|vue|svelte|html|css|sh)$/i.test(path);
export const testFile = (path: string) => /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|(?:^|\/)test_|[._-](?:test|spec)\./i.test(path) || /(?:Test|Tests|IT)\.java$/.test(path);

function executable(path: string, text: string) {
  if (/\.[cm]?[jt]sx?$/.test(path)) {
    // Compare syntax trees so strings and automatic semicolon insertion remain significant.
    const ts = require('typescript') as typeof TS;
    const root = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const tokens: (string | number)[] = [];
    function visit(node: TS.Node) {
      tokens.push(node.kind);
      if (!node.getChildCount(root)) tokens.push(node.getText(root));
      else ts.forEachChild(node, visit);
      tokens.push(-1);
    }
    visit(root);
    return JSON.stringify(tokens);
  }
  const comment = /\.(?:py|rb|sh)$/.test(path) ? /^\s*#/ : /^\s*\/\//;
  return text.split(/\r?\n/).filter(l => l.trim() && !comment.test(l)).map(l => l.trimEnd()).join('\n');
}

export function substantive(path: string, before: string | null, after: string) {
  return executable(path, before ?? '') !== executable(path, after);
}

export function selectTest(commands: readonly (readonly string[])[], files: string[]) {
  const sources = files.filter(file => sourceFile(file) && !testFile(file));
  const targets = sources.length ? sources : files;
  const compatible = commands.filter(argv => {
    if (!sources.length) return true;
    if (pythonRunner(argv)) return sources.some(path => path.endsWith('.py'));
    if (argv[0] === 'go') return sources.some(path => path.endsWith('.go'));
    if (argv[0] === 'cargo') return sources.some(path => path.endsWith('.rs'));
    if (['mvn','gradle','./gradlew','./mvnw'].includes(argv[0]!)) return sources.some(path => /\.(java|kt)$/.test(path));
    if (argv[0] === 'node') return sources.some(path => /\.[cm]?[jt]sx?$/.test(path));
    return true;
  });
  if (compatible.length === 1) return compatible[0];
  const related = compatible.filter(argv => {
    if (argv[0] === 'go') return targets.some(file => file.endsWith('.go') &&
      argv.slice(2).some(arg => posix.normalize(arg) === posix.dirname(file)));
    const python = pythonRunner(argv);
    return targets.some(path => {
      if (python && !path.endsWith('.py')) return false;
      const name = posix.parse(path).name;
      return (python?.args ?? argv).some(arg => {
        const entry = posix.basename(arg).split('::')[0]!;
        if (python) return ['test_' + name, name + '_test'].includes(entry.replace(/\.py$/, '').split('.').at(-1)!);
        return entry.startsWith(name + '.test.') || entry.startsWith(name + '.spec.');
      });
    });
  });
  if (related.length === 1) return related[0];
  if (!related.length && targets.length === 1) {
    const target = posix.parse(targets[0]!);
    const prefix = target.name + '.';
    const adjacent = compatible.filter(c=>c[0]==='node' && c.some(arg=>posix.dirname(posix.normalize(arg))===(target.dir || '.') &&
      posix.basename(arg).startsWith(prefix) && testFile(arg)));
    if (adjacent.length===1) return adjacent[0];
  }
  if (related.length > 1) {
    const local = related.filter(argv => argv.some(arg => targets.some(file =>
      posix.dirname(posix.normalize(arg)) === posix.dirname(file) &&
      !arg.startsWith('-') && testFile(arg))));
    if (local.length === 1) return local[0];
  }
  const suites = compatible.filter(c => /^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|node --test|pytest|python3? (?:-B )?-m (?:pytest|unittest(?: discover)?)|cargo test|go test \.\/\.\.\.)$/.test(c.join(' ')));
  return suites.length === 1 ? suites[0] : undefined;
}

export function failureAdvice(error: { argv: string[]; exitCode: number; message: string }) {
  const reason = error.message;
  const detail = error.exitCode === 0 || emptySuite(reason, error.argv, error.exitCode) ? '没有有效测试。检查测试发现规则、文件名和过滤条件。'
    : /MODULE_NOT_FOUND|Cannot find module|ModuleNotFoundError|ERR_MODULE_NOT_FOUND/i.test(reason)
      ? '检查导入路径、项目入口与依赖清单，先确定缺失项。'
    : /AssertionError|ERR_ASSERTION|expected.+(?:equal|received)|assertion failed/i.test(reason)
      ? '对照断言的期望值和实际值，沿失败调用栈检查实现，保留原断言。'
    : /SyntaxError|error TS\d+|TypeError/i.test(reason)
      ? '定位第一处语法或类型错误，检查相关定义与调用方。'
    : '核对失败用例和最近改动，先查明原因。';
  return detail + '修改后重新运行 ' + error.argv.join(' ') + '。';
}
