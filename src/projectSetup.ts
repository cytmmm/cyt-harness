import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import { checkKind } from './agent/checks.js';
import { projectInfo } from './agent/project.js';
import { entries, permits } from './agent/projectFiles.js';
import { publish, readJson, type Profile } from './personal/profile.js';
import type { ToolContext } from './tools/buildTool.js';
import { commandList } from './tools/commandPolicy.js';
import { workspacePath } from './tools/workspace.js';

const settings = z.strictObject({
  version: z.literal(1), fingerprint: z.string(), commands: commandList, boundaryTests: z.boolean(),
});
type Settings = z.infer<typeof settings>;
type Permissions = Pick<ToolContext, 'allowedTools' | 'permission' | 'commandMode' | 'commands' | 'buildImage'>;
export type Questions = { ask(message: string): Promise<string>; write(message: string): void };
export const yes = (answer: string) => /^(?:y|yes|是)$/i.test(answer.trim());
const filename = 'verification.json';
const grantPath = (profile: Profile) => join(profile.project, filename);

// Keep terminal controls, including bidi overrides, out of locally discovered labels.
function label(text: string) {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�');
}

export function projectSettings(profile: Profile) {
  const raw = readJson(grantPath(profile));
  if (raw === undefined) return;
  const parsed = settings.safeParse(raw);
  if (!parsed.success) throw new Error('项目验证配置无效，使用 /permissions reset-project 清除');
  return parsed.data;
}

