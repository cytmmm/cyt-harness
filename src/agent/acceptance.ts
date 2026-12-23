import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { workspacePath } from '../tools/workspace.js';
import type { ToolContext } from '../tools/buildTool.js';
import { z } from 'zod';
import { signature } from '../runLimits.js';

export type Check = 'test' | 'build' | 'lint' | 'typecheck';
export function checkKind(argv: readonly string[]): Check | undefined {
  const [program, ...args] = argv;
  if (args.some(x => /^(?:--(?:help|version|dry-run|if-present|listTests|collect-only|ignore-scripts)|-h)(?:=|$)/.test(x))) return;
  if (program === 'node' && args[0] === '--test' && args.slice(1).every(x => !x.startsWith('-'))) return 'test';
  if (['npm','pnpm','yarn','bun'].includes(program ?? '')) {
    const task = args[0] === 'run' ? args[1] : args[0];
    if (args.length !== (args[0] === 'run' ? 2 : 1)) return;
    if (program === 'npm' && args[0] !== 'run' && task !== 'test') return;
    if (task === 'test' || task === 'build' || task === 'lint' || task === 'typecheck') return task;
  }
  if (program === 'tsc' && args.length === 1 && args[0] === '--noEmit') return 'typecheck';
  if (args.some(x => x.startsWith('-') && !['-m','-q','-v'].includes(x))) return;
  if ((program === 'pytest' || (program === 'python' || program === 'python3') && args[0] === '-m' && args[1] === 'pytest') ||
      ['cargo','go'].includes(program ?? '') && args[0] === 'test') return 'test';
  if (['cargo','go'].includes(program ?? '') && args[0] === 'build') return 'build';
}

