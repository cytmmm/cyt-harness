import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { skillName } from '../skills.js';

const scopeSchema = z.enum(['personal', 'project']);
export type Scope = z.infer<typeof scopeSchema>;
const text = z.string().trim().min(1);
const ruleSchema = z.strictObject({
  id: z.uuid(), source: text, text, enabled: z.boolean(), created: z.iso.datetime(),
  kind: z.enum(['preference', 'denyWrite', 'test', 'failure']),
  value: z.string(), repeats: z.int().nonnegative(),
});
export type Rule = z.infer<typeof ruleSchema>;
const skill = z.strictObject({ name: skillName, description: text, body: text });
export type Workflow = z.infer<typeof skill>;
const dataSchema = z.strictObject({
  rules: z.array(ruleSchema), skills: z.array(skill), corrections: z.int().nonnegative(),
  repeated: z.int().nonnegative(),
});
type Data = z.infer<typeof dataSchema>;
export type Candidate = { text: string; source: string; scope: Scope; kind: Rule['kind']; value: string };

function safeText(value: string) {
  if (/[\u0000-\u0008\u000b-\u001f]|(?:password|api[_-]?key|token|密码|密钥)\s*[=:：]|sk-[\w-]{12,}/i.test(value) ||
      [process.env.DEEPSEEK_API_KEY, process.env.AI_API_KEY].some(key => key && value.includes(key))) {
    throw new Error('内容可能包含凭据或控制字符，不能保存到档案');
  }
  return text.parse(value);
}

export function classify(input: string, scope: Scope = 'project'): Candidate {
  const source = safeText(input);
  const base = { scope, source, text: source };
  if (source.startsWith('失败经验 · ')) return { ...base, kind: 'failure', value: '' };
  const path = source.match(/(?:禁止|不要|不允许|不能)(?:再|直接)?(?:修改|写入|改动|写)\s*[\x60"“]?([A-Za-z0-9_./-]+)[\x60"”]?(?:\s*(?:目录|文件夹|文件))?[。！! ]*$/);
  if (path) {
    const value = path[1]!.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!value || value.split('/').some(part => !part || part.startsWith('.'))) throw new Error('禁写规则需要工作区相对路径');
    return { ...base, kind: 'denyWrite', value };
  }
  if (!/(?:不要|禁止|别再|不必|不用|无需|不允许)/.test(source) && /(?:修改|改完|写完|变更).*(?:后|完).*(?:运行|执行|跑).*(?:测试|test)/i.test(source)) {
    return { ...base, kind: 'test', value: source.match(/\b(pnpm|npm|yarn|bun)\s+(?:run\s+)?test\b/)?.[0] ?? '' };
  }
  return { ...base, kind: /上次|曾经|失败|踩坑/.test(source) ? 'failure' : 'preference', value: '' };
}

export function detect(input: string): Candidate | undefined {
  if (!/^(?:请)?(?:以后|今后|下次|每次|不要再|别再|禁止|记住我的偏好|我一直偏好|这个项目|本项目|上次.+失败|I always prefer\b|Always\b|Never\b)/i.test(input)) return;
  if (/[\n?？]|(?:密钥|密码|token|api[_-]?key|sk-[\w-]{12,})/i.test(input)) return;
  const scope = /中文|英文|语言|简洁|回答|回复|我一直偏好|I always prefer/i.test(input) && !/项目/.test(input)
    ? 'personal' : 'project';
  return classify(input, scope);
}

export function readJson(file: string) {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1) throw new Error('档案必须是普通文件');
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function publish(file: string, value: unknown) {
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx', flush: true });
  renameSync(tmp, file);
}

export class Profile {
  readonly home: string;
  readonly project: string;
  readonly root: string;
  pending?: Candidate;
  lastFailure?: string;
  workflow?: Workflow;
  constructor(root: string, home = process.env.CYT_HOME || join(homedir(), '.cyt')) {
    this.home = resolve(home);
    this.root = realpathSync(root);
    const hash = createHash('sha256').update(this.root).digest('hex');
    this.project = join(this.home, 'projects', hash);
  }

