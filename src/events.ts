import type { readUsage } from './usage.js';

export type HarnessEvent =
  | { type: 'delivery'; report: import('./agent/acceptance.js').Report }
  | { type: 'request'; model: string; contextBytes: number; contextBudget?: number; prefix: string }
  | { type: 'textDelta'; text: string }
  | { type: 'toolStart'; id: string; name: string; input: unknown }
  | { type: 'desktopProgress'; text: string }
  | { type: 'toolEnd'; id: string; success: boolean }
  | ({ type: 'usage'; model: string } & ReturnType<typeof readUsage>)
  | { type: 'cacheTrace'; model: string; systemHash: string; toolsHash: string; compacted: boolean }
  | { type: 'notice'; text: string };

export type Emit = (event: HarnessEvent) => void;
