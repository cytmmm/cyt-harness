import { existsSync } from 'node:fs';
import { basename, join, posix } from 'node:path';
import { dispatchTool } from '../tools.js';
import { workspacePath } from '../tools/workspace.js';
import type { ToolContext } from '../tools/buildTool.js';

async function run(ctx: ToolContext, command: string, ...args: string[]) {
  const result = await dispatchTool('executeCommand', { command, args }, ctx) as { stdout: string };
  return result.stdout.trim();
}

export async function projectBrief(ctx: ToolContext, ci: boolean, compact = false) {
  if (!ctx.workspace || !existsSync(join(ctx.workspace, '.git'))) return 'Git · 当前工作区根目录没有仓库';
  if (ctx.allowedTools && !ctx.allowedTools.includes('executeCommand')) return 'Git / CI · 当前权限未开放命令';
  const lines: string[] = [];
  const plan: string[] = [];
  async function section(label: string, read: () => Promise<string>) {
    try { lines.push(label + '\n' + (await read() || '暂无记录')); }
    catch (error) {
      ctx.signal?.throwIfAborted();
      lines.push(label + ' · 无法读取 · ' + String(error));
    }
  }
  await section('Git 工作区', async () => {
    const status = await run(ctx, 'git', 'status', '-sb');
    if (!ci && compact) {
      const changes = status.split('\n').slice(1);
      const conflicts = changes.filter(line => /^(UU|AA|DD|DU|UD|AU|UA) /.test(line)).length;
      return [changes.length ? changes.length + ' 项未提交' : '干净', conflicts && conflicts + ' 项冲突'].filter(Boolean).join(' · ');
    }
    if (status.split('\n').length > 1) plan.push('先核对未提交的文件，再开始新改动');
    if (/^(UU|AA|DD|DU|UD|AU|UA) /m.test(status)) plan.unshift('优先处理 Git 合并冲突');
    return status;
  });
  if (!ci && compact) {
    const summary = lines[0]!;
    return summary === 'Git 工作区\n干净' ? '' : summary.replace('\n', ' · ');
  }
  if (ci) {
    await section('昨天以来的提交', () => run(ctx, 'git', 'log', '--since=yesterday.midnight', '--oneline'));
    await section('当前提交的 GitHub Actions', async () => {
      const sha = await run(ctx, 'git', 'rev-parse', 'HEAD');
      const out = await run(ctx, 'gh', 'run', 'list', '--commit', sha, '--json', 'workflowName,status,conclusion,url');
      const runs: { workflowName: string; status: string; conclusion: string; url: string }[] = JSON.parse(out);
      for (const r of runs) if (r.conclusion === 'failure') plan.unshift('修复失败的 ' + r.workflowName);
      return runs.map(r => [r.workflowName, r.conclusion || r.status, r.url].join(' · ')).join('\n');
    });
  }
  if (plan.length) lines.push('今日优先顺序', ...plan.map((p, i) => (i + 1) + '. ' + p));
  return lines.join('\n');
}

export async function gitEcho(raw: string, ctx: ToolContext) {
  const target = posix.normalize(raw.replace(/^"(.*)"$/, '$1').replaceAll('\\', '/'));
  workspacePath(target, ctx.workspace);
  if (!ctx.workspace || !existsSync(join(ctx.workspace, '.git'))) return '';
  if (ctx.allowedTools && !ctx.allowedTools.includes('executeCommand')) return 'Git · 当前权限未开放命令';
  const lines: string[] = [];
  try {
    const history = await run(ctx, 'git', 'log', '--follow', '--format=%h %as %s', '--', target);
    lines.push('Git 修改依据 · 提交说明', history || '没有对应提交');
    const stem = basename(target).replace(/\.[^.]+$/, '');
    const matches = await dispatchTool('searchFiles', { query: stem, caseSensitive: true }, ctx);
    const refs = new Set<string>();
    if (Array.isArray(matches)) for (const { path: file, text } of matches) {
      if (file === target || !/\b(import|from|require|include|export)\b/.test(text)) continue;
      if ([...text.matchAll(/["']([^"']+)["']/g)].some(m =>
        basename(m[1]).replace(/\.[^.]+$/, '') === stem)) refs.add(file);
    }
    lines.push('可能受影响的引用文件 · 按导入名匹配', [...refs].join('、') || '未发现同名导入');
  } catch (error) {
    ctx.signal?.throwIfAborted();
    lines.push('Git 或引用分析未完成 · ' + String(error));
  }
  return lines.join('\n');
}
