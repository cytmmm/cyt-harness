import test from '../test-support/case.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchTool, runCommand } from '../dist/index.js';
import { assemblePrompt } from '../dist/prompt.js';
import { extractPage, searchResults } from '../dist/tools/web.js';
import { publicUrl } from '../dist/tools/webTransport.js';

test('联网工具在发送前检查权限，写入需单独确认，取消和拒绝不发请求', async () => {
  for (const name of ['httpRequest', 'webSearch', 'webFetch', 'searchFiles']) {
    assert.throws(() => dispatchTool(name, {}, { allowedTools: [] }), /没有执行权限/);
  }
  const url = 'https://example.com';
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.throws(() => dispatchTool('httpRequest', { url, method }), /需要用户确认/);
  }
  let request;
  await assert.rejects(runCommand('/http POST https://example.com {"key": "a b"}', undefined, undefined, {
    approve: async input => { request = input; return false; },
  }), /拒绝执行/);
  assert.equal(request.input.body, '{"key": "a b"}');
  assert.equal(request.input.contentType, 'application/json');
  assert.throws(() => dispatchTool('httpRequest', { url, method: 'GET', body: 'x' }), /请求体/);
  await assert.rejects(dispatchTool('webSearch', { query: 'hello' }, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('检查公网目标，拒绝特殊地址、账号密码和非 HTTP 协议', async () => {
  for (const url of ['file:///etc/hosts', 'http://localhost.', 'http://127.1', 'http://0.0.0.0',
    'https://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://10.0.0.1', 'http://169.254.169.254',
    'http://192.168.0.1', 'https://user:pass@example.com']) {
    await assert.rejects(dispatchTool('webFetch', { url }), /公网|密码/);
  }
  assert.equal(publicUrl('https://[2606:4700:4700::1111]/').protocol, 'https:');
});

test('网页正文保留中文段落，排除脚本、导航和隐藏元素', () => {
  const page = extractPage('<title>A &amp; B</title><nav>首页</nav><main><p>你好</p><script>alert(1)</script><p>世界</p><div hidden>隐藏</div></main>');
  assert.deepEqual(page, { title: 'A & B', text: '你好\n世界' });
  assert.deepEqual(searchResults('<rss><channel><item><title>示例</title><link>https://example.com</link><description>摘要</description></item></channel></rss>'),
    [{ title: '示例', url: 'https://example.com/', snippet: '摘要' }]);
  assert.throws(() => searchResults('<html>blocked</html>'), /RSS/);
});

test('主 Agent 与子 Agent 只收到可用工具的提示', () => {
  for (const role of ['parent', 'child']) {
    const system = activeTools => assemblePrompt({ role, task: '', activeTools }).system;
    assert.doesNotMatch(system(['searchFiles']), /webSearch|webFetch|httpRequest|联网工具/);
    assert.match(system(['webFetch']), /webFetch/);
    assert.doesNotMatch(system(['webFetch']), /webSearch|httpRequest/);
  }
});

test('文件内容搜索按字面匹配并保留行号，跳过隐藏、链接、依赖和二进制文件', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'cyt-search-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(workspace, 'node_modules'));
  mkdirSync(join(workspace, 'src'));
  for (const path of ['node_modules/pkg.txt', '.private', 'src/main.ts']) {
    writeFileSync(join(workspace, path), 'abc\r\n测试 A.B\r\nAxB');
  }
  writeFileSync(join(workspace, 'binary'), 'a.b\0');
  symlinkSync(join(workspace, 'src'), join(workspace, 'alias'), 'junction');
  assert.deepEqual(JSON.parse(await runCommand('/grep a.b', undefined, undefined, { workspace })),
    [{ path: 'src/main.ts', line: 2, text: '测试 A.B' }]);
  const search = input => dispatchTool('searchFiles', { query: 'a.b', ...input }, { workspace });
  assert.deepEqual(await search({ caseSensitive: true }), []);
  assert.equal((await search({ pattern: '**/*.txt' }))[0].path, 'node_modules/pkg.txt');
  await assert.rejects(search({ pattern: '../*' }), /相对 glob/);
});