export function resetProject(profile: Profile) {
  try { unlinkSync(grantPath(profile)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return '已清除本项目的测试授权和增强验证偏好，下次交互启动可重新设置。环境变量设置仍然生效。';
}

const manifest = /^(?:package\.json|(?:package-lock|npm-shrinkwrap)\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|tsconfig.*\.json|pyproject\.toml|pytest\.ini|requirements\.txt|setup\.cfg|uv\.lock|poetry\.lock|go\.(?:mod|sum)|Cargo\.(?:toml|lock)|pom\.xml|Makefile)$/;
function fingerprint(ctx: ToolContext) {
  const hash = createHash('sha256');
  for (const entry of entries(ctx)) {
    if (!entry.isFile() || !manifest.test(entry.name)) continue;
    const path = entry.name;
    if (!permits(ctx, 'readFile', { path })) return;
    const data = readFileSync(workspacePath(path, ctx.workspace));
    hash.update(JSON.stringify([path, data.byteLength])).update(data);
  }
  return hash.digest('hex');
}

function canInspect(ctx: ToolContext) {
  return permits(ctx, 'projectInfo', {}) && permits(ctx, 'listDirectory', { path: '.' }) &&
    permits(ctx, 'readFile', { path: 'package.json' });
}

function externalStore(profile: Profile) {
  const path = relative(profile.root, realpathSync(profile.folder('project', true)));
  return path === '..' || path.startsWith('..' + sep) || isAbsolute(path);
}

const nodeTest = (argv: readonly string[]) => argv[0] === 'node' && argv[1] === '--test' && argv.length > 2;
const safeFile = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]*\.test\.[cm]?[jt]s$/u;

export async function inspectProject(profile: Profile, permissions: Permissions) {
  const ctx = { ...permissions, workspace: profile.root };
  if (!canInspect(ctx)) return;
  const key = fingerprint(ctx);
  const info = await projectInfo.execute({}, ctx);
  const files = entries(ctx).filter(entry => entry.isFile()).map(entry => entry.name);
  const tests: string[] = [];
  for (const dir of info.modules.filter(dir => ['test','tests','src','__tests__'].includes(dir))) {
    if (!permits(ctx, 'listDirectory', { path: dir })) continue;
    for (const entry of entries(ctx, dir)) {
      if (!entry.isFile()) continue;
      files.push(dir + '/' + entry.name);
    }
  }
  for (const path of files) {
    if (safeFile.test(path.split('/').at(-1)!) && permits(ctx, 'readFile', { path })) tests.push(path);
  }
  const languages = [
    [/\.(?:[cm]?tsx?)$|^tsconfig.*\.json$/, 'TypeScript'],
    [/\.[cm]?jsx?$|^package\.json$/, 'JavaScript'],
    [/\.py$|^(?:pyproject\.toml|pytest\.ini|requirements\.txt)$/, 'Python'],
    [/\.go$|^go\.mod$/, 'Go'], [/\.rs$|^Cargo\.toml$/, 'Rust'], [/\.java$|^pom\.xml$/, 'Java'],
  ] as const;
  const names = languages.filter(([pattern]) => files.some(file => pattern.test(file))).map(([, name]) => name);
  const scripts = info.commands.filter(argv => argv[0] !== 'node' && checkKind(argv) === 'test');
  if (!scripts.some(argv => argv[0]?.startsWith('python')) &&
      files.some(file => /^(?:tests?\/)?test_.*\.py$/.test(file))) {
    const dir = files.find(file => /^tests?\/test_.*\.py$/.test(file))?.split('/')[0];
    scripts.push(['python3','-m','unittest','discover', ...dir ? ['-s',dir] : []]);
  }
  if (tests.length) scripts.push(['node','--test',...tests]);
  const builds = info.commands.filter(argv => checkKind(argv) === 'build');
  const dependencies = [...new Set([...info.dependencies, ...info.devDependencies])];
  const python: string[] = [];
  if (files.includes('requirements.txt') && permits(ctx, 'readFile', { path: 'requirements.txt' })) {
    const requirements = readFileSync(workspacePath('requirements.txt', ctx.workspace), 'utf8');
    for (const line of requirements.split(/\r?\n/)) {
      const name = line.match(/^\s*([A-Za-z0-9][\w.-]*)(?=\s*(?:$|[<=>!~\[\x23;]))/)?.[1];
      if (name) python.push(name);
    }
  }
  const lines = [
    '项目 ' + profile.root + ' · ' + (names.join('、') || '未识别语言'),
    info.manifests.length ? '清单 ' + info.manifests.join('、') : '未检测到项目清单',
    dependencies.length ? 'npm 直接依赖和开发依赖 ' + dependencies.join('、') : '',
    python.length ? 'Python 依赖 ' + python.join('、') : '',
    info.manifestError,
    '构建 ' + (builds.map(argv => argv.join(' ')).join(' · ') || '未识别'),
    scripts.length ? '可选测试' : '未识别可授权的测试命令',
    ...scripts.map((argv, i) => (i + 1) + '. ' + argv.join(' ')),
  ];
  return { key, scripts, summary: lines.filter(Boolean).map(line => label(line!)).join('\n') };
}

function canAuthorize(ctx: Permissions) {
  return ctx.commands === undefined && (!ctx.commandMode || ctx.commandMode === 'auto') &&
    !ctx.buildImage && permits(ctx, 'executeCommand', {});
}

export async function configureProject(profile: Profile, permissions: Permissions, io: Questions, env = process.env) {
  const info = await inspectProject(profile, permissions);
  if (!info || !info.key || !canAuthorize(permissions)) {
    if (info) io.write(info.summary);
    io.write('沿用当前命令和工具权限，未保存测试授权。');
    publish(join(profile.folder('project', true), filename), { version: 1, fingerprint: '', commands: [], boundaryTests: false });
    return;
  }
  io.write(info.summary);
  if (!externalStore(profile)) return io.write('项目数据目录位于工作区内，未保存测试授权。请将 CYT_HOME 指向工作区外。');
  const { scripts, key } = info;
  const commands: string[][] = [];
  if (scripts.length) {
    io.write('仅在信任此项目时授权。以后交互任务可自动运行所选测试，项目代码具有当前用户权限，可访问工作区外的文件。');
    const answer = await io.ask('输入允许的测试编号（多个用逗号分隔），回车跳过 ');
    if (answer.trim()) {
      for (const item of answer.trim().split(/[,，\s]+/)) {
        const command = scripts[Number(item) - 1];
        if (!/^[1-9]\d*$/.test(item) || !command) throw new Error('测试编号无效，未保存授权');
        if (!commands.includes(command)) commands.push(command);
      }
    }
  }
  const boundaryTests = commands.some(nodeTest) && env.HARNESS_BOUNDARY_TESTS === undefined &&
    permits(permissions, 'boundaryTests', {}) && yes(await io.ask(
      '开启增强验证？对符合条件的 CommonJS 函数，额外向模型发送源码和测试以补充边界用例，可能计费 [y/N] '));
  if (fingerprint({ ...permissions, workspace: profile.root }) !== key) throw new Error('项目清单已变化，未保存测试授权');
  publish(join(profile.folder('project', true), filename), { version: 1, fingerprint: key, commands, boundaryTests });
  io.write('已记录本项目的选择。用 /permissions project 查看，/permissions reset-project 撤销。');
}

export function projectStatus(profile: Profile) {
  const selected = projectSettings(profile);
  if (!selected?.commands.length) return '本项目未保存测试授权。使用 /permissions reset-project 后重新启动引导。';
  return ['本项目保存的测试授权（仅普通交互任务）', ...selected.commands.map(argv => label(argv.join(' '))),
    '增强验证偏好 ' + (selected.boundaryTests ? '开启' : '关闭'),
    '环境变量和当前权限优先。使用 /permissions reset-project 撤销。'].join('\n');
}

function current(profile: Profile, selected: Settings, ctx: ToolContext) {
  const saved = projectSettings(profile);
  return ctx.workspace === profile.root && saved && externalStore(profile) && JSON.stringify(saved) === JSON.stringify(selected) &&
    selected.fingerprint === fingerprint(ctx);
}

export async function projectOptions(profile: Profile, permissions: Permissions, interactive: boolean,
  offline: boolean, env = process.env) {
  const boundaryTests = !offline && env.HARNESS_BOUNDARY_TESTS === '1';
  const ctx = { ...permissions, workspace: profile.root };
  if (!interactive || offline || !canInspect(ctx) || !canAuthorize(ctx)) return { boundaryTests };
  const selected = projectSettings(profile);
  if (!selected?.commands.length || !externalStore(profile)) return { boundaryTests };
  const info = await inspectProject(profile, ctx);
  const matching = info && info.key === selected.fingerprint && selected.commands.every(argv =>
    info.scripts.some(script => JSON.stringify(script) === JSON.stringify(argv)));
  if (!matching) return { boundaryTests, notice: '项目清单或测试列表已变化，已停用项目授权。用 /permissions reset-project 重设。' };
  return {
    boundaryTests: env.HARNESS_BOUNDARY_TESTS === undefined
      ? selected.boundaryTests && permits(ctx, 'boundaryTests', {}) : boundaryTests,
    commandMode: 'auto' as const, commands: selected.commands,
    permission(request: Parameters<NonNullable<ToolContext['permission']>>[0]) {
      const decision = permissions.permission?.(request) ?? 'allow';
      if (decision !== 'allow' || !['executeCommand', 'backgroundRun', 'boundaryTests'].includes(request.name)) return decision;
      if (request.name === 'backgroundRun') return 'ask' as const;
      // A manifest may change after the agent starts, including through its own edits.
      return current(profile, selected, { ...ctx, workspace: request.workspace }) ? decision : 'ask' as const;
    },
  };
}
