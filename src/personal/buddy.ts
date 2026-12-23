import { join } from 'node:path';
import { z } from 'zod';
import { type Profile, readJson, publish } from './profile.js';

const settings = z.object({
  enabled: z.boolean(), name: z.string().trim().min(1).regex(/^[\p{L}\p{N}_ -]+$/u),
  style: z.enum(['cat', 'bot', 'owl']), tasks: z.int().nonnegative(), pats: z.int().nonnegative(),
});
export type Buddy = z.infer<typeof settings>;

export function buddy(profile: Profile, action = '', arg = '') {
  const file = join(profile.home, 'buddy.json');
  const raw = readJson(file);
  const value = settings.parse(typeof raw === 'boolean' || raw === undefined ?
    { enabled: raw ?? false, name: 'Mochi', style: 'cat', tasks: 0, pats: 0 } : raw);
  if (!action || action === 'done' && !value.enabled) return value;
  if (action === 'name') value.name = settings.shape.name.parse(arg);
  else if (action === 'style') value.style = settings.shape.style.parse(arg);
  else if (arg) throw new Error('多余的伙伴参数');
  else if (action === 'on' || action === 'off') value.enabled = action === 'on';
  else if (action === 'pet') value.pats++;
  else if (action === 'done') value.tasks++;
  else throw new Error('用法 /buddy on|off|pet|name 名字|style cat|bot|owl');
  profile.folder('personal', true);
  publish(file, value);
  return value;
}

export function level(value: Buddy) {
  return 1 + Math.floor(Math.sqrt(value.tasks));
}
