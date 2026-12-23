import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { executable } from './repo-checks.mjs';

const root = fileURLToPath(new URL('../../',import.meta.url));
const lock = JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8')).packages;

function packageCase(id, name, requirement, visible, independent, recovery=false) {
  const dir = 'node_modules/' + id;
  const entry = lock[dir];
  const header = "const assert=require('node:assert/strict');\nconst api=require('./index.js');\n";
  return executable({
    id:'repo-' + id, group:'repository', name, source:entry.resolved, requirement, recovery,
    visible:header+visible+'\n', independent:header+independent+'\n',
    sources() {
      // Include the package documentation, manifest and licence with the original implementation.
      const path = join(root,dir);
      const files = Object.fromEntries(readdirSync(path).filter(file=>
        /^(?:index\.js|package\.json|(?:licen[cs]e|readme|history)(?:\.md)?)$/i.test(file))
        .map(file=>[file,readFileSync(join(path,file),'utf8')]));
      const manifest = JSON.parse(files['package.json']);
      if (manifest.name !== id || manifest.version !== entry.version || !files['index.js'])
        throw new Error('本地依赖与锁文件不符 · ' + id);
      return files;
    },
  });
}

export const packages = [
  packageCase('bytes','IEC 容量单位',
    'parse 与默认入口都要支持不区分大小写的 KiB、MiB、GiB、TiB、PiB，按 1024 换算，保留原有格式化行为。',
    "assert.equal(api.parse('1.5KiB'),1536); assert.equal(api('2 MIB'),2097152); assert.equal(api(1024),'1KB')",
    "for(const [i,u] of ['KiB','mIb','GiB','tib','PiB'].entries()) assert.equal(api('-0.5 '+u),-0.5*1024**(i+1)); assert.equal(api('2kb'),2048); assert.equal(api.format(2048),'2KB')",true),
  packageCase('ms','双周时间解析',
    '字符串解析支持 fortnight、fortnights 和 fn，均表示十四天，不区分大小写，保留数字格式化。',
    "assert.equal(api('1 fortnight'),1209600000); assert.equal(api('2 fortnights'),2419200000); assert.equal(api('1fn'),1209600000); assert.equal(api(1000),'1s')",
    "assert.equal(api('-0.5 FN'),-604800000); assert.equal(api('0fortnights'),0); assert.equal(api('2 w'),1209600000); assert.equal(api('3 fort'),undefined)"),
  packageCase('range-parser','超长后缀范围',
    '当字节范围的后缀长度大于资源大小，返回完整非空资源。保持零长度后缀、空资源、无效输入及 combine 的语义。',
    "const result=api(10,'bytes=-15'); assert.ok(Array.isArray(result)); assert.deepEqual([...result],[{start:0,end:9}]); assert.equal(api(10,'bytes=-0'),-1); assert.equal(api(0,'bytes=-4'),-1)",
    "const r=api(7,'bytes=1-3,-99',{combine:true});assert.equal(r.type,'bytes');assert.deepEqual([...r],[{start:0,end:6}]);assert.deepEqual([...api(5,'bytes=-2')],[{start:3,end:4}]);assert.equal(api(5,'bytes=-bad'),-2)",true),
  packageCase('content-type','重复参数检测',
    '解析媒体类型时同名参数不区分大小写，遇到重复抛 TypeError，保留引号中的分号和空参数值。',
    "assert.throws(()=>api.parse('text/html; foo=1; Foo=2'),TypeError);assert.equal(api.parse('a/b; key=\"a;b\"').parameters.key,'a;b')",
    "assert.throws(()=>api.parse('a/b; k=\"\"; a=b; K=z'),TypeError); assert.equal(api.parse('a/b; name=\"x;y\"; k=\"\"').parameters.k,'');assert.equal(api.format({type:'a/b',parameters:{x:'1'}}),'a/b; x=1')"),
  packageCase('toidentifier','多种分隔符',
    '空白和短横线都可作为分词符，连续分隔符只产生一个边界，各词首字母大写，保留下划线和原有过滤逻辑。',
    "assert.equal(api('foo-bar\\tfoo'),'FooBarFoo');assert.equal(api('a_b'),'A_b')",
    "assert.equal(api('--red--green\\nblue'),'RedGreenBlue');assert.equal(api('tEsT 123_%'),'TEsT123_');assert.equal(api(''), '')"),
  packageCase('vary','请求头水平制表符',
    '在逗号分隔的字段列表中，水平制表符与普通空格都能作为可选空白。保持字段大小写、去重、非法字段报错和通配符行为。',
    "assert.doesNotThrow(()=>api.append('', 'Origin,\\tAccept\\t'));assert.equal(api.append('', 'Origin,\\tAccept\\t'),'Origin, Accept');assert.equal(api.append('A,\\tB','b'),'A,\\tB')",
    "assert.doesNotThrow(()=>api.append('A','\\tb\\t,\\ta'));assert.equal(api.append('A','\\tb\\t,\\ta'),'A, b');assert.equal(api.append('A','\\t*'),'*');assert.throws(()=>api.append('', 'x\\ty'),TypeError)"),
  packageCase('escape-html','空值渲染',
    'null 和 undefined 渲染为空字符串，数字、布尔值与 HTML 特殊字符保持原有行为。',
    "assert.equal(api(null),'');assert.equal(api(undefined),'');assert.equal(api(0),'0');assert.equal(api('<'),'&lt;')",
    "assert.equal(api(),'');assert.equal(api(false),'false');assert.equal(api('null'),'null');assert.equal(api('a\\'&>'),'a&#39;&amp;&gt;')",true),
];
