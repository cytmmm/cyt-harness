import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuredModel } from '../dist/index.js';

export { fixture, toolRequest, temporaryWorkspace };

// 本地协议测试只提供模型侧的响应样本，工具、SDK 和消息往返都走真实代码。
async function fixture(t, responses) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, ...JSON.parse(body) });
    const message = typeof responses === 'function' ? responses(requests.at(-1)) : responses[requests.length - 1];
    if (!message) {
      res.writeHead(400).end('Unexpected request');
      return;
    }
    res.setHeader('content-type', 'application/json');
    if (message.httpStatus) {
      res.writeHead(message.httpStatus).end(JSON.stringify({ error: { message: 'request failed' } }));
      return;
    }
    const { usage, ...reply } = message;
    res.end(JSON.stringify({
      usage,
      choices: [{
        index: 0, message: { role: 'assistant', ...reply },
        finish_reason: message.finish ?? (message.tool_calls ? 'tool_calls' : 'stop'),
      }],
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1';
  const model = configuredModel({
    AI_BASE_URL: baseURL,
    AI_MODEL: 'protocol-test',
  });
  return { model, requests, baseURL };
}

function toolRequest(name, input) {
  return {
    content: null,
    tool_calls: [{ id: name + '-id', type: 'function',
      function: { name, arguments: JSON.stringify(input) } }],
  };
}

function temporaryWorkspace(t) {
  const workspace = mkdtempSync(join(tmpdir(), 'cyt-harness-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  return workspace;
}
