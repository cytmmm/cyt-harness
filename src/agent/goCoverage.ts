import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { workspacePath } from '../tools/workspace.js';
import type { Target } from './nativeCoverage.js';

type Block = { first: number; startColumn: number; last: number; endColumn: number; executed: boolean };

function parseProfile(data: string) {
  const rows = data.trimEnd().split(/\r?\n/);
  if (!/^mode: (?:set|count|atomic)$/.test(rows.shift() ?? '')) throw new Error('Go 覆盖记录缺少有效模式');
  const files = new Map<string, Block[]>();
  for (const line of rows) {
    const match = /^(.+):(\d+)\.(\d+),(\d+)\.(\d+) (\d+) (\d+)$/.exec(line);
    if (!match) throw new Error('Go 覆盖记录格式无效');
    const [, name, start, startColumn, end, endColumn, statements, count] = match;
    if (Number(start) < 1 || Number(start) > Number(end)) throw new Error('Go 覆盖记录行号无效');
    if (Number(statements) === 0) continue;
    const blocks = files.get(name!) ?? [];
    blocks.push({ first: Number(start), startColumn: Number(startColumn), last: Number(end),
      endColumn: Number(endColumn), executed: Number(count) > 0 });
    files.set(name!, blocks);
  }
  return files;
}

function goModule(root: string) {
  const path = workspacePath('go.mod', root);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
  return /^\s*module\s+(?:"([^"]+)"|([^\s"]+))/m.exec(readFileSync(path, 'utf8'))?.slice(1).find(Boolean);
}

type Position = { Line: number; Column: number };
type Field = { Start: number; End: number; Uses: Position[] | null };

// Go's coverage profile has no blocks for struct declarations. Parse only the
// already authorized text, without importing the user's code or loading modules.
const fieldParser = String.raw`package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
)

type Field struct {
	Start, End int
	Uses       []token.Position
}

func fields(source string) []*Field {
	set := token.NewFileSet()
	file, err := parser.ParseFile(set, "", source, 0)
	if err != nil {
		panic(err)
	}
	pos := func(p token.Pos) token.Position { return set.PositionFor(p, false) }
	result := []*Field{}
	structs := map[*ast.Object]map[string]*Field{}
	for _, decl := range file.Decls {
		types, ok := decl.(*ast.GenDecl)
		if !ok || types.Tok != token.TYPE {
			continue
		}
		for _, spec := range types.Specs {
			named := spec.(*ast.TypeSpec)
			body, ok := named.Type.(*ast.StructType)
			if !ok || named.Name.Obj == nil {
				continue
			}
			members := map[string]*Field{}
			structs[named.Name.Obj] = members
			for _, field := range body.Fields.List {
				span := Field{Start: pos(field.Pos()).Line, End: pos(field.End()).Line}
				if field.Tag != nil || len(field.Names) == 0 || span.Start != span.End {
					result = append(result, &span)
					continue
				}
				for _, name := range field.Names {
					item := span
					result = append(result, &item)
					members[name.Name] = &item
				}
			}
		}
	}
	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Recv == nil || fn.Body == nil {
			continue
		}
		recv := fn.Recv.List[0]
		if len(recv.Names) != 1 || recv.Names[0].Obj == nil {
			continue
		}
		typ := recv.Type
		if ptr, ok := typ.(*ast.StarExpr); ok {
			typ = ptr.X
		}
		id, ok := typ.(*ast.Ident)
		if !ok || structs[id.Obj] == nil {
			continue
		}
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			var expr ast.Expr
			switch node := n.(type) {
			case *ast.FuncLit:
				return false
			case *ast.IfStmt:
				expr = node.Cond
			case *ast.ReturnStmt:
				if len(node.Results) == 1 {
					expr = node.Results[0]
				}
			case *ast.AssignStmt:
				if len(node.Rhs) == 1 {
					expr = node.Rhs[0]
				}
			}
			// Only follow unconditionally evaluated operands, never the RHS of && or ||.
			for {
				switch x := expr.(type) {
				case *ast.UnaryExpr:
					expr = x.X
				case *ast.BinaryExpr:
					expr = x.X
				case *ast.ParenExpr:
					expr = x.X
				case *ast.SelectorExpr:
					obj, ok := x.X.(*ast.Ident)
					member := structs[id.Obj][x.Sel.Name]
					if ok && obj.Obj == recv.Names[0].Obj && member != nil {
						member.Uses = append(member.Uses, pos(x.Sel.Pos()))
					}
					return true
				default:
					return true
				}
			}
		})
	}
	return result
}

func main() {
	var sources []string
	if err := json.NewDecoder(os.Stdin).Decode(&sources); err != nil {
		panic(err)
	}
	output := make([][]*Field, len(sources))
	for i, source := range sources {
		output[i] = fields(source)
	}
	if err := json.NewEncoder(os.Stdout).Encode(output); err != nil {
		panic(err)
	}
}
`;

