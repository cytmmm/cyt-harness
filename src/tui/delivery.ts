import stringWidth from 'string-width';
import type { Report } from '../agent/acceptance.js';
import { checkKind } from '../agent/checks.js';
import type { Session } from '../index.js';
import { subcommands } from './commands.js';

export function completed(r: Report) {
  return r.state === '完成' && r.verified && !r.gaps.length && !r.missing.length &&
    (r.outcome === 'verified' || r.outcome === 'written');
}

export function evidenceSummary(r: Report) {
  const evidence = r.evidence ?? [];
  const labels = [];
  if (r.reproduction) {
    const { scenarios, resolved, regressions } = r.reproduction;
    const count = scenarios.filter(s => s.before.status === 'assertion').length;
    if (count) labels.push('原场景通过 ' + resolved + '/' + count);
    if (count && !scenarios.some(s => s.before.passed.length)) labels.push('无原先通过的回归对照');
    if (regressions) labels.push('新增回归失败 ' + regressions);
  }
  const tests = evidence.filter(row => checkKind(row.argv) === 'test');
  const other = evidence.filter(row => checkKind(row.argv) !== 'test');
  for (const [name, rows] of [['测试命令', tests], ['其他检查', other]] as const) {
    if (!rows.length) continue;
    const stale = rows.filter(row => !row.current).length;
    const passed = rows.filter(row => row.current && row.passed).length;
    labels.push(name + ' ' + passed + '/' + rows.length + (stale ? '（' + stale + ' 需重验）' : ''));
  }
  if (!tests.length && (r.criteria.behavior || r.criteria.checks.includes('test'))) {
    labels.push(r.criteria.skipTests ? '按要求跳过测试' : '暂无测试记录');
  }
  const boundaries = r.supplements?.filter(row => row.current) ?? [];
  if (boundaries.length) {
    const count = boundaries.reduce((n, row) => n + row.cases.length, 0);
    const incomplete = boundaries.some(row => !row.passed || !row.cases.length);
    labels.push('边界用例 ' + count + ' 项' + (incomplete ? '未验收' : '通过'));
  } else if (r.supplements?.length) labels.push('边界用例需重验');
  if (r.contract) {
    const total = r.contract.acceptance.length;
    const checked = r.assessment?.filter(row => ['已写入', '已通过'].includes(row.state)).length ?? 0;
    const omissions = r.review?.omissions.length ?? 0;
    labels.push('独立审查 ' + (r.review ? checked + '/' + total : '待核对 ' + total + ' 项') +
      (omissions ? ' · 遗漏 ' + omissions + ' 项' : ''));
  }
  if (r.recoveries) labels.push('调整 ' + r.recoveries + ' 次');
  return labels.join(' · ');
}

export function phase(r: Report) {
  if (r.state === '失败' || r.state === '中断' || r.state === '等待确认') return r.state;
  if (r.state === '待验证') return r.reproduction?.status ?? '待验证';
  if (r.state === '完成') {
    if (!completed(r)) return '待验证';
    if (r.reproduction) return r.reproduction.status;
    return r.outcome === 'written' ? '已回读文件，未运行验证命令' : '已验收';
  }
  return r.stage === '检查通过' ? '检查命令通过，正在核对结果' : r.stage;
}

export function fileSummary(r: Report) {
  return r.files.length ? '改动 ' + r.files.length + ' 个文件 · ' + r.files.join('、') : '';
}

type SavedRun = { name: string; created: string; goal: string; done: boolean };

export class Journal {
  readonly started = Date.now();
  readonly lines: string[] = [];
  report?: Report;
  ended?: number;
  stopped?: '中断' | '失败';
  saved = false;

  constructor(readonly input: string, public session: Session) {}

  delivery(r: Report) {
    const previous = this.report;
    this.report = r;
    if (previous?.stage !== r.stage) this.lines.push(phase(r));
    if (previous?.contract?.goal !== r.contract?.goal && r.contract) this.lines.push(r.contract.goal, ...r.plan);
    if (previous?.files.length !== r.files.length && r.files.length) {
      const known = new Set(previous?.files);
      for (const path of r.files) if (!known.has(path)) this.lines.push('改动 · ' + path);
    }
    for (const line of r.checks) if (!previous?.checks.includes(line)) this.lines.push(line);
    if (r.review && !previous?.review) {
      for (const row of r.assessment ?? []) this.lines.push([row.state, row.expect, row.reason].join(' · '));
      this.lines.push(...r.review.omissions.map(item => '遗漏 · ' + item));
    }
    if (r.state === '待验证') this.lines.push(...r.gaps);
  }

  // The CLI also emits a plain-text receipt for non-graphical clients.
  notice(text: string) {
    const r = this.report;
    if (r && (r.state === '完成' || r.state === '待验证')) {
      const receipt = [r.stage, ...r.files, ...r.checks, r.impact.length + ' 处相关引用'].join(' · ');
      if (text === receipt || text.startsWith(receipt + ' · /result ')) {
        this.saved = text !== receipt;
        if (r.impact.length) this.lines.push(...r.impact);
        return true;
      }
    }
    this.lines.push(text);
    return false;
  }

  actions(history: SavedRun[]) {
    const r = this.report;
    if (!this.saved || !this.ended || !r || this.stopped) return [];
    const matches = history.filter(row => (row.goal === r.goal || row.goal === this.input) &&
      Date.parse(row.created) >= this.started && Date.parse(row.created) <= this.ended!);
    const run = matches[0];
    if (matches.length !== 1 || !run || !/^run-[a-f0-9-]{36}$/.test(run.name)) return [];
    return subcommands('/result ', {}).filter(option => {
      if (option.value === '/result show') return true;
      if (!r.files.length) return false;
      return option.value !== '/result commit' || (run.done && completed(r) && !!r.evidence);
    }).map(option => ({ ...option, value: option.value + ' ' + run.name,
      hint: option.needsInput ? '提交说明' : undefined }));
  }
}

const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function logRows(lines: string[], width: number) {
  return lines.flatMap(line => line.replaceAll('\t', '  ').split('\n').flatMap(value => {
    if (stringWidth(value) <= width) return [value];
    const rows = [];
    let row = '', length = 0;
    for (const {segment} of segments.segment(value)) {
      const size = stringWidth(segment);
      if (length && length + size > width) {
        rows.push(row);
        row = '';
        length = 0;
      }
      row += segment;
      length += size;
    }
    return [...rows, row];
  }));
}
