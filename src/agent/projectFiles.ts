import { readdirSync } from 'node:fs';
import { posix } from 'node:path';
import { workspacePath } from '../tools/workspace.js';
import type { ToolContext } from '../tools/buildTool.js';

const ignored = new Set(['node_modules','dist','build','coverage','target','vendor','__pycache__']);
export const source = /\.[cm]?[jt]sx?$/;

// Automatic inspection must not walk credential stores or hidden paths.
export function sensitivePath(path: string) {
  return path.split(/[\\/]/).some(name => name.startsWith('.') ||
    /(?:^|[-_.])(?:env|secrets?|credentials?|passwords?|private[-_]?keys?|api[-_]?keys?|tokens?|id_rsa|id_ed25519)(?:$|[-_.])|\.(?:pem|key|pfx|p12|kdbx)$/i.test(name));
}

export function permits(ctx: ToolContext, name: string, input: unknown) {
  return (!ctx.allowedTools || ctx.allowedTools.includes(name)) &&
    (!ctx.permission || ctx.permission({ name, input, workspace: ctx.workspace, actor: ctx.actor }) === 'allow');
}

export function entries(ctx: ToolContext, dir = '.') {
  ctx.signal?.throwIfAborted();
  return readdirSync(workspacePath(dir, ctx.workspace), { withFileTypes: true })
    .filter(e => !sensitivePath(e.name) && !ignored.has(e.name) && (e.isFile() || e.isDirectory()))
    .sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export function* projectFiles(ctx: ToolContext, includeDocs: boolean, dir = '.'): Generator<string> {
  for (const e of entries(ctx, dir)) {
    ctx.signal?.throwIfAborted();
    const path = posix.join(dir, e.name);
    if (e.isDirectory()) yield* projectFiles(ctx, includeDocs, path);
    else if ((source.test(path) || includeDocs && /\.mdx?$/.test(path)) && permits(ctx, 'readFile', { path })) yield path;
  }
}
