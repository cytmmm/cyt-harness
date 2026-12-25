import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { permits, sensitivePath } from '../agent/projectFiles.js';
import type { ToolContext } from './buildTool.js';
import { workspacePath } from './workspace.js';

// Run a requested, pre-authorized check against a disposable copy. This protects
// relative project writes, but is not a sandbox for untrusted commands.
export function inspectCopy(workspace:string, context:ToolContext) {
  const root = mkdtempSync(join(tmpdir(),'cyt-inspect-'));
  const close = () => rmSync(root,{recursive:true,force:true});
  let restricted = false;
  function copy(dir:string) {
    context.signal?.throwIfAborted();
    for (const entry of readdirSync(workspacePath(dir,workspace),{withFileTypes:true})) {
      const path = posix.join(dir,entry.name);
      if (join(workspace,path)===root || sensitivePath(path) || entry.isSymbolicLink() || join(workspace,path)===context.profile?.home) continue;
      if (entry.isDirectory()) {
        mkdirSync(join(root,path));
        copy(path);
      } else if (entry.isFile()) {
        if (!permits(context, 'readFile', {path})) { restricted = true; continue; }
        copyFileSync(workspacePath(path,workspace),join(root,path));
      }
    }
  }
  try {
    if (!permits(context,'readFile',{path:'.'})) throw new Error('只读检查需要可读取的项目副本');
    copy('.');
    // Reconstruct earlier edits only inside the disposable copy. This preserves
    // uncommitted work and also handles files discovered after the first fix.
    if (context.baseline && context.delivery) {
      for (const [path, before] of context.delivery.originalFiles(workspace)) {
        if (sensitivePath(path) || !permits(context, 'readFile', {path})) { restricted = true; continue; }
        const target = workspacePath(path, root);
        if (before === null) rmSync(target, {force: true});
        else {
          mkdirSync(dirname(target), {recursive: true});
          writeFileSync(target, before);
        }
      }
    }
    if (context.baseline || context.delivery?.required.readOnly)
      context.notify?.('指定检查在临时副本中运行，忽略隐藏项、链接和受限文件。');
    return {root,close,restricted};
  } catch(error) { close(); throw error; }
}
