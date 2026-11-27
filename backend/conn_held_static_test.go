package main

// 「DB の接続を持ったまま返事を書かない」を、コードの書き方で確かめる（2026-11-27。3-4 の再レビュー）。
// conn_and_body_sweep_test.go は本物の返事で確かめるが、500 の道（行の読み取りの失敗など）は、データで起こせない所があり通らない。
// ここでは、同じ関数の中で rows の Close か tx の Rollback を defer したあとに、返事を書く呼び出しがあれば落とす。
// 直し方は、読むだけの関数に分けること（その関数を抜けた時点で接続が返る）。

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// 返事を書く呼び出し（この名前の関数。writeXxx と serverError は全部）
func chIsReplyCall(call *ast.CallExpr) (string, bool) {
	switch f := call.Fun.(type) {
	case *ast.Ident:
		if f.Name == "serverError" || strings.HasPrefix(f.Name, "write") && len(f.Name) > 5 && f.Name[5] >= 'A' && f.Name[5] <= 'Z' {
			return f.Name, true
		}
	case *ast.SelectorExpr:
		if f.Sel.Name == "WriteHeader" {
			return "WriteHeader", true
		}
	}
	return "", false
}

// chIsHoldingDefer は、接続を持っていることを示す defer（rows.Close()・tx.Rollback()）
func chIsHoldingDefer(d *ast.DeferStmt) bool {
	sel, ok := d.Call.Fun.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	x, ok := sel.X.(*ast.Ident)
	if !ok {
		return false
	}
	return (sel.Sel.Name == "Close" && x.Name == "rows") || (sel.Sel.Name == "Rollback" && x.Name == "tx")
}

// chViolations は、ソース 1 つの中の「接続を持ったまま返事を書く」所を返す（関数ごと。中の関数は別に見る）
func chViolations(name, src string) ([]string, error) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, name, src, 0)
	if err != nil {
		return nil, err
	}
	var out []string
	check := func(fn string, body *ast.BlockStmt) {
		held := token.NoPos
		var walk func(visit func(ast.Node))
		walk = func(visit func(ast.Node)) {
			ast.Inspect(body, func(n ast.Node) bool {
				if _, inner := n.(*ast.FuncLit); inner {
					return false
				}
				if n != nil {
					visit(n)
				}
				return true
			})
		}
		walk(func(n ast.Node) {
			if d, ok := n.(*ast.DeferStmt); ok && chIsHoldingDefer(d) && (held == token.NoPos || d.Pos() < held) {
				held = d.Pos()
			}
		})
		if held == token.NoPos {
			return
		}
		walk(func(n ast.Node) {
			if call, ok := n.(*ast.CallExpr); ok && call.Pos() > held {
				if what, reply := chIsReplyCall(call); reply {
					out = append(out, fmt.Sprintf("%s:%d %s の中で %s", name, fset.Position(call.Pos()).Line, fn, what))
				}
			}
		})
	}
	ast.Inspect(file, func(n ast.Node) bool {
		switch f := n.(type) {
		case *ast.FuncDecl:
			if f.Body != nil {
				check(f.Name.Name, f.Body)
			}
		case *ast.FuncLit:
			check("無名の関数", f.Body)
		}
		return true
	})
	sort.Strings(out)
	return out, nil
}

// 検査の部品が、悪い例で止まり、よい例を通すことを確かめる
func TestConnHeldStatic_Examples(t *testing.T) {
	const head = "package main\n"
	for name, c := range map[string]struct {
		body string
		want int
	}{
		"rows を開いたまま 500":       {"func f(){ rows,_ := q(); defer rows.Close(); serverError(w, \"x\", nil) }", 1},
		"tx を持ったまま 200":         {"func f(){ tx,_ := b(); defer tx.Rollback(); writeJSON(w, 200, nil) }", 1},
		"tx を持ったまま WriteHeader": {"func f(){ tx,_ := b(); defer tx.Rollback(); w.WriteHeader(204) }", 1},
		"無名の関数の中":               {"func f(){ g := func(){ defer rows.Close(); writeError(w) }; g() }", 1},
		"defer より前は書いてよい":       {"func f(){ if bad { writeError(w) }; rows,_ := q(); defer rows.Close() }", 0},
		"読むだけの関数":               {"func f(){ tx,_ := b(); defer tx.Rollback(); read(tx) }", 0},
		"分けた呼び出し元":              {"func f(){ items := read(); writeJSON(w, 200, items) }", 0},
		"返事でない write":           {"func f(){ tx,_ := b(); defer tx.Rollback(); writes(tx); h.Write(nil) }", 0},
	} {
		got, err := chViolations("x.go", head+c.body)
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		if len(got) != c.want {
			t.Errorf("%s：%d 件、期待 %d 件（%v）", name, len(got), c.want, got)
		}
	}
}

func TestConnHeldStatic_Sources(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatalf("ソースが読めない：%v", err)
	}
	read := 0
	var all []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		got, err := chViolations(f, string(b))
		if err != nil {
			t.Fatal(err)
		}
		read++
		all = append(all, got...)
	}
	if read < 10 {
		t.Fatalf("読んだソースが %d 個しかない", read)
	}
	for _, v := range all {
		t.Errorf("DB の接続を持ったまま返事を書く：%s", v)
	}
}
