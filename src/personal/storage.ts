import { lstatSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { publish, type Profile } from './profile.js';

const daysSchema = z.coerce.number().int().nonnegative();
const categories = ['memory', 'results', 'auto', 'manual'] as const;
type Category = typeof categories[number];

function inventory(profile: Profile, zone: string) {
  const items: { path: string; kind: Category; size: number; modified: number }[] = [];
  function collect(dir: string, pattern: RegExp, kind: Category) {
    const info = lstatSync(dir, { throwIfNoEntry: false });
    if (!info) return;
    if (!info.isDirectory()) throw new Error('数据目录必须是真实目录 · ' + dir);
    for (const name of readdirSync(dir).sort()) {
      if (!pattern.test(name)) continue;
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('数据文件不能是链接 · ' + name);
      items.push({ path, kind, size: stat.size, modified: stat.mtimeMs });
    }
  }
  if (zone === 'session') {
    collect(profile.project, /^project-index\.[a-f0-9]{64}\.json$/, 'memory');
    collect(join(profile.root, '.harness-memory'), /^[a-f0-9]{64}\.(json|md)$/, 'memory');
    collect(join(profile.root, '.harness-state'), /^[a-f0-9-]{36}\.txt$/, 'results');
  }
  collect(profile.project, new RegExp('^' + zone + '-run-[a-f0-9-]{36}\\.json$'), 'auto');
  collect(profile.project, new RegExp('^' + zone + '-(?!run-[a-f0-9-]{36}\\.json$)[a-zA-Z0-9_-]+\\.json$'), 'manual');
  return items;
}

export function storage(profile: Profile, zone: 'session' | 'private', command: string) {
  const file = join(profile.project, 'retention.' + zone + '.json');
  const [, action, value, flag, ...extra] = command.split(/\s+/);
  if (action === 'retain' && value && !flag) {
    const days = daysSchema.parse(value);
    profile.folder('project', true);
    publish(file, days);
    return days ? '自动进度与长输出保留 ' + days + ' 天，启动时清理过期数据' : '已关闭自动清理';
  }
  const policy = lstatSync(file, { throwIfNoEntry: false });
  const days = policy ? daysSchema.parse(JSON.parse(readFileSync(file, 'utf8'))) : 0;
  if (action === 'expire' && !days) return '';
  const items = inventory(profile, zone);
  if (!action) {
    return ['当前项目 ' + profile.root, '档案 ' + profile.project,
      '保留期限（自动进度与长输出） ' + (days ? days + ' 天' : '长期'),
      ...categories.map(kind => {
        const rows = items.filter(item => item.kind === kind);
        return kind + ' · ' + rows.length + ' 个文件 · ' + rows.reduce((n, item) => n + item.size, 0) + ' 字节';
      }),
      '对话、召回的记忆和工具输出会发给所选模型。检查点保存在本地，恢复后对话会随请求发送。',
      '/data retain 天数（0 关闭） · /data clear memory|results|auto|manual 预览清理'].join('\n');
  }
  const expired = action === 'expire';
  if (!expired && (action !== 'clear' || !categories.some(kind => kind === value) ||
      (flag && flag !== '--confirm') || extra.length)) throw new Error('用法 /data 或 /data clear 类别 [--confirm] 或 /data retain 天数');
  const targets = items.filter(item => expired
    ? ['auto', 'results'].includes(item.kind) && item.modified < Date.now() - days * 86400000
    : item.kind === value);
  if (!expired && !flag) return '将永久删除 ' + targets.length + ' 个文件，执行 ' + command + ' --confirm 确认';
  for (const item of targets) {
    const stat = lstatSync(item.path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.mtimeMs !== item.modified || stat.nlink !== 1) {
      throw new Error('清理期间数据已变化，请重新检查 · ' + item.path);
    }
    unlinkSync(item.path);
  }
  return '已清理 ' + targets.length + ' 个文件';
}
