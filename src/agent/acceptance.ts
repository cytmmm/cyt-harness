import { Reproduction } from './reproduction.js';
import { observe } from './scenarioResults.js';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { posix } from 'node:path';
import { workspacePath } from '../tools/workspace.js';
import type { ToolContext } from '../tools/buildTool.js';
import { mayHaveSideEffects } from './operations.js';
import { planChecks } from './checkPlan.js';
import type { Report, Attempt, Supplement, ScriptReceipt, WriteReceipt } from './deliveryReport.js';
export { report, formatReport, type Report } from './deliveryReport.js';
import { directTestTargets, sameTests, type TestSource } from './testSources.js';
import { createTwoFilesPatch } from 'diff';
import { assess, stepLabels, type Contract, type Review, type Assessment } from './contract.js';
import { inferCriteria, requestsRepair, type Criteria } from './intent.js';
import { sourceFile, substantive, testFile, selectTest } from './evidence.js';
export { criteria, inferCriteria, type Criteria } from './intent.js';
import { capture, mergeCoverage, type PartialMatch, type Match, type Change } from './coverage.js';
import { checkDependencies, dependencies } from './boundaryModules.js';
import { type Examples } from './boundaries.js';
import { signature } from '../runLimits.js';
import { limitedChecks, onceRequested, preserveTests, preservationOnly, restrictedCommand, withinScope } from './taskScope.js';

import { nativeCoverage } from './nativeCoverage.js';
import { checkKind, emptySuite, type Check } from './checks.js';
export { checkKind, emptySuite, type Check } from './checks.js';

export class CheckFailure extends Error {
  constructor(readonly argv: string[], readonly exitCode: number, output: string) {
    super((exitCode && !emptySuite(output, argv, exitCode) ? '进程失败 · ' + exitCode : '未发现有效测试') + '\n' + output);
  }
}

