import { cacheLabel } from '../usage.js';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Profile } from './profile.js';
import { configuredModel } from '../provider.js';

const modeSchema = z.enum(['auto', 'economy', 'quality', 'private', 'custom']);
const configSchema = z.record(z.string().regex(/^[\w-]+$/), z.strictObject({
  model: z.string().trim().min(1), baseURL: z.url({ protocol: /^https?$/ }).optional(),
  keyEnv: z.string().regex(/^[A-Za-z_]\w*$/).optional(),
  input: z.number().nonnegative().optional(), cachedInput: z.number().nonnegative().optional(), output: z.number().nonnegative().optional(),
}));
const recordSchema = z.object({
  runId: z.uuid().optional(), supplement: z.boolean().optional(),
  name: z.string(), category: z.string(), ok: z.boolean(), ms: z.number(),
  tokens: z.number().nullable(), cost: z.number().nullable(),
  requests: z.array(z.object({
    source: z.string().optional(), model: z.string(), systemHash: z.string(), toolsHash: z.string(), compacted: z.boolean(),
    input: z.int().nonnegative().optional(), output: z.int().nonnegative().optional(),
    cached: z.int().nonnegative().optional(), missed: z.int().nonnegative().optional(),
  })).optional(),
});
export type RecordRow = z.infer<typeof recordSchema>;
type Config = z.infer<typeof configSchema>[string];

export function category(prompt: string) {
  if (/敏感|仅本地|隐私|私密/.test(prompt)) return 'private';
  if (/架构|推理|审查|重构|review|设计/.test(prompt)) return 'quality';
  if (/分类|摘要|总结|翻译|概括/.test(prompt)) return 'economy';
  return 'default';
}

function local(config: Config) {
  if (!config.baseURL) return false;
  const url = new URL(config.baseURL);
  return ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
}

export class Router {
  mode: z.infer<typeof modeSchema>;
  custom = '';
  private original: boolean;
  readonly models: z.infer<typeof configSchema>;
  constructor(private profile: Profile, private env = process.env) {
    this.mode = modeSchema.parse(env.CYT_MODE || 'auto');
    this.custom = this.mode === 'custom' ? env.CYT_MODEL || '' : '';
    const models = configSchema.parse(JSON.parse(env.CYT_MODELS || '{}'));
    this.original = !Object.hasOwn(models, 'default');
    this.models = { default: {
      model: env.AI_MODEL || (env.AI_BASE_URL ? '' : 'deepseek-flash'),
      baseURL: env.AI_PROVIDER === 'deepseek' ? undefined : env.AI_BASE_URL || undefined,
      keyEnv: 'AI_API_KEY',
    }, ...models };
  }

  setMode(mode: string, name = '') {
    const next = modeSchema.parse(mode);
    if (next === 'custom' && !Object.hasOwn(this.models, name)) throw new Error('需要有效的模型别名');
    if (next !== 'auto' && next !== 'custom' && !Object.hasOwn(this.models, next)) throw new Error('未配置模型 · ' + next);
    if ((next === 'private' || (next === 'custom' && name === 'private')) && !local(this.models.private!)) throw new Error('private 模式仅允许回环地址');
    this.mode = next;
    this.custom = next === 'custom' ? name : '';
  }

