import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { executable } from './repo-checks.mjs';

function runtime(command,args) {
  return execFileSync(command,args,{encoding:'utf8',timeout:60_000,
    env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,GOTOOLCHAIN:'local'}}).trim();
}

const python = body => `import unittest
from wrapping import indent

class TestIndent(unittest.TestCase):
    def test_indent(self):
        ${body}
`;
const go = (records, expected) => `package csv
import ("strings"; "testing")
func TestWriter(t *testing.T) {
    var out strings.Builder
    w := NewWriter(&out)
    w.QuoteAll = true
    if err := w.WriteAll(${records}); err != nil { t.Fatal(err) }
    if out.String() != ${JSON.stringify(expected)} { t.Fatalf("unexpected csv %q", out.String()) }
    out.Reset()
    w.QuoteAll = false
    if err := w.WriteAll([][]string{{"a", "", "x,y"}}); err != nil { t.Fatal(err) }
    if out.String() != "a,,\\\"x,y\\\"\\n" { t.Fatalf("default csv %q", out.String()) }
}`;
const ts = body => `import {cacheLabel} from './src/usage.ts';
import assert from 'node:assert/strict';
${body}
`;

export const native = [
  executable({
    id:'repo-cyt', name:'缓存统计异常值', group:'repository', source:'https://github.com/cytmmm/cyt-harness/blob/442e2228ae4c7c250020aa5d05f531e1dda1c5b2/src/usage.ts',
    allowed:['src/usage.ts'], check:['node','--experimental-strip-types','--test','usage.test.mjs'],
    sources:()=>({'src/usage.ts':readFileSync(new URL('../../src/usage.ts',import.meta.url),'utf8')}),
    requirement:'cacheLabel 只对输入量和命中量都是安全整数、输入量为正且命中量在零到输入量之间（含端点）时显示一位小数的百分比，其余返回“缓存 —”。',
    visible:ts("assert.equal(cacheLabel(1,2),'缓存 —'); assert.equal(cacheLabel(20,-1),'缓存 —'); assert.equal(cacheLabel(10,3),'缓存 30.0%');"),
    independent:ts("for(const args of [[1,NaN],[0,0],[3.5,1],[Infinity,0],[5,3.5],[4,-1],[4,5],[2**53,1]])assert.equal(cacheLabel(...args),'缓存 —'); assert.equal(cacheLabel(3,1),'缓存 33.3%');assert.equal(cacheLabel(2,2),'缓存 100.0%'); assert.equal(cacheLabel(7,0),'缓存 0.0%');"),
  }),
  executable({
    id:'repo-python',name:'保留文本首行',group:'repository',source:'https://github.com/python/cpython/blob/main/Lib/textwrap.py',
    allowed:['wrapping.py'],check:['python3','-B','-m','unittest','test_wrap.py'],
    sources() {
      const source = runtime('python3',['-I','-B','-c','import textwrap; print(textwrap.__file__)']);
      return {'wrapping.py':readFileSync(source,'utf8')};
    },
    requirement:'为 indent 函数添加仅限关键字参数 skip_first，默认 False。设为 True 时首行原样保留，其他行仍按 predicate 或默认规则添加前缀，保留换行符。',
    visible:python(String.raw`self.assertEqual(indent("a\nb\n\nc", ">", skip_first=True), "a\n>b\n\n>c")
        self.assertEqual(indent("a\nb", ">"), ">a\n>b")`),
    independent:python(String.raw`self.assertEqual(indent("", ">", skip_first=True), "")
        self.assertEqual(indent("x\r\n\r\nq\r\nx", ">", lambda s: s.startswith("x"), skip_first=True), "x\r\n\r\nq\r\n>x")
        self.assertEqual(indent("a\n", ".", skip_first=True), "a\n")
        with self.assertRaises(TypeError):
            indent("abc", "x", None, True)`),
  }),
  executable({
    id:'repo-go',name:'CSV 全字段加引号',group:'repository',source:'https://github.com/golang/go/tree/master/src/encoding/csv',
    allowed:['writer.go'],check:['go','test','-v','.'],test:'writer_test.go',
    sources() {
      const root = runtime('go',['env','GOROOT']);
      const files = {'go.mod':'module example.org/fixture\n\ngo 1.21\n'};
      for(const file of ['reader.go','writer.go']) files[file]=readFileSync(join(root,'src/encoding/csv',file),'utf8');
      return files;
    },
    requirement:'为 Writer 添加布尔字段 QuoteAll。开启后 CSV 的所有字段包括空字符串都加双引号，保留原有双引号转义和默认行为。',
    visible:go('[][]string{{"a",""}}','"a",""\n'),
    independent:go('[][]string{{"x\\\"y","z,w"},{"foo","bar"}}','"x""y","z,w"\n"foo","bar"\n'),
  }),
];
