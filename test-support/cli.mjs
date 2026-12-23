import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { temporaryWorkspace } from './fixture.mjs';

export function setup(t) {
  const workspace = temporaryWorkspace(t);
  const home = temporaryWorkspace(t);
  const env = { PATH: process.env.PATH, HOME: home, NODE_COMPILE_CACHE: resolve(home, 'compile-cache'), CYT_HOME: home, HARNESS_WORKSPACE: workspace };
  const cli = (...args) => promisify(execFile)(process.execPath, [resolve('dist/cli.js'), ...args],
    { env, cwd: workspace, signal: t.signal, timeout: 60000 }).then(result => result.stdout.trim());
  return { cli, env, workspace, home };
}
