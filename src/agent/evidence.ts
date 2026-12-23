import { posix } from 'node:path';
import type * as TS from 'typescript';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const sourceFile = (path: string) => /\.(?:[cm]?[jt]sx?|py|go|rs|java|c|cpp|cs|rb|php|swift|kt|vue|svelte|html|css|sh)$/i.test(path);
export const testFile = (path: string) => /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|(?:^|\/)test_|[._-](?:test|spec)\./i.test(path);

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
  if (commands.length === 1) return commands[0];
  const names = files.map(f => posix.parse(f).name);
  const related = commands.filter(argv => argv.some(arg => names.some(name =>
    posix.basename(arg).startsWith(name + '.test.') || posix.basename(arg).startsWith(name + '.spec.'))));
  if (related.length === 1) return related[0];
  const suites = commands.filter(c => /^(?:(?:npm|pnpm|yarn|bun) (?:run )?test|node --test|pytest|python3? -m pytest|cargo test|go test \.\/\.\.\.)$/.test(c.join(' ')));
  return suites.length === 1 ? suites[0] : undefined;
}

export function failureAdvice(error: { argv: string[]; exitCode: number; message: string }) {
  const reason = error.message;
  const detail = error.exitCode === 0 ? '没有有效测试。检查测试发现规则、文件名和过滤条件。'
    : /MODULE_NOT_FOUND|Cannot find module|ModuleNotFoundError|ERR_MODULE_NOT_FOUND/i.test(reason)
      ? '检查导入路径、项目入口与依赖清单，先确定缺失项。'
    : /AssertionError|ERR_ASSERTION|expected.+(?:equal|received)|assertion failed/i.test(reason)
      ? '对照断言的期望值和实际值，沿失败调用栈检查实现，保留原断言。'
    : /SyntaxError|error TS\d+|TypeError/i.test(reason)
      ? '定位第一处语法或类型错误，检查相关定义与调用方。'
    : '核对失败用例和最近改动，先查明原因。';
  return detail + '修改后重新运行 ' + error.argv.join(' ') + '。';
}
