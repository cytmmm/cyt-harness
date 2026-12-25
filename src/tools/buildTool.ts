import type { Checkpoints } from '../personal/checkpoint.js';
import type { Profile } from '../personal/profile.js';
import type { Runtime } from '../runtime.js';
import type { z } from 'zod';
import { runHooks } from '../hooks/registry.js';
import type { Session } from './todoWrite.js';

export type PermissionRequest = { name: string; input: unknown; workspace?: string; actor?: string; reason?: string; grantKey?: string; always?: { label: string; save(): void } };
export type ToolContext = {
  baseline?: boolean;
  beforeEdit?: (path: string) => Promise<void>;
  delivery?: import('../agent/acceptance.js').Delivery;
  actor?: string;
  runtime?: Runtime;
  profile?: Profile;
  checkpoints?: Pick<Checkpoints, 'tracking' | 'check'> & {
    readonly recording?: boolean;
    bindChanges?: Checkpoints['bindChanges'];
    record(workspace: string, path: string, before: string | null, after: string | null,
      mode?: 'create' | 'overwrite' | 'append' | 'editFile' | 'command'): void;
  };
  allowTestCommand?: boolean;
  boundaryTests?: boolean;
  restoring?: { expected: string; remove: boolean };
  candidate?: boolean;
  notify?: (text: string) => void;
  spawnMember?: (name: string, task: string) => { name: string };
  resultBytes?: number;
  compact?: () => void;
  permission?: (request: PermissionRequest) => 'allow' | 'ask' | 'deny';
  approve?: (request: PermissionRequest) => boolean | Promise<boolean>;
  delegate?: (task: string) => Promise<string>;
  workspace?: string;
  commandMode?: 'auto' | 'strict' | 'trusted';
  buildImage?: string;
  commandTimeoutMs?: number;
  signal?: AbortSignal;
  commands?: readonly (readonly string[])[];
  session?: Session;
  allowedTools?: readonly string[];
};

export type ToolApproval = (input: unknown) => {
  reason: string;
  grant?: (profile: Profile) => true | NonNullable<PermissionRequest['always']>;
} | undefined;

type Definition<Schema extends z.ZodType, Output> = {
  name: string;
  description: string;
  schema: Schema;
  approval?: ToolApproval;
  validate?(input: z.output<Schema>): void;
  execute(input: z.output<Schema>, context: ToolContext): Output;
};

export function buildTool<Schema extends z.ZodType, Output>(definition: Definition<Schema, Output>) {
  const { name, description, schema } = definition;

  function validate(raw: unknown) {
    const input = schema.parse(raw);
    definition.validate?.(input);
    return input;
  }

  function checkPermission({ allowedTools }: ToolContext = {}) {
    return allowedTools === undefined || allowedTools.includes(name);
  }

  // 只暴露经过校验和授权的执行入口，直接调用工具对象也会经过检查。
  function execute(raw: unknown, context: ToolContext = {}) {
    // A command approval belongs to this invocation, even when tools run concurrently.
    if (name === 'executeCommand' || name === 'backgroundRun') context = { ...context };
    const input = structuredClone(raw);
    if (definition.approval) Object.freeze(input);
    const event = { tool, input, context };
    function finish(output: Awaited<Output>) {
      const pending = runHooks('postToolUse', { ...event, output });
      return pending ? pending.then(() => output) : output;
    }
    function invoke(): Awaited<Output> | Promise<Awaited<Output>> {
      if (context.signal?.aborted) return Promise.reject(context.signal.reason);
      const validated = validate(input);
      const run = () => {
        context.signal?.throwIfAborted();
        const output = definition.execute(validated, context);
        return output instanceof Promise ? output.then(finish) : finish(output as Awaited<Output>);
      };
      if (context.beforeEdit && (name === 'editFile' || name === 'writeFile')) {
        return context.beforeEdit((validated as {path: string}).path).then(run);
      }
      return run();
    }
    const pending = runHooks('beforeToolUse', event);
    return pending ? pending.then(invoke) : invoke();
  }

  const tool = Object.freeze({ name, description, schema, validate, checkPermission, approval: definition.approval, execute });
  return tool;
}
