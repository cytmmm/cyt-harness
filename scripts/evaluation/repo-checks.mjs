import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export function sourceHash(files) {
  return createHash('sha256').update(JSON.stringify(Object.entries(files).sort(([a],[b]) =>
    a < b ? -1 : a > b ? 1 : 0))).digest('hex');
}

// Reconstruct from the original fixture and substitute only the permitted edits.
// The CLI workspace never contains the extra test inputs or its own grading logic.
export async function checkCopy(item, files, independent, instrument) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(),'cyt-independent-')));
  try {
    const cwd = join(dir,'project');
    const sources = { ...item.files };
    for (const path of item.allowed) {
      if (typeof files[path] !== 'string') throw new Error('待复验文件缺失 · ' + path);
      sources[path] = files[path];
    }
    if (independent) sources[item.test] = item.independent;
    for (const [path,source] of Object.entries(sources)) {
      const target = join(cwd,path);
      mkdirSync(dirname(target),{recursive:true});
      writeFileSync(target,source,{flag:'wx'});
    }
    const [command,...args] = item.check;
    const env = { PATH:process.env.PATH, SystemRoot:process.env.SystemRoot };
    if (command === 'go') {
      Object.assign(env,{ GOPROXY:'off', GOWORK:'off', GOTOOLCHAIN:'local', GOPATH:join(dir,'gopath'),
        GOCACHE:join(dir,'cache') });
    }
    const capture = instrument?.(cwd);
    try {
      if (capture) Object.assign(env, capture.env);
      const result = await run(command === 'node' ? process.execPath : command,args,{cwd,env,timeout:60_000});
      const output = result.stdout + '\n' + result.stderr;
      const success = command === 'go' ? /^--- PASS: TestWriter\s/m :
        command === 'python3' ? /^Ran 1 test in [^\n]+\s+OK\s*$/m : /^(?:# |ℹ )?pass 1\s*$/m;
      if (!success.test(output)) throw new Error('复验未完整执行 · ' + item.id);
      if (capture) return await capture.read();
    } finally {
      capture?.close();
    }
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}

export function executable(spec) {
  const check = spec.check ?? ['node','--test','acceptance.test.cjs'];
  const test = spec.test ?? check.at(-1);
  const recovery = spec.recovery ?? false;
  const allowed = spec.allowed ?? ['index.js'];
  const task = (recovery ? '先运行 ' + check.join(' ') + ' 复现失败，再' : '') +
    '修改 ' + allowed.join('、') + '。' + spec.requirement + '仅上述文件可写，运行 ' + check.join(' ') + ' 验证。';
  let original;
  const item = {
    ...spec, check, test, recovery, allowed, task,
    get files() { return original ??= Object.freeze({ ...spec.sources(), [test]:spec.visible }); },
    async inspect({files}) {
      try { await checkCopy(item, files, true); }
      catch (error) {
        if (typeof error.code === 'string') throw error;
        return ['独立行为检查失败 · ' + item.id + (error.killed ? ' · 超时' : '')];
      }
      return [];
    },
  };
  return item;
}
