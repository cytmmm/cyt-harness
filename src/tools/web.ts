import { load } from 'cheerio';
import { z } from 'zod';
import { buildTool } from './buildTool.js';
import { publicUrl, requestText } from './webTransport.js';

const url = z.string().trim().min(1);
const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

export function searchResults(xml: string) {
  const $ = load(xml, { xml: true });
  const channel = $('rss > channel');
  if (!channel.length) throw new Error('Bing 未返回预期的 RSS 搜索结果');
  return channel.children('item').toArray().map(item => {
    const field = (key: string) => normalize($(item).children(key).text());
    return { title: field('title'), url: publicUrl(field('link')).href, snippet: field('description') };
  });
}

export const webSearch = buildTool({
  name: 'webSearch',
  description: '用 Bing 搜索公开网页，返回标题、来源网址和摘要。不要在查询中包含隐私信息。',
  schema: z.strictObject({ query: z.string().trim().min(1), limit: z.int().positive().optional() }),
  async execute({ query, limit }, { signal }) {
    const endpoint = new URL('https://www.bing.com/search?format=rss');
    endpoint.searchParams.set('q', query);
    const res = await requestText(endpoint.href, { signal });
    if (!res.ok) throw new Error('Bing 搜索失败 · HTTP ' + res.status);
    return searchResults(res.body).slice(0, limit);
  },
});

export function extractPage(html: string) {
  const $ = load(html);
  const title = normalize($('title').first().text());
  $('script, style, template, noscript, iframe, svg, nav, footer, [hidden], [aria-hidden=true]').remove();
  const main = $('main, [role=main]').first();
  const content = main.length ? main : $('body');
  content.find('br, p, div, section, article, li, tr, h1, h2, h3, h4, h5, h6, pre').before('\n').after('\n');
  content.find('td, th').after(' ');
  const text = content.text().split('\n').map(normalize).filter(Boolean).join('\n');
  return { title, text };
}

export const webFetch = buildTool({
  name: 'webFetch',
  description: '读取公网网页，提取静态正文和标题，返回最终 URL。支持纯文本，不运行网页脚本。',
  schema: z.strictObject({ url }),
  async execute({ url }, { signal }) {
    const res = await requestText(url, { signal });
    if (!res.ok) throw new Error('读取网页失败 · HTTP ' + res.status);
    const page = /^(text\/html|application\/xhtml\+xml)\b/i.test(res.contentType)
      ? extractPage(res.body) : { title: '', text: res.body.trim() };
    if (!page.text) throw new Error('未提取到静态正文，网页可能需要 JavaScript');
    return { url: res.url, ...page };
  },
});

export const httpRequest = buildTool({
  name: 'httpRequest',
  description: '访问公网 HTTP API，返回 ok、状态码、类型和响应正文。body 为字符串，JSON 请指定 contentType。写入前需授权。',
  schema: z.strictObject({
    url, method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).optional(),
    body: z.string().optional(), contentType: z.string().regex(/^[\x20-\x7e]+$/).optional(),
  }),
  validate({ method = 'GET', body, contentType }) {
    if (body !== undefined && ['GET', 'HEAD'].includes(method)) throw new Error(method + ' 不能发送请求体');
    if (contentType && body === undefined) throw new Error('指定 contentType 时需要 body');
  },
  execute({ url, ...options }, { signal }) {
    return requestText(url, { ...options, signal });
  },
});
