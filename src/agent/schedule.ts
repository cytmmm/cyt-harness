// Independent reads may overlap. A mutation waits for every preceding read and
// prevents later calls from observing a partially applied change.
const reads = new Set(['readFile','listDirectory','glob','searchFiles','projectInfo','currentTime','calculate',
  'memorySearch','memoryRead','resultRead','taskList','teamList','cronList','backgroundStatus','backgroundList']);

export class SkippedTool extends Error {}

export function scheduleTools() {
  let barrier: Promise<void> | undefined;
  let blocked: { error: unknown } | undefined;
  const pending = new Set<Promise<void>>();
  return async (name: string, run: () => Promise<unknown>) => {
    const read = reads.has(name);
    const earlier = read ? barrier : Promise.all([...pending, barrier]);
    const result = Promise.resolve(earlier).then(() => {
      if (blocked) throw new SkippedTool('本轮前置操作失败，未执行 ' + name, { cause: blocked.error });
      return run();
    });
    const done = result.then(() => {}, error => { if (!read) blocked = { error }; });
    if (read) {
      pending.add(done);
      void done.then(() => pending.delete(done));
    } else barrier = done;
    return result;
  };
}
