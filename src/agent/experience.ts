import type { Checkpoints } from '../personal/checkpoint.js';
import type { ToolContext } from '../tools/buildTool.js';

// Keep evidence tied to its original run and retention settings.
export function experience(history: Checkpoints, ctx: ToolContext, query?: string) {
  const rows = [];
  const seen = new Set<string>();
  const terms = query?.toLowerCase().match(/[\w./-]+|[\p{Script=Han}]{2}/gu) ?? [];
  for (const run of history.history(ctx)) {
    const report = run.progress.delivery;
    if (!run.progress.done || !report?.verified || !report.files.length ||
        !report.checks.some(check => check.startsWith('通过 · '))) continue;
    const text = [report.goal, ...report.files].join(' ').toLowerCase();
    if (query && !terms.some(term => term.length > 1 && text.includes(term))) continue;
    const key = JSON.stringify(report.files.slice().sort());
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ run: run.name, goal: report.goal, files: report.files, checks: report.checks,
      changes: report.recoveries, reason: run.answer, modules: report.impact });
  }
  return rows;
}
