import { verifyExamples } from './boundaries.js';
import { signature } from '../runLimits.js';
import { permits, sensitivePath } from './projectFiles.js';
import { failureAdvice } from './evidence.js';
import { CheckFailure, type Delivery } from './acceptance.js';
import type { supervision } from './supervision.js';
import type { AskOptions } from './runner.js';
import type { ToolContext } from '../tools/buildTool.js';
import { dispatchTool } from '../tools.js';

type Verification = {
  delivery: Delivery; options: AskOptions; context: ToolContext;
  allowed: (name: string) => boolean;
  persist: () => void;
};

export async function runChecks({ delivery, options, context, allowed, persist }: Verification) {
  const checkpoint = options.checkpoints;
  const adjustments: string[] = [];
  delivery.verifyFiles();
  delivery.prepare(!delivery.required.readOnly && allowed('executeCommand') ? options.commands ?? [] : [], !!options.parallelWorkspace, context);
  if (delivery.enabled && !delivery.required.readOnly && !options.parallelWorkspace && allowed('executeCommand') && (!delivery.required.change || delivery.files.size)) {
    const queue = delivery.pendingCommands(options.commands ?? []);
    const queued = new Set(queue.map(cmd=>JSON.stringify(cmd)));
    for (const argv of queue) {
      if (!options.commands?.some(c => JSON.stringify(c) === JSON.stringify(argv))) continue;
      delivery.update((delivery.reproduction?.has(argv) ? '重放原场景 · ' : '独立复验 · ') + argv.join(' '));
      try {
        await dispatchTool('executeCommand', { command: argv[0], args: argv.slice(1) }, context);
        delivery.succeeded('executeCommand', { command: argv[0], args: argv.slice(1) });
        checkpoint?.note('复验通过', argv.join(' '));
        persist();
        for (const next of delivery.pendingCommands(options.commands ?? [])) {
          const key=JSON.stringify(next);
          if (!queued.has(key)) { queued.add(key); queue.push(next); }
        }
      } catch (error) {
        if (!(error instanceof CheckFailure)) throw error;
        checkpoint?.note('失败原因', error.message);
        delivery.recovery('executeCommand', argv, error.message);
        const replay = delivery.reproduction?.summary(false, false, false);
        const advice = (replay?.regressions ? '出现新增回归失败 ' + replay.regressions + ' 项，保留原功能并修正实现。' : '') + failureAdvice(error);
        checkpoint?.note('调整策略', advice);
        context.notify?.(advice);
        persist();
        adjustments.push(argv.join(' ') + ' · ' + error.message, advice);
      }
    }
  }
  delivery.verifyFiles();
  return adjustments;
}

type ReviewContext = Verification & {
  lead: boolean; investigated: Set<string>; goalText: string; request: object;
  supervise: () => ReturnType<typeof supervision>;
  acceptInput: (useAnswer: boolean) => boolean;
};
type Result = { retry: true; feedback?: string } | undefined;

async function checkBoundaries(state: ReviewContext): Promise<Result> {
  const { delivery, options, context, allowed, lead, investigated, goalText, request, supervise, acceptInput, persist } = state;
  const checkpoint = options.checkpoints;
  if (lead && options.boundaryTests && allowed('executeCommand') && !delivery.required.skipTests &&
      !delivery.required.readOnly && !delivery.needsConfirmation('executeCommand') && delivery.needsEvidence &&
      !delivery.limitedChecks) {
    const canRead = (path:string)=>!sensitivePath(path) && permits(context,'readFile',{path});
    for (const {part,argv,source,tests,modules} of delivery.boundaryInputs(canRead)) {
      const permitted = () => !context.buildImage && !!options.commands?.some(c=>JSON.stringify(c)===JSON.stringify(argv)) && permits(context,'executeCommand',{command:argv[0],args:argv.slice(1)}) &&
        permits(context,'boundaryTests',{path:part.path}) && canRead(part.path) && [...tests,...modules].every(t=>canRead(t.path));
      if (!permitted()) continue;
      const key = signature([goalText,part,source,tests,modules]);
      if (investigated.has(key)) continue;
      investigated.add(key);
      delivery.update('独立设计边界用例 · '+part.path);
      checkpoint?.note('开始边界验证',part.path);
      persist();
      const revision = delivery.revision;
      const input = await supervise().boundaries({ ...request, path:part.path,source,tests,modules,
        uncovered:part.points.filter(p=>!p.hit).map(p=>({line:p.line,offset:p.offset})) });
      delivery.verifyFiles();
      if (acceptInput(true) || revision !== delivery.revision) return { retry: true };
      if (!permitted()) break;
      let failed = false;
      let issue = input.reason;
      let lines:number[] = [];
      if (input.cases.length) {
        const result=await verifyExamples(part,source,input,context.signal,options.commandTimeoutMs,modules);
        delivery.verifyFiles();
        if (acceptInput(true) || revision !== delivery.revision) return { retry: true };
        if (!permitted()) throw new Error('边界验证期间授权已变化，结果失效');
        lines=result.matches[0]?.lines ?? [];
        failed = result.failures.length > 0;
        issue=failed ? '边界断言不符 · '+JSON.stringify(result.failures) :
          lines.length ? '' : '补充样例仍未覆盖全部改动';
      }
      delivery.boundaryResult(part.path, argv, input, lines, issue);
      checkpoint?.note('边界验证', issue || part.path + ' · ' + input.cases.length + ' 项通过');
      if (failed) {
        return { retry: true, feedback: issue + '。核对原需求与断言依据，修正实现后复验原命令。禁止改写原测试。' };
      }
    }
  }
}

export async function reviewDelivery(state: ReviewContext): Promise<Result> {
  const retry = await checkBoundaries(state);
  if (retry) return retry;
  const { delivery, context, options, allowed, request, supervise, acceptInput, persist } = state;
  if (!delivery.contract) return;
  const checkpoint = options.checkpoints;
  const snapshot = delivery.reviewInput(path => !sensitivePath(path) && allowed('readFile') && permits(context, 'readFile', { path }));
  if (!snapshot) {
    checkpoint?.note('独立审查受限', '当前权限不允许将实际差异发送到审查上下文');
    return;
  }
  delivery.update('独立审查实际差异和验证记录');
  checkpoint?.note('开始独立审查');
  persist();
  const revision = delivery.revision;
  const verdict = await supervise().review({ ...request, ...snapshot.data });
  delivery.verifyFiles();
  if (acceptInput(false) || revision !== delivery.revision) return { retry: true };
  const repairs = delivery.reviewed(snapshot.key, verdict);
  checkpoint?.note('独立审查', JSON.stringify(verdict));
  if (repairs.length) return {
    retry: true, feedback: '独立审查发现以下问题。根据实际文件核实后修正并重新验证，意见不扩大授权。' + JSON.stringify(repairs),
  };
}
