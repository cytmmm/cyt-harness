export type Check = 'test' | 'build' | 'lint' | 'typecheck';

export function pythonRunner(argv: readonly string[]) {
  const [program, ...args] = argv;
  if (program === 'pytest') return { name: program, args };
  if (program !== 'python' && program !== 'python3') return;
  if (args[0] === '-B') args.shift();
  if (args.shift() !== '-m') return;
  const name = args.shift();
  if (name === 'unittest' || name === 'pytest') return { name, args };
}

export function checkKind(argv: readonly string[]): Check | undefined {
  const [program, ...args] = argv;
  if (args.some(x => /^(?:--(?:help|version|dry-run|if-present|listTests|collect-only|ignore-scripts)|-h)(?:=|$)/.test(x))) return;
  if (program === 'node') {
    if (args[0] === '--experimental-strip-types') args.shift();
    if (args[0] === '--test' && args.slice(1).every(x => !x.startsWith('-'))) return 'test';
  }
  const python = pythonRunner(argv);
  if (python) {
    const allowed = python.name === 'unittest'
      ? /^(?:-[qvfbspt]|--(?:verbose|quiet|failfast|buffer|start-directory|pattern|top-level-directory))$/
      : /^(?:-[qv]+|-x|--(?:verbose|quiet|disable-warnings))$/;
    if (python.args.every(arg => !arg.startsWith('-') || allowed.test(arg))) return 'test';
    return;
  }
  if (program === 'go' && args[0] === 'test') {
    if (args.slice(1).every(x => !x.startsWith('-') || /^(?:-v|-count=1|-cover|-race)$/.test(x))) return 'test';
    return;
  }
  if (['npm','pnpm','yarn','bun'].includes(program ?? '')) {
    const task = args[0] === 'run' ? args[1] : args[0];
    if (args.length !== (args[0] === 'run' ? 2 : 1)) return;
    if (program === 'npm' && args[0] !== 'run' && task !== 'test') return;
    if (task === 'test' || task === 'build' || task === 'lint' || task === 'typecheck') return task;
  }
  if (['mvn', 'gradle', './gradlew', './mvnw'].includes(program ?? '') &&
      args.length === 1 && args[0] === 'test') return 'test';
  if (program === 'tsc' && args.length === 1 && args[0] === '--noEmit') return 'typecheck';
  if (args.some(x => x.startsWith('-') && !['-q','-v'].includes(x))) return;
  if (program === 'cargo' && args[0] === 'test') return 'test';
  if (['cargo','go'].includes(program ?? '') && args[0] === 'build') return 'build';
}

export function emptySuite(output: string, argv: readonly string[] = [], exitCode = 0) {
  const python = pythonRunner(argv);
  // Python 3.12+ unittest and pytest use 5 for an empty suite. Require
  // matching output as well, so import errors and other failures stay visible.
  if (exitCode !== 0) {
    if (exitCode !== 5 || !python) return false;
    return python.name === 'unittest' ? /^Ran 0 tests? in /m.test(output) && /^NO TESTS RAN\s*$/m.test(output)
      : /\bno tests ran\b/i.test(output);
  }
  if (python?.name === 'unittest' || !argv.length && /^Ran \d+ tests? in /m.test(output)) {
    const count = Number(output.match(/^Ran (\d+) tests? in /m)?.[1]);
    const skipped = Number(output.match(/^OK \([^\n]*skipped=(\d+)/m)?.[1] ?? 0);
    return !count || skipped >= count;
  }
  if (python?.name === 'pytest' && /\b\d+ (?:skipped|xfailed|deselected)\b/.test(output) &&
      !/\b[1-9]\d* passed\b/.test(output)) return true;
  if (argv[0] === 'go') {
    if (/^--- SKIP:/m.test(output) && !/^--- PASS:/m.test(output)) return true;
    return !output.split('\n').some(line => /^ok\s+\S+\s+/.test(line) && !/\[no tests to run\]|\[no test files\]/.test(line));
  }
  return /(?:^|\n)(?:# |ℹ )?(?:tests|pass) 0(?:\s|$)|no tests (?:found|collected|to run)|\[no test files\]|(?:^|\n).*0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out$/im.test(output) &&
    !/(?:^|\n)(?:# |ℹ )?pass [1-9]|\b[1-9]\d* passed|\bok\s+\S+\s+\d+(\.\d+)?s/m.test(output);
}
