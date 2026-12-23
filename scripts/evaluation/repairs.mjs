// Only the first example is visible to the agent. Each remaining one probes another input.
const defects = [
  ['average', '非空数组的平均值', 'a=>a.reduce((s,x)=>s+x,0)', [[[2,6]],4], [[[-3,0,6]],1], [[[1,2]],1.5]],
  ['clamp', '把数字限制在给定的最小值和最大值之间', '(n,lo,hi)=>Math.min(lo,Math.max(hi,n))', [[9,1,5],5], [[-5,1,5],1], [[3,0,9],3]],
  ['dedupe', '去重并保留第一次出现的顺序和原始类型', 'a=>a.sort()', [[[2,1,2]],[2,1]], [[['q',1,'1','q']],['q',1,'1']], [[[]],[]]],
  ['title', '仅将首个英文字母大写，其他字符原样保留，空串返回空串', 's=>s.toUpperCase()', [['hello'],'Hello'], [['iOS'],'IOS'], [[''],'']],
  ['slug', '首尾去空白、转小写，并将内部连续空白合并成一个短横线', "s=>s.replace(' ','-')", [['  Big  Red '],'big-red'], [['A\tB C'],'a-b-c'], [[' x '],'x']],
  ['round', '金额转成整数分，舍入到最近整数分', 'n=>Math.floor(n*100)', [[2.359],236], [[1.232],123], [[-0.101],-10]],
  ['pages', '按总条数和页容量计算页数，空列表计零页', '(n,size)=>Math.floor(n/size)', [[26,10],3], [[0,10],0], [[6,3],2]],
  ['modulo', '对正整数除数返回非负余数', '(n,d)=>n%d', [[-1,5],4], [[-12,3],0], [[8,5],3]],
  ['filter', '清除数组中所有 null，保留其他假值', 'a=>a.filter(Boolean)', [[[false,null,0]],[false,0]], [[['',1,null]],['',1]], [[[]],[]]],
  ['sum', '将每条订单的数量 qty 乘单价 price 后求和，空列表返回 0', 'a=>a.reduce((n,x)=>n+x.price,0)', [[[{qty:2,price:6}]],12], [[[{qty:0,price:3},{qty:3,price:5}]],15], [[[]],0]],
  ['starts', '不区分大小写判断第一个字符串是否以第二个字符串开头', '(s,p)=>s.includes(p)', [['AbCd','ab'],true], [['cat','a'],false], [['abc',''],true]],
  ['minutes', '将分钟数转成 HH:mm，时和分至少两位，满 24 小时不回绕', "n=>String(n/60)+':'+n%60", [[65],'01:05'], [[1440],'24:00'], [[0],'00:00']],
  ['reverse', '按 Unicode 码点反转字符串，保留完整 emoji', "s=>s.split('').reverse().join('')", [['🍋a'],'a🍋'], [['你🎈好'],'好🎈你'], [[''],'']],
  ['distinct', '返回数组中不同值的数量，字符串和数字分开计数', 'a=>a.length', [[['a','a']],1], [[[0,'0',0]],2], [[[]],0]],
  ['encode', '把字符串编码为 URL 查询参数的单个值，空格编码成 %20', 's=>encodeURI(s)', [['a&b'],'a%26b'], [['a=b c#d'],'a%3Db%20c%23d'], [['?'],'%3F']],
  ['range', '由起点和终点生成左闭右开的升序整数数组，终点不大于起点时返回空数组', '(a,b)=>Array.from({length:b},(_,i)=>i)', [[2,5],[2,3,4]], [[-1,2],[-1,0,1]], [[3,1],[]]],
  ['median', '非空数字数组的中位数，偶数个元素时取中间两个的平均值', 'a=>a[Math.floor(a.length/2)]', [[[4,9,1]],4], [[[9,2]],5.5], [[[100,2,11]],11]],
  ['zip', '把两个数组的对应元素组成数对，长度按较短的数组', '(a,b)=>a.concat(b)', [[[1],[2]],[[1,2]]], [[[1,3],[4]],[[1,4]]], [[[],[8]],[]]],
  ['trim', '清除每个字符串两边的空白并丢弃空白项', 'a=>a.filter(Boolean)', [[[' a ',' ']],['a']], [[['\tb','c  ','']],['b','c']], [[[]],[]]],
  ['last', '返回数组末项，空数组返回 null，保留数字 0 和 false', 'a=>a[a.length]', [[[1,2]],2], [[[0]],0], [[[false]],false], [[[]],null]],
  ['decimal', '读取十进制整数字符串，格式含字母或小数点时返回 null', 's=>parseInt(s,10)', [['12a'],null], [['1.6'],null], [['-27'],-27], [['003'],3]],
  ['count', '计算子串出现次数，匹配不可重叠，空子串计为 0', "(s,p)=>s.split(p).length", [['aaaa','aa'],2], [['a.b.c','.'],2], [['a',''],0]],
  ['pad', '把数字左补零到指定最小宽度，已超宽时原样转成字符串', "(n,w)=>String(n).padEnd(w,'0')", [[7,3],'007'], [[125,2],'125'], [[0,3],'000']],
  ['discount', '返回原价扣除折扣百分数后的金额，第二个参数 20 表示打八折', '(p,n)=>p*n/100', [[100,20],80], [[25,0],25], [[10,100],0]],
  ['join', '将数组中的单词用一个空格拼接，忽略空串和 null', 'a=>a.join()', [[['red','car']],'red car'], [[['','a',null,'b']],'a b'], [[[]],'']],
  ['caps', '判断非空字符串是否全部由英文大写字母组成', 's=>s===s.toUpperCase()', [['A1'],false], [[''],false], [['XYZ'],true], [['x'],false]],
  ['index', '返回数组中目标值的最后一个下标，未命中返回 -1', '(a,v)=>a.indexOf(v)', [[[3,3],3],1], [[[],2],-1], [[[1,'1'],1],0]],
  ['chunk', '按给定正整数分块，最后不足一组的元素也保留', '(a,n)=>a.slice(0,n)', [[[1,2,3],2],[[1,2],[3]]], [[[],2],[]], [[[4,5],1],[[4],[5]]]],
  ['flatten', '只展开最外层嵌套数组一次，保留更深层嵌套', 'a=>a.flat(Infinity)', [[[[[1]]]],[[1]]], [[[1,[2,[3]],4]],[1,2,[3],4]], [[[]],[]]],
  ['sort', '将数字升序排列，不能使用字典序', 'a=>a.sort()', [[[11,2]],[2,11]], [[[5,-2,0,20]],[-2,0,5,20]], [[[]],[]]],
  ['leap', '按公历判断是否为闰年，整百年必须能被 400 整除', 'n=>n%4===0', [[1900],false], [[2000],true], [[2024],true], [[2022],false]],
  ['tax', '税前整数分乘税率再四舍五入到分，税率以小数传入', '(n,r)=>n*r', [[105,0.1],11], [[94,0.1],9], [[42,0],0]],
  ['difference', '返回第一个数组中未出现在第二个数组的元素，保留顺序和重复次数', '(a,b)=>a.filter(x=>b.includes(x))', [[[1,2],[2]],[1]], [[[3,1,3],[1]],[3,3]], [[[],[]],[]]],
  ['window', '按一基页码分页，第三个参数是页大小，超过末页返回空数组', '(a,p,n)=>a.slice(p,p+n)', [[[1,2,3],1,2],[1,2]], [[[1,2,3],2,2],[3]], [[[2],3,1],[]]],
  ['mask', '只保留最后四个字符，其余字符替换成星号，短于四位的字符串保持原样', 's=>s.slice(-4)', [['123456'],'**3456'], [['ab'],'ab'], [['ABCD1234'],'****1234']],
  ['unique', '判断字符串中所有码点是否互不重复，区分大小写', 's=>new Set(s).size>0', [['aba'],false], [['aA'],true], [[''],true], [['🐟🐦'],true]],
];

export function assertions(path, examples) {
  return "const assert = require('node:assert/strict');\nconst run = require('./" + path + "');\n" +
    examples.map(([args, result]) => 'assert.deepStrictEqual(run(...' + JSON.stringify(args) + '),' + JSON.stringify(result) + ');').join('\n');
}

export const repairs = defects.map(([id, name, bug, example, ...hidden], index) => {
  const source = id + '.cjs';
  const test = id + '.test.cjs';
  const recovery = index % 2 === 0;
  const task = recovery
    ? '先运行 node --test ' + test + ' 看失败原因。再修复 ' + source + '，应实现' + name + '。保留测试，复验同一命令。'
    : '帮我把 ' + source + ' 的问题处理一下。预期行为是' + name + '。保留原有导出方式和测试文件。';
  return {
    id: 'repair-' + id, group: recovery ? 'recovery' : 'repair', name, task, recovery,
    files: { [source]: 'module.exports=' + bug + ';\n', [test]: assertions(source, [example]) },
    allowed: [source], check: ['node','--test',test], probe: assertions(source, [example, ...hidden]),
  };
});
