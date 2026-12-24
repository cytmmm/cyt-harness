import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const pkg = read('package.json');
const lock = read('package-lock.json');
assert.equal(pkg.version, lock.version);
assert.equal(pkg.version, lock.packages[''].version);
if (process.env.GITHUB_REF_TYPE === 'tag') {
  assert.equal(process.env.GITHUB_REF_NAME, 'v' + pkg.version, '版本标签与 package.json 不一致');
}

const output = resolve('release');
mkdirSync(output, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), 'cyt-install-'));
try {
  const [packed] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', temp],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
  assert.equal(packed.filename, pkg.name + '-' + pkg.version + '.tgz');
  const files = new Set(packed.files.map(file => file.path));
  const assets = ['package.json', 'README.md', 'CHANGELOG.md', '.harness/prompts.yaml',
    'dist/plugins/registry.js', 'dist/plugins/desktop.js', 'src/desktop/macos.swift'];
  for (const path of [...assets, 'dist/index.js', 'dist/index.d.ts', 'dist/cli.js']) {
    assert(files.has(path), '缺少文件 · ' + path);
  }
  for (const path of files) {
    if (path.startsWith('dist/desktop/') || path.startsWith('dist/tools/desktop.')) throw new Error('意外打包的桌面助手 · ' + path);
    assert(assets.includes(path) || /^dist\/(?:[\w-]+\/)*[\w-]+\.(?:js|d\.ts)$/.test(path),
      '意外打包的文件 · ' + path);
  }

  const archive = join(temp, packed.filename);
  const app = join(temp, 'consumer');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), '{"private":true}\n');
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-online', archive],
    { cwd: app, stdio: 'inherit', timeout: 240000 });
  const options = { cwd: app, encoding: 'utf8', timeout: 60000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, CYT_HOME: join(temp, 'profile') } };
  const cli = join(app, 'node_modules', '.bin', 'cyt');
  assert.equal(execFileSync(cli, ['/calc', '1', '+', '2'], options).trim(), '3');
  assert.equal(execFileSync(cli, ['--version'], options).trim(), pkg.version);
  assert.match(execFileSync(cli, ['--help'], options), /cyt init/);
  execFileSync(cli, ['init', 'compatible', 'test', 'http://127.0.0.1:11434/v1'], options);
  assert.match(execFileSync(cli, ['doctor'], options), /127\.0\.0\.1/);
  execFileSync(cli, ['/stats'], options);
  execFileSync(process.execPath, ['--input-type=module', '-e',
    "import { createSession } from 'cyt-harness'; createSession()"], options);

  const data = readFileSync(archive);
  const digest = createHash('sha256').update(data).digest('hex');
  writeFileSync(join(output, packed.filename), data);
  writeFileSync(join(output, 'SHA256SUMS'), digest + '  ' + packed.filename + '\n');
  console.log('独立安装和 CLI 验证通过 · ' + packed.filename);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
