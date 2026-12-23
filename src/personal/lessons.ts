import type { Profile, Rule } from './profile.js';

const prefix = '失败经验 · ';
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const common = new Set(['上次', '失败', '曾经', '踩坑', '这个', '项目', '需要', '使用', '以后', '然后', '解决', '问题']);

function matches(rule: Rule, query: string) {
  const text = rule.text.toLowerCase();
  if (text.startsWith(prefix) && text.includes(' => ')) {
    return query.includes(text.slice(prefix.length, text.indexOf(' => ')));
  }
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike && segment.length > 1 && !common.has(segment) && query.includes(segment)) return true;
  }
  return false;
}

export function relevantLessons(profile: Profile, prompt: string) {
  const query = prompt.toLowerCase();
  return profile.active().filter(r => r.kind === 'failure' && matches(r, query)).map(r => r.text);
}

export function toolLessons(profile: Profile, tool: string) {
  return profile.active().filter(r => r.kind === 'failure' && r.text.startsWith(prefix + tool + ' => ')).map(r => r.text);
}

export function lessons(profile: Profile, input: string) {
  const [action, ...args] = input.split(/\s+/);
  const body = args.join(' ');
  if (action === 'add' || action === 'save') {
    if (action === 'save' && !profile.lastFailure) throw new Error('本次会话暂无失败工具');
    const pair = action === 'save' ? [profile.lastFailure!, body] : body.split(/\s*=>\s*/);
    if (pair.length !== 2 || !pair[0] || !pair[1]) throw new Error('用法 /lessons add 关键词 => 解决办法');
    const status = profile.remember(prefix + pair.join(' => '), 'project');
    if (action === 'save') profile.lastFailure = undefined;
    return status;
  }
  if (action && action !== 'search') throw new Error('用法 /lessons [search 关键词 | add 关键词 => 解决办法 | save 解决办法]');
  const items = profile.rules().filter(r => r.kind === 'failure' && r.text.toLowerCase().includes(body.toLowerCase()));
  const rows = items.map(r => [r.id.slice(0, 8), r.scope, r.enabled ? '启用' : '停用', r.text].join(' · '));
  return ['失败记忆 · ' + rows.length + ' 条', ...rows,
    ...(profile.lastFailure ? ['最近失败 · ' + profile.lastFailure + '   /lessons save 解决办法'] : []),
    '/lessons add 关键词 => 解决办法   /lessons search 关键词   /rules disable 编号'].join('\n');
}
