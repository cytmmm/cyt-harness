import { estimateCost, type Prices } from './usage.js';
import { createHash } from 'node:crypto';

export type RunLimits = {
  ledger?: { tokens: number; cost: number };
  maxSteps?: number;
  maxStaleSteps?: number;
  maxTokens?: number;
  maxCostCny?: number;
  pricePerMillion?: (model: string) => Prices | undefined;
  onLimit?: (event: { reason: string; round: number; extra: number }) => boolean | Promise<boolean>;
};

export function runSettings(env: NodeJS.ProcessEnv) {
  const number = (name: string) => env[name] === undefined ? undefined : env[name]!.trim() ? Number(env[name]) : NaN;
  return {
    maxSteps: number('HARNESS_MAX_STEPS'),
    maxStaleSteps: number('HARNESS_MAX_STALE_STEPS'),
    maxTokens: number('HARNESS_MAX_TOKENS'),
    maxCostCny: number('HARNESS_MAX_COST_CNY'),
  };
}

export function signature(value: unknown) {
  const stable = JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
  return createHash('sha256').update(stable).digest('hex');
}

// Rounds are local. Requests within one task charge the same ledger.
export function createRunLimits(options: RunLimits) {
  const batch = options.maxSteps ?? 100;
  const threshold = options.maxStaleSteps ?? 5;
  const { maxTokens, maxCostCny } = options;
  if (!Number.isSafeInteger(batch) || batch < 1) throw new Error('maxSteps / HARNESS_MAX_STEPS 必须为正整数');
  if (!Number.isSafeInteger(threshold) || threshold < 0 || threshold === 1) {
    throw new Error('HARNESS_MAX_STALE_STEPS 必须为 0 或至少 2 的整数');
  }
  if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
    throw new Error('HARNESS_MAX_TOKENS 必须为正整数');
  }
  if (maxCostCny !== undefined && (!Number.isFinite(maxCostCny) || maxCostCny <= 0)) {
    throw new Error('HARNESS_MAX_COST_CNY 必须为正数');
  }
  const ledger = options.ledger ?? { tokens: 0, cost: 0 };
  let limit = batch;
  let repeats = 0;
  const seen = new Set<string>();

  function checkBudget() {
    const { tokens, cost } = ledger;
    if (maxTokens !== undefined && tokens >= maxTokens) throw new Error('已达到本次 Token 预算 · ' + tokens + ' / ' + maxTokens);
    if (maxCostCny !== undefined && cost >= maxCostCny) throw new Error('已达到本次费用预算 · ¥' + maxCostCny);
  }

  return {
    beforeRequest(model: string) {
      checkBudget();
      if (maxCostCny !== undefined) {
        const price = options.pricePerMillion?.(model);
        if (!price || [price.input, price.output, price.cachedInput ?? price.input].some(n => n === undefined || !Number.isFinite(n) || n < 0)) {
          throw new Error('启用费用预算需要为模型配置输入和输出单价 · ' + model);
        }
      }
    },
    record(model: string, input?: number, output?: number, cached?: number) {
      if (maxTokens === undefined && maxCostCny === undefined) return;
      if (input === undefined || output === undefined) throw new Error('模型未返回完整用量，无法核算本次预算');
      ledger.tokens += input + output;
      if (maxCostCny !== undefined) {
        const price = options.pricePerMillion!(model)!;
        ledger.cost += estimateCost(price, input, output, cached)!;
      }
    },
    async afterTools(round: number, results: { toolName: string; input: unknown; output: unknown }[]) {
      checkBudget();
      let stalled = false;
      if (threshold && results.length) {
        const key = signature(results.map(({ toolName, input, output }) => [toolName, input, output]));
        repeats = seen.has(key) ? repeats + 1 : 0;
        seen.add(key);
        stalled = repeats >= threshold - 1;
      }
      if (!stalled && round < limit) return;
      const reason = stalled ? '工具调用与结果持续重复，未观察到新进展' : '已达到本批轮数上限 ' + limit;
      if (!options.onLimit || !await options.onLimit({ reason, round, extra: batch })) {
        throw new Error('模型未完成回答，已调用 ' + round + ' 轮，' + reason);
      }
      limit = round + batch;
      seen.clear();
      repeats = 0;
    },
  };
}
