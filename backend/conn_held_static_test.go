package main

// 「DB の接続を持ったまま、返事もログも書かない」を、コードの形で確かめる（2026-11-27。3-4 の再レビューで作り直した）。
// conn_and_body_sweep_test.go は本物の返事で確かめるが、500 の道（行の読み取りの失敗など）は、データで起こせない所があり通らない。
// 接続は 1 本なので、返事やログの行き先が詰まると、ほかの要求が全部待つ。
//
// 決まり（この決まりの本体はここだけ）：**接続を持つ関数**（Query・QueryContext・Begin・BeginTx・Conn を呼ぶ関数〔中の無名の関数も含む〕と、
// *sql.Tx・*sql.Rows・*sql.Conn・queryer を引数に受ける関数）は、
//   1. http.ResponseWriter を引数に持たない（返事の部品はどれも w がないと呼べないので、部品の名前を並べなくてよい）
//   2. ログを書かない
// 直し方は、読むだけの関数に分け、返事とログは、その関数を抜けて（接続が返って）から呼び出し元で書くこと。
//
// 前の形（返事の部品の名前と、変数名 rows・tx の defer を探す）は、一覧にない書き方（http.Error・別の名前の変数・defer のない Close など）を
// 通したので、やめた。
// この検査が見ないもの：QueryRow・Exec だけの関数（QueryRow は Scan で接続が返る）・w を引数に取らずに中でログを書く別の関数を、
// 接続を持つ関数から呼ぶ形・構造体の欄やパッケージの変数に置いた w。

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// 接続を持ち始める呼び出し。引数が 1 つ以上のものだけ（r.URL.Query() は引数がない）。Begin は引数がなくても数える
var chHoldingCalls = map[string]bool{"Query": true, "QueryContext": true, "Begin": true, "BeginTx": true, "Conn": true}

// 引数に受けたら、接続を持っているとみなす型
var chHoldingTypes = map[string]bool{"*sql.Tx": true, "*sql.Rows": true, "*sql.Conn": true, "queryer": true}

// ログを書く呼び出しの名前（引数が 1 つ以上のものだけ。err.Error() は引数がない）。reqLogger は w がないと呼べないが、念のため名前でも止める
var chLogNames = map[string]bool{
	"Error": true, "Warn": true, "Info": true, "Debug": true, "Log": true, "LogAttrs": true,
	"ErrorContext": true, "WarnContext": true, "InfoContext": true, "DebugContext": true,
	"Print": true, "Printf": true, "Println": true,
}

func chIsHolding(params *ast.FieldList, body *ast.BlockStmt) bool {
	for _, p := range params.List {
		if chHoldingTypes[types.ExprString(p.Type)] {
			return true
		}
	}
	holding := false
	ast.Inspect(body, func(n ast.Node) bool {
		if call, ok := n.(*ast.CallExpr); ok {
			if sel, ok := call.Fun.(*ast.SelectorExpr); ok && chHoldingCalls[sel.Sel.Name] &&
				(len(call.Args) > 0 || sel.Sel.Name == "Begin") {
				holding = true
			}
		}
		return true
	})
	return holding
}

// chViolations は、ソース 1 つの中の決まりの破りと、接続を持つ関数の数を返す
func chViolations(name, src string) (out []string, holders int, err error) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, name, src, 0)
	if err != nil {
		return nil, 0, err
	}
	add := func(pos token.Pos, fn, what string) {
		out = append(out, fmt.Sprintf("%s:%d %s %s", name, fset.Position(pos).Line, fn, what))
	}
	for _, d := range file.Decls {
		f, ok := d.(*ast.FuncDecl)
		if !ok || f.Body == nil || !chIsHolding(f.Type.Params, f.Body) {
			continue
		}
		holders++
		// 引数と、中の無名の関数の型の両方を見る
		ast.Inspect(f, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.FuncType:
				for _, p := range x.Params.List {
					if types.ExprString(p.Type) == "http.ResponseWriter" {
						add(p.Pos(), f.Name.Name, "が接続を持つのに http.ResponseWriter を受ける")
					}
				}
			case *ast.CallExpr:
				switch fun := x.Fun.(type) {
				case *ast.SelectorExpr:
					if chLogNames[fun.Sel.Name] && len(x.Args) > 0 {
						add(x.Pos(), f.Name.Name, "が接続を持つ関数の中でログ（"+types.ExprString(fun)+"）")
					}
				case *ast.Ident:
					if fun.Name == "reqLogger" {
						add(x.Pos(), f.Name.Name, "が接続を持つ関数の中でログ（reqLogger）")
					}
				}
			}
			return true
		})
	}
	sort.Strings(out)
	return out, holders, nil
}

