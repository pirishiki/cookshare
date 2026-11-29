package main

// 標準部品の包み（4-1 全体の見直しのサーバーの F9。チェックリストの B9）：http.ResponseWriter を包む型は、
// 包む前の writer を Unwrap() http.ResponseWriter で返す（返さないと、http.ResponseController の時間切れの延長・Flush などが
// 包みの中まで届かず、黙って効かない。写真の PUT の期限の延長〔extendPhotoDeadlines〕もこれに頼る）。
// 本体の Go のファイル（_test.go 以外）を構文解析で読み、ResponseWriter を持つ構造体に Unwrap があるかを見る。
// 「包む前と同じ動き」（接続を閉じる印・Flusher・二重の WriteHeader）そのものは、包みごとのテスト（logging_test.go の X3 など）が確かめる

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// isResponseWriter は、式が http.ResponseWriter か
func isResponseWriter(e ast.Expr) bool {
	sel, ok := e.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	pkg, ok := sel.X.(*ast.Ident)
	return ok && pkg.Name == "http" && sel.Sel.Name == "ResponseWriter"
}

// wrapperProblems は、ソースの束の中で、http.ResponseWriter を持つ構造体のうち Unwrap() http.ResponseWriter のないものを返す（純粋な関数）。
// wrappers は、見つかった包みの型の名前（0 個で緑にならないよう、呼ぶ側が数を確かめる）
func wrapperProblems(files map[string]string) (wrappers, problems []string, err error) {
	fset := token.NewFileSet()
	has := map[string]bool{}    // 型の名前 → ResponseWriter を持つ
	unwrap := map[string]bool{} // 型の名前 → Unwrap() http.ResponseWriter がある
	names := make([]string, 0, len(files))
	for n := range files {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, name := range names {
		f, perr := parser.ParseFile(fset, name, files[name], 0)
		if perr != nil {
			return nil, nil, perr
		}
		ast.Inspect(f, func(n ast.Node) bool {
			switch d := n.(type) {
			case *ast.TypeSpec:
				st, ok := d.Type.(*ast.StructType)
				if !ok {
					return true
				}
				for _, fl := range st.Fields.List {
					if isResponseWriter(fl.Type) {
						has[d.Name.Name] = true
					}
				}
			case *ast.FuncDecl:
				if d.Recv == nil || d.Name.Name != "Unwrap" || d.Type.Results == nil || len(d.Type.Results.List) != 1 || !isResponseWriter(d.Type.Results.List[0].Type) {
					return true
				}
				recv := d.Recv.List[0].Type
				if star, ok := recv.(*ast.StarExpr); ok {
					recv = star.X
				}
				if id, ok := recv.(*ast.Ident); ok {
					unwrap[id.Name] = true
				}
			}
			return true
		})
	}
	for n := range has {
		wrappers = append(wrappers, n)
		if !unwrap[n] {
			problems = append(problems, n+" は http.ResponseWriter を包むのに、Unwrap() http.ResponseWriter がない")
		}
	}
	sort.Strings(wrappers)
	sort.Strings(problems)
	return wrappers, problems, nil
}

func TestWrappers_ResponseWriterHasUnwrap(t *testing.T) {
	paths, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for _, p := range paths {
		if strings.HasSuffix(p, "_test.go") {
			continue
		}
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		files[p] = string(b)
	}
	wrappers, problems, err := wrapperProblems(files)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range problems {
		t.Error(p)
	}
	// 「ある」の対：今の包みは logWriter（アクセスログ）。見つからなければ、読み方が壊れている
	if strings.Join(wrappers, ",") != "logWriter" {
		t.Errorf("見つかった包み = %v、期待 [logWriter]（包みを足したなら、ここも直す）", wrappers)
	}
}

// 悪い例：Unwrap がない・Unwrap の返す型がちがう・名前つきの欄で包む、は止まる。正しい例は通る
func TestWrappers_ProblemsCatchesBadSources(t *testing.T) {
	cases := []struct {
		name, src string
		probs     int
	}{
		{"埋めこみで Unwrap あり", "package p\nimport \"net/http\"\ntype a struct{ http.ResponseWriter }\nfunc (x *a) Unwrap() http.ResponseWriter { return x.ResponseWriter }\n", 0},
		{"埋めこみで Unwrap なし", "package p\nimport \"net/http\"\ntype a struct{ http.ResponseWriter }\n", 1},
		{"名前つきの欄で Unwrap なし", "package p\nimport \"net/http\"\ntype a struct{ w http.ResponseWriter; n int }\n", 1},
		{"Unwrap の返す型がちがう", "package p\nimport \"net/http\"\ntype a struct{ http.ResponseWriter }\nfunc (x a) Unwrap() error { return nil }\n", 1},
		{"関数の中の型", "package p\nimport \"net/http\"\nfunc f() { type b struct{ http.ResponseWriter }; _ = b{} }\n", 1},
		{"包まない構造体", "package p\ntype c struct{ n int }\n", 0},
	}
	for _, c := range cases {
		_, probs, err := wrapperProblems(map[string]string{"x.go": c.src})
		if err != nil {
			t.Fatalf("%s：%v", c.name, err)
		}
		if len(probs) != c.probs {
			t.Errorf("%s：問題 %v、期待 %d 個", c.name, probs, c.probs)
		}
	}
}
