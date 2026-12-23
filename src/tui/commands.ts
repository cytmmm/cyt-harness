export type Option = { value: string; label: string; hint?: string; needsInput?: boolean };

const catalog: [string, string, string?][] = [
  ['model', '切换模型和调度模式'], ['tasks', '任务进度与队友'], ['rules', '偏好与项目规则'],
  ['skills', '可用技能'], ['memory', '查看记忆索引'], ['checkpoint', '保存检查点', '名称'],
  ['resume', '恢复对话', '检查点名称'], ['todo', '查看当前待办'], ['agent', '委派独立任务', '任务说明'],
  ['result', '验收结果、差异、提交或回退'], ['history', '历史记录、检查点与恢复'], ['me', '档案、偏好和经验'],
  ['project', '项目结构、符号调用与变更影响'], ['jobs', '后台任务与 GitHub Actions'],
  ['doctor', '检查模型与工作区配置'], ['version', '查看版本'], ['data', '项目数据与保留期限'],
  ['workflow', '查看可复用流程'], ['stats', '模型用量与成本'], ['profile', '个人和项目档案'],
  ['dna', 'CYT DNA · 个人习惯与项目约定'], ['lessons', '失败记忆与解决办法'], ['parallel', '平行世界 · 比较三个实现'],
  ['timeline', '任务时间轴'], ['blackbox', 'AI 黑匣子 · 执行明细'], ['brief', '每日开工简报'],
  ['echo', '文件回忆'], ['pack', '打包最近任务为工作胶囊', '名称'], ['unpack', '查看或接续胶囊', '名称 [--continue|--apply]'],
  ['buddy', 'ASCII 终端伙伴'],
  ['ls', '浏览工作区目录'], ['read', '读取文件', '文件路径'], ['skill', '查看技能正文', '技能名称'],
  ['write', '新建文件', '文件名 内容'], ['append', '追加文件', '文件名 内容'],
  ['overwrite', '覆盖文件', '文件名 内容'], ['exec', '运行工作区命令', '程序和参数'],
  ['search', '联网搜索', '关键词'], ['fetch', '读取网页正文', '网址'],
  ['http', '请求 HTTP API', '[方法] 网址 [JSON]'], ['grep', '搜索文件内容', '关键词'],
  ...(process.platform === 'darwin' ? [['desktop', '操作 Mac 应用或查看辅助功能权限'] as [string, string]] : []),
  ['permissions', '查看或切换命令权限模式'],
  ['calc', '快速计算', '84 / 4'], ['time', '查询时间'], ['help', '快捷键与命令'], ['exit', '退出会话'],
];
export const builtins: Option[] = catalog.map(([name, label, hint]) => ({
  value: '/' + name, label, hint, needsInput: !!hint,
}));
export const common = ['/result','/history','/project','/me','/model','/jobs','/help','/exit']
  .map(name => builtins.find(item => item.value === name)!);
export const commands = builtins.map(item => item.value);

