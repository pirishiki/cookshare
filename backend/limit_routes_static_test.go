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

// 上限の 429（writeLimit）を返す道の一覧を、go/parser で本体のソースから集めて確かめる（2026-12-01、C-F6 の再レビュー 3 回目の推奨 4）。
// 画面の表（frontend/src/left-hidden-matrix.test.ts の表 2）は、返事の軸の 429 を投稿の道だけに入れ、編集の道には入れない。
// その理由「レシピの編集（PUT /api/recipes/{id}）は上限の確かめを通らない」が、本体を変えても崩れないことを、ここで見張る。
// 画面のテストは Go のソースを字で読まない決まり（frontend/src/source-readers.test.ts）なので、確かめは Go の側に置く。

// limitRoutesInSource は、本体のソース（_test.go 以外）の writeLimit の 2 つ目の引数（道の名前）を全部集める。
// 読める形：文字の値・文字の定数の名前・その + でつないだもの・k.route（markKind の route の値に広げる）。ほかの形は読めないとして返す
func limitRoutesInSource(t *testing.T) (routes []string, unreadable []string) {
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
	// 文字の定数（const 名前 = "…"）と、markKind の route の値（&markKind{route: "…"}）を先に集める
	consts := map[string]string{}
	var markRoutes []string
	for _, af := range parsed {
		ast.Inspect(af, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.GenDecl:
				if x.Tok != token.CONST {
					return true
				}
				for _, sp := range x.Specs {
					vs := sp.(*ast.ValueSpec)
					for i, name := range vs.Names {
						if i < len(vs.Values) {
							if s, ok := strLit(vs.Values[i]); ok {
								consts[name.Name] = s
							}
						}
					}
				}
			case *ast.CompositeLit:
				if id, ok := x.Type.(*ast.Ident); ok && id.Name == "markKind" {
					for _, el := range x.Elts {
						kv, ok := el.(*ast.KeyValueExpr)
						if !ok {
							continue
						}
						if k, ok := kv.Key.(*ast.Ident); ok && k.Name == "route" {
							if s, ok := strLit(kv.Value); ok {
								markRoutes = append(markRoutes, s)
							}
						}
					}
				}
			}
			return true
		})
	}
	// e を、ありうる道の名前の全部に広げる（読めなければ ok=false）
	var expand func(e ast.Expr) ([]string, bool)
	expand = func(e ast.Expr) ([]string, bool) {
		switch x := e.(type) {
		case *ast.BasicLit:
			s, ok := strLit(x)
			return []string{s}, ok
		case *ast.Ident:
			s, ok := consts[x.Name]
			return []string{s}, ok
		case *ast.SelectorExpr:
			// k.route：markKind の route の値のどれか
			if x.Sel.Name == "route" && len(markRoutes) > 0 {
				return markRoutes, true
			}
		case *ast.BinaryExpr:
			if x.Op != token.ADD {
				return nil, false
			}
			l, okL := expand(x.X)
			r, okR := expand(x.Y)
			if !okL || !okR {
				return nil, false
			}
			var out []string
			for _, a := range l {
				for _, b := range r {
					out = append(out, a+b)
				}
			}
			return out, true
		}
		return nil, false
	}
	for _, af := range parsed {
		ast.Inspect(af, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			if id, ok := call.Fun.(*ast.Ident); !ok || id.Name != "writeLimit" || len(call.Args) < 2 {
				return true
			}
			rs, ok := expand(call.Args[1])
			if !ok {
				unreadable = append(unreadable, fset.Position(call.Pos()).String())
				return true
			}
			routes = append(routes, rs...)
			return true
		})
	}
	sort.Strings(routes)
	return routes, unreadable
}

// strLit は、文字の値（"…"）の中身を返す
func strLit(e ast.Expr) (string, bool) {
	b, ok := e.(*ast.BasicLit)
	if !ok || b.Kind != token.STRING {
		return "", false
	}
	s, err := strconv.Unquote(b.Value)
	return s, err == nil
}