// 検査の部品が、悪い例で止まり、よい例を通すことを確かめる
func TestConnHeldStatic_Examples(t *testing.T) {
	const head = "package main\n"
	const w = "w http.ResponseWriter"
	for name, c := range map[string]struct {
		body string
		bad  bool
	}{
		"rows を開いたまま返事":         {"func f(" + w + "){ rows,_ := db.Query(\"q\"); defer rows.Close(); serverError(w, \"x\", nil) }", true},
		"defer のない Close":       {"func f(" + w + "){ rows,_ := db.Query(\"q\"); http.Error(w, \"x\", 500); rows.Close() }", true},
		"別の名前の変数":               {"func f(" + w + "){ t,_ := db.Begin(); defer t.Rollback(); w.Write(nil) }", true},
		"w を渡す別の名前の関数":          {"func (a *A) f(" + w + "){ tx,_ := a.db.Begin(); defer tx.Rollback(); a.requireUser(w, nil) }", true},
		"defer がクロージャ":          {"func f(" + w + "){ tx,_ := db.Begin(); defer func(){ tx.Rollback() }(); pe.write(w) }", true},
		"中の無名の関数が接続を持つ":         {"func f(" + w + "){ g := func(){ tx,_ := db.Begin(); _ = tx }; g(); writeJSON(w, 200, nil) }", true},
		"中の無名の関数が w を受ける":       {"func f(){ tx,_ := db.Begin(); g := func(" + w + "){}; _, _ = tx, g }", true},
		"rows を引数で受けて返事":        {"func f(" + w + ", rs *sql.Rows){ json.NewEncoder(w).Encode(1) }", true},
		"tx を引数で受けて返事":          {"func f(" + w + ", t *sql.Tx){ methodNotAllowed(w, \"GET\") }", true},
		"queryer を引数で受けて返事":     {"func f(" + w + ", q queryer){}", true},
		"接続を持ったまま slog":         {"func f(){ tx,_ := db.Begin(); defer tx.Rollback(); slog.Error(\"x\") }", true},
		"接続を持ったまま logger":       {"func f(t *sql.Tx){ logger.Warn(\"x\") }", true},
		"接続を持ったまま log.Printf":   {"func f(t *sql.Tx){ log.Printf(\"x\") }", true},
		"QueryContext":          {"func f(" + w + "){ c.QueryContext(ctx, \"q\") }", true},
		"Conn":                  {"func f(" + w + "){ db.Conn(ctx) }", true},
		"読むだけの関数":               {"func f() error { tx,err := db.Begin(); if err != nil { return fmt.Errorf(\"x %s\", err.Error()) }; defer tx.Rollback(); return read(tx) }", false},
		"分けた呼び出し元":              {"func f(" + w + "){ items := read(); writeJSON(w, 200, items); slog.Error(\"x\") }", false},
		"URL の Query は DB ではない": {"func f(" + w + ", r *http.Request){ v := r.URL.Query(); writeJSON(w, 200, v) }", false},
		"QueryRow だけ（Scan で返る）": {"func f(" + w + "){ _ = db.QueryRow(\"q\").Scan(); writeJSON(w, 200, nil) }", false},
	} {
		got, _, err := chViolations("x.go", head+c.body)
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		if (len(got) > 0) != c.bad {
			t.Errorf("%s：落ちるべきか %v、結果 %v", name, c.bad, got)
		}
	}
}

// 読むソースの数と、接続を持つと判定した関数の数。**ちょうど**で比べる（少なくなっても緑、にしない。
// 判定が壊れて 1 つも見つけなくなる形と、ファイルを読み落とす形を止める）。足したり減らしたりしたら、数を直す
const (
	chWantFiles   = 27
	chWantHolders = 63
)

func TestConnHeldStatic_Sources(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatalf("ソースが読めない：%v", err)
	}
	read, holders := 0, 0
	var all []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		got, n, err := chViolations(f, string(b))
		if err != nil {
			t.Fatal(err)
		}
		read++
		holders += n
		all = append(all, got...)
	}
	if read != chWantFiles || holders != chWantHolders {
		t.Errorf("読んだソース %d 個（期待 %d）・接続を持つ関数 %d 個（期待 %d）", read, chWantFiles, holders, chWantHolders)
	}
	for _, v := range all {
		t.Errorf("接続を持つ関数の決まりの破り：%s", v)
	}
}
