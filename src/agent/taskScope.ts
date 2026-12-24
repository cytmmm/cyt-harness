import { checkKind } from './checks.js';
import { testFile } from './evidence.js';

// Keep prohibitions out of action and test detection, but retain them as write constraints.
const preserved = /(?:保留|保持|(?:不(?:要|用|必|允许|得|能)?|禁止|无需|先不|别)(?:再)?(?:修改|改写|改动|改|动|编辑|碰|删除))\s*(?:原有|原|现有|已有)?的?\s*(?:测试|用例)(?:文件|代码)?(?:保持不变|不变)?|(?:原有|原|现有|已有)?(?:测试|用例)(?:文件)?(?:保持不变|不变|不能改(?:动)?|不得修改)|\b(?:preserve|keep|do not (?:edit|modify|change|touch|rewrite)|don't (?:edit|modify|change|touch|rewrite))\s+(?:the\s+)?(?:(?:original|existing)\s+)?tests?\b(?: files?)?(?: unchanged)?/gi;
export function withoutPreservation(text: string) {
  return text.replace(preserved, ' ');
}
export function preserveTests(text: string) {
  return withoutPreservation(text) !== text;
}

export function preservationOnly(text: string) {
  return preserveTests(text) && !withoutPreservation(text).replace(/请|麻烦|帮我|[，。；,;\s.!！]/gi,'');
}

const once = /(?:执行|运行|跑)\s*一次|(?:仅|只)(?:能|准|允许)?\s*(?:执行|运行|跑)[^，。；,;\n]*一次|\bonce\b/i;
export function onceRequested(instructions: readonly string[], argv: readonly string[]) {
  return instructions.some(text => text.split(/[，。；\n,;]|然后/).some(part => {
    if (!once.test(part)) return false;
    const command = parseRestriction(part);
    if (command !== undefined) return withinScope([part], argv);
    const raw = part.replace(/^(?:请|先|帮我|\s)*(?:(?:运行|执行|跑)\s*一次|run\s+once)\s*/i,'')
      .replace(/\s+once\.?$/i,'').replace(/^run\s+/i,'').replace(/^\x60(.*)\x60$/,'$1');
    return !argv.some(arg => /\s/.test(arg)) && raw.trim().split(/\s+/).join(' ') === argv.join(' ');
  }));
}

const only = /(?:仅|只)(?:能|准|允许)?\s*(?:执行|运行|跑)|\b(?:only\s+run|run\s+only)\b/i;
const noExtra = /禁止.{0,6}(?:新增|补充|额外)|不(?:要)?(?:增加|补充|新增).{0,6}(?:测试|用例)/i;
export function restrictedCommand(text: string) {
  return only.test(text);
}

export function limitedChecks(text: string) {
  return only.test(text) || noExtra.test(text);
}

function parseRestriction(clause: string) {
  const marker = only.exec(clause);
  if (!marker) return;
  const rest = clause.slice(marker.index + marker[0].length).trim().replace(/^(?:一次|once\b)\s*/i,'');
  const quoted = /^\x60([^\x60]+)\x60(?:\s*(?:验证|复验|检查|即可|一次|once\b).*)?$/i.exec(rest);
  const plain = rest.replace(/\s+(?:来|验证|复验|检查|即可|一次|迁移|写入|生成|完成|确认|并|后).*$|\s+once\.?$/i,'').replace(/\.$/,'');
  return (quoted?.[1] ?? plain).trim();
}

// Only intersect user restrictions with existing permission checks. Never manufacture argv.
export function withinScope(instructions: readonly string[], argv: readonly string[]) {
  const restriction = instructions.findLast(text => only.test(text));
  if (!restriction) return true;
  const clauses = restriction.split(/[，。；\n,;]|然后/).map(parseRestriction).filter(s => s !== undefined);
  return clauses.some(command => {
    if (/^(?:原有|原|现有|已有)(?:的)?(?:测试|用例)$/.test(command)) return checkKind(argv) === 'test';
    if (testFile(command) && !/\s/.test(command)) {
      return checkKind(argv) === 'test' && argv.at(-1) === command &&
        /^(?:node (?:--experimental-strip-types )?--test|python3? (?:-B )?-m (?:pytest|unittest)|pytest)$/.test(argv.slice(0,-1).join(' '));
    }
    return !argv.some(arg => /\s/.test(arg)) && command.split(/\s+/).join(' ') === argv.join(' ');
  });
}
