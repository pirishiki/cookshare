package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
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

// cgTableTypes は、呼ぶ人が途中で消えるテストの表の行の型（2 つ目の値が差しこみ口の名前）。caller_gone_test.go の cgSpot・follow_test.go の FL11 の spot
var cgTableTypes = map[string]bool{"cgSpot": true, "spot": true}

// cgHookListVars は、差しこみ口の名前の並び（文字の値か文字の定数の []string）として読む変数の名前。
// ログイン（cgLoginHooks）と、前確認の前（cgPrecheckHooks。4-1 の見直しの F4）
var cgHookListVars = map[string]bool{"cgLoginHooks": true, "cgPrecheckHooks": true}

// coveredHooksIn は、テストのファイルが本当に差しこみ口として使う名前だけを集める（再レビュー 3 回目の指摘 2・G25：ファイルの中のどこかの
// 文字の値と比べると、JSON のキーなど別の所の同じ字で偽の合格になったため）。読むのは次の 3 つだけ：
//   - 表の行（[]cgSpot{…}・[]spot{…}）の 2 つ目の値（文字の値か、同じパッケージの文字の定数）
//   - op == "…" の比べ（呼ぶ人が途中で消えるテストの関数〔cgHookFuncPrefixes〕の中の、差しこみ口の関数の中の書き方）
//   - 変数 cgLoginHooks・cgPrecheckHooks の値（cgHookListVars。テストが表の代わりに名前の並びを回すもの）
func coveredHooksIn(t *testing.T, files []string) map[string]bool {
	t.Helper()
	read := func(f string) string {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatalf("%s を読めない：%v", f, err)
		}
		return string(b)
	}
	srcs := map[string]string{}
	for _, f := range files {
		srcs[f] = read(f)
	}
	// 同じパッケージのテストのファイルの文字の定数（flHookPut など）
	var constSrcs []string
	all, _ := filepath.Glob("*_test.go")
	for _, f := range all {
		constSrcs = append(constSrcs, read(f))
	}
	out, problems := cgHooksFromSources(srcs, constSrcs)
	for _, p := range problems {
		t.Error(p)
	}
	return out
}

// cgHookFuncPrefixes は、呼ぶ人が途中で消えるテストの関数の名前の始まり（この関数の中の差しこみ口の op == だけを数える）
var cgHookFuncPrefixes = []string{"TestCallerGone_", "TestFollow_FL11_"}

