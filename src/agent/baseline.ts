import { posix } from 'node:path';
import type { ToolContext } from '../tools/buildTool.js';
import { executeCommand } from '../tools/executeCommand.js';
import { CheckFailure, type Delivery } from './acceptance.js';
import { checkKind } from './checks.js';
import { sourceFile, testFile, selectTest } from './evidence.js';
import { directTestTargets, testSources } from './testSources.js';
import { permits, sensitivePath } from './projectFiles.js';

function selected(paths: string[], context: ToolContext, delivery: Delivery) {
  const candidates = (context.commands ?? []).filter(argv =>
    checkKind(argv) === 'test' && delivery.permitsCommand(argv) && !delivery.once(argv) &&
    permits(context, 'executeCommand', { command: argv[0], args: argv.slice(1) }));
  const primary = new Set(paths.map(path => selectTest(candidates, [path])));
  return candidates.filter(argv => {
    if (delivery.reproduction?.has(argv)) return false;
    if (primary.has(argv)) return true;
    if (delivery.limitedChecks) return false;
    const linked = directTestTargets(context, argv, new Set(paths));
    return linked.size > 0 && testSources(context, argv).some(t => /\b(?:assert|expect|test|it)\b/.test(t.content));
  });
}

// Called after edit permission, before opening the target for a write.
export async function captureBaseline(raw: string, context: ToolContext, delivery: Delivery) {
  const replay = delivery.reproduction;
  const path = posix.normalize(raw.replaceAll('\\', '/'));
  if (!replay || delivery.files.has(path) || testFile(path) || !sourceFile(path) ||
      delivery.required.skipTests || delivery.required.readOnly || delivery.needsConfirmation('executeCommand')) return;
  if (!permits(context, 'readFile', {path: '.'}) || sensitivePath(path) || !permits(context,'readFile',{path})) {
    replay.reason = '缺少读取原始项目的权限';
    return;
  }
  const targets = [...delivery.required.targets, ...delivery.contract?.acceptance.flatMap(item => item.paths) ?? []];
  const paths = [...new Set([path, ...targets.filter(p => sourceFile(p) && !testFile(p))])];
  const queue = selected(paths, context, delivery);
  for (const argv of queue) {
    context.signal?.throwIfAborted();
    if (replay.has(argv)) continue;
    delivery.verifyFiles();
    delivery.update('复现问题 · ' + argv.join(' '));
    try {
      await executeCommand.execute({command: argv[0], args: argv.slice(1)}, {...context, baseline: true});
    } catch (error) {
      context.signal?.throwIfAborted();
      if (!(error instanceof CheckFailure)) throw error;
      if (!replay.has(argv)) throw error;
    }
  }
  if (queue.length) delivery.verifyFiles();
  if (!queue.length && !replay.pending.length && !delivery.implementationStarted && !replay.reason) replay.reason = '没有可重复运行的已授权关联测试';
}
