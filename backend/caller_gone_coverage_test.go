package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// 呼ぶ人が途中で消える（F8・G7・G14・G17）の網羅を、機械で確かめる（2026-11-29、再レビュー 2 回目の R8・分かれ道 G21）。
// 「書く道を足したのに、呼ぶ人が途中で消えるテストの一覧に足し忘れる」形が、最初のレビューの R3 と再レビュー 1 回目の小さい 6 で 2 回続いたため。
// 本体のソースの runBeforeTxHook の名前（テスト用の差しこみ口）を go/parser で全部集め、
// 呼ぶ人が途中で消えるテスト（caller_gone_test.go・follow_test.go の FL11）が使う名前と、理由つきの除外を足したものと、ちょうど同じかを比べる。
// 道を足して差しこみ口を足したら、ここが落ちる（テストに足すか、除外に理由を書く）。

// cgNotApplicable は、呼ぶ人が途中で消える話が当てはまらない差しこみ口（理由つき）
var cgNotApplicable = map[string]string{
	"register": "登録は札の確認より前の道で、呼ぶ人（ログイン中の人）がまだいない",
}

// cgCoveredIn は、差しこみ口の名前を、呼ぶ人が途中で消えるテストのどのファイルが使うか（ファイルの中の文字の値で確かめる）
var cgCoverageFiles = []string{"caller_gone_test.go", "follow_test.go"}

// hookNamesInSource は、本体のソース（_test.go 以外）の runBeforeTxHook の呼び出しの名前を集める。
// 引数が文字の値ならその名前、k.op・k.op + "-delete" の形なら markKind の op の値から広げる。ほかの形は読めないとして返す
func hookNamesInSource(t *testing.T) (names map[string]bool, unreadable []string) {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	var parsed []*ast.File
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		af, err := parser.ParseFile(fset, f, nil, 0)
		if err != nil {
			t.Fatalf("%s を読めない：%v", f, err)
		}
		parsed = append(parsed, af)
	}
	// markKind の op の値（&markKind{op: "staple", …} の形）
	var ops []string
	for _, af := range parsed {
		ast.Inspect(af, func(n ast.Node) bool {
			cl, ok := n.(*ast.CompositeLit)
			if !ok {
				return true
			}
			if id, ok := cl.Type.(*ast.Ident); !ok || id.Name != "markKind" {
				return true
			}
			for _, el := range cl.Elts {
				kv, ok := el.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				if k, ok := kv.Key.(*ast.Ident); ok && k.Name == "op" {
					if lit, ok := kv.Value.(*ast.BasicLit); ok {
						if s, err := strconv.Unquote(lit.Value); err == nil {
							ops = append(ops, s)
						}
					}
				}
			}
			return true
		})
	}
	if len(ops) == 0 {
		t.Fatalf("markKind の op の値が 1 つも見つからない（読み方が古い）")
	}
	isOp := func(e ast.Expr) bool {
		sel, ok := e.(*ast.SelectorExpr)
		return ok && sel.Sel.Name == "op"
	}
	names = map[string]bool{}
	for _, af := range parsed {
		ast.Inspect(af, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok || len(call.Args) != 1 {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "runBeforeTxHook" {
				return true
			}
			switch a := call.Args[0].(type) {
			case *ast.BasicLit:
				s, err := strconv.Unquote(a.Value)
				if err != nil {
					unreadable = append(unreadable, fset.Position(a.Pos()).String())
					return true
				}
				names[s] = true
			case *ast.SelectorExpr:
				if !isOp(a) {
					unreadable = append(unreadable, fset.Position(a.Pos()).String())
					return true
				}
				for _, op := range ops {
					names[op] = true
				}
			case *ast.BinaryExpr:
				lit, ok := a.Y.(*ast.BasicLit)
				if !ok || a.Op != token.ADD || !isOp(a.X) {
					unreadable = append(unreadable, fset.Position(a.Pos()).String())
					return true
				}
				suffix, err := strconv.Unquote(lit.Value)
				if err != nil {
					unreadable = append(unreadable, fset.Position(a.Pos()).String())
					return true
				}
				for _, op := range ops {
					names[op+suffix] = true
				}
			default:
				unreadable = append(unreadable, fset.Position(call.Args[0].Pos()).String())
			}
			return true
		})
	}
	return names, unreadable
}

