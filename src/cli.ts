#!/usr/bin/env node
import { storage } from './personal/storage.js';
import { init, localHelp, loadSettings, doctor } from './setup.js';
import { randomUUID } from 'node:crypto';
import type { Emit } from './events.js';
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

let executionMode: 'auto' | 'strict' | 'trusted' | undefined;
const allowedTools = process.env.HARNESS_ALLOWED_TOOLS?.split(',').map(name => name.trim()).filter(Boolean);
const askTools = new Set((process.env.HARNESS_ASK_TOOLS ?? 'editFile,taskWorktree,mcpConnect')
  .split(',').map(name => name.trim()).filter(Boolean));

async function respond(input: string, runtime: Runtime, controls: Pick<AskOptions, 'approve' | 'onEvent' | 'stream' | 'signal'> = {}, argv?: string[]) {
  let line = input.trim();
  const help = localHelp(line);
  if (help) return help;
  if (line === '/doctor') return doctor(profile, router);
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
  if (command === '/data') {
    if (action === 'expire') throw new Error('请使用 /data retain 设置过期时间');
    if (action === 'clear' && id === 'manual' && checkpoints.tracking) throw new Error('当前正在记录手动检查点，结束会话后再清理');
    return storage(profile, privateMode ? 'private' : 'session', line);
  }
  if (command === '/checkpoint') {
    if (action === 'show') {
      return checkpoints.describe(id ?? 'latest');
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
  const runId = randomUUID();
  let recorded = false;
  let ok = false;
  function totals(entries: typeof requests) {
    let tokens = 0;
    let cost: number | null = 0;
    if (!entries.length) return { tokens: null, cost: null };
    for (const { input, output, cached, model } of entries) {
      if (input === undefined || output === undefined) return { tokens: null, cost: null };
      tokens += input + output;
      const amount = estimateCost(price(model), input, output, cached);
      if (amount === undefined) cost = null;
      else if (cost !== null) cost += amount;
    }
    return { tokens, cost };
  }
  function record(entries: typeof requests, supplement = false) {
    router.record({ name: route.name, runId, supplement, category: route.kind, ok,
      ms: Date.now() - started, requests: entries, ...totals(entries) });
  }
  function meter(source: string): Emit {
    let current: (typeof requests)[number] | undefined;
    return event => {
      if (event.type === 'cacheTrace') {
        const { model, systemHash, toolsHash, compacted } = event;
        current = { source, model, systemHash, toolsHash, compacted };
        if (!source.startsWith('team:')) requests.push(current);
      }
      if (event.type !== 'usage' || !current) return;
      const { input, output, cached, missed } = event;
      Object.assign(current, { input, output, cached, missed });
      if (source.startsWith('team:')) {
        if (recorded) record([current], true);
        else requests.push(current);
      }
      current = undefined;
    };
  }
  const primary = meter(directAgent ? 'subAgent' : 'main');
  const call: AskOptions = {
    ...options, ...runSettings(process.env),
    onLimit: controls.approve ? ({ reason, round, extra }) => controls.approve!({
      name: 'continueRun', reason, input: { 已完成轮数: round, 继续可用轮数: extra },
    }) : undefined,
    pricePerMillion: price,
    model: route.model, fallbackModel: route.fallbackModel, allowedTools,
    session: route.offline ? privateSession : session, checkpoints: route.offline ? local : regular,
    meter,
    onEvent(event) {
      primary(event);
      controls.onEvent?.(event);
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
    if (!directAgent && process.env.HARNESS_AUTOSAVE !== '0') call.checkpoints?.begin(input);
    const answer = directAgent ? await runSubAgent(line.slice('/agent'.length).trim(), call) : await ask(line, call);
    ok = true;
    if (!directAgent && router.mode === 'auto') lastAutoRoute = route.name;
    const { tokens, cost } = totals(requests);
    context.notify(['本次已返回用量', tokens === null ? '用量不全' : tokens + ' tokens',
      cost === null ? '未计价' : '估算 ¥' + cost.toFixed(6)].join(' · '));
    return answer;
  } finally {
    record(requests);
    recorded = true;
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
  const args = process.argv.slice(2);
  const help = localHelp(args[0] ?? '');
  if (help) return console.log(help);
  if (args[0] === 'init') return console.log(await init(args.slice(1)));
  if (args[0]?.startsWith('--')) throw new Error('未知选项，请运行 cyt --help');
  loadSettings();
  executionMode = commandMode.optional().parse(process.env.HARNESS_COMMAND_MODE);
  const runtime = new Runtime({
    workspace: process.env.HARNESS_WORKSPACE,
    servers: process.env.HARNESS_MCP_SERVERS && JSON.parse(process.env.HARNESS_MCP_SERVERS),
  });
  profile = new Profile(runtime.root);
  router = new Router(profile);
  regular = new Checkpoints(profile, 'session');
  local = new Checkpoints(profile, 'private');
  try {
    const zone = router.mode === 'private' || router.custom === 'private' ? 'private' : 'session';
    if (args[0] !== 'doctor' && args[0] !== '/doctor' && args[0] !== '/data') storage(profile, zone, '/data expire');
    if (args[0] === 'resume') {
      if (args.length < 2) throw new Error('用法 cyt resume 继续指令');
      const latest = (zone === 'private' ? local : regular).latest();
      if (!latest) throw new Error('本项目暂无自动进度');
      await respond('/resume ' + latest, runtime);
      return console.log(await respond(args.slice(1).join(' '), runtime));
    }
    if (args[0] === 'doctor') return console.log(doctor(profile, router));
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
    const recent = router.mode === 'private' || router.custom === 'private' ? local : regular;
    const latest = process.env.HARNESS_AUTOSAVE === '0' ? undefined : recent.latest();
    await interactive({
      startup: latest ? '上次进度 · /resume ' + latest + ' 恢复对话\n' + recent.describe(latest) : undefined,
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
