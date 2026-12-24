import type { Profile } from './profile.js';
import type { Run } from './checkpoint.js';

const habits: [string, RegExp][] = [
  ['用中文回答', /中文回答|用中文|中文回复/], ['用英文回答', /英文回答|用英文|英文回复/],
  ['回答简洁', /简洁|简短|精简|只说重点/], ['详细解释', /详细|展开解释|逐步说明/],
  ['先给结论', /先给结论|结论先行/], ['优先复用现有实现', /复用|沿用现有/],
  ['修改后运行测试', /改完.*测试|修改后.*测试|跑一下测试|运行测试/],
];

export function insights(history: Iterable<Run>, profile: Profile) {
  const evidence = new Map<string, string[]>();
  for (const r of history) {
    const request = [r.progress.goal, ...r.progress.additions].join('\n');
    for (const [label, pattern] of habits) {
      if (!pattern.test(request) || /不要|不用|不必|禁止|取消/.test(request)) continue;
      const rows = evidence.get(label) ?? [];
      rows.push(r.name);
      evidence.set(label, rows);
    }
  }
  const active = profile.active();
  const lines: string[] = [];
  for (const [label, rows] of evidence) {
    const match = habits.find(([key]) => key === label)!;
    if (rows.length > 1 && !active.some(r => match[1].test(r.text))) {
      lines.push('候选 · ' + rows.length + ' 次 · ' + label + ' · 最近 ' + rows[0],
        label.includes('测试') ? '/rules create project ' + label : '/dna add ' + label);
    }
  }
  for (const [a, b] of [[0, 1], [2, 3]] as const) {
    const group = (i: number) => active.filter(r => r.kind === 'preference' && habits[i]![1].test(r.text));
    for (const x of group(a)) for (const y of group(b)) {
      if (x.id !== y.id) lines.push('偏好冲突 · ' + x.id.slice(0,8) + ' ' + x.text + ' ↔ ' + y.id.slice(0,8) + ' ' + y.text);
    }
  }
  for (const r of active) {
    if (r.source !== r.text) lines.push('偏好变化 · ' + r.id.slice(0,8) + ' · ' + r.source + ' → ' + r.text);
  }
  return lines.join('\n');
}

export function diagnosis(message: string) {
  const reasons: [RegExp, string][] = [
    [/隐藏项|凭据路径/, '该路径受保护，跳过并使用可见的项目文件'],
    [/上级目录|相对路径|相对 glob|链接或特殊文件|路径不能以/, '路径不符合工作区规则，使用目录中列出的相对路径'],
    [/ENOTDIR|请指定文件路径|EISDIR/, '文件和目录类型不匹配，核对后切换读取工具'],
    [/ERR_ENCODING_INVALID_ENCODED_DATA|not valid for encoding/, '文件不是可读取的 UTF-8 文本'],
    [/ENOENT|不存在/, '文件或程序不存在，核对相对路径和安装位置'],
    [/EEXIST/, '目标已存在，读取现有内容再决定是否修改'],
    [/本次任务只读，禁止执行/, '只读任务限制了该操作，查询项目请使用文件工具'],
    [/权限|未获授权|未批准|拒绝/, '授权条件未满足，核对工具范围与命令白名单'],
    [/唯一匹配/, '编辑原文缺失或重复，重新读取文件并扩大匹配上下文'],
    [/超时|ETIMEDOUT/, '执行超时，核对进程和外部服务状态'],
    [/进程失败/, '命令非正常退出，核对首条错误输出和退出码'],
  ];
  return reasons.find(([pattern]) => pattern.test(message))?.[1] ?? '原因待核对，请查看黑匣子中的失败回执';
}

export function recoveries(history: Iterable<Run>) {
  const successes = new Map<string, Run>();
  const lines: string[] = [];
  for (const run of history) {
    const p = run.progress;
    for (const entry of p.log) {
      if (entry.label !== '工具失败') continue;
      const tool = entry.details?.split(' ')[0] ?? '';
      const success = successes.get(run.name) ?? successes.get(p.goal + '\n' + tool);
      lines.push([run.name, tool, diagnosis(entry.payload ?? '')].join(' · '));
      if (success) lines.push('关联后续成功任务 · ' + success.name, success.answer ?? '',
        '核对后保存 · /lessons add ' + tool + ' => 解决办法');
    }
    if (p.done) {
      if (p.parent) successes.set(p.parent.split(' ')[0]!, run);
      for (const e of p.log) if (e.label === '返回') successes.set(p.goal + '\n' + e.details?.split(' ')[0], run);
    }
  }
  return lines.join('\n');
}