function parseFields(dir: string, files: Target[]) {
  const result = new Map<string, Field[]>();
  if (!files.length) return result;
  const helper = join(mkdtempSync(join(dir, 'parser-')), 'fields.go');
  writeFileSync(helper, fieldParser, { flag: 'wx' });
  const output = execFileSync('go', ['run', helper], {
    cwd: dir, encoding: 'utf8', timeout: 60_000, input: JSON.stringify(files.map(file => file.text)),
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GOCACHE: join(dir, 'cache'),
      GO111MODULE: 'off', GOWORK: 'off', GOTOOLCHAIN: 'local', GOPROXY: 'off' },
  });
  const groups: Field[][] = JSON.parse(output);
  if (groups.length !== files.length) throw new Error('Go 字段分析缺少文件结果');
  files.forEach((file, index) => result.set(file.path, groups[index]!));
  return result;
}

function contains(block: Block, line: number) {
  return block.first <= line && line <= block.last;
}

function confirmedUse(fields: Field[], line: number, lines: number[], blocks: Block[]) {
  const changed = fields.filter(field => field.Start <= line && line <= field.End);
  return changed.length > 0 && changed.every(field => field.Uses?.some(({ Line, Column }) =>
    lines.includes(Line) && blocks.some(b => b.executed && contains(b, Line) &&
      (Line > b.first || Column >= b.startColumn) && (Line < b.last || Column < b.endColumn))));
}

export function goCoverage(dir: string, root: string, targets: Target[], argv: readonly string[]) {
  const file = 'go.out';
  const out = join(dir, file);
  if (out.includes('"')) throw new Error('Go 覆盖记录的临时路径不支持双引号');
  const profile = targets.length && !argv.some(s => /^-(?:coverprofile|cover=false)(?:=|$)/.test(s));
  const module = profile ? goModule(root) : undefined;
  return {
    file,
    env: {
      GOCACHE: join(dir, 'cache'), GOPATH: join(dir, 'path'),
      ...(profile && module ? { GOFLAGS: '-count=1 -v "-coverprofile=' + out + '"' } : {}),
    },
    matches(data: string) {
      if (!module) return [];
      const files = parseProfile(data);
      const candidates = targets.map(target => {
        const blocks = files.get(module + '/' + posix.normalize(target.path)) ?? [];
        const declarations: number[] = [];
        const lines: number[] = [];
        for (const row of target.changed) {
          if (/^\s*(?:\/\/|[{}]\s*$)/.test(row.text)) continue;
          const hits = blocks.filter(block => contains(block, row.line));
          if (!hits.length) {
            if (!/^\s*(?:package|import|type)\b/.test(row.text) || /\bstruct\s*{\s*[^}\s/]/.test(row.text))
              declarations.push(row.line);
            continue;
          }
          // A hit on one basic block does not prove another branch on this line ran.
          if (hits.some(block => !block.executed)) return;
          lines.push(row.line);
        }
        if (lines.length) return { target, declarations, lines, blocks };
      }).filter(candidate => candidate !== undefined);
      const fields = parseFields(dir, candidates.filter(c => c.declarations.length && /\bstruct\s*{/.test(c.target.text))
        .map(c => c.target));
      return candidates.flatMap(({ target, lines, declarations, blocks }) => {
        const members = fields.get(target.path) ?? [];
        if (!declarations.every(line => confirmedUse(members, line, lines, blocks))) return [];
        return [{ path: target.path, lines }];
      });
    },
  };
}
