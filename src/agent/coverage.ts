import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { diffChars, diffLines } from 'diff';
import { z } from 'zod';
import { workspacePath } from '../tools/workspace.js';
import { mappedHits, runtimePoints, type Target } from './typescriptCoverage.js';
import { callRemovals } from './callRemovals.js';
import { substantive } from './evidence.js';

const range = z.object({ startOffset: z.int().nonnegative(), endOffset: z.int().positive(), count: z.int().nonnegative() });
const coverage = z.object({ result: z.array(z.object({
  url: z.string(), functions: z.array(z.object({ ranges: z.array(range) })),
})), 'source-map-cache': z.record(z.string(), z.unknown()).optional() });
type Range = z.infer<typeof range>;
export type Change = { root: string; before: string | null; after: string | null };
export type Match = { path: string; lines: number[] };

export type PartialMatch = { path: string; points: {offset: number; line: number; hit: boolean}[] };
export function mergeCoverage(parts: PartialMatch[]): Match[] {
  const merged: Match[] = [];
  for (const path of new Set(parts.map(p => p.path))) {
    const group = parts.filter(p => p.path === path);
    const points = group[0]!.points;
    if (!points.length || group.some(p => p.points.length !== points.length)) continue;
    if (points.every(({offset, line}, index) => group.every(p => p.points[index]!.offset === offset &&
        p.points[index]!.line === line) && group.some(p => p.points[index]!.hit))) {
      merged.push({path, lines: [...new Set(points.map(p => p.line))]});
    }
  }
  return merged;
}

export function additionalHits(part: PartialMatch, functions: unknown) {
  const ranges = z.array(z.object({ ranges: z.array(range) })).parse(functions).flatMap(fn => fn.ranges);
  return {path: part.path, points: part.points.map(p => ({ ...p, hit: executed(ranges,p.offset) }))};
}

// V8 offsets and JS string indices both count UTF-16 code units. An inner
// uncalled function or skipped branch overrides its enclosing module.
function executed(ranges: Range[], offset: number) {
  let closest: Range | undefined;
  for (const r of ranges) {
    if (r.startOffset > offset || r.endOffset <= offset) continue;
    if (!closest || r.endOffset - r.startOffset <= closest.endOffset - closest.startOffset) closest = r;
  }
  return !!closest?.count;
}

function points(path: string, before: string | null, after: string) {
  const positions = new Set<number>();
  let offset = 0;
  let removed = '';
  let hasDeletion = false;
  // Compare only changed hunks character by character. Equal lines need no work.
  for (const hunk of diffLines(before ?? '', after)) {
    if (hunk.removed) {
      removed = hunk.value;
      continue;
    }
    if (hunk.added) {
      for (const part of diffChars(removed, hunk.value)) {
        if (part.removed) {
          hasDeletion = true;
          continue;
        }
        if (part.added) {
          for (const match of part.value.matchAll(/[\p{L}\p{N}_$]+|[^\s{}();,]/gu)) positions.add(offset + match.index);
        }
        offset += part.value.length;
      }
    } else {
      hasDeletion ||= !!removed;
      offset += hunk.value.length;
    }
    removed = '';
  }
  if ((hasDeletion || removed) && before?.includes('(') && after.includes('(')) {
    for (const pos of callRemovals(path, before, after)) positions.add(pos);
    return [...positions].sort((a,b) => a-b);
  }
  return [...positions];
}

export function capture(root: string, changes: ReadonlyMap<string,Change>, canRead: (path: string) => boolean = () => true) {
  const targets = new Map<string, Target>();
  const workspace = realpathSync(root);
  let typescript = false;
  for (const [path, change] of changes) {
    const ts = /\.[cm]?tsx?$/.test(path) && !/\.d\.[cm]?ts$/.test(path);
    if (change.after === null || !(ts || /\.[cm]?js$/.test(path)) || !canRead(path) || realpathSync(change.root) !== workspace) continue;
    const file = workspacePath(path, root);
    if (!readFileSync(file).equals(Buffer.from(change.after))) throw new Error('检查前文件已变更 · ' + path);
    if (!substantive(path,change.before,change.after)) continue;
    const changed = points(path, change.before, change.after);
    const offsets = ts ? runtimePoints(path, change.after, changed) : changed;
    typescript ||= ts;
    if (offsets.length) targets.set(pathToFileURL(file).href, { path, offsets, text: change.after });
  }
  if (!targets.size) return;
  const dir = mkdtempSync(join(tmpdir(), 'cyt-coverage-'));
  return {
    dir,
    close() { rmSync(dir, { recursive: true, force: true }); },
    matches(): Match[] { return this.details().matches; },
    details() {
      const hits = new Map<string, Set<number>>();
      function hit(url: string, pos: number) {
        if (!hits.has(url)) hits.set(url, new Set());
        hits.get(url)!.add(pos);
      }
      for (const name of readdirSync(dir)) {
        if (!/^coverage-\d+-\d+-\d+\.json$/.test(name)) continue;
        const file = join(dir,name);
        const info = lstatSync(file);
        if (!info.isFile() || info.nlink !== 1) throw new Error('测试覆盖记录不是普通文件');
        const data = coverage.parse(JSON.parse(readFileSync(file, 'utf8')));
        for (const script of data.result) {
          const url = isAbsolute(script.url) ? pathToFileURL(script.url).href : script.url;
          const target = targets.get(url);
          const maps = typescript ? data['source-map-cache'] : undefined;
          const cache = maps?.[script.url] ?? maps?.[url];
          if (!target && !cache) continue;
          const ranges = script.functions.flatMap(fn => fn.ranges);
          if (cache) mappedHits(workspace, url, cache, targets, canRead, p => executed(ranges,p), hit);
          if (!target || cache && /\.[cm]?tsx?$/.test(target.path)) continue;
          for (const pos of target.offsets) if (executed(ranges,pos)) hit(url, pos);
        }
      }
      const matches: Match[] = [];
      const partial: PartialMatch[] = [];
      for (const [url, target] of targets) {
        if (!hits.has(url)) continue;
        if (!readFileSync(workspacePath(target.path, workspace)).equals(Buffer.from(target.text))) {
          throw new Error('检查期间文件已变更 · ' + target.path);
        }
        const points: PartialMatch['points'] = [];
        let cursor = 0;
        let line = 1;
        for (const p of target.offsets) {
          while (cursor < p) if (target.text[cursor++] === '\n') line++;
          points.push({ offset:p, line, hit:hits.get(url)!.has(p) });
        }
        if (points.every(p => p.hit)) matches.push({ path: target.path, lines: [...new Set(points.map(p => p.line))] });
        else if (points.some(p => p.hit)) partial.push({path:target.path, points});
      }
      return { matches, partial };
    },
  };
}
