import { verifyChanges } from '../personal/rules.js';
import type { ToolContext, ToolApproval } from '../tools/buildTool.js';
import { permissionHook } from './permission.js';

type ToolEvent = {
  tool: { name: string; approval?: ToolApproval; checkPermission(context: ToolContext): boolean };
  input: unknown;
  context: ToolContext;
};
type Events = {
  beforeToolUse: ToolEvent;
  postToolUse: ToolEvent & { output: unknown };
  userPromptSubmit: { input: string; context: ToolContext };
  stop: { answer: string; context: ToolContext };
};
type Hook<K extends keyof Events> = {
  name: string;
  toolName?: K extends 'beforeToolUse' | 'postToolUse' ? string : never;
  run(event: Events[K]): boolean | Promise<boolean>;
};
export type ToolHook = Hook<'beforeToolUse'>;

const registry: { [K in keyof Events]: Map<string, Hook<K>> } = {
  beforeToolUse: new Map([[permissionHook.name, permissionHook]]),
  postToolUse: new Map<string, Hook<'postToolUse'>>([['verifyChanges', {
    name: 'verifyChanges',
    run({ tool, context }) {
      if (!context.profile || !['editFile', 'writeFile'].includes(tool.name)) return true;
      return verifyChanges(context).then(() => true);
    },
  }]]), userPromptSubmit: new Map(), stop: new Map(),
};

export function registerHook<K extends keyof Events>(event: K, hook: Hook<K>) {
  const hooks = registry[event];
  if (hooks.has(hook.name)) throw new Error('Hook 名称重复 · ' + hook.name);
  const entry = Object.freeze({ ...hook });
  hooks.set(entry.name, entry);
  return () => {
    if (hooks.get(entry.name) === entry) hooks.delete(entry.name);
  };
}

// 同步工具仍可直接调用，异步审批按注册顺序等待。
export function runHooks<K extends keyof Events>(event: K, payload: Events[K]) {
  const name = 'tool' in payload ? payload.tool.name : event;
  let pending: Promise<void> | undefined;
  for (const hook of registry[event].values()) {
    if (hook.toolName && hook.toolName !== name) continue;
    const check = (decision: boolean) => {
      if (decision !== true) throw new Error('Hook ' + hook.name + ' 拒绝执行 · ' + name);
    };
    const invoke = () => {
      const decision = hook.run(payload);
      return decision instanceof Promise ? decision.then(check) : check(decision);
    };
    pending = pending ? pending.then(invoke) : invoke() || undefined;
  }
  return pending;
}
