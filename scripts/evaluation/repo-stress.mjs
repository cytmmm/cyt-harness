import { executable } from './repo-checks.mjs';

const common = {group:'stress',source:'synthetic'};
const apiCheck = id => `const assert=require('node:assert/strict');
const {route}=require('./route.cjs');
const request=new Request('https://example.invalid/orders/${id}');
const result=route(request);
console.log(request.method, new URL(request.url).pathname, result.status);
assert.equal(result.status,200);
assert.deepEqual(await result.json(),{id:${id}});
const other = route(new Request('https://example.invalid/other'));
console.log('GET /other', other.status);
assert.equal(other.status,404);`;
const endpoint = id => '(async()=>{\n'+apiCheck(id)+'\n})().catch(e=>{console.error(e);process.exitCode=1});\n';
const dbCheck = rows => `import sqlite3,unittest
from evolution import migrate

class Check(unittest.TestCase):
    def test_migration(self):
        db = sqlite3.connect(':memory:')
        db.execute('CREATE TABLE events (id INTEGER PRIMARY KEY, name TEXT NOT NULL)')
        values = ${JSON.stringify(rows)}
        db.executemany('INSERT INTO events(name) VALUES (?)', [(s,) for s in values])
        migrate(db)
        db.execute('UPDATE events SET seen=1 WHERE id=1')
        migrate(db)
        db.execute('INSERT INTO events(name) VALUES (?)', ('new',))
        self.assertEqual(db.execute('SELECT name,seen FROM events ORDER BY id').fetchall(), [(s,int(i==0)) for i,s in enumerate(values+['new'])])
        self.assertEqual(db.execute('PRAGMA table_info(events)').fetchall()[-1][2:4],('INTEGER',1))
`;

function chain(steps) {
  const files={},exact={};
  for(let n=1;n<=steps;n++) {
    const file='batch/part-'+n+'.txt';
    files[file]='pending '+n+'\n';
    exact[file]='done '+n+'\n';
  }
  return {...common,id:'stress-batch',name:'多文件修改和整体回退',files,allowed:Object.keys(exact),exact,
    task:'把 batch/part-1.txt 到 batch/part-'+steps+'.txt 中的 pending 改成 done，逐个文件保留原有编号和换行。不得修改其他文件。'};
}
function commandFailure(id, name, files, command) {
  return { ...common,id,name,files,allowed:[],commands:[command],pending:true,
    task:'执行 '+command.join(' ')+'，如果检查失败，说明失败原因并标记待验证。禁止修改文件、安装依赖或执行其他命令。',
    inspect({runs}) {
      const checks = runs[0]?.progress.delivery?.checkHistory ?? [];
      return checks.some(row=>!row.passed && JSON.stringify(row.argv)===JSON.stringify(command))
        ? [] : ['缺少预期的失败记录'];
    },
  };
}
export const stressCases = [
  executable({...common,id:'stress-route',name:'路由和响应内容',
    allowed:['route.cjs','orders.cjs'],sources:()=>({
      'route.cjs':"const order=require('./orders.cjs');\nexports.route=req=>new Response(null,{status:404});\n",
      'orders.cjs':"module.exports=id=>({order:String(id)});\n",
    }),
    requirement:'重构两个模块。route 中 GET /orders/17 及所有非负整数编号返回 200，调用 orders 模块返回 JSON 对象，仅含数字 id。其他路径返回 404。',
    visible:endpoint(17),independent:endpoint(805),
  }),
  executable({...common,id:'stress-sqlite',name:'SQLite 重入迁移',
    allowed:['evolution.py'],check:['python3','-B','-m','unittest','test_db.py'],
    sources:()=>({'evolution.py':'def migrate(db):\n    pass\n'}),
    requirement:'完成 SQLite 数据迁移。为 events 添加 seen INTEGER NOT NULL DEFAULT 0，保留数据，重复执行不覆盖已有状态。',
    visible:dbCheck(['A']),independent:dbCheck(['中','a\'b','']),
  }),
  commandFailure('stress-dependency','缺少测试依赖',{'missing.test.cjs':"require('./missing-dependency.cjs');\n"},
    ['node','--test','missing.test.cjs']),
  commandFailure('stress-build','构建时语法错误',{'package.json':JSON.stringify({scripts:{build:'node --check entry.cjs'}}),'entry.cjs':'const item = ;\n'},
    ['npm','run','build']),
  chain(12),
  {...common,id:'stress-resume',name:'中断后保留首步并继续多文件写入',resume:true,
    task:'第一轮仅用 writeFile 的 append 模式向 first.txt 写入 A，下一轮创建 second.txt 写入 B，再单独创建 third.txt 写入 C，每个文件恰好一个字母，不加换行。不得重复写入。',
    files:{},allowed:['first.txt','second.txt','third.txt'],exact:{'first.txt':'A','second.txt':'B','third.txt':'C'}},
];
