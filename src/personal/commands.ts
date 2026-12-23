import { z } from 'zod';
import type { ToolContext } from '../tools/buildTool.js';
import { classify, type Profile, type Scope } from './profile.js';
import type { Router } from './routing.js';
import { commands } from '../tui/commands.js';
import { lessons } from './lessons.js';

const scope = z.enum(['personal', 'project']);
export function personalCommand(line: string, profile: Profile, router: Router, ctx: ToolContext) {
  const [cmd, action, id, ...rest] = line.split(/\s+/);
  if (cmd === '/dna' || cmd === '/lessons') {
    const requireTool = (name: string) => {
      if (ctx.allowedTools && !ctx.allowedTools.includes(name)) throw new Error('没有执行权限 · ' + name);
    };
    requireTool('memoryRead');
    if (action && !['show', 'export', 'search'].includes(action)) requireTool('memoryWrite');
    if (cmd === '/lessons') return lessons(profile, line.slice(cmd.length).trim());
    if (!action) return profile.dna();
    if (action === 'add') return profile.remember(line.replace(/^\/dna\s+add\s*/, ''), 'personal');
    if (action === 'export') return profile.exportPersonal();
    if (action === 'import') return profile.importPersonal(line.replace(/^\/dna\s+import\s*/, ''));
    if (action === 'show') return JSON.stringify(profile.find(id ?? ''), null, 2);
    return profile.change(id ?? '', action, rest.join(' '));
  }
  if (cmd === '/model') {
    if (action) router.setMode(action, id);
    return ['当前模式 · ' + router.mode + (router.custom ? ' ' + router.custom : ''),
      '/model auto | economy | quality | private | custom 别名',
      ...Object.entries(router.models).map(([alias, config]) => alias + ' · ' + config.model)].join('\n');
  }
  if (cmd === '/stats') return profile.stats() + '\n' + router.stats();
  if (cmd === '/profile') {
    if (action === 'export') return profile.exportPersonal();
    if (action === 'import') return profile.importPersonal(line.slice('/profile import'.length).trim());
    return '个人档案 · ' + profile.home + '\n项目档案 · ' + profile.project;
  }
  if (cmd === '/rules') {
    if (ctx.allowedTools && !ctx.allowedTools.includes('memoryWrite') &&
        ['create','save','edit','enable'].includes(action ?? '')) throw new Error('没有执行权限 · memoryWrite');
    if (!action || action === 'list') {
      return [profile.describe(), ...profile.rules().map(r =>
        [r.id.slice(0, 8), r.scope, r.enabled ? '启用' : '停用', r.kind, r.text].join(' · '))].join('\n');
    }
    if (action === 'add') return profile.suggest(classify(rest.join(' '), scope.parse(id)));
    if (action === 'create') {
      const target = scope.parse(id);
      const status = profile.suggest(classify(rest.join(' '), target));
      if (!profile.pending) return status;
      return '已保存 · ' + profile.confirm(target).id.slice(0, 8);
    }
    if (action === 'save') {
      const saved = profile.confirm(id ? scope.parse(id) : undefined);
      return '已保存 · ' + saved.id.slice(0, 8) + ' · ' + saved.text;
    }
    if (action === 'ignore' || action === 'once') {
      if (!profile.pending) throw new Error('没有待确认规则');
      profile.pending = undefined;
      return action === 'ignore' ? '已忽略' : '仅用于刚才的请求';
    }
    if (action === 'show') return JSON.stringify(profile.find(id ?? ''), null, 2);
    return profile.change(id ?? '', action, rest.join(' '));
  }
  if (cmd === '/workflow') {
    if (ctx.allowedTools && !ctx.allowedTools.includes('loadSkill')) throw new Error('没有执行权限 · loadSkill');
    if (action === 'ignore') { profile.workflow = undefined; return '已忽略流程'; }
    if (action === 'save') {
      if (!id || commands.includes('/' + id)) throw new Error('请指定不与内置命令冲突的技能名');
      const target: Scope = scope.parse(rest[0] ?? 'project');
      return profile.saveSkill(id, target, rest.slice(1).join(' '));
    }
    return profile.workflow ? profile.workflow.body + '\n/workflow save 技能名 project 描述' : '没有候选流程';
  }
}