  rows() {
    const path = join(this.profile.project, 'usage.jsonl');
    if (!existsSync(path)) return [];
    const rows: RecordRow[] = [];
    const runs = new Map<string, RecordRow>();
    for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
      const row = recordSchema.parse(JSON.parse(line));
      const parent = row.runId && runs.get(row.runId);
      if (row.supplement && parent) {
        parent.requests?.push(...(row.requests ?? []));
        parent.tokens = parent.tokens === null || row.tokens === null ? null : parent.tokens + row.tokens;
        parent.cost = parent.cost === null || row.cost === null ? null : parent.cost + row.cost;
      } else {
        rows.push(row);
        if (row.runId) runs.set(row.runId, row);
      }
    }
    return rows;
  }

  choose(prompt: string, previous?: string) {
    const kind = category(prompt);
    let name = this.mode === 'custom' ? this.custom : this.mode;
    if (kind === 'private') name = 'private';
    else if (this.mode === 'auto') {
      const followUp = /^(继续|接着|然后|下一步|再试|按这个|按上面|照这个|好[，, ]*按)/.test(prompt);
      name = kind === 'default' && followUp && (previous === 'quality' || previous === 'economy')
        ? previous : kind;
      if (!Object.hasOwn(this.models, name)) name = 'default';
      const recent = this.rows().filter(row => row.category === kind).slice(-2);
      if (recent.length === 2 && recent.every(row => row.name === name && !row.ok)) {
        const alternative = name === 'quality' ? 'default' : 'quality';
        if (this.models[alternative]) name = alternative;
      }
    }
    const config = Object.hasOwn(this.models, name) ? this.models[name] : undefined;
    if (!config) throw new Error('未配置模型 · ' + name);
    const offline = name === 'private' || this.mode === 'private';
    if (offline && !local(config)) throw new Error('private 模式仅允许回环地址');
    if (name === 'default' && this.original) {
      const model = configuredModel(this.env);
      const fallbackModel = this.env.AI_FALLBACK_MODEL
        ? configuredModel({ ...this.env, AI_MODEL: this.env.AI_FALLBACK_MODEL }) : undefined;
      return { model, fallbackModel, name, kind, config, offline };
    }
    const apiKey = config.keyEnv ? this.env[config.keyEnv] : undefined;
    const env = config.baseURL ? {
      AI_MODEL: config.model, AI_PROVIDER: 'compatible', AI_BASE_URL: config.baseURL,
      AI_API_KEY: apiKey, HARNESS_STREAM_USAGE: this.env.HARNESS_STREAM_USAGE,
    } : {
      AI_MODEL: config.model, AI_PROVIDER: 'deepseek',
      DEEPSEEK_API_KEY: config.keyEnv ? apiKey : this.env.DEEPSEEK_API_KEY,
    };
    const transport: typeof fetch | undefined = offline
      ? (url, init) => fetch(url, { ...init, redirect: 'error' }) : undefined;
    const model = configuredModel(env, transport);
    const fallbackModel = !offline && name === 'default' && this.env.AI_FALLBACK_MODEL
      ? configuredModel({ ...env, AI_MODEL: this.env.AI_FALLBACK_MODEL }) : undefined;
    return { model, fallbackModel, name, kind, config, offline };
  }

  record(row: RecordRow) {
    appendFileSync(join(this.profile.folder('project', true), 'usage.jsonl'),
      JSON.stringify(recordSchema.parse(row)) + '\n', { mode: 0o600 });
  }

  stats() {
    const groups = new Map<string, RecordRow[]>();
    for (const row of this.rows()) {
      const key = row.name + ' · ' + row.category;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
    }
    return [...groups].map(([key, rows]) => {
      const sum = (field: 'ms' | 'cost' | 'tokens') => rows.reduce((n, row) => n + (row[field] ?? 0), 0);
      const cost = rows.some(r => r.cost === null) ? '未计价' : '估算 ¥' + sum('cost').toFixed(6);
      const tokens = rows.some(r => r.tokens === null) ? '用量不全' : sum('tokens') + ' tokens';
      let input = 0;
      let cached = 0;
      let partial = false;
      for (const row of rows) {
        if (!row.requests?.length) partial = true;
        for (const request of row.requests ?? []) {
          if (request.cached === undefined || request.input === undefined) {
            partial = true;
            continue;
          }
          input += request.input;
          cached += request.cached;
        }
      }
      const cache = input ? [cacheLabel(input, cached), '命中 ' + cached, '未命中 ' + (input - cached),
        partial ? '部分请求有统计' : ''].filter(Boolean).join(' · ') : '缓存 —';
      return [key, '完成 ' + rows.filter(r => r.ok).length + '/' + rows.length,
        Math.round(sum('ms') / rows.length) + ' ms', tokens, cache, cost].join(' · ');
    }).join('\n') || '暂无模型统计';
  }
}
