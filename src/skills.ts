import { closeSync, lstatSync, openSync, readFileSync, readdirSync, readSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';
import { workspacePath } from './tools/workspace.js';

export const skillName = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const metadata = z.object({ name: skillName, description: z.string().trim().min(1) });

// 只解析分隔线前的 YAML。选择技能后才从同一文件描述符继续读正文。
function openSkill(name: string, workspace: string | undefined, includeBody: boolean) {
  const path = 'skills/' + skillName.parse(name) + '/SKILL.md';
  const fd = openSync(workspacePath(path, workspace), 'r');
  try {
    const byte = Buffer.alloc(1);
    const line: number[] = [];
    const header: string[] = [];
    let started = false;
    while (true) {
      const eof = readSync(fd, byte, 0, 1, null) === 0;
      if (!eof && byte[0] !== 10) {
        line.push(byte[0]!);
        continue;
      }
      const text = Buffer.from(line).toString('utf8').replace(/\r$/, '');
      line.length = 0;
      if (!started) {
        if (text.replace(/^\uFEFF/, '') !== '---') throw new Error('缺少 YAML 开始标记');
        started = true;
      } else if (text === '---') break;
      else header.push(text);
      if (eof) throw new Error('缺少 YAML 结束标记');
    }
    const info = metadata.parse(parse(header.join('\n'), { maxAliasCount: 0 }));
    if (info.name !== name) throw new Error('技能名与目录名不一致');
    if (!includeBody) return { info };
    const body = readFileSync(fd, 'utf8').trim();
    if (!body) throw new Error('技能正文为空');
    return { info, body };
  } catch (error) {
    throw new Error(path + ' · ' + (error instanceof Error ? error.message : String(error)));
  } finally {
    closeSync(fd);
  }
}

export function discoverSkills(workspace?: string) {
  const dir = workspacePath('skills', workspace);
  if (!lstatSync(dir, { throwIfNoEntry: false })) return [];
  const skills = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => entry.name).sort()
    .filter(name => lstatSync(workspacePath('skills/' + name + '/SKILL.md', workspace), { throwIfNoEntry: false }))
    .map(name => openSkill(name, workspace, false).info);
  return skills;
}

export function readSkill(name: string, workspace?: string) {
  const { body } = openSkill(name, workspace, true);
  return body!;
}