// stringLiteralsIn は、テストのファイルの中の文字の値を全部集める
func stringLiteralsIn(t *testing.T, file string) map[string]bool {
	t.Helper()
	af, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
	if err != nil {
		t.Fatalf("%s を読めない：%v", file, err)
	}
	out := map[string]bool{}
	ast.Inspect(af, func(n ast.Node) bool {
		if lit, ok := n.(*ast.BasicLit); ok && lit.Kind == token.STRING {
			if s, err := strconv.Unquote(lit.Value); err == nil {
				out[s] = true
			}
		}
		return true
	})
	return out
}

func TestCallerGone_EveryHookIsCovered(t *testing.T) {
	hooks, unreadable := hookNamesInSource(t)
	if len(unreadable) > 0 {
		t.Fatalf("runBeforeTxHook の引数を読めない形がある（文字の値か k.op・k.op + \"…\" にする）：%v", unreadable)
	}
	// 数はちょうど（差しこみ口を足し引きしたら、ここも直す。今は 21 か所の呼び出しから 25 の名前：k.op の形の 2 か所が 3 つずつに広がる）
	if len(hooks) != 25 {
		t.Errorf("差しこみ口の名前が %d 個（期待 25）：%v", len(hooks), cgSortedNames(hooks))
	}
	covered := map[string]bool{}
	for _, f := range cgCoverageFiles {
		for s := range stringLiteralsIn(t, f) {
			covered[s] = true
		}
	}
	if p := cgCoverageProblems(hooks, covered, cgNotApplicable); len(p) > 0 {
		t.Errorf("呼ぶ人が途中で消えるテスト（%v）の網羅：%v", cgCoverageFiles, p)
	}
}

// cgCoverageProblems は、差しこみ口の名前（hooks）が、テストの使う名前（covered）か除外（na）のどちらかにちょうど入っているかを見る純粋な関数
func cgCoverageProblems(hooks, covered map[string]bool, na map[string]string) []string {
	var out []string
	for _, h := range cgSortedNames(hooks) {
		if _, notApplicableHook := na[h]; notApplicableHook {
			if covered[h] {
				out = append(out, h+"：除外にあるのに、テストでも使っている（どちらか 1 つに）")
			}
			continue
		}
		if !covered[h] {
			out = append(out, h+"：テストにない（テストに足すか、cgNotApplicable に理由を書く）")
		}
	}
	for h := range na {
		if !hooks[h] {
			out = append(out, h+"：除外にあるが、もう差しこみ口にない（除外を消す）")
		}
	}
	sort.Strings(out)
	return out
}

// 検査の部品の悪い例（わざと壊した入力で止まる。チェックリストの共通の手順 3）
func TestCallerGone_CoverageCheckBadExamples(t *testing.T) {
	hooks := map[string]bool{"a": true, "b": true, "reg": true}
	na := map[string]string{"reg": "理由"}
	if p := cgCoverageProblems(hooks, map[string]bool{"a": true, "b": true}, na); len(p) != 0 {
		t.Errorf("良い例で止まった：%v", p)
	}
	for name, c := range map[string]struct {
		hooks, covered map[string]bool
		na             map[string]string
		want           string
	}{
		"テストにない名前":  {hooks, map[string]bool{"a": true}, na, "b：テストにない"},
		"除外が古い":     {map[string]bool{"a": true, "b": true}, map[string]bool{"a": true, "b": true}, na, "reg：除外にあるが、もう差しこみ口にない"},
		"除外とテストの両方": {hooks, map[string]bool{"a": true, "b": true, "reg": true}, na, "reg：除外にあるのに、テストでも使っている"},
	} {
		p := cgCoverageProblems(c.hooks, c.covered, c.na)
		if !strings.Contains(strings.Join(p, "／"), c.want) {
			t.Errorf("%s：止まらない（%v）", name, p)
		}
	}
}

func cgSortedNames(m map[string]bool) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
