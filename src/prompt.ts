import { enabledPlugins } from './plugins/registry.js';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';
import type { Todo } from './tools/todoWrite.js';

const defaultFile = fileURLToPath(new URL('../.harness/prompts.yaml', import.meta.url));
const role = z.enum(['parent', 'child', 'summary', 'continuation']);
const text = z.string().trim().min(1);
const configSchema = z.strictObject({
  sections: z.array(z.strictObject({
    id: text,
    roles: z.array(role).min(1),
    tools: z.array(text).min(1).optional(),
    anyTools: z.array(text).min(1).optional(),
    text,
  })).min(1),
  labels: z.strictObject({ todos: text, task: text, summary: text }),
});

type Catalog = z.infer<typeof configSchema> & {
  version: string;
  systems: Map<string, string>;
};
const catalogs = new Map<string, Catalog>();

function loadCatalog(file: string): Catalog {
  const { ino, mtimeNs, ctimeNs, size } = statSync(file, { bigint: true });
  const version = [ino, mtimeNs, ctimeNs, size].join(':');
  const cached = catalogs.get(file);
  if (cached?.version === version) return cached;

  const config = configSchema.parse(parse(readFileSync(file, 'utf8'), { maxAliasCount: 0 }));
  const ids = config.sections.map(section => section.id);
  if (new Set(ids).size !== ids.length) throw new Error('提示片段 ID 重复 · ' + file);
  const catalog = { ...config, version, systems: new Map<string, string>() };
  catalogs.set(file, catalog);
  return catalog;
}

type PromptInput = {
  role: z.infer<typeof role>;
  task: string;
  activeTools?: readonly string[];
  todos?: readonly Todo[];
  promptFile?: string;
};

export function assemblePrompt(input: PromptInput) {
  const { role, task, activeTools = [], todos = [] } = input;
  const file = resolve(input.promptFile ?? defaultFile);
  const catalog = loadCatalog(file);
  const enabled = new Set(activeTools);
  const sections = catalog.sections.filter(section =>
    section.roles.includes(role) &&
    (!section.tools || section.tools.every(name => enabled.has(name))) &&
    (!section.anyTools || section.anyTools.some(name => enabled.has(name))));
  if (!sections.length) throw new Error('没有匹配该角色的提示片段 · ' + role);

  const ids = sections.map(section => section.id);
  const prompts = role === 'parent' || role === 'child' ?
    enabledPlugins().filter(p => enabled.has(p.tool.name) && p.supported).map(p => p.prompt) : [];
  const key = JSON.stringify([role, ids, prompts]);
  let system = catalog.systems.get(key);
  if (system === undefined) {
    system = sections.map(section => section.text).concat(prompts).join('\n\n');
    catalog.systems.set(key, system);
  }

  const { labels } = catalog;
  const includeTodos = role !== 'summary' && enabled.has('todoWrite') && todos.length > 0;
  const prompt = includeTodos
    ? labels.todos + ' ' + JSON.stringify(todos) + '\n' + labels.task + ' ' + task
    : task;
  return { system, prompt, summaryLabel: labels.summary };
}
