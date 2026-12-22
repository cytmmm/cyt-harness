import { lookup } from 'node:dns';
import { request as http, type IncomingMessage } from 'node:http';
import { request as https } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import ipaddr from 'ipaddr.js';

type Request = {
  method?: string;
  body?: string;
  contentType?: string;
  signal?: AbortSignal;
};

function checkAddress(address: string) {
  const ip = ipaddr.process(address);
  if (ip.range() !== 'unicast' || (ip instanceof ipaddr.IPv6 && !ip.match(ipaddr.IPv6.parse('2000::'), 3))) {
    throw new Error('仅允许访问公网地址');
  }
}

export function publicUrl(input: string) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请使用不含账号和密码的 HTTP 或 HTTPS 地址');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) throw new Error('仅允许访问公网地址');
  if (isIP(host)) checkAddress(host);
  url.hash = '';
  return url;
}

// Validate the addresses passed directly to the socket. A separate DNS preflight
// would allow a second resolution to change the destination.
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true, family: options.family, order: 'ipv4first' }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    try {
      if (!addresses.length) throw new Error('域名没有可用地址');
      for (const { address } of addresses) checkAddress(address);
    } catch (err) {
      return callback(err as NodeJS.ErrnoException, '', 0);
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

function open(url: URL, options: Request, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const request = url.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = { 'user-agent': 'CYT-Harness/0.1', 'accept-encoding': 'identity' };
    if (options.body !== undefined) {
      headers['content-type'] = options.contentType ?? 'text/plain; charset=utf-8';
      headers['content-length'] = String(Buffer.byteLength(options.body));
    }
    const req = request(url, {
      agent: false, lookup: publicLookup, method: options.method ?? 'GET', signal, headers,
    }, resolve);
    req.on('error', reject);
    req.end(options.body);
  });
}

async function readText(res: IncomingMessage, type: string) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new Error('网络响应超过 4 MiB，请缩小查询范围');
    chunks.push(chunk);
  }
  const charset = type.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1] ?? 'utf-8';
  return new TextDecoder(charset, { fatal: true }).decode(Buffer.concat(chunks));
}

export async function requestText(input: string, options: Request = {}) {
  const timeout = AbortSignal.timeout(20_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let url = publicUrl(input);
  const method = options.method ?? 'GET';
  for (let hop = 0; ; hop++) {
    signal.throwIfAborted();
    const res = await open(url, options, signal);
    try {
      const status = res.statusCode!;
      const location = res.headers.location;
      if (location && [301, 302, 303, 307, 308].includes(status)) {
        if (!['GET', 'HEAD'].includes(method)) throw new Error('HTTP ' + status + '，写请求不自动重定向');
        if (hop >= 5) throw new Error('重定向超过 5 次');
        const next = publicUrl(new URL(location, url).href);
        if (url.protocol === 'https:' && next.protocol !== 'https:') throw new Error('拒绝重定向到非加密地址');
        url = next;
        continue;
      }
      const contentType = res.headers['content-type'] ?? '';
      const body = method === 'HEAD' ? '' : await readText(res, contentType);
      return { url: url.href, ok: status >= 200 && status < 300, status, contentType, body };
    } finally {
      res.destroy();
    }
  }
}