// tooManySources は、関数 root から呼ぶ・名前で渡す本体の関数を全部たどり（同じ名前の関数・メソッドは全部たどる＝多めに拾う側）、
// 429 を返しうる所（writeLimit の名前・http.StatusTooManyRequests・整数 429）を「関数名：何」で返す。
// 2026-12-01、C-F6 の再レビュー 4 回目の推奨 7：前は writeLimit の第 2 引数（ログ用の道の名前）だけを見ていて、
// 直接 429 を書く形・別名の writeLimit・ちがう道の名前で書く形を拾えなかった。ここは道の関数そのもの（updateRecipe）から呼ぶ先を全部たどる
func tooManySources(t *testing.T, root string) []string {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	fset := token.NewFileSet()
	funcs := map[string][]*ast.FuncDecl{}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		af, err := parser.ParseFile(fset, f, nil, 0)
		if err != nil {
			t.Fatalf("%s を読めない：%v", f, err)
		}
		for _, d := range af.Decls {
			if fd, ok := d.(*ast.FuncDecl); ok && fd.Body != nil {
				funcs[fd.Name.Name] = append(funcs[fd.Name.Name], fd)
			}
		}
	}
	if len(funcs[root]) == 0 {
		t.Fatalf("道の関数 %s が見つからない（名前を変えたら、ここも直す）", root)
	}
	seen := map[string]bool{}
	var out []string
	var visit func(name string)
	visit = func(name string) {
		if seen[name] {
			return
		}
		seen[name] = true
		for _, fd := range funcs[name] {
			ast.Inspect(fd.Body, func(n ast.Node) bool {
				switch x := n.(type) {
				case *ast.Ident:
					if x.Name == "writeLimit" {
						out = append(out, name+"：writeLimit")
					}
					if _, ok := funcs[x.Name]; ok {
						visit(x.Name)
					}
				case *ast.SelectorExpr:
					if x.Sel.Name == "StatusTooManyRequests" {
						out = append(out, name+"：http.StatusTooManyRequests")
					}
					if _, ok := funcs[x.Sel.Name]; ok {
						visit(x.Sel.Name)
					}
				case *ast.BasicLit:
					if x.Kind == token.INT && x.Value == "429" {
						out = append(out, name+"：429")
					}
				}
				return true
			})
		}
	}
	visit(root)
	sort.Strings(out)
	return out
}

// TestLimitRoutes_EditHandlerReaches429Never は、レシピの編集の道の関数（handler.go の PUT /api/recipes/{id} → updateRecipe）から
// たどれる所に、429 を返しうる所が 1 つもないことを確かめる。「ある」の対：投稿の道の関数（createRecipe）からは、たどれる
func TestLimitRoutes_EditHandlerReaches429Never(t *testing.T) {
	if got := tooManySources(t, "createRecipe"); len(got) == 0 {
		t.Fatalf("対：投稿の道（createRecipe）から 429 を返しうる所が見つからない（たどり方が壊れている）")
	}
	if got := tooManySources(t, "updateRecipe"); len(got) > 0 {
		t.Fatalf("レシピの編集（updateRecipe）から 429 を返しうる所にたどれる。画面の表 2（left-hidden-matrix.test.ts）の編集の返事の軸に 429 を足すこと：%v", got)
	}
}

func TestLimitRoutes_EditNeverReturns429(t *testing.T) {
	routes, unreadable := limitRoutesInSource(t)
	if len(unreadable) > 0 {
		t.Fatalf("writeLimit の道の名前を読めない呼び出し（読める形に直すか、ここの読み方を足す）：%v", unreadable)
	}
	// 集め方が空振りしていないこと（投稿の道は必ず入る）
	has := func(r string) bool {
		for _, x := range routes {
			if x == r {
				return true
			}
		}
		return false
	}
	if !has("POST /api/recipes") {
		t.Fatalf("投稿の道 POST /api/recipes が集まっていない（集め方が壊れている）：%v", routes)
	}
	// 本体：レシピの編集の道は 429 を返さない（画面の表 2 で、編集の返事の軸に 429 を入れない理由）
	if has("PUT /api/recipes/{id}") {
		t.Fatalf("レシピの編集 PUT /api/recipes/{id} が上限の 429 を返すようになった。画面の表 2（left-hidden-matrix.test.ts）の編集の返事の軸に 429 を足すこと：%v", routes)
	}
}
