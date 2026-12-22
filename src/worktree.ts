import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { stateDir } from './state.js';

export function worktree(root: string, id: string, action: 'bind' | 'keep' | 'remove' | 'resolve') {
  z.uuid().parse(id);
  const path = join(stateDir(root), 'task-' + id);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (realpathSync(git(root, 'rev-parse', '--show-toplevel')) !== realpathSync(root)) {
    throw new Error('请在 Git 仓库根目录操作');
  }
  if (action === 'bind') {
    git(root, 'rev-parse', '--verify', 'HEAD');
    git(root, 'worktree', 'add', '-b', 'codex/task-' + id, path, 'HEAD');
  } else {
    if (realpathSync(path) !== path || realpathSync(git(path, 'rev-parse', '--show-toplevel')) !== path ||
        git(path, 'branch', '--show-current') !== 'codex/task-' + id) throw new Error('工作树绑定已变化');
    if (action === 'remove') git(root, 'worktree', 'remove', path);
  }
  return path;
}
