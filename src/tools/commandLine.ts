// Group quoted arguments without expanding variables or executing shell syntax.
export function parseCommandLine(line: string) {
  const argv: string[] = [];
  let quote = '';
  let word = '';
  let started = false;
  function flush() {
    if (started) argv.push(word);
    word = '';
    started = false;
  }
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (!quote && /\s/.test(char)) { flush(); continue; }
    started = true;
    if (char === quote) { quote = ''; continue; }
    if (!quote && (char === '"' || char === "'")) { quote = char; continue; }
    if (!quote && /[|;&<>]/.test(char)) throw new Error('请将特殊字符放入引号，管道等 Shell 语法请显式使用 /exec sh -c "命令"');
    const next = line[index + 1];
    if (char === '\\' && next && ((!quote && /[\s'"]/.test(next)) || (quote === '"' && next === '"'))) {
      word += next;
      index++;
    } else word += char;
  }
  if (quote) throw new Error('命令参数的引号未闭合');
  flush();
  if (!argv[0]) throw new Error('用法 /exec node --version');
  return { command: argv[0], args: argv.slice(1) };
}