  folder(scope: Scope, create = false) {
    const dir = scope === 'personal' ? this.home : this.project;
    if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private read(scope: Scope): Data {
    const raw = readJson(join(this.folder(scope), 'profile.json'));
    return raw === undefined ? { rules: [], skills: [], corrections: 0, repeated: 0 } : dataSchema.parse(raw);
  }

  private save(scope: Scope, value: Data) {
    publish(join(this.folder(scope, true), 'profile.json'), dataSchema.parse(value));
  }

  // Desktop access stays outside importable project preferences. null means list only.
  desktopGrants(): (string | null)[] {
    const data = readJson(join(this.project, 'desktop-grants.json'));
    return data === undefined ? [] : z.array(text.nullable()).parse(data);
  }

  allowDesktop(app: string | null) {
    const grants = this.desktopGrants();
    if (!grants.includes(app)) {
      publish(join(this.folder('project', true), 'desktop-grants.json'), [...grants, app]);
    }
  }

  resetDesktopGrants() {
    publish(join(this.folder('project', true), 'desktop-grants.json'), []);
  }

  rules() {
    return (['personal', 'project'] as const).flatMap(scope =>
      this.read(scope).rules.map(rule => ({ ...rule, scope })));
  }

  active() { return this.rules().filter(rule => rule.enabled); }

  dna() {
    const rules = this.rules();
    const skills = this.skills();
    const lines = ['CYT DNA · ' + rules.filter(r => r.enabled).length + ' 条已启用 · ' + skills.length + ' 个流程'];
    for (const scope of ['personal', 'project'] as const) {
      lines.push('', scope === 'personal' ? '个人习惯 · 跨项目' : '项目约定 · 当前工作区');
      const items = rules.filter(rule => rule.scope === scope);
      if (!items.length) lines.push('  暂无记录');
      for (const r of items) {
        const label = { preference: '偏好', test: '测试', denyWrite: '禁写', failure: '经验' }[r.kind];
        lines.push([r.enabled ? '●' : '○ 停用', r.id.slice(0, 8), label, r.text,
          r.repeats ? '重复提出 ' + r.repeats + ' 次' : ''].filter(Boolean).join('  '));
      }
    }
    if (skills.length) lines.push('', '可复用流程', ...skills.map(s => '/' + s.name + '  ' + s.description));
    if (this.pending) lines.push('', this.describe());
    return [...lines, '', '/dna add 偏好   /dna show 编号   /dna edit 编号 新内容   /dna export'].join('\n');
  }

  remember(input: string, scope: Scope) {
    const candidate = classify(input, scope);
    const previous = this.pending;
    try {
      const status = this.suggest(candidate);
      if (!this.pending) return status;
      return '已保存 · ' + this.confirm().id.slice(0, 8);
    } finally {
      this.pending = previous?.text === candidate.text && previous.scope === scope ? undefined : previous;
    }
  }

  suggest(candidate: Candidate) {
    const key = (s: string) => s.toLowerCase().replace(/[\s，。！,.!]/g, '');
    const match = this.rules().find(r => r.scope === candidate.scope && key(r.text) === key(candidate.text));
    if (match) {
      this.pending = undefined;
      const data = this.read(match.scope);
      const existing = data.rules.find(r => r.id === match.id)!;
      existing.repeats++;
      data.corrections++;
      data.repeated++;
      this.save(match.scope, data);
      return '此前已记录相同纠正 · ' + match.id.slice(0, 8) + (match.enabled ? ' · 已启用' : ' · 已停用');
    }
    this.pending = candidate;
    return this.describe();
  }

  describe() {
    if (!this.pending) return '没有待确认规则';
    const { text, kind, scope, value } = this.pending;
    const effect = { preference: '回答偏好', failure: '失败经验', denyWrite: '禁止文件工具写入 ' + value,
      test: '文件修改后运行 ' + (value || '白名单中的测试命令') };
    return ['候选规则 · ' + scope + ' · ' + effect[kind], text,
      '/rules save ' + scope + '   /rules once   /rules ignore'].join('\n');
  }

  confirm(scope?: Scope) {
    const candidate = this.pending;
    if (!candidate) throw new Error('没有待确认规则');
    const target = scopeSchema.parse(scope ?? candidate.scope);
    const data = this.read(target);
    const { scope: _, ...content } = candidate;
    const rule = ruleSchema.parse({ ...content, id: randomUUID(), enabled: true, created: new Date().toISOString(), repeats: 0 });
    data.rules.push(rule);
    data.corrections++;
    this.save(target, data);
    this.pending = undefined;
    return rule;
  }

  find(id: string) {
    const matches = this.rules().filter(rule => id && rule.id.startsWith(id));
    if (matches.length !== 1) throw new Error('规则编号不存在或不唯一');
    return matches[0]!;
  }

  change(id: string, action: string, replacement: string) {
    const rule = this.find(id);
    const data = this.read(rule.scope);
    const entry = data.rules.find(item => item.id === rule.id)!;
    if (action === 'delete') data.rules = data.rules.filter(r => r.id !== entry.id);
    else if (action === 'enable' || action === 'disable') entry.enabled = action === 'enable';
    else if (action === 'edit') {
      const { text, kind, value } = classify(replacement, rule.scope);
      Object.assign(entry, { text, kind, value });
    } else throw new Error('未知规则操作');
    this.save(rule.scope, data);
    return '已更新规则 · ' + rule.id.slice(0, 8);
  }

  stats() {
    return (['personal', 'project'] as const).map(scope => {
      const { corrections, repeated } = this.read(scope);
      return scope + ' · 重复纠正 ' + repeated + '/' + corrections + ' · ' +
        (corrections ? (100 * repeated / corrections).toFixed(1) + '%' : '暂无数据');
    }).join('\n');
  }

  skills() {
    const all = [...this.read('personal').skills, ...this.read('project').skills];
    return [...new Map(all.map(s => [s.name, s])).values()];
  }

  saveSkill(name: string, scope: Scope, description?: string) {
    if (!this.workflow) throw new Error('没有可保存的成功流程');
    const target = scopeSchema.parse(scope);
    const data = this.read(target);
    if (data.skills.some(item => item.name === name)) throw new Error('技能名重复');
    const item = skill.parse({ ...this.workflow, name, description: safeText(description || this.workflow.description) });
    data.skills.push(item);
    this.save(target, data);
    this.workflow = undefined;
    return '已保存 · /' + item.name;
  }

  exportPersonal() {
    return JSON.stringify(this.read('personal'), null, 2);
  }

  importPersonal(json: string) {
    const source = dataSchema.parse(JSON.parse(json));
    const data = this.read('personal');
    for (const rule of source.rules) {
      if (data.rules.some(item => item.id === rule.id)) continue;
      const { kind, value } = classify(rule.text);
      data.rules.push({ ...rule, kind, value, enabled: false });
    }
    for (const item of source.skills) {
      if (data.skills.some(s => s.name === item.name)) throw new Error('技能名重复 · ' + item.name);
      data.skills.push(item);
    }
    this.save('personal', data);
    return '已合并个人档案，导入的规则默认停用';
  }
}