export function matchOptions(options: Option[], phrase: string) {
  const query = phrase.trim().toLowerCase();
  if (!query) return options;
  function rank(option: Option) {
    const name = option.value.toLowerCase().replace(/^\//, '');
    if (name === query) return 0;
    if (name.startsWith(query)) return 1;
    if (option.label.toLowerCase().includes(query)) return 2;
    if (name.includes(query)) return 3;
    let at = 0;
    for (const ch of name) if (ch === query[at]) at++;
    return at === query.length ? 4 : 5;
  }
  return options.map(item => ({ item, rank: rank(item) })).filter(x => x.rank < 5)
    .sort((a, b) => a.rank - b.rank).map(x => x.item);
}

export function subcommands(line: string, models: Record<string, string>): Option[] {
  const groups: Record<string, [string, string, string?][]> = {
    '/buddy': [['on', '开启伙伴'], ['off', '关闭伙伴'], ['style', '更换外观', 'cat|bot|owl'], ['name', '给伙伴取名', '名字'], ['pet', '摸摸伙伴']],
    '/blackbox': [['replay','逐条回放操作','run-编号 [起始步骤] [倍速]'], ['retry','定位失败并重新规划','run-编号 [工具轮步骤]']],
    '/result': [['show','验证明细'], ['diff','文件差异'], ['undo','回退任务'], ['commit','仅提交当前任务','latest 提交说明']],
    '/history': [['list','时间轴'], ['show','执行记录'], ['resume','接续会话','auto'], ['save','新建检查点','名称'], ['result','交付记录']],
    '/me': [['profile','档案'], ['rules','规则'], ['dna','偏好'], ['lessons','经验']],
    '/jobs': [['list','任务清单'], ['run','后台执行','命令'], ['show','查看输出','编号'], ['wait','等待完成','编号'], ['stop','停止进程','编号'], ['ci','跟进 CI','运行编号']],
    '/timeline': [['compare','比较两个分支','run-编号 run-编号'], ['rewind','恢复文件和对话','run-编号 工具轮步骤']],
    '/dna': [['add','保存个人习惯','偏好'], ['show','查看形成依据','编号'], ['edit','修改规则','编号 新内容'],
      ['disable','停用','编号'], ['enable','启用','编号'], ['delete','删除','编号'], ['export','导出个人档案'], ['import','合并档案','JSON']],
    '/lessons': [['add','保存项目经验','关键词 => 解决办法'], ['save','记录上次工具失败的解决办法','解决办法'], ['search','搜索经验','关键词'], ['find','模型语义检索','问题描述']],
    '/parallel': [['run','并行尝试三种实现','任务'], ['diff','查看方案差异','A/B/C'], ['apply','应用一个方案','A/B/C'], ['discard','丢弃候选方案'], ['merge','合并并验证候选','A B [C]']],
    '/model': [
      ['auto', '按任务自动选择'],
      ...Object.entries(models).map(([name, model]): [string, string] =>
        [['quality','economy','private'].includes(name) ? name : 'custom ' + name, model]),
    ],
    '/desktop': [
      ['status', '检查辅助功能权限'], ['list', '列出运行应用'], ['open', '打开或激活应用', '应用名或 Bundle ID'],
      ['inspect', '查看窗口控件', '应用名或 Bundle ID'], ['click', '点击控件', '应用 target'],
      ['watch', '持续监听微信可见文字', '"当前会话名"'], ['unwatch', '停止微信监听'],
      ['draft', '微信草稿 · 核对后填写', '"当前会话名" "单行文字"'],
      ['setText', '替换输入框内容', '应用 target "文本"'],
    ],
    '/permissions': [['desktop', '查看本项目的桌面授权'], ['reset-desktop', '清除本项目的桌面授权'], ['auto', '低风险自动执行，其余按需授权'], ['strict', '仅允许完整白名单'], ['trusted', '信任项目脚本、构建与测试']],
    '/todo': [['add','添加待办','内容'], ['start','开始任务','序号'], ['done','完成任务','序号'], ['clear','清空待办']],
    '/memory': [['search','搜索记忆','关键词'], ['read','按编号读取','完整编号'], ['save','保存记忆','标题 原文']],
    '/rules': [['list','列出所有规则'], ['add project','添加项目候选','规则内容'], ['add personal','添加个人候选','偏好'],
      ['show','查看规则来源','编号'], ['disable','停用规则','编号'], ['enable','启用规则','编号'], ['edit','编辑规则','编号 内容']],
    '/workflow': [['save','保存为新技能','名称 project 描述'], ['ignore','忽略候选流程']],
    '/data': [['retain', '设置保留期限', '天数'], ['clear auto', '预览自动进度清理'],
      ['clear manual', '预览手动检查点清理'], ['clear results', '预览长输出清理'], ['clear memory', '预览记忆清理']],
    '/resume': [['auto', '恢复最近一次自动进度'], ['latest', '恢复默认手动检查点']],
    '/checkpoint': [['show','查看检查点','名称'], ['restore','恢复对话与文件','名称']],
  };
  const cmd = line.split(' ')[0]!;
  const rest = line.slice(cmd.length + 1).toLowerCase();
  return (groups[cmd] ?? []).filter(([key, label]) => key.startsWith(rest) || label.includes(rest))
    .map(([key, label, hint]) => ({ value: cmd + ' ' + key, label, hint, needsInput: !!hint }));
}