export function emptySuite(output: string) {
  return /(?:^|\n)(?:# |ℹ )?(?:tests|pass) 0(?:\s|$)|no tests (?:found|collected|to run)|\[no test files\]|(?:^|\n).*0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out$/im.test(output) &&
    !/(?:^|\n)(?:# |ℹ )?pass [1-9]|\b[1-9]\d* passed|\bok\s+\S+\s+\d+(\.\d+)?s/m.test(output);
}

export class CheckFailure extends Error {
  constructor(readonly argv: string[], readonly exitCode: number, output: string) {
    super((exitCode ? '进程失败 · ' + exitCode : '未发现有效测试') + '\n' + output);
  }
}

export const criteria = z.object({
  change: z.boolean(), checks: z.array(z.enum(['test','build','lint','typecheck'])),
  targets: z.array(z.string()), readOnly: z.boolean(),
});
export type Criteria = z.infer<typeof criteria>;
export const report = z.object({
  pendingChecks: z.array(z.array(z.string())).default([]), impact: z.array(z.string()).default([]),
  goal: z.string(), criteria, stage: z.string(), files: z.array(z.string()), checks: z.array(z.string()),
  missing: z.array(z.string()), recoveries: z.number(), verified: z.boolean(), plan: z.array(z.string()),
});
export type Report = z.infer<typeof report>;
const testing = /(?:运行|执行|通过|修好|跑|重跑|验证|确保|修复).{0,12}(?:测试|用例)|(?:测试|用例).{0,8}(?:失败|通过|修好|跑一遍)|(?<![.\w-])(?:test|pytest|tests)\b(?![-.]\w)/i;
export function inferCriteria(goal: string): Criteria {
  const readOnly = /不要(?:改|写|动)|只(?:读|分析|看|解释|检查|排查)|先不(?:改|写|动)|read.only|do not (?:edit|modify)/i.test(goal);
  const question = /^(为什么|如何|怎么|解释|分析|请解释|what|why|how|explain)/i.test(goal);
  const change = !readOnly && !question && !/^(?:以后|今后|每次|记住|下次|这个项目要求)/.test(goal) && /修复|修好|改好|改掉|重构|实现|新增|添加|补上|创建文件|创建.{0,16}\.\w+|修改|改为|改成|写入|新建|生成文件|\b(fix|implement|refactor|create|modify|update|add)\b/i.test(goal);
  const checks: Check[] = [];
  const skip = /^(?:以后|今后|每次|记住|下次|这个项目要求)|(?:不要|不必|不用|无需|禁止|先不)(?:执行|运行|跑)?(?:任何)?测试|skip tests/i.test(goal);
  if (!question && !skip && testing.test(goal) && !/只(?:分析|看|解释)/.test(goal)) checks.push('test');
  if (!question && /运行构建|构建通过|编译通过|跑构建|npm run build|修复构建/i.test(goal)) checks.push('build');
  if (!question && /类型检查|typecheck|tsc --noEmit/i.test(goal)) checks.push('typecheck');
  if (!question && /\blint\b/i.test(goal)) checks.push('lint');
  const targets = change ? Array.from(goal.matchAll(/(?:修复|修改|编辑|新建|创建|写入|更新|重构|\b(?:edit|modify|create|fix|update))\s*(?:文件\s*)?[\x60"']?(?:\.\/)?([\w/-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|py|go|rs|md|txt|css|html|json|ya?ml|java))\b/gi), match => match[1]!) : [];
  return { change, checks, targets, readOnly };
}

export function formatReport(r: Report) {
  return [r.stage + ' · ' + r.goal, ...r.plan, '文件 · ' + (r.files.join('、') || '未记录写入'),
    ...r.impact, ...r.checks, ...r.missing.map(reason => '待核对 · ' + reason),
    '调整策略 ' + r.recoveries + ' 次'].join('\n');
}

type Receipt = { kind: Check; argv: string[]; passed: boolean; current: boolean };
export class Delivery {
  readonly files = new Set<string>();
  private uncertain = new Set<string>();
  interrupted(names: string[]) {
    for (const name of names) this.uncertain.add(name);
  }
  needsConfirmation(name: string, path?: string) {
    return this.uncertain.has(name + (path ? ' ' + path : '')) &&
      (/^(?:writeFile|editFile|executeCommand|backgroundRun|desktopControl|httpRequest|subAgent|teamSend|taskWorktree|cronCreate)$/.test(name) ||
        name.startsWith('mcp__'));
  }
  private receipts = new Map<string, Receipt>();
  private attempts = new Set<string>();
  private failures = new Map<string, string>();
  private corrections = new Set<string>();
  private stage = '分析项目';
  private retries = 0;
  restore(previous: Report) {
    this.retries = previous.recoveries;
    this.plan = previous.plan;
    this.impact = previous.impact;
  }
  private plan: string[] = [];
  private target: Criteria;
  private expected = new Map<string, { root: string; before: string | null; after: string }>();
  impact: string[] = [];
  private get changed() { return this.files.size > 0; }
  private checked = false;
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
    this.plan = ['核对目标与项目现状', ...(this.target.change ? ['实施改动并回读'] : []),
      ...this.target.checks.map(k => '验证 ' + k), '交付实际结果'];
  }
  steer(text: string) {
    const next = inferCriteria(text);
    if (next.readOnly || /改成只|只需/.test(text)) this.target = next;
    else {
      this.target.change ||= next.change;
      this.target.targets = [...new Set([...this.target.targets, ...next.targets])];
      if (next.change) this.target.readOnly = false;
      this.target.checks = [...new Set([...this.target.checks, ...next.checks])];
    }
    if (/(?:不要|不用|跳过|禁止|无需)(?:再)?(?:跑|运行|执行)?测试/.test(text)) {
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
      record: (root: string, path: string, before: string | null, after: string) => {
        parent?.record(root, path, before, after);
        this.write(root, path, before, after);
      },
    };
  }
  verifyFiles() {
    for (const [path, value] of this.expected) {
      if (!readFileSync(workspacePath(path, value.root)).equals(Buffer.from(value.after))) {
        throw new Error('现场文件已变更，需重新核对 · ' + path);
      }
    }
    this.checked = true;
  }
  write(root: string, raw: string, before: string | null, after: string) {
    if (before === after) return;
    const path = posix.normalize(raw.replaceAll('\\','/'));
    const prior = this.expected.get(path);
    const original = prior ? prior.before : before;
    if (original === after) {
      this.files.delete(path);
      this.expected.delete(path);
    } else {
      this.files.add(path);
      this.expected.set(path, { root, before: original, after });
    }
    this.active = true;
    this.checked = false;
    this.version++;
    for (const [key, r] of this.receipts) {
      r.current = false;
      this.unresolved.add(key);
    }
    this.update('已写入，核对影响范围');
  }
  record(argv: string[], passed: boolean, start: number, output: string) {
    const kind = checkKind(argv);
    if (!kind) return;
    this.active = true;
    const key = JSON.stringify(argv);
    const empty = kind === 'test' && emptySuite(output);
    const current = start === this.version;
    this.receipts.set(key, { kind, argv, passed: passed && !empty, current });
    if (!passed || empty || !current) this.unresolved.add(key);
    else if (current) this.unresolved.delete(key);
    this.update(!current ? '检查期间文件变化，需重验' : empty ? '未发现测试' : passed ? '检查通过' : '分析失败原因');
  }
  recovery(tool: string, input: unknown, reason: string) {
    const key = signature([tool, input, this.version]);
    if (this.attempts.has(key)) throw new Error('同一操作在没有新改动时再次失败，已停止重复执行 · ' + reason);
    this.attempts.add(key);
    if (tool !== 'executeCommand') this.failures.set(tool, reason);
    this.retries++;
    this.plan = ['分析失败回执', '换用有依据的修复方案', ...this.plan.filter(x => !/分析失败回执|换用有依据/.test(x))];
    this.update('调整策略 · ' + tool);
  }
  succeeded(tool: string) {
    this.failures.delete(tool);
    if (tool === 'writeFile' || tool === 'editFile') {
      this.failures.delete('writeFile');
      this.failures.delete('editFile');
    }
  }
  missing(answer = '') {
    const missing: string[] = [];
    if (this.target.change && !this.changed) missing.push('缺少实际文件改动');
    for (const path of this.target.targets) if (!this.files.has(path)) missing.push('未修改目标文件 ' + path);
    const required = new Set(this.target.checks);
    if (!this.active && !this.changed && /^(为什么|如何|怎么|解释|分析|请解释|what|why|how|explain)/i.test(this.goal)) return missing;
    if (!this.changed && /(?:已修复|已修改|已写入|已经(?:修复|修改|写入)|I (?:fixed|modified|wrote)\b)/i.test(answer)) missing.push('缺少实际写入回执');
    if (/(?:构建|编译)(?:已)?(?:完成|通过|成功)|build (?:passed|succeeded)/i.test(answer)) required.add('build');
    if (/类型检查(?:已)?通过|typecheck passed/i.test(answer)) required.add('typecheck');
    if (/lint (?:passed|通过)/i.test(answer)) required.add('lint');
    if (/(?:测试|用例).{0,6}(?:全部)?通过|tests? (?:passed|passing)|all tests pass/i.test(answer) && !/未通过|未运行|没有运行|无法确认/.test(answer)) required.add('test');
    for (const k of required) {
      if (![...this.receipts.values()].some(r => r.kind === k && r.passed && r.current)) missing.push('缺少最新的 ' + k + ' 通过记录');
    }
    for (const key of this.unresolved) missing.push('需复验 ' + this.receipts.get(key)!.argv.join(' '));
    for (const name of this.failures.keys()) if (name !== 'executeCommand') missing.push(name + ' 失败尚未解决');
    return missing;
  }
  pendingCommands(commands: readonly (readonly string[])[]) {
    const unresolved = [...this.unresolved].filter(key => {
      const receipt = this.receipts.get(key)!;
      return !receipt.current;
    }).map(key => this.receipts.get(key)!.argv);
    for (const kind of this.target.checks) {
      if ([...this.unresolved].some(key => this.receipts.get(key)!.kind === kind)) continue;
      const candidates = commands.filter(c => checkKind(c) === kind);
      if (candidates.length === 1 && ![...this.receipts.values()].some(r => r.kind === kind && r.current && r.passed))
        unresolved.push([...candidates[0]!]);
    }
    return unresolved;
  }
  challenge(missing: string[]) {
    const key = signature([this.version, missing]);
    if (this.corrections.has(key)) throw new Error('任务未验收 · ' + missing.join('、') + '。请核对目标、权限或测试命令');
    this.corrections.add(key);
    this.active = true;
    this.update('补齐验收证据');
    return '交付检查未通过，不能宣称已完成。' + missing.join('、') + '。请继续实际处理。若受阻，请说明阻碍和已完成部分。';
  }
  snapshot(): Report {
    const checks = [...this.receipts.values()].map(r => (r.current ? r.passed ? '通过' : '未通过' : '需重验') + ' · ' + r.argv.join(' '));
    const missing = this.missing();
    return { pendingChecks: [...this.receipts.values()].map(r => r.argv), impact: this.impact,
      goal: this.goal, stage: this.stage, criteria: structuredClone(this.target), files: [...this.files], checks,
      missing, recoveries: this.retries, verified: !missing.length && this.checked && (this.changed || [...this.receipts.values()].some(r => r.current && r.passed)), plan: [...this.plan] };
  }
}