type BoundarySources = Map<string, { files:TestSource[]; check:()=>void }>;
type Receipt = { inputs?: TestSource[]; root?: string; sources:BoundarySources; partial: PartialMatch[]; kind: Check; output: string; tests: TestSource[]; argv: string[]; passed: boolean; current: boolean; matches: Match[] };
export class Delivery {
  readonly files = new Set<string>();
  reproduction?: Reproduction;
  enableReplay() {
    if (this.target.change && this.target.behavior && !this.target.readOnly && !this.target.skipTests && !this.reproduction &&
        [this.goal, ...this.instructions].some(requestsRepair)) {
      this.reproduction = new Reproduction();
      if (!this.requirements) this.replan();
    }
  }
  get implementationStarted() {
    return this.writes.some(row => !testFile(row.path) || row.action !== 'create');
  }
  originalFiles(workspace: string) {
    const files = new Map<string, string | null>();
    for (const [path, change] of this.expected) {
      if (realpathSync(change.root) !== realpathSync(workspace)) throw new Error('基线无法跨工作区重建');
      if (testFile(path) && change.before === null) continue;
      files.set(path, change.before);
    }
    return files;
  }
  private uncertain = new Set<string>();
  interrupted(names: string[]) {
    for (const name of names) {
      const file = /^(writeFile|editFile) (.+)$/.exec(name);
      this.uncertain.add(file ? this.operation(file[1]!, { path: file[2] }) : name);
    }
  }
  needsConfirmation(name: string, path?: string) {
    return this.uncertain.has(this.operation(name, { path })) &&
      mayHaveSideEffects(name);
  }
  private supplements: Supplement[] = [];
  private receipts = new Map<string, Receipt>();
  private checkHistory: Attempt[] = [];
  private attempts = new Set<string>();
  private failures = new Set<string>();
  private corrections = new Set<string>();
  private stage = '分析项目';
  private state: Report['state'] = '执行中';
  private preview?: Review;
  private items?: Assessment[];
  private requirements?: Contract;
  private instructions: string[] = [];
  private previousReview = new Set<string>();
  private reviewBlocked = false;
  private writes: WriteReceipt[] = [];
  private scripts: ScriptReceipt[] = [];
  private startedChecks = new Set<string>();
  private startedScripts = new Set<string>();
  private checkAttempted(argv: readonly string[]) {
    return !!this.reproduction?.has(argv) || this.startedChecks.has(JSON.stringify(argv)) ||
      this.checkHistory.some(c => JSON.stringify(c.argv) === JSON.stringify(argv));
  }
  once(argv: readonly string[]) {
    return onceRequested([this.goal,...this.instructions], argv);
  }
  beforeCommand(argv:string[]) {
    if (checkKind(argv) && this.once(argv)) {
      if (this.checkAttempted(argv)) throw new Error('检查已尝试执行，用户限定一次，已阻止重复调用');
      this.startedChecks.add(JSON.stringify(argv));
    }
    const text = [this.goal,...this.instructions].join('\n');
    const command = argv.join(' ');
    if (argv.length!==2 || !/^(node|python3?)$/.test(argv[0]!) || !/\.(?:[cm]?js|py)$/.test(argv[1]!)) return;
    const key = argv[0]+' '+posix.normalize(argv[1]!);
    if (!this.once(argv) && (!/(?:仅|只)?(?:执行|运行|跑)\s*一次|(?:only\s+)?once\b/i.test(text) ||
        !(text.includes(command) || text.includes(key)))) return;
    if (this.startedScripts.has(key) || this.scripts.some(s=>s.program+' '+posix.normalize(s.script)===key))
      throw new Error('该脚本已尝试执行，用户限定一次，已阻止重复调用 · '+key);
    this.startedScripts.add(key);
  }
  recordScript(program: 'node' | 'python' | 'python3', script: string, changes: {paths: string[]; overlapping: boolean}) {
    this.scripts.push({ program, script, paths: [...changes.paths], overlapping: changes.overlapping, round: this.round });
    this.invalidate();
  }
  private tools = new Set<string>();
  private roundOffset = 0;
  private round?: number;
  beginRound(n: number) { this.round = this.roundOffset + n; }
  get additions() { return [...this.instructions]; }
  get contract() { return this.requirements; }
  configure(value: Contract) {
    this.requirements = value;
    this.plan = stepLabels(value);
    this.invalidate();
    this.update('已规划 ' + value.steps.length + ' 步 · ' + value.acceptance.length + ' 项验收');
  }
  private invalidate() {
    this.finalized = false;
    this.items = undefined;
    this.preview = undefined;
  }
  reviewInput(canRead: (path: string) => boolean) {
    const changes = [];
    for (const [path, { before, after }] of this.expected) {
      if (!canRead(path)) { this.reviewBlocked = true; return; }
      changes.push({ path, diff: createTwoFilesPatch(before === null ? '/dev/null' : path,
        after === null ? '/dev/null' : path, before ?? '', after ?? '') });
    }
    const proofs = this.proofs();
    const combined = mergeCoverage(proofs.filter(p=>p.current && p.passed).flatMap(p=>p.partial));
    const checks = proofs.map(({ kind, argv, current, passed, matches, output, tests, partial }, i) =>
      ({ id: i + 1, kind, argv, current, passed, matches, output,
        partial: partial.map(p=>({path:p.path,missing:p.points.filter(point=>!point.hit).map(point=>point.offset)})),
        supplements: this.supplements.filter(s => s.current && canRead(s.path) && JSON.stringify(s.argv) === JSON.stringify(argv)),
        tests: current && passed ? tests.filter(test => canRead(test.path)) : [] }));
    const scripts = this.scripts.filter(s => canRead(s.script)).map(s => ({
      ...s, paths: s.paths.filter(path => this.files.has(path) && canRead(path)),
    }));
    const key = signature([this.instructions, [...this.tools].sort(), changes, scripts, checks.map(({ output: _, ...receipt }) => receipt)]);
    if (this.previousReview.has(key)) throw new Error('独立审查后没有新改动或新证据，已停止重复审查');
    return { key, data: { scripts, combined, reproduction: this.reproduction?.summary(false, false, false), checkHistory: this.checkHistory, tools: [...this.tools], constraints: this.requirements!.constraints, acceptance: this.requirements!.acceptance, changes, checks, writes: this.writes.filter(row => this.files.has(row.path)) } };
  }
  reviewed(key: string, value: Review) {
    const items = assess(this.requirements!, value, this.files, this.proofs(),
      new Set(this.writes.map(w => w.path)), [this.goal, ...this.instructions].join('\n'), this.scripts);
    this.reviewBlocked = false;
    this.items = items;
    this.preview = value;
    const defects = [...value.omissions, ...items.filter(item => item.state === '需修正')
      .map(item => item.expect + ' · ' + item.reason)];
    if (defects.length) {
      this.previousReview.add(key);
      this.retries++;
      this.plan = ['处理独立审查意见', ...stepLabels(this.requirements!)];
      this.update('独立审查发现问题');
    } else this.update('已逐项核对验收证据');
    return defects;
  }
  transition(state: NonNullable<Report['state']>) {
    this.state = state;
    if (state === '失败' || state === '中断') this.finalized = false;
    this.update(state);
  }
  private retries = 0;
  restore(previous: Report) {
    this.retries = previous.recoveries;
    if (previous.reproduction) {
      this.reproduction = new Reproduction();
      this.reproduction.restore(previous.reproduction);
    }
    this.tools = new Set(previous.tools);
    this.checkHistory = structuredClone(previous.checkHistory ?? []);
    this.failures = new Set(previous.unresolvedTools ?? []);
    this.scripts = structuredClone(previous.scripts ?? []);
    this.writes = this.writes.map((write, i) => {
      const old = previous.writes?.[i];
      return old && old.path === write.path && old.action === write.action ? old : write;
    });
    this.roundOffset = [...this.writes, ...this.checkHistory, ...this.scripts]
      .reduce((last, entry) => Math.max(last, entry.round ?? 0), 0);
    this.instructions = [...previous.additions ?? []];
    this.requirements = previous.contract;
    this.plan = previous.plan;
    this.impact = previous.impact;
    // Old checks are obligations, never current proof or new failed attempts.
    for (const argv of previous.pendingChecks) {
      const kind = checkKind(argv);
      if (!kind || (kind === 'test' && this.target.skipTests)) continue;
      const key = JSON.stringify(argv);
      this.receipts.set(key, { argv, kind, current: false, passed: false, matches: [], tests: [],
        output: '', partial: [], sources: new Map() });
      this.unresolved.add(key);
    }
    if (this.unresolved.size || this.failures.size) {
      this.active = true;
      this.update('已恢复任务，需重新核对证据');
    }
  }
  private plan: string[] = [];
  private target: Criteria;
  private expected = new Map<string, Change>();
  impact: string[] = [];
  private get changed() { return this.files.size > 0; }
  private checked = false;
  private substantive = new Set<string>();
  private finalized = false;
  private automatic = false;
  private testWasChanged() {
    return [...this.expected].some(([path, value]) => testFile(path) && value.before !== null &&
      value.before !== value.after && !this.target.targets.includes(path));
  }
  get behavior() {
    return this.target.behavior || !!this.implementation.length;
  }
  private related = new Map<string,Set<string>>();
  prepare(commands: readonly (readonly string[])[], external: boolean, ctx?: ToolContext) {
    this.automatic = false;
    this.related.clear();
    if (external || !this.behavior || this.target.skipTests || this.target.readOnly) return;
    const tests = commands.filter(c => this.permitsCommand(c) && checkKind(c) === 'test');
    const targets = new Set(this.uncovered);
    if (ctx && !this.limitedChecks && tests.length > 1 && targets.size) {
      for (const command of tests) {
        const imports = directTestTargets(ctx, command, targets);
        if (imports.size) this.related.set(JSON.stringify(command),imports);
      }
    }
    this.automatic = this.related.size > 0 || !!selectTest(tests, [...this.files]) ||
      this.implementation.some(path => selectTest(tests, [path]) !== undefined);
  }
  private get implementation() {
    return [...this.files].filter(path => sourceFile(path) && !testFile(path));
  }
  coverage(root: string, argv: readonly string[], canRead: (path: string) => boolean, copy?: string) {
    const changes = new Map(this.implementation.filter(path => this.substantive.has(path) && canRead(path))
      .map(path => {
        const change = this.expected.get(path)!;
        return [path, copy && realpathSync(change.root) === realpathSync(root) ? { ...change, root: copy } : change] as const;
      }));
    if (copy) root = copy;
    if (['python3','python','pytest','go'].includes(argv[0] ?? '')) return nativeCoverage(root, changes, argv, canRead);
    const v8 = capture(root, changes, canRead);
    if (v8) return { env: { NODE_V8_COVERAGE: v8.dir }, close: v8.close, matches: () => v8.matches(), details: () => v8.details() };
  }
  diagnosisInput(canRead:(path:string)=>boolean) {
    const failed = [...this.receipts.values()].filter(r=>r.current && !r.passed &&
      this.checkHistory.some(item=>!item.passed && item.writes < this.writes.length && JSON.stringify(item.argv)===JSON.stringify(r.argv)));
    if (!failed.length) return;
    const changes = [];
    for (const [path,{before,after}] of this.expected) {
      if (!canRead(path)) return;
      changes.push({path,diff:createTwoFilesPatch(path,path,before ?? '',after ?? '')});
    }
    if (!changes.length) return;
    return {changes, failures:failed.map(r=>({argv:r.argv,output:r.output}))};
  }
  private proofs() {
    return [...this.receipts.values()].map(r => ({
      ...r, supplements: this.supplements.filter(s => s.current && s.passed && JSON.stringify(s.argv) === JSON.stringify(r.argv)),
    }));
  }
  explicitlyRequested(argv: readonly string[]) {
    if (argv.some(arg=>/\s/.test(arg)) || !checkKind(argv) || this.target.skipTests && checkKind(argv)==='test') return false;
    const instructions = this.instructions.at(-1) ?? this.goal;
    if (/只读|只分析|只看|不要执行|禁止执行|禁止运行|不允许运行|只解释|read.only|do not run/i.test(instructions)) return false;
    return instructions.split(/[，。；\n,;]|然后/).some(part=>{
      const match = /^\s*(?:请|帮我|先|只|仅)*\s*(?:运行|执行|跑|run)\s+(.+?)\s*$/i.exec(part);
      return match?.[1]?.replace(/^\x60(.*)\x60$/,'$1')===argv.join(' ');
    });
  }
  private get failedInspection() {
    if (!this.target.readOnly || this.changed) return [];
    return [...this.receipts.values()].filter(r=>r.current && !r.passed && this.explicitlyRequested(r.argv));
  }
  get limitedChecks() {
    return limitedChecks([this.goal, ...this.instructions].join('\n'));
  }
  permitsCommand(argv: readonly string[]) {
    return withinScope([this.goal, ...this.instructions], argv);
  }
  protectsTest(path: string) {
    return testFile(posix.normalize(path.replaceAll('\\','/'))) && preserveTests([this.goal, ...this.instructions].join('\n'));
  }
  boundarySources(canRead:(path:string)=>boolean, allowed:(path:string)=>boolean):BoundarySources {
    const sources:BoundarySources = new Map();
    if (this.limitedChecks || this.target.skipTests || this.target.readOnly) return sources;
    for (const path of this.implementation) {
      const change = this.expected.get(path);
      if (!change?.after || !allowed(path) || !canRead(path)) continue;
      const files = dependencies(change.root,path,change.after,canRead);
      if (files) sources.set(path,{ files, check:()=>checkDependencies(change.root,files,canRead) });
    }
    return sources;
  }
  boundaryInputs(canRead: (path:string)=>boolean) {
    const candidates: {part:PartialMatch; argv:string[]; source:string; tests:TestSource[]; modules:TestSource[]}[] = [];
    for (const receipt of this.receipts.values()) {
      if (!receipt.current || !receipt.passed || receipt.argv[0] !== 'node' || receipt.argv[1] !== '--test' ||
          !receipt.tests.length || receipt.tests.length !== receipt.argv.length-2 ||
          receipt.tests.some(t => !canRead(t.path) || this.writes.some(w=>w.path===t.path))) continue;
      for (const part of receipt.partial) {
        if (!this.uncovered.includes(part.path) || !canRead(part.path)) continue;
        const change = this.expected.get(part.path);
        const source = receipt.sources.get(part.path);
        if (!change?.after || !source || !source.files.every(f=>canRead(f.path))) continue;
        source.check();
        if (candidates.some(c=>c.part.path===part.path)) continue;
        candidates.push({ part, argv:receipt.argv, source:change.after, tests:receipt.tests, modules:source.files });
      }
    }
    return candidates;
  }
  boundaryResult(path:string, argv:string[], input:Examples, lines:number[], issue:string) {
    this.invalidate();
    this.supplements.push({path,argv,...input,lines,issue,passed:lines.length>0 && !issue,current:true});
    this.update(issue ? '补充验证未通过' : '边界验证通过');
  }
  private get uncovered() {
    const valid = this.proofs().filter(r => r.current && r.passed && r.kind === 'test');
    const covered = new Set([...valid.flatMap(r=>[...r.matches,...r.supplements]),
      ...mergeCoverage(valid.flatMap(r=>r.partial))].map(m=>m.path));
    return this.implementation.filter(path => !covered.has(path));
  }
  private get gaps() {
    const gaps: string[] = [];
    for (const r of this.failedInspection) {
      const cause=r.output.split(/\r?\n/).map(line=>line.trim()).find(line=>/Error[: ]|not found|failed|找不到|失败/i.test(line));
      gaps.push('指定检查失败 · '+r.argv.join(' ')+(cause ? ' · '+cause : ''));
    }
    if (this.requirements && !this.items) gaps.push('尚未完成独立审查' + (this.reviewBlocked ? ' · 当前读取权限或敏感文件限制' : ''));
    for (const item of this.items ?? []) {
      if (item.state === '待验证' || item.state === '需修正') gaps.push(item.expect + ' · ' + item.reason);
    }
    if (this.preview?.omissions.length) gaps.push(...this.preview.omissions);
    if (!this.behavior || !this.changed) return gaps;
    if (this.reproduction) gaps.push(...this.reproduction.gaps);
    if (this.target.skipTests) gaps.push('按要求未运行测试');
    if (this.testWasChanged()) gaps.push('已有测试同时被改动，无法确认原有断言仍然通过');
    if (!this.implementation.length) gaps.push('没有可关联的实现改动');
    for (const path of this.uncovered) {
      const partial = [...this.receipts.values()].filter(r=>r.passed && r.current).flatMap(r=>r.partial).filter(p=>p.path===path);
      const hits = new Set(partial.flatMap(p=>p.points.filter(point=>point.hit).map(point=>point.offset)));
      const lines = [...new Set(partial.flatMap(p=>p.points.filter(point=>!hits.has(point.offset)).map(point=>point.line)))];
      gaps.push(path + ' · 缺少测试执行到改动位置的证据' + (lines.length ? ' · 未覆盖分支所在行 ' + lines.join(',') : ''));
    }
    for (const item of this.supplements) if (item.current && item.issue) gaps.push(item.path + ' · ' + item.issue);
    return gaps;
  }
  get needsEvidence() { return !!this.gaps.length; }
  awaitInput(reason: string) {
    const report = this.snapshot();
    this.emit({ ...report, state: '等待确认', stage: '等待补充项目资料', outcome: 'unverified',
      verified: false, gaps: [...report.gaps, reason] });
  }
  pendingSummary() {
    const gaps = this.gaps;
    const guidance = !this.target.skipTests && gaps.some(g => g.includes('未覆盖分支所在行'))
      ? [this.limitedChecks ? '已遵守本次检查范围，原测试未覆盖全部分支。' : '仍需针对上述分支的测试断言。'] : [];
    return [this.changed ? '改动已写入，行为尚未验证。' : '指定检查未通过，结果待验证。',
      ...gaps, ...guidance, ...this.snapshot().checks].join('\n');
  }
  finish() {
    this.finalized = true;
    this.state = this.needsEvidence ? '待验证' : '完成';
    const repair = this.reproduction?.summary(!this.needsEvidence, false, false);
    if (repair) this.update(repair.status);
    else if (this.needsEvidence) this.update(this.changed ? '已回读文件，结果待验证' : '检查未通过，待验证');
    else this.update(this.receipts.size ? '检查通过' : '已回读文件，未运行验证命令');
  }
  private version = 0;
  private unresolved = new Set<string>();
  private active = false;
  constructor(readonly goal: string, private emit: (value: Report) => void, target?: Criteria) {
    this.target = target ? structuredClone(target) : inferCriteria(goal);
    this.active = this.target.change || !!this.target.checks.length;
    this.replan();
  }
  get required() { return this.target; }
  get enabled() { return this.active; }
  get revision() { return this.version; }
  private replan() {
    this.plan = ['核对目标与项目现状', ...(this.reproduction ? ['复现问题并记录回归基线'] : []), ...(this.target.change ? ['实施改动并回读'] : []),
      ...this.target.checks.map(k => '验证 ' + k), ...(this.reproduction ? ['重放原场景，核对新增失败'] : []), '交付实际结果'];
  }
  setInitialIntent(target: Criteria) {
    this.target = structuredClone(target);
    this.active = target.change || !!target.checks.length;
    this.replan();
  }
  steer(text: string, next = inferCriteria(text)) {
    this.instructions.push(text);
    for (const item of this.supplements) item.current=false;
    this.requirements = undefined;
    this.invalidate();
    if (!preservationOnly(text) && (next.readOnly || /改成只|只需/.test(text))) {
      const skipTests = next.skipTests || (this.target.skipTests && !next.checks.includes('test'));
      this.target = { ...next, skipTests };
      this.automatic = false;
      if (next.readOnly) this.unresolved.clear();
    }
    else {
      this.target.change ||= next.change;
      this.target.behavior ||= next.behavior;
      if (next.checks.includes('test')) this.target.skipTests = false;
      this.target.targets = [...new Set([...this.target.targets, ...next.targets])];
      if (next.change) this.target.readOnly = false;
      this.target.checks = [...new Set([...this.target.checks, ...next.checks])];
    }
    if (next.skipTests) {
      this.target.skipTests = true;
      this.automatic = false;
      this.target.checks = this.target.checks.filter(c => c !== 'test');
      for (const [key, r] of this.receipts) if (r.kind === 'test') this.unresolved.delete(key);
    }
    this.active = this.changed || this.target.change || !!this.target.checks.length || !!this.unresolved.size;
    this.replan();
    this.update('根据补充要求重新规划');
  }
  update(stage: string) {
    this.stage = stage;
    if (this.active) this.emit(this.snapshot());
  }
  revised(steps: string[]) {
    if (steps.length) this.plan = steps;
    this.update('已调整计划');
  }
  recorder(parent: ToolContext['checkpoints']) {
    return {
      tracking: !!parent?.tracking, recording: true,
      check: (root: string, path: string, before: string | null) => {
        parent?.check(root, path, before);
        const old = this.expected.get(posix.normalize(path.replaceAll('\\','/')));
        if (old && (old.root !== root || old.after !== before)) throw new Error('现场文件已变更 · ' + path);
      },
      bindChanges: (ctx?: ToolContext) => {
        const bound = parent?.bindChanges?.(ctx);
        return (root: string, changes: { path: string; before: string | null; after: string | null }[], note = '') => {
          if (bound && !bound(root, changes, note)) return false;
          for (const { path, before, after } of changes) {
            if (!bound) parent?.record(root, path, before, after);
            this.write(root, path, before, after, 'command');
          }
          return true;
        };
      },
      record: (root: string, path: string, before: string | null, after: string | null, mode?: WriteReceipt['mode']) => {
        parent?.record(root, path, before, after, mode);
        this.write(root, path, before, after, mode);
      },
    };
  }
  verifyFiles() {
    this.checked = false;
    try {
      for (const [path, value] of this.expected) {
        const file = workspacePath(path, value.root);
        const exists = lstatSync(file, { throwIfNoEntry: false });
        if (value.after === null ? exists : !exists || !readFileSync(file).equals(Buffer.from(value.after))) {
          throw new Error('现场文件已变更，需重新核对 · ' + path);
        }
      }
      for (const receipt of this.receipts.values()) {
        if (!receipt.passed || !receipt.current) continue;
        const root = receipt.root ?? this.expected.values().next().value?.root;
        if (root) sameTests(root, receipt.inputs?.length ? receipt.inputs : receipt.tests);
        for (const part of receipt.partial) receipt.sources.get(part.path)?.check();
      }
      this.checked = true;
    } catch (error) {
      this.invalidate();
      this.expireChecks();
      this.update('现场已变化，验证证据失效');
      throw error;
    }
  }
  private expireChecks() {
    this.reproduction?.invalidate();
    for (const item of this.supplements) item.current = false;
    for (const [key, r] of this.receipts) {
      r.current = false;
      if (r.kind !== 'test' || !this.target.skipTests) this.unresolved.add(key);
    }
  }
  write(root: string, raw: string, before: string | null, after: string | null, mode?: WriteReceipt['mode']) {
    if (before === after) return;
    const path = posix.normalize(raw.replaceAll('\\','/'));
    const prior = this.expected.get(path);
    const original = prior ? prior.before : before;
    this.writes.push({ path, mode, round: this.round, action: after === null ? 'delete' : before === null ? 'create' : 'edit' });
    if (original === after) {
      this.files.delete(path);
      this.expected.delete(path);
    } else {
      this.files.add(path);
      this.expected.set(path, { root, before: original, after });
    }
    if (sourceFile(path) && substantive(path, original, after ?? '')) this.substantive.add(path);
    else this.substantive.delete(path);
    this.active = true;
    this.checked = false;
    this.invalidate();
    this.version++;
    this.expireChecks();
    this.update('已写入，核对影响范围');
  }
  record(argv: string[], passed: boolean, start: number, output: string, matches: Match[] = [], tests: TestSource[] = [], partial: PartialMatch[] = [], sources:BoundarySources = new Map(),
      execution: { root?: string; exitCode?: number; timeout?: boolean; baseline?: boolean; environment?: string; inputs?: TestSource[] } = {}) {
    const kind = checkKind(argv);
    if (!kind) return;
    this.active = true;
    const key = JSON.stringify(argv);
    const empty = kind === 'test' && !execution.timeout && (passed || execution.exitCode !== undefined) &&
      emptySuite(output, argv, execution.exitCode);
    const current = start === this.version;
    if (kind === 'test' && this.reproduction && execution.environment) {
      const observation = observe(argv, execution.inputs ?? tests, output, passed && !empty, execution.environment);
      if ((execution.baseline || !this.implementationStarted) && current && !execution.timeout) {
        this.reproduction.baseline(argv, observation, !!execution.baseline);
        if (execution.baseline) {
          this.update(observation.status === 'assertion' ? '已复现失败断言' :
            observation.status === 'passed' ? '已记录通过的回归用例' : '无法确认原始失败断言');
          return;
        }
      } else {
        const linked = matches.length > 0 || partial.some(p => p.points.some(point => point.hit));
        this.reproduction.replay(argv, observation, linked, current);
      }
    }
    if (execution.baseline) return;
    if (start >= 0) this.checkHistory.push({
      argv: [...argv], passed: passed && !empty && current, writes: this.writes.length,
      round: this.round, revision: start, digest: signature(output), exitCode: execution.exitCode,
      result: execution.timeout ? 'timeout' : !current ? 'changed' : empty ? 'empty' : !passed ? 'failed' : 'passed',
    });
    this.invalidate();
    for (const item of this.supplements) if (item.passed && JSON.stringify(item.argv) === key) item.current = false;
    this.receipts.set(key, { inputs: execution.inputs, root: execution.root, sources, kind, output, tests, partial, argv, passed: passed && !empty, current, matches });
    if (!passed || empty || !current) this.unresolved.add(key);
    else if (current) this.unresolved.delete(key);
    this.update(!current ? '检查期间文件变化，需重验' : empty ? '未发现测试' : passed ? '检查通过' : '分析失败原因');
  }
  recovery(tool: string, input: unknown, reason: string) {
    const key = signature([tool, input, [...this.expected].map(([path, entry]) => [path, entry.after]).sort()]);
    if (this.attempts.has(key)) throw new Error('同一操作在没有新改动时再次失败，已停止重复执行 · ' + reason);
    this.attempts.add(key);
    if (tool !== 'executeCommand') this.failures.add(this.operation(tool, input));
    this.retries++;
    this.plan = ['分析失败回执', '换用有依据的修复方案', ...this.plan.filter(x => !/分析失败回执|换用有依据/.test(x))];
    this.update('调整策略 · ' + tool);
  }
  private operation(tool: string, input: unknown) {
    return tool + (input && typeof input === 'object' && 'path' in input && typeof input.path === 'string'
      ? ' ' + posix.normalize(input.path.replaceAll('\\', '/')) : '');
  }
  succeeded(tool: string, input: unknown) {
    this.tools.add(tool);
    this.dismissFailure(tool, input);
  }
  dismissFailure(tool: string, input: unknown) {
    this.failures.delete(this.operation(tool, input));
    if (tool === 'writeFile' || tool === 'editFile') {
      for (const name of ['readFile','writeFile','editFile']) this.failures.delete(this.operation(name, input));
    }
  }
  missing(answer = '') {
    const missing: string[] = [];
    if (this.target.change && !this.changed) missing.push('缺少实际文件改动');
    for (const path of this.target.targets) if (!this.files.has(path)) missing.push('未修改目标文件 ' + path);
    const required = new Set(this.target.checks);
    if (this.automatic && this.changed) required.add('test');
    if (this.target.behavior && this.changed) {
      const code = [...this.files].filter(p => sourceFile(p) && !testFile(p));
      if (code.length && !code.some(p => this.substantive.has(p))) missing.push('仅改动注释或空白，尚未修复实际逻辑');
      if (this.testWasChanged() && preserveTests([this.goal, ...this.instructions].join('\n')))
        missing.push('必须恢复用户要求保留的测试原文');
      if (!code.length && [...this.files].every(testFile) && !this.target.targets.some(testFile) &&
          !/修复测试|修好测试|fix tests?/i.test(this.goal)) missing.push('仅修改了测试，缺少实现改动');
    }
    if (this.target.readOnly && !this.active && !this.changed) return missing;
    if (!this.active && !this.changed && /^(为什么|如何|怎么|解释|分析|请解释|what|why|how|explain)/i.test(this.goal)) return missing;
    if (!this.changed && /(?:已修复|已修改|已写入|已经(?:修复|修改|写入)|I (?:fixed|modified|wrote)\b)/i.test(answer)) missing.push('缺少实际写入回执');
    if (/(?:构建|编译)(?:已)?(?:完成|通过|成功)|build (?:passed|succeeded)/i.test(answer)) required.add('build');
    if (/类型检查(?:已)?通过|typecheck passed/i.test(answer)) required.add('typecheck');
    if (/lint (?:passed|通过)/i.test(answer)) required.add('lint');
    const failed = this.failedInspection;
    const claims = answer.split(/[。！？\n]/).filter(s => !/未通过|未运行|未执行|没有运行|无法确认|无法运行|不可用|未验证|没有执行|未实际|没有实际|无法验证|未能|不能确认|not run/i.test(s));
    if (claims.some(s => /(?:测试|用例)(?:已|全部|均|都|已全部|全部已|已成功|已运行并)?\s*通过|tests? (?:passed|passing)|all tests pass/i.test(s))) required.add('test');
    for (const k of required) {
      if (!failed.some(r=>r.kind===k) && ![...this.receipts.values()].some(r => r.kind === k && r.passed && r.current)) missing.push('缺少最新的 ' + k + ' 通过记录');
    }
    for (const key of this.unresolved) {
      const receipt = this.receipts.get(key)!;
      if (!failed.includes(receipt)) missing.push('需复验 ' + receipt.argv.join(' '));
    }
    for (const name of this.failures) missing.push(name + ' 失败尚未解决');
    return missing;
  }
  pendingCommands(commands: readonly (readonly string[])[]) {
    commands = commands.filter(cmd => !(this.target.skipTests && checkKind(cmd) === 'test') && this.permitsCommand(cmd) && !(this.once(cmd) && this.checkAttempted(cmd)));
    if (this.limitedChecks && this.receipts.size && ![this.goal,...this.instructions].some(restrictedCommand)) {
      commands = commands.filter(cmd => this.receipts.has(JSON.stringify(cmd)) || this.explicitlyRequested(cmd));
    }
    const planned = planChecks(commands, {
      receipts: this.receipts, unresolved: this.unresolved, automatic: this.automatic,
      limitedChecks: this.limitedChecks, uncovered: this.uncovered, related: this.related,
      files: this.files, checks: this.target.checks,
    });
    const queue = new Map<string, string[]>();
    for (const argv of [...this.reproduction?.pending ?? [], ...planned]) {
      const key = JSON.stringify(argv);
      if (commands.some(c => JSON.stringify(c) === key)) queue.set(key, argv);
    }
    return [...queue.values()];
  }
  challenge(missing: string[]) {
    const key = signature([this.instructions, [...this.expected].sort(), missing]);
    if (this.corrections.has(key)) throw new Error('任务未验收 · ' + missing.join('、') + '。请核对目标、权限或测试命令');
    this.corrections.add(key);
    this.active = true;
    this.update('补齐验收证据');
    return '交付检查未通过，不能宣称已完成。' + missing.join('、') + '。请继续实际处理。若受阻，请说明阻碍和已完成部分。';
  }
  snapshot(): Report {
    const evidence = [...this.receipts.values()].map(({argv, current, passed, matches}) => ({argv, current, passed, matches}));
    const checks = [...this.receipts.values()].map(r => {
      const label = (r.current ? r.passed ? '通过' : '未通过' : '需重验') + ' · ' + r.argv.join(' ');
      if (!r.current || !r.passed || r.kind !== 'test' || !this.behavior) return label;
      const hits = r.matches.map(m => m.path + ':' + m.lines.join(','));
      return label + (hits.length ? ' → 执行到 ' + hits.join('、') : ' · 未确认覆盖改动');
    });
    const combined = mergeCoverage([...this.receipts.values()].filter(r=>r.passed && r.current).flatMap(r=>r.partial));
    for (const item of combined) checks.push('多条通过记录联合覆盖 · '+item.path+':'+item.lines.join(','));
    for (const item of this.supplements) {
      if (item.current) checks.push('独立边界验证 · ' + item.path + ' · ' + item.cases.length + ' 项 · ' +
        (item.passed ? '联合覆盖 ' + item.lines.join(',') : item.issue));
    }
    const missing = this.missing();
    const verified = this.finalized && !missing.length && this.checked && !this.needsEvidence &&
      (this.changed || [...this.receipts.values()].some(r => r.current && r.passed));
    const outcome = missing.length ? 'blocked' : verified ? checks.length ? 'verified' : 'written'
      : this.changed || this.failedInspection.length ? 'unverified' : 'answer';
    const reproduction = this.reproduction?.summary(verified, this.state === '等待确认' || this.state === '中断', this.state === '失败');
    return { state: this.state, reproduction, supplements:structuredClone(this.supplements), scripts: structuredClone(this.scripts), checkHistory: structuredClone(this.checkHistory), tools: [...this.tools], writes: structuredClone(this.writes), contract: structuredClone(this.requirements), assessment: structuredClone(this.items),
      review: structuredClone(this.preview), additions: [...this.instructions],
      outcome, evidence: structuredClone(evidence), unresolvedTools: [...this.failures], gaps: this.gaps, pendingChecks: [...this.receipts.values()].filter(r => !this.target.skipTests || r.kind !== 'test').map(r => [...r.argv]), impact: [...this.impact],
      goal: this.goal, stage: this.stage, criteria: structuredClone(this.target), files: [...this.files], checks,
      missing, recoveries: this.retries, verified, plan: [...this.plan] };
  }
}
