import { createRequire } from 'node:module';
import type { buildTool } from '../tools/buildTool.js';
import type { Profile } from '../personal/profile.js';

type Choice = [string, string, string?];
export type Plugin = {
  tool: ReturnType<typeof buildTool>;
  supported: boolean;
  prompt: string;
  label: string;
  command: Choice;
  parse(line: string): unknown;
  actions: Choice[];
  permissions: Choice[];
  manage(action: string, profile: Profile): string;
};

// Keep synchronous SDK calls synchronous. Only load bundled modules by a fixed identifier.
const load = createRequire(import.meta.url);
const catalog = new Map<string, () => Plugin>([
  ['desktop', () => load('./desktop.js').desktopPlugin],
]);

let cached: { config: string; plugins: readonly Plugin[] } | undefined;

export function enabledPlugins(): readonly Plugin[] {
  const config = process.env.HARNESS_PLUGINS ?? '';
  if (cached?.config === config) return cached.plugins;
  const ids = new Set(config.split(',').map(id => id.trim()).filter(Boolean));
  const plugins = [...ids].map(id => {
    const factory = catalog.get(id);
    if (!factory) throw new Error('未知 HARNESS_PLUGINS 插件 · ' + id + '。可用 ' + [...catalog.keys()].join('、'));
    return factory();
  });
  cached = { config, plugins: Object.freeze(plugins) };
  return cached.plugins;
}

export function pluginFor(name: string) {
  return enabledPlugins().find(plugin => plugin.tool.name === name);
}
