import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' }).split('\0').filter(Boolean);
const credentials = [
  /\bsk-[a-zA-Z0-9_-]{24,}/,
  /\b(?:gh[pousr]_|github_pat_)[a-zA-Z0-9_]{30,}/,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /^(?:export[ \t]+)?[A-Z0-9_]*(?:API_KEY|ACCESS_TOKEN|PASSWORD|SECRET)[ \t]*=[ \t]*\S/m,
];
for (const path of paths) {
  if (/(^|\/)\.env(?:\.|$)/.test(path) && path !== '.env.example') {
    throw new Error('发现环境配置文件 · ' + path);
  }
  const content = readFileSync(path, 'utf8');
  if (credentials.some(pattern => pattern.test(content))) {
    throw new Error('检测到疑似密钥，请清除后重试 · ' + path);
  }
}
console.log('已检查 ' + paths.length + ' 个文件');
