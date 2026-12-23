// Compare common explicit bounds locally. Do not convert across dimensions.
const scales: Record<string, [string, number]> = {
  ns: ['time', 1e-6], us: ['time', .001], 'µs': ['time', .001], ms: ['time', 1], 毫秒: ['time', 1],
  s: ['time', 1000], 秒: ['time', 1000], b: ['bytes', 1], '%': ['percent', 1],
  'ops/s': ['ops', 1], 'req/s': ['requests', 1], rps: ['requests', 1], qps: ['queries', 1],
};
for (const [i, prefix] of ['k','m','g','t'].entries()) {
  scales[prefix + 'b'] = ['bytes', 1000 ** (i + 1)];
  scales[prefix + 'ib'] = ['bytes', 1024 ** (i + 1)];
}
const reading = /(?<![\w.\-])(\d+(?:\.\d+)?)\s*(ns|µs|us|ms|s|[kmgt]i?b|b|ops\/s|req\/s|rps|qps|%|毫秒|秒)(?![a-z])/gi;
const operator = /(不超过|不高于|不大于|至多|最多|低于|小于|少于|不低于|不少于|至少|高于|大于|超过|<=|>=|≤|≥|<|>|at most|at least|under|below|above)\s*$/i;
function readings(text: string) {
  return [...text.matchAll(reading)].map(match => {
    const [dimension, scale] = scales[match[2]!.toLowerCase()]!;
    const relation = text.slice(0, match.index).match(operator)?.[1]?.toLowerCase() ??
      (/^\s*以内/.test(text.slice(match.index + match[0].length)) ? '以内' : undefined);
    return { value: Number(match[1]) * scale, dimension, relation };
  });
}

export function measurement(expect: string, line: string) {
  const samples = readings(line);
  if (!samples.length) return '缺少带单位的性能测量';
  for (const { value: limit, dimension, relation } of readings(expect)) {
    const relevant = samples.filter(item => item.dimension === dimension);
    if (!relevant.length) return '测量单位和目标不匹配';
    if (!relation) continue;
    if (relevant.length !== 1 || relevant[0]!.relation) return '无法确定与阈值对应的唯一测量值';
    const actual = relevant[0]!.value;
    const ok = /^(?:低于|小于|少于|<|under|below)$/.test(relation) ? actual < limit
      : /^(?:高于|大于|超过|>|above)$/.test(relation) ? actual > limit
      : /^(?:不低于|不少于|至少|>=|≥|at least)$/.test(relation) ? actual >= limit : actual <= limit;
    if (!ok) return '实测结果未达到目标阈值';
  }
}

const request = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/[^\s，。；、]*)/i;
const status = /\b[1-5]\d\d\b/;
export function response(expect: string, line: string) {
  const observed = line.match(request);
  if (!observed) return '缺少请求方法或路径';
  const code = line.replace(request, '').match(status)?.[0];
  if (!code) return '缺少响应状态码';
  const target = expect.match(request);
  if (target && (target[1]!.toUpperCase() !== observed[1]!.toUpperCase() || target[2] !== observed[2]))
    return '请求方法或路径与目标不符';
  const expected = expect.replace(request, '').match(status)?.[0];
  if (expected && expected !== code) return '响应状态码与目标不符';
}
