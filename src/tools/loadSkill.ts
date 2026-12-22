import { z } from 'zod';
import { discoverSkills, readSkill, skillName } from '../skills.js';
import { buildTool } from './buildTool.js';

export const loadSkill = buildTool({
  name: 'loadSkill',
  description: '按技能名加载本任务需要的操作说明。仅在用户点名或任务与描述匹配时调用。',
  schema: z.strictObject({ name: skillName }),
  execute({ name }, { workspace, profile }) {
    if (profile && !discoverSkills(workspace).some(skill => skill.name === name)) {
      const saved = profile.skills().find(skill => skill.name === name);
      if (saved) return saved.body;
    }
    const body = readSkill(name, workspace);
    return body;
  },
});
