#!/usr/bin/env node
import type { RecordRow } from './personal/routing.js';
import { estimateCost } from './usage.js';
import { runSettings } from './runLimits.js';
import { APICallError } from 'ai';
import { Runtime, Profile, Router, dispatchTool, type AskOptions, ask, createSession, runCommand, runSubAgent } from './index.js';
import { commandList, commandMode, describeCommands } from './tools/commandPolicy.js';

import { personalCommand } from './personal/commands.js';
import { Checkpoints } from './personal/checkpoint.js';
import { commands } from './tui/commands.js';

const session = createSession();
const privateSession = createSession();
let profile: Profile;
let router: Router;
let lastAutoRoute: string | undefined;
let regular: Checkpoints;
let local: Checkpoints;

let executionMode = commandMode.optional().parse(process.env.HARNESS_COMMAND_MODE);
const allowedTools = process.env.HARNESS_ALLOWED_TOOLS?.split(',').map(name => name.trim()).filter(Boolean);
const askTools = new Set((process.env.HARNESS_ASK_TOOLS ?? 'editFile,taskWorktree,mcpConnect')
  .split(',').map(name => name.trim()).filter(Boolean));

async function respond(input: string, runtime: Runtime, controls: Pick<AskOptions, 'approve' | 'onEvent' | 'stream' | 'signal'> = {}, argv?: string[]) {
  let line = input.trim();
  const options: AskOptions = {
    runtime, profile, ...controls,
    permission({ name, input }) {
      const overwrite = name === 'writeFile' && (input as { mode?: string })?.mode === 'overwrite';
      const online = ['webSearch', 'webFetch', 'httpRequest'].includes(name);
      return askTools.has(name) || ((overwrite || online) && process.env.HARNESS_ASK_TOOLS === undefined) ? 'ask' : 'allow';
    },
    autoMemory: process.env.HARNESS_AUTO_MEMORY !== '0',
    resultBytes: process.env.HARNESS_RESULT_BYTES === undefined ? undefined : Number(process.env.HARNESS_RESULT_BYTES),
    promptFile: process.env.HARNESS_PROMPT_FILE,
    archiveMemory: process.env.HARNESS_ARCHIVE_MEMORY !== '0',
    contextTokens: process.env.HARNESS_CONTEXT_TOKENS === undefined
      ? undefined : Number(process.env.HARNESS_CONTEXT_TOKENS),
    contextBytes: process.env.HARNESS_CONTEXT_BYTES === undefined
      ? undefined : Number(process.env.HARNESS_CONTEXT_BYTES),
    workspace: runtime.root,
    commandMode: executionMode,
    buildImage: process.env.HARNESS_BUILD_IMAGE,
    commandTimeoutMs: process.env.HARNESS_COMMAND_TIMEOUT_MS === undefined ? undefined : Number(process.env.HARNESS_COMMAND_TIMEOUT_MS),
    commands: process.env.HARNESS_COMMANDS === undefined
      ? undefined : commandList.parse(JSON.parse(process.env.HARNESS_COMMANDS)),
  };
  const privateMode = router.mode === 'private' || (router.mode === 'custom' && router.custom === 'private');
  const restricted = ['calculate', 'currentTime', 'todoWrite', 'listDirectory', 'readFile', 'glob', 'searchFiles', 'resultRead', 'compact']
    .filter(name => !allowedTools || allowedTools.includes(name));
  const active = privateMode ? privateSession : session;
  const checkpoints = privateMode ? local : regular;
  const context = { ...options, session: active, allowedTools: privateMode ? restricted : allowedTools, checkpoints,
    desktopProgress: (text: string) => controls.onEvent?.({ type: 'desktopProgress', text }),
    notify: (text: string) => controls.onEvent?.({ type: 'notice', text }) };
  const [command, action, id] = line.split(/\s+/);
  if (line.startsWith('/')) {
    const result = personalCommand(line, profile, router, context);
    if (result !== undefined) {
      if (command === '/model' && action) lastAutoRoute = undefined;
      if (command === '/model' && (router.mode === 'private' || router.custom === 'private')) runtime.wechat.stop();
      return result;
    }
  }
  if (argv && command === '/exec') {
    const [program, ...args] = argv;
    return JSON.stringify(await dispatchTool('executeCommand', { command: program, args }, context));
  }
  if (command === '/permissions') {
    if (!id && action === 'desktop') {
      const grants = profile.desktopGrants().map(app => app === null ? '列出运行应用' : '操作应用 · ' + app);
      return grants.length ? ['本项目始终允许', ...grants, '/permissions reset-desktop 清除授权'].join('\n') : '本项目没有桌面授权';
    }
    if (!id && action === 'reset-desktop') {
      runtime.wechat.stop();
      profile.resetDesktopGrants();
      return '已清除本项目的桌面授权';
    }
    if (id || (action && !commandMode.safeParse(action).success)) throw new Error('用法 /permissions [auto|strict|trusted|desktop|reset-desktop]');
    if (action) executionMode = commandMode.parse(action);
    return describeCommands({ ...context, commandMode: executionMode });
  }
  if (command === '/checkpoint') {
    if (action === 'show') {
      const data = checkpoints.load(id ?? 'latest');
      return [id ?? 'latest', data.created, data.turns + ' 轮', ...data.files.map(item => item.path)].join('\n');
    }
    if (action === 'restore') {
      lastAutoRoute = undefined;
      return checkpoints.restore(id ?? 'latest', context, true);
    }
    return checkpoints.save(action ?? 'latest', context);
  }
  if (command === '/resume') {
    lastAutoRoute = undefined;
    return checkpoints.restore(action ?? 'latest', context);
  }
  const directAgent = command === '/agent';
  if (line.startsWith('/') && !directAgent) {
    const name = command!.slice(1);
    if (!commands.includes(command!) && profile.skills().some(item => item.name === name)) {
      const body = await dispatchTool('loadSkill', { name }, context);
      line = '按以下已保存的技能完成本次任务，缺少必要信息时先询问。\n' + body +
        '\n本次目标 ' + line.slice(command!.length).trim();
    } else {
      return runCommand(line, context.allowedTools, active, {
        ...context, permission: request => askTools.has(request.name) ? 'ask' : 'allow',
      });
    }
  }
  if (directAgent && !line.slice('/agent'.length).trim()) throw new Error('用法 /agent 任务说明');
  const route = router.choose(line, directAgent ? undefined : lastAutoRoute);
  const requests: NonNullable<RecordRow['requests']> = [];
  const price = (model: string) => route.config.model === model ? route.config :
    Object.values(router.models).find(config => config.model === model);
  const started = Date.now();
  let total = 0;
  let cost = 0;
  let measured = false;
  let priced = true;
  let ok = false;
  const call: AskOptions = {
    ...options, ...runSettings(process.env),
    onLimit: controls.approve ? ({ reason, round, extra }) => controls.approve!({
      name: 'continueRun', reason, input: { 已完成轮数: round, 继续可用轮数: extra },
    }) : undefined,
    pricePerMillion: price,
    model: route.model, fallbackModel: route.fallbackModel, allowedTools,
    session: route.offline ? privateSession : session, checkpoints: route.offline ? local : regular,
    onEvent(event) {
      controls.onEvent?.(event);
      if (event.type === 'cacheTrace') {
        const { model, systemHash, toolsHash, compacted } = event;
        requests.push({ model, systemHash, toolsHash, compacted });
      }
      if (event.type !== 'usage') return;
      const { model, input, output, cached, missed } = event;
      Object.assign(requests.at(-1)!, { input, output, cached, missed });
      if (input === undefined || output === undefined) { priced = false; return; }
      measured = true;
      total += input + output;
      const amount = estimateCost(price(model), input, output, cached);
      if (amount === undefined) priced = false;
      else cost += amount;
    },
  };
  if (route.offline) {
    runtime.wechat.stop();
    call.autoMemory = false;
    call.archiveMemory = false;
    call.runtime = undefined;
    call.allowedTools = restricted;
    call.profile = undefined;
    if (!privateMode) {
      router.setMode('private');
      context.notify('本次请求已进入独立本地会话，输入 /model auto 返回普通会话');
    }
  }
  try {
    const answer = directAgent ? await runSubAgent(line.slice('/agent'.length).trim(), call) : await ask(line, call);
    ok = true;
    if (!directAgent && router.mode === 'auto') lastAutoRoute = route.name;
    if (measured && priced) context.notify('本次主模型估算费用 ¥' + cost.toFixed(6));
    return answer;
  } finally {
    router.record({ name: route.name, category: route.kind, ok, ms: Date.now() - started,
      requests, tokens: measured && requests.every(r => r.input !== undefined && r.output !== undefined) ? total : null,
      cost: measured && priced ? cost : null });
  }
}

