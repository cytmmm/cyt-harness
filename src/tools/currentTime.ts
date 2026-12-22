import { z } from 'zod';
import { buildTool } from './buildTool.js';

export const currentTime = buildTool({
  name: 'currentTime',
  description: '查询当前日期和时间。未指定时区时使用本机时区。',
  schema: z.strictObject({
    timeZone: z.string().min(1).optional().describe('IANA 时区，如 Asia/Shanghai'),
  }),
  validate({ timeZone }) {
    if (timeZone !== undefined) new Intl.DateTimeFormat('sv-SE', { timeZone });
  },
  execute({ timeZone }) {
    const clock = new Intl.DateTimeFormat('sv-SE', {
      timeZone, dateStyle: 'short', timeStyle: 'medium',
    });
    return clock.format(new Date()) + ' (' + clock.resolvedOptions().timeZone + ')';
  },
});
