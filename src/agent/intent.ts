import { z } from 'zod';
import { withoutPreservation, preservationOnly, restrictedCommand } from './taskScope.js';

export const criteria = z.object({
  change: z.boolean(), checks: z.array(z.enum(['test','build','lint','typecheck'])),
  targets: z.array(z.string()), readOnly: z.boolean(), behavior: z.boolean().default(false),
  skipTests: z.boolean().default(false),
});
export type Criteria = z.infer<typeof criteria>;

const review = /^(?:请|麻烦|帮我|先|再|你)?(?:先)?(?:看看|看下|看一下|检查|评审|评价|分析|解释|说明|排查|如何|怎么|为什么|讲讲|what\b|why\b|how\b|explain\b|review\b)|(?:实现得|实现的|做得|改得)?怎么样[?？。]?$|(?:是什么|怎么实现的|是否合理|如何修改|怎么改|有问题吗)[?？。]?$/i;
const action = /修一下|修一修|修复|修好|修正|改好|改掉|改一下|改一改|重构|实现|新增|添加|补上|补齐|删除\s*(?:文件|[\w/-]+\.)|创建\s*文件|创建.{0,16}\.\w+|修改|更新|编辑|改为|改成|写入|新建|生成文件|优化|改进|完善|解决|处理一下|恢复正常|让.{1,40}(?:可用|能用|生效|正常工作)|\b(?:fix|implement|refactor|delete|remove|create|modify|update|add|optimize|resolve|repair|improve)\b/i;
const repair = /修一下|修一修|修复|修好|修正|改好|改掉|解决|异常|错误|算错|故障|失败|没反应|不工作|恢复正常|问题|报错|\b(?:fix|bug|resolve|repair)\b/i;
const optimization = /优化|改进|\b(?:improve|optimize)\b/i;
export function requestsRepair(text: string) {
  return repair.test(withoutPreservation(text));
}
const runTests = /\bnode\s+(?:--experimental-strip-types\s+)?--test(?:\s|$)|(?:运行|执行|通过|修好|跑|重跑|验证|确保|修复).{0,12}(?:测试|用例)|(?:测试|用例).{0,8}(?:失败|通过|修好|跑一遍)|(?<![.\w-])(?:test|unittest|pytest|tests)\b(?![-.]\w)/i;
const noTests = /(?:不要|不必|不用|无需|禁止|先不|别|跳过|不)(?:再)?(?:执行|运行|跑)?(?:任何|所有|单元)?测试|(?:skip|without|do not run|don't run)\s+(?:the\s+)?tests?\b|只用[^。]*文件工具/i;
const noWrites = /(?:不要|不必|不用|无需|禁止|先不|别)(?:再)?(?:修改|改|写|动)(?!测试|用例)|只(?:读|分析|看|解释|检查|排查|给建议)|read.only|do not (?:edit|modify|write)|don't (?:edit|modify|write)/i;

// Local extraction identifies hard constraints and explicit instructions. A word
// occurring inside a question is not itself an instruction to perform that action.
const projectTerms = ['项目','仓库','代码','模块','工程','实现','系统','功能','架构','源码','程序','服务','接口','组件',
  'project','repository','repo','codebase','module','implementation'];
const polite = ['麻烦你','麻烦','请','先','直接','帮我','你来','然后','把','please '];

function directChange(clause: string) {
  let text = clause.trim().toLowerCase();
  for (;;) {
    const prefix = polite.find(p => text.startsWith(p));
    if (!prefix) break;
    text = text.slice(prefix.length).trimStart();
  }
  const imperative = action.exec(text)?.index === 0 ||
    (['把','让'].some(prefix => clause.startsWith(prefix)) && action.test(text)) ||
    (['writeFile','editFile'].some(name => clause.includes(name)) && action.test(text));
  return imperative && !text.endsWith('?') && !text.endsWith('？');
}

export type IntentRoute = { criteria: Criteria; classify: boolean; requested: Criteria };

export function routeIntent(input: string): IntentRoute {
  const goal = input.trim();
  const preference = /^(?:请)?(?:以后|今后|每次|记住|下次|这个项目要求)/.test(goal);
  const actions = withoutPreservation(goal);
  const parts = actions.split(/[,，。；;\n]|然后|并且|接着|再帮我|[再并](?=修|改|解决|优化|执行|运行)|\band then\b/i)
    .map(s => s.trim().replace(/^(?:请|帮我|麻烦|您|你)+/, '')).filter(Boolean);
  const inquiry = /(?:为什么|为啥|如何实现的|刚才.*(?:什么|哪些)|能说说|解释一下|哪些地方变了|能否说明|(?:有什么|有哪些|有啥)(?:可以|值得|需要|可供|可)?(?:优化|改进|完善)(?:的)?(?:点|空间|地方|建议|方向)?[?？!！]*$)/i;
  const rewrite = /(?:这段话|这句话|以下文字|下面这段|这段文案).*(?:改成|改写|翻译|润色)|^(?:翻译|润色|改写)(?:这段|以下|下面)/;
  const asks = (part: string) => review.test(part) || inquiry.test(part) || rewrite.test(part);
  const actionable = parts.filter(p => !asks(p) && !noWrites.test(p));
  const request = actionable.join(' ');
  const change = !preference && !noWrites.test(actions) && action.test(request.replace(/\b[\w/-]+(?:\.[\w-]+)+\b/g, '文件'));
  const reviewOnly = !change && parts.some(asks);
  const checks: Criteria['checks'] = [];
  const skipTests = noTests.test(actions) || /只(?:允许|能)?用[^，。\n]*(?:readFile|editFile|writeFile)(?![a-z])(?![^，。\n]*executeCommand)/i.test(goal);
  if (!preference) {
    if (!skipTests && runTests.test(request)) checks.push('test');
    if (/运行构建|构建通过|编译通过|跑构建|npm run build|修复构建/i.test(request)) checks.push('build');
    if (/类型检查|typecheck|tsc --noEmit/i.test(request)) checks.push('typecheck');
    if (/\blint\b/i.test(request)) checks.push('lint');
  }
  const targets = change ? Array.from(request.matchAll(/(?:修复|修改|编辑|新建|创建|写入|更新|重构|优化|删除|\b(?:edit|modify|create|fix|update|delete|remove))\s*(?:文件\s*)?[\x60"']?(?:\.\/)?([\w/-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|py|go|rs|md|txt|css|html|json|toml|ini|csv|ya?ml|java))\b/gi), match => match[1]!) : [];
  const restricted = noWrites.test(actions) || preservationOnly(goal);
  const project = projectTerms.some(word => goal.toLowerCase().includes(word));
  const question = request.endsWith('？') || request.endsWith('?');
  const directedRepair = checks.length > 0 && targets.length > 0 && !question &&
    actionable.some(part => part.includes('运行') || part.includes('执行'));
  const direct = actionable.some(directChange) || restrictedCommand(request) || directedRepair;
  const uncertain = !direct && (project || question || change);
  // A grammatical request for a repair after a review is an explicit change.
  const separateRequest = parts.some(asks) && actionable.some(part =>
    part.startsWith('能不能') && directChange(part.slice(3, question ? -1 : undefined)));
  const classify = !restricted && !preference && !reviewOnly && !separateRequest && uncertain;
  const readOnly = restricted || (reviewOnly && !checks.length);
  const local: Criteria = { change, checks, targets, readOnly, skipTests,
    behavior: change && (repair.test(goal) || optimization.test(goal)) && !/仅改注释|只改注释|(?:修改|优化|更新|修复)(?:一下)?(?:文档|注释|排版|格式|错别字|README)/i.test(goal) };
  return { criteria: classify ? reviewCriteria(local) : local, classify, requested: local };
}

export function reviewCriteria(local: Criteria): Criteria {
  return { ...local, change: false, checks: [], targets: [], readOnly: true, behavior: false };
}

export function inferCriteria(input: string): Criteria {
  return routeIntent(input).criteria;
}