func cgIsCallerGoneTest(name string) bool {
	for _, p := range cgHookFuncPrefixes {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

// cgHooksFromSources は coveredHooksIn の本体（ソースの文字を受ける純粋な関数。悪い例の表で止まることを確かめる＝再レビュー 4 回目の指摘 4・G28）。
// op == "…" は、呼ぶ人が途中で消えるテストの関数の中の、差しこみ口（X.beforeTxHook = func(op string) {…}）の関数の中だけを読む
// （それ以外の op == は数えない＝再レビュー 4 回目の指摘 3・5 回目の指摘 2）
func cgHooksFromSources(srcs map[string]string, constSrcs []string) (map[string]bool, []string) {
	fset := token.NewFileSet()
	var problems []string
	var parsed []*ast.File
	names := make([]string, 0, len(srcs))
	for name := range srcs {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		af, err := parser.ParseFile(fset, name, srcs[name], 0)
		if err != nil {
			problems = append(problems, name+" を読めない："+err.Error())
			continue
		}
		parsed = append(parsed, af)
	}
	consts := map[string]string{}
	for i, src := range constSrcs {
		af, err := parser.ParseFile(fset, "const"+strconv.Itoa(i)+".go", src, 0)
		if err != nil {
			problems = append(problems, "定数のソースを読めない："+err.Error())
			continue
		}
		for _, d := range af.Decls {
			gd, ok := d.(*ast.GenDecl)
			if !ok || gd.Tok != token.CONST {
				continue
			}
			for _, sp := range gd.Specs {
				vs := sp.(*ast.ValueSpec)
				for i, n := range vs.Names {
					if i < len(vs.Values) {
						if lit, ok := vs.Values[i].(*ast.BasicLit); ok && lit.Kind == token.STRING {
							if s, err := strconv.Unquote(lit.Value); err == nil {
								consts[n.Name] = s
							}
						}
					}
				}
			}
		}
	}
	str := func(e ast.Expr) (string, bool) {
		switch v := e.(type) {
		case *ast.BasicLit:
			if v.Kind != token.STRING {
				return "", false
			}
			s, err := strconv.Unquote(v.Value)
			return s, err == nil
		case *ast.Ident:
			s, ok := consts[v.Name]
			return s, ok
		}
		return "", false
	}
	out := map[string]bool{}
	// 差しこみ口の関数の中の op == "…" だけを数える
	opCompares := func(fn *ast.FuncLit) {
		ast.Inspect(fn.Body, func(n ast.Node) bool {
			if v, ok := n.(*ast.BinaryExpr); ok {
				if x, ok := v.X.(*ast.Ident); ok && v.Op == token.EQL && x.Name == "op" {
					if s, ok := str(v.Y); ok {
						out[s] = true
					}
				}
			}
			return true
		})
	}
	// 差しこみ口の op == は、呼ぶ人が途中で消えるテストの関数（cgHookFuncPrefixes で始まる名前）の中だけを読む。
	// 同じファイルの同時処理のテスト（FL1・FL12・FL13・FL17）も同じ差しこみ口を使うが、そちらは呼ぶ人を消さないので、数えると偽の合格になる（再レビュー 5 回目の指摘 2）
	for _, af := range parsed {
		for _, d := range af.Decls {
			fd, ok := d.(*ast.FuncDecl)
			if !ok || fd.Body == nil || !cgIsCallerGoneTest(fd.Name.Name) {
				continue
			}
			ast.Inspect(fd.Body, func(n ast.Node) bool {
				v, ok := n.(*ast.AssignStmt)
				if !ok {
					return true
				}
				// X.beforeTxHook = func(op string) {…}
				for i, l := range v.Lhs {
					sel, ok := l.(*ast.SelectorExpr)
					if !ok || sel.Sel.Name != "beforeTxHook" || i >= len(v.Rhs) {
						continue
					}
					if fn, ok := v.Rhs[i].(*ast.FuncLit); ok {
						opCompares(fn)
					}
				}
				return true
			})
		}
	}
	for _, af := range parsed {
		ast.Inspect(af, func(n ast.Node) bool {
			switch v := n.(type) {
			case *ast.CompositeLit:
				at, ok := v.Type.(*ast.ArrayType)
				if !ok {
					return true
				}
				elt, ok := at.Elt.(*ast.Ident)
				if !ok || !cgTableTypes[elt.Name] {
					return true
				}
				for _, row := range v.Elts {
					cl, ok := row.(*ast.CompositeLit)
					if !ok || len(cl.Elts) < 2 {
						problems = append(problems, fset.Position(row.Pos()).String()+"："+elt.Name+" の表の行が読めない形")
						continue
					}
					if _, keyed := cl.Elts[1].(*ast.KeyValueExpr); keyed {
						problems = append(problems, fset.Position(cl.Elts[1].Pos()).String()+"："+elt.Name+" の表の行がキー付き（読めない形。位置で並べる）")
						continue
					}
					if s, ok := str(cl.Elts[1]); ok {
						out[s] = true
					} else {
						problems = append(problems, fset.Position(cl.Elts[1].Pos()).String()+"："+elt.Name+" の表の行の差しこみ口の名前が、文字の値でも文字の定数でもない")
					}
				}
			case *ast.ValueSpec:
				for i, nm := range v.Names {
					if !cgHookListVars[nm.Name] || i >= len(v.Values) {
						continue
					}
					if cl, ok := v.Values[i].(*ast.CompositeLit); ok {
						for _, e := range cl.Elts {
							if s, ok := str(e); ok {
								out[s] = true
							}
						}
					}
				}
			}
			return true
		})
	}
	return out, problems
}

// 読み方の部品の悪い例（再レビュー 4 回目の指摘 3・4・G28。わざと壊した入力で、数えない・止まることを確かめる）
func TestCallerGone_HookReaderBadExamples(t *testing.T) {
	const head = "package main\n"
	read := func(src string) (map[string]bool, []string) {
		// 定数は、本物と同じく、表とは別に渡すソース（すべてのテストのファイル）から読む
		return cgHooksFromSources(map[string]string{"x_test.go": head + src}, []string{head + "const hookC = \"cee\"\nconst hookD = \"dee\"\nconst hookL = \"lc\"\n"})
	}
	// 良い例：表の行（文字・定数）・呼ぶ人が途中で消えるテストの差しこみ口の中の op ==（文字・定数）・cgLoginHooks（文字・定数）は数える
	good, p := read(`var rows = []cgSpot{{"名", "aaa", 1}, {"名", hookC, 1}}
var cgLoginHooks = []string{"lg", hookL}
var cgPrecheckHooks = []string{"pre"}
func TestCallerGone_X(a *App) { a.beforeTxHook = func(op string) { if op == "bbb" || op == hookD {} } }
func TestFollow_FL11_X(a *App) { a.beforeTxHook = func(op string) { if op == "eee" {} } }`)
	if len(p) != 0 || len(good) != 8 {
		t.Errorf("良い例：%v・%v", good, p)
	}
	for _, w := range []string{"aaa", "cee", "bbb", "dee", "eee", "lg", "lc", "pre"} {
		if !good[w] {
			t.Errorf("良い例：%q を数えない（%v）", w, good)
		}
	}
	for name, c := range map[string]struct {
		src         string
		wantMissing string
		wantProblem string
	}{
		"JSON のキーの同じ字は数えない":       {`var m = map[string]any{"tip": "x"}`, "tip", ""},
		"差しこみ口の外の op == は数えない":    {`func TestCallerGone_G(op string) bool { return op == "comment" }`, "comment", ""},
		"同時処理のテストの差しこみ口は数えない":     {`func TestFollow_FL1_X(a *App) { a.beforeTxHook = func(op string) { if op == "follow" {} } }`, "follow", ""},
		"名前のちがう手伝いの関数の差しこみ口は数えない": {`func helperX(a *App) { a.beforeTxHook = func(op string) { if op == "helper" {} } }`, "helper", ""},
		"関数の外の差しこみ口は数えない":         {`var h = func(a *App) { a.beforeTxHook = func(op string) { if op == "outer" {} } }`, "outer", ""},
		"型の名前がちがう表は数えない":          {`var rows = []other{{"名", "zzz", 1}}`, "zzz", ""},
		"一覧にない名前の変数の並びは数えない":      {`var otherHooks = []string{"nnn"}`, "nnn", ""},
		"キー付きの行は読めない形で止まる":        {`var rows = []cgSpot{{name: "名", hook: "kkk"}}`, "kkk", "キー付き"},
		"行が複合リテラルでないと止まる":         {`var rows = []cgSpot{mk()}`, "", "読めない形"},
		"名前が文字でも定数でもないと止まる":       {`var rows = []cgSpot{{"名", f(), 1}}`, "", "文字の値でも文字の定数でもない"},
	} {
		got, p := read(c.src)
		if c.wantMissing != "" && got[c.wantMissing] {
			t.Errorf("%s：%q を数えた", name, c.wantMissing)
		}
		if c.wantProblem != "" && !strings.Contains(strings.Join(p, "／"), c.wantProblem) {
			t.Errorf("%s：止まらない（%v）", name, p)
		}
	}
}

func TestCallerGone_EveryHookIsCovered(t *testing.T) {
	hooks, unreadable := hookNamesInSource(t)
	if len(unreadable) > 0 {
		t.Fatalf("runBeforeTxHook の引数を読めない形がある（文字の値か k.op・k.op + \"…\" にする）：%v", unreadable)
	}
	// 数はちょうど（差しこみ口を足し引きしたら、ここも直す。今は 23 か所の呼び出しから 27 の名前：k.op の形の 2 か所が 3 つずつに広がる。
	// 4-1 の見直しの F4 で、前確認の前の edit-precheck・photo-precheck を足した）
	if len(hooks) != 27 {
		t.Errorf("差しこみ口の名前が %d 個（期待 27）：%v", len(hooks), cgSortedNames(hooks))
	}
	covered := coveredHooksIn(t, cgCoverageFiles)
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