function redact(message: string) {
  for (const value of [process.env.DEEPSEEK_API_KEY, process.env.AI_API_KEY]) {
    const key = value?.trim();
    if (key) message = message.replaceAll(key, '[已隐藏]');
  }
  return message;
}

function describe(error: unknown) {
  const status = APICallError.isInstance(error) && error.statusCode ? 'HTTP ' + error.statusCode + ' ' : '';
  const message = error instanceof Error ? error.message : String(error);
  return status + redact(message);
}

async function main() {
  const runtime = new Runtime({
    workspace: process.env.HARNESS_WORKSPACE,
    servers: process.env.HARNESS_MCP_SERVERS && JSON.parse(process.env.HARNESS_MCP_SERVERS),
  });
  profile = new Profile(runtime.root);
  router = new Router(profile);
  regular = new Checkpoints(profile, 'session');
  local = new Checkpoints(profile, 'private');
  try {
    if (process.argv[2] === '/exec' && process.argv.length > 3) {
      return console.log(await respond('/exec', runtime, {}, process.argv.slice(3)));
    }
    if (process.argv.length > 2) return console.log(await respond(process.argv.slice(2).join(' '), runtime));
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      process.stdin.setEncoding('utf8');
      let input = '';
      for await (const chunk of process.stdin) input += chunk;
      return console.log(await respond(input, runtime));
    }
    const { interactive } = await import('./tui/app.js');
    await interactive({
      runtime, session, allowedTools, describe,
      models: Object.fromEntries(Object.entries(router.models).map(([alias, value]) => [alias, value.model])),
      workflows: () => router.mode === 'private' || router.custom === 'private' || askTools.has('loadSkill') ||
        (allowedTools && !allowedTools.includes('loadSkill')) ? [] :
        profile.skills().filter(skill => !commands.includes('/' + skill.name)).map(skill =>
          ({ value: '/' + skill.name, label: skill.description, needsInput: true })),
      async list(path) {
        const entries = await dispatchTool('listDirectory', { path }, {
          workspace: runtime.root, allowedTools,
          permission: request => askTools.has(request.name) ? 'ask' : 'allow',
        });
        if (!Array.isArray(entries)) throw new Error('目录返回格式错误');
        return entries;
      },
      suggestion: () => profile.pending,
      currentSession: () => router.mode === 'private' || router.custom === 'private' ? privateSession : session,
      mode: () => router.mode === 'custom' ? router.custom : router.mode,
      model: router.models[router.mode === 'custom' ? router.custom : router.mode]?.model ||
        router.models.default?.model || '未配置模型',
      budget: Number(process.env.HARNESS_CONTEXT_BYTES ?? 65536),
      respond: (line, controls) => respond(line, runtime, {
        ...controls, stream: process.env.HARNESS_STREAM !== '0',
      }),
    });
  } finally {
    await runtime.close();
  }
}

main().catch(error => {
  console.error('错误', describe(error));
  process.exitCode = 1;
});
