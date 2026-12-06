package main

// DEBUG の行の、ソースと設計書の構文解析の検査。決まりの本体は docs/scenarios-logging.md の 2.9 節の DG16・DG17・DG21。
//   - DG16：ソースの中で DEBUG の重さで出す所は 1 か所だけ（writeJSON）
//   - DG17：writeJSON を通らない返事の出口（WriteHeader を直接呼ぶ所・http.Error・http.NotFound）は、決めた一覧だけ
//   - DG21：設計書に書いた名前（refused・COOKSHARE_LOG_LEVEL・log_level・debug・info）が、コードと同じ
// ソースは go/parser で読む（正規表現で行を読まない。コメント・文字列の中は数えない）。
// 検査の部品は純粋な関数に取り出し、悪い例の表（わざと壊したソース・文書の文字列）で「止まる」ことを確かめる。
// 実物にだけ当てると、部品が壊れても緑になる（checklist-before-writing.md の共通の手順 3）。
//
// この検査が見ないもの（限界）：
//   - slog.Level(-4) や変数に入れた重さで出す形（名前で拾うので、LevelDebug・Debug・DebugContext の綴りを使わない書き方は見えない）
//   - 返事を書く別の部品（http.ServeContent・http.ServeFile・http.Redirect など）が自分で 400 番台を書く形
//     （今は使っていない。DG17 の「0 件」の一覧に足すかは、使い始めるときに決める）

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// 共通：ソースの中の「名前で拾う所」を、関数ごとに集める
// ---------------------------------------------------------------------------

type dgSite struct {
	File, Fn, Name, Arg string
}

func dgRecvName(e ast.Expr) string {
	switch x := e.(type) {
	case *ast.StarExpr:
		return dgRecvName(x.X)
	case *ast.Ident:
		return x.Name
	case *ast.IndexExpr:
		return dgRecvName(x.X)
	}
	return "?"
}

// dgFnLabel は、宣言の名前（「App.logout」「writeJSON」。関数でない宣言は「(package)」）
func dgFnLabel(d ast.Decl) string {
	fd, ok := d.(*ast.FuncDecl)
	if !ok {
		return "(package)"
	}
	if fd.Recv != nil && len(fd.Recv.List) > 0 {
		return dgRecvName(fd.Recv.List[0].Type) + "." + fd.Name.Name
	}
	return fd.Name.Name
}

// dgSelectorSites は、match に当たる「x.Name」の形を、どの宣言の中にあるか（関数の中の無名の関数もふくむ）と一緒に集める。
// 呼び出しなら最初の引数の式を Arg に入れる。呼ばずに値として使う形（g := w.WriteHeader）も拾う。コメント・文字列の中は数えない
func dgSelectorSites(file, src string, match func(*ast.SelectorExpr) (string, bool)) ([]dgSite, error) {
	f, err := parser.ParseFile(token.NewFileSet(), file, src, 0)
	if err != nil {
		return nil, err
	}
	var out []dgSite
	for _, d := range f.Decls {
		fn := dgFnLabel(d)
		consumed := map[*ast.SelectorExpr]bool{}
		ast.Inspect(d, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.CallExpr:
				if sel, ok := x.Fun.(*ast.SelectorExpr); ok {
					if name, ok := match(sel); ok {
						consumed[sel] = true
						arg := ""
						if len(x.Args) > 0 {
							arg = types.ExprString(x.Args[0])
						}
						out = append(out, dgSite{file, fn, name, arg})
					}
				}
			case *ast.SelectorExpr:
				if consumed[x] {
					return true
				}
				if name, ok := match(x); ok {
					out = append(out, dgSite{file, fn, name, "(呼ばずに値として使う)"})
				}
			}
			return true
		})
	}
	return out, nil
}

// dgSourceFiles は、backend/ の、テストでない Go のソース（名前と中身）
func dgSourceFiles(t *testing.T) map[string]string {
	t.Helper()
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, e := range entries {
		n := e.Name()
		if e.IsDir() || !strings.HasSuffix(n, ".go") || strings.HasSuffix(n, "_test.go") {
			continue
		}
		b, err := os.ReadFile(n)
		if err != nil {
			t.Fatal(err)
		}
		out[n] = string(b)
	}
	if len(out) < 20 {
		t.Fatalf("検査するソースが %d 個しか見つからない（実行場所がちがう？）", len(out))
	}
	return out
}

// ---------------------------------------------------------------------------
// DG16：DEBUG の重さで出す所は、決めた場所だけ
// ---------------------------------------------------------------------------

func dgDebugMatch(sel *ast.SelectorExpr) (string, bool) {
	switch sel.Sel.Name {
	case "Debug", "DebugContext", "LevelDebug":
		return sel.Sel.Name, true
	}
	return "", false
}

// dgDebugAllowed は、DEBUG の綴りを使ってよい場所（ファイル・関数）と、そこでの数の範囲。理由つき
type dgDebugAllowed struct {
	File, Fn string
	Min, Max int
	Reason   string
}

// 決めた場所（2.9.1 節：「ソースの中で DEBUG の重さで出す所は、この 1 か所だけ」）。
//   - writeJSON：断った理由の行を出す、ちょうど 1 か所（Debug・DebugContext・LevelDebug のどの綴りでも、合わせて 1 つ）
//   - parseLogLevel：環境変数の値 "debug" を slog.LevelDebug に読みかえる（出す所ではなく、下限の値を返すだけ）。logging.go に置く
var dgDebugAllowedList = []dgDebugAllowed{
	{"handler.go", "writeJSON", 1, 1, "断った理由の行（refused）を出す、ただ 1 か所"},
	{"logging.go", "parseLogLevel", 0, 2, "\"debug\" を slog.LevelDebug に読みかえるだけ（行は出さない）"},
}

func dgCheckDebugSites(found []dgSite, allowed []dgDebugAllowed) []string {
	count := map[string]int{}
	for _, s := range found {
		count[s.File+"|"+s.Fn]++
	}
	var problems []string
	known := map[string]bool{}
	for _, a := range allowed {
		key := a.File + "|" + a.Fn
		known[key] = true
		if strings.TrimSpace(a.Reason) == "" {
			problems = append(problems, key+"：理由が空")
		}
		if n := count[key]; n < a.Min || n > a.Max {
			problems = append(problems, fmt.Sprintf("%s：DEBUG の綴りが %d か所（%d〜%d か所のはず）", key, n, a.Min, a.Max))
		}
	}
	for key, n := range count {
		if !known[key] {
			problems = append(problems, fmt.Sprintf("%s：決めた場所以外に DEBUG の綴りが %d か所（足すときは 2.9 節に場面を足してから）", key, n))
		}
	}
	sort.Strings(problems)
	return problems
}

// 悪い例の表：DG16 の部品
func TestDG16_CheckDebugSitesStopsOnBadSources(t *testing.T) {
	allowed := []dgDebugAllowed{{"h.go", "writeJSON", 1, 1, "出す所"}, {"l.go", "parseLogLevel", 0, 2, "読みかえ"}}
	cases := []struct {
		name  string
		files map[string]string
		bad   bool
	}{
		{"良い：writeJSON に 1 か所", map[string]string{"h.go": "package p\nfunc writeJSON(w W) { reqLogger(w).Debug(\"x\") }"}, false},
		{"良い：LevelDebug を使う Log でもよい（1 か所）", map[string]string{"h.go": "package p\nfunc writeJSON(w W) { l.Log(ctx, slog.LevelDebug, \"x\") }"}, false},
		{"良い：parseLogLevel に LevelDebug", map[string]string{
			"h.go": "package p\nfunc writeJSON(w W) { l.Debug(\"x\") }",
			"l.go": "package p\nfunc parseLogLevel(s string) { return slog.LevelDebug }"}, false},
		{"悪い：writeJSON に 0 か所（まだ作っていない）", map[string]string{"h.go": "package p\nfunc writeJSON(w W) {}"}, true},
		{"悪い：writeJSON に 2 か所", map[string]string{"h.go": "package p\nfunc writeJSON(w W) { l.Debug(\"a\"); l.DebugContext(ctx, \"b\") }"}, true},
		{"悪い：別の関数で slog.Debug", map[string]string{
			"h.go": "package p\nfunc writeJSON(w W) { l.Debug(\"x\") }\nfunc other() { slog.Debug(\"y\") }"}, true},
		{"悪い：別のファイルで LevelDebug", map[string]string{
			"h.go": "package p\nfunc writeJSON(w W) { l.Debug(\"x\") }",
			"z.go": "package p\nfunc z() { _ = slog.LevelDebug }"}, true},
		{"悪い：メソッドの中で DebugContext", map[string]string{
			"h.go": "package p\nfunc writeJSON(w W) { l.Debug(\"x\") }\nfunc (a *App) m() { a.log.DebugContext(ctx, \"y\") }"}, true},
		{"悪い：パッケージの変数の無名関数の中", map[string]string{
			"h.go": "package p\nfunc writeJSON(w W) { l.Debug(\"x\") }\nvar v = func() { slog.Debug(\"y\") }"}, true},
		{"悪い：呼ばずに値として取り出す", map[string]string{
			"h.go": "package p\nfunc writeJSON(w W) { l.Debug(\"x\") }\nfunc q() { f := slog.Debug; f(\"y\") }"}, true},
		{"良い：コメントと文字列の中は数えない", map[string]string{
			"h.go": "package p\n// slog.Debug(\"c\")\nfunc writeJSON(w W) { l.Debug(\"x\"); _ = \"slog.LevelDebug\" }"}, false},
		{"良い：Debugf など別の名前は数えない", map[string]string{
			"h.go": "package p\nfunc writeJSON(w W) { l.Debug(\"x\") }\nfunc q() { l.Debugf(\"y\"); l.Info(\"z\") }"}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var found []dgSite
			for name, src := range c.files {
				s, err := dgSelectorSites(name, src, dgDebugMatch)
				if err != nil {
					t.Fatalf("読めない: %v", err)
				}
				found = append(found, s...)
			}
			problems := dgCheckDebugSites(found, allowed)
			if (len(problems) > 0) != c.bad {
				t.Errorf("問題 = %v、止まるはずか = %v", problems, c.bad)
			}
		})
	}
	t.Run("悪い：理由が空", func(t *testing.T) {
		found, _ := dgSelectorSites("h.go", "package p\nfunc writeJSON(w W) { l.Debug(\"x\") }", dgDebugMatch)
		if p := dgCheckDebugSites(found, []dgDebugAllowed{{"h.go", "writeJSON", 1, 1, " "}}); len(p) == 0 {
			t.Errorf("理由が空なのに止まらない")
		}
	})
}

func TestDG16_SourceHasDebugOnlyInDecidedPlaces(t *testing.T) {
	var found []dgSite
	for name, src := range dgSourceFiles(t) {
		s, err := dgSelectorSites(name, src, dgDebugMatch)
		if err != nil {
			t.Fatalf("%s を読めない: %v", name, err)
		}
		found = append(found, s...)
	}
	for _, p := range dgCheckDebugSites(found, dgDebugAllowedList) {
		t.Error(p)
	}
}

// ---------------------------------------------------------------------------
// DG17：writeJSON を通らない返事の出口
// ---------------------------------------------------------------------------

func dgDirectWriteMatch(sel *ast.SelectorExpr) (string, bool) {
	if sel.Sel.Name == "WriteHeader" {
		return "WriteHeader", true
	}
	if id, ok := sel.X.(*ast.Ident); ok && id.Name == "http" {
		switch sel.Sel.Name {
		case "Error", "NotFound", "NotFoundHandler":
			// 400 番台を、断った理由の行（refused）なしで書ける部品。使う所は 0 件（一覧に足さない）
			return "http." + sel.Sel.Name, true
		}
	}
	return "", false
}

// dgWriteAllowed は、WriteHeader を直接呼んでよい所。File・Fn・Name・Arg（最初の引数の式）が全部合う所だけ、Count 回まで。理由つき。
// Arg を比べるので、204 の道が 4xx を直接書くように変わったら止まる
type dgWriteAllowed struct {
	File, Fn, Name, Arg string
	Count               int
	Reason              string
}

const (
	dgWhy204  = "204（中身なし）の成功。400 番台ではない"
	dgWhyWrap = "包みそのもの：返事の状態番号を覚えて、中の ResponseWriter に渡すだけ"
)

// いまある、writeJSON を通らない直接の WriteHeader（2026-12-06 に、ソースを調べて決めた一覧）。
// 設計書の決め（2.9 節の DG17）：204・画面のファイルの 200・healthz の HEAD ＋ writeJSON と包みそのもの
var dgWriteAllowedList = []dgWriteAllowed{
	{"auth.go", "App.logout", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"cooks.go", "App.deleteCook", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"cooks.go", "App.putCookTip", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"follow.go", "App.changeFollowRoute", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"mine.go", "App.putMark", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"mine.go", "App.deleteMark", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"mine.go", "App.handleDismissRoute", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"photos.go", "App.deletePhoto", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"recipes.go", "App.deleteRecipe", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"social.go", "App.deleteComment", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"tips.go", "writeThanksOutcome", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"tips.go", "App.deleteCookTip", "WriteHeader", "http.StatusNoContent", 1, dgWhy204},
	{"web.go", "App.serveWeb", "WriteHeader", "http.StatusOK", 1, "画面のファイル（index.html など）の 200"},
	{"web.go", "App.healthz", "WriteHeader", "status", 1, "healthz（GET・HEAD）の 200 か 503。400 番台ではない（status は 200 か 503 だけ）"},
	{"handler.go", "writeJSON", "WriteHeader", "status", 1, "断った理由の行を出す場所（writeJSON）そのもの"},
	{"logging.go", "logWriter.WriteHeader", "WriteHeader", "code", 2, dgWhyWrap},
	{"logging.go", "logWriter.Write", "WriteHeader", "http.StatusOK", 1, dgWhyWrap + "（本文だけ書いたとき 200 を渡す）"},
}

func dgCheckWriteSites(found []dgSite, allowed []dgWriteAllowed) []string {
	key := func(f, fn, name, arg string) string { return f + "|" + fn + "|" + name + "|" + arg }
	count := map[string]int{}
	for _, s := range found {
		count[key(s.File, s.Fn, s.Name, s.Arg)]++
	}
	var problems []string
	known := map[string]bool{}
	for _, a := range allowed {
		k := key(a.File, a.Fn, a.Name, a.Arg)
		known[k] = true
		if strings.TrimSpace(a.Reason) == "" {
			problems = append(problems, k+"：理由が空")
		}
		if n := count[k]; n != a.Count {
			problems = append(problems, fmt.Sprintf("%s：%d か所（一覧は %d か所。増やしたなら理由を見直す／消えたなら一覧から外す）", k, n, a.Count))
		}
	}
	for k, n := range count {
		if !known[k] {
			problems = append(problems, fmt.Sprintf("%s：一覧にない出口が %d か所（400 番台が refused の行なしで出る道になる。writeJSON を通すか、理由つきで一覧に足す）", k, n))
		}
	}
	sort.Strings(problems)
	return problems
}

// 悪い例の表：DG17 の部品
func TestDG17_CheckWriteSitesStopsOnBadSources(t *testing.T) {
	ok204 := []dgWriteAllowed{{"x.go", "App.x", "WriteHeader", "http.StatusNoContent", 1, "204"}}
	cases := []struct {
		name    string
		src     string
		allowed []dgWriteAllowed
		bad     bool
	}{
		{"良い：一覧にある 204", "package p\nfunc (a *App) x(w W) { w.WriteHeader(http.StatusNoContent) }", ok204, false},
		{"悪い：一覧にない関数", "package p\nfunc (a *App) y(w W) { w.WriteHeader(http.StatusNoContent) }", ok204, true},
		{"悪い：一覧の関数が別の状態番号を直接書く", "package p\nfunc (a *App) x(w W) { w.WriteHeader(http.StatusBadRequest) }", ok204, true},
		{"悪い：一覧の関数に 2 か所", "package p\nfunc (a *App) x(w W) { w.WriteHeader(http.StatusNoContent); w.WriteHeader(http.StatusNoContent) }", ok204, true},
		{"悪い：一覧にあるのに呼びが消えた", "package p\nfunc (a *App) x(w W) {}", ok204, true},
		{"悪い：http.Error", "package p\nfunc f(w W) { http.Error(w, \"x\", 400) }", nil, true},
		{"悪い：http.NotFound", "package p\nfunc f(w W, r R) { http.NotFound(w, r) }", nil, true},
		{"悪い：http.NotFoundHandler", "package p\nfunc f() { h = http.NotFoundHandler() }", nil, true},
		{"悪い：呼ばずに値として取り出す", "package p\nfunc f(w W) { g := w.WriteHeader; g(400) }", nil, true},
		{"悪い：関数の中の無名の関数", "package p\nfunc f(w W) { func() { w.WriteHeader(400) }() }", nil, true},
		{"悪い：パッケージの変数の無名の関数", "package p\nvar h = func(w W) { w.WriteHeader(400) }", nil, true},
		{"悪い：包みのメソッド（別の受け手の名前）", "package p\nfunc (l *other) WriteHeader(c int) { l.w.WriteHeader(c) }", nil, true},
		{"良い：コメントと文字列の中は数えない", "package p\n// w.WriteHeader(400)\nfunc f() { _ = \"http.Error(w, x, 400)\" }", nil, false},
		{"良い：Header().Set など別の呼びは数えない", "package p\nfunc f(w W) { w.Header().Set(\"a\", \"b\"); w.Write(nil) }", nil, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			found, err := dgSelectorSites("x.go", c.src, dgDirectWriteMatch)
			if err != nil {
				t.Fatalf("読めない: %v", err)
			}
			problems := dgCheckWriteSites(found, c.allowed)
			if (len(problems) > 0) != c.bad {
				t.Errorf("問題 = %v、止まるはずか = %v", problems, c.bad)
			}
		})
	}
	t.Run("悪い：理由が空", func(t *testing.T) {
		found, _ := dgSelectorSites("x.go", "package p\nfunc (a *App) x(w W) { w.WriteHeader(http.StatusNoContent) }", dgDirectWriteMatch)
		bad := []dgWriteAllowed{{"x.go", "App.x", "WriteHeader", "http.StatusNoContent", 1, ""}}
		if len(dgCheckWriteSites(found, bad)) == 0 {
			t.Errorf("理由が空なのに止まらない")
		}
	})
}

func TestDG17_SourceHasOnlyDecidedDirectWrites(t *testing.T) {
	var found []dgSite
	for name, src := range dgSourceFiles(t) {
		s, err := dgSelectorSites(name, src, dgDirectWriteMatch)
		if err != nil {
			t.Fatalf("%s を読めない: %v", name, err)
		}
		found = append(found, s...)
	}
	// 「ある」の対：拾えていること（拾えないと、一覧の件数の確かめ・一覧にない出口の確かめが空振りになる）
	if len(found) < len(dgWriteAllowedList) {
		t.Fatalf("拾った出口が %d か所（一覧の %d 件より少ない。拾い方が壊れていないか）", len(found), len(dgWriteAllowedList))
	}
	for _, p := range dgCheckWriteSites(found, dgWriteAllowedList) {
		t.Error(p)
	}
	for _, s := range found {
		if strings.HasPrefix(s.Name, "http.") {
			t.Errorf("%s の %s で %s を使っている（400 番台が refused の行なしで出る。0 件のはず）", s.File, s.Fn, s.Name)
		}
	}
}

// ---------------------------------------------------------------------------
// DG21：設計書とコードの名前
// ---------------------------------------------------------------------------

// dgDocNames は、設計書の 2.9 節から取り出した名前
type dgDocNames struct {
	Msg      string   // 断った理由の行の msg（refused）
	Env      string   // 環境変数の名前
	LogKey   string   // 起動の行の項目の名前（log_level）
	Readable []string // 読める値（debug・info）
}

var (
	dgReMsg      = regexp.MustCompile("`msg` は \\*\\*`\"([^\"]+)\"`\\*\\*")
	dgReEnv      = regexp.MustCompile("環境変数 `([A-Z][A-Z_]+)`")
	dgReLogKey   = regexp.MustCompile("項目 \\*\\*`([a-z_]+)`\\*\\*")
	dgReReadable = regexp.MustCompile("読める値は \\*\\*(.+?)\\*\\*")
	dgReBacktick = regexp.MustCompile("`([^`]+)`")
)

// dgReadDocNames は、設計書の 2.9 節（「## 2.9 DEBUG の行（DG）」から「## 3.」の前まで）から名前を取り出す。取り出せなければ問題の文を返す
func dgReadDocNames(doc string) (dgDocNames, []string) {
	var d dgDocNames
	start := strings.Index(doc, "## 2.9 DEBUG の行（DG）")
	if start < 0 {
		return d, []string{"設計書に「## 2.9 DEBUG の行（DG）」の節がない"}
	}
	sec := doc[start:]
	if end := strings.Index(sec, "\n## 3."); end >= 0 {
		sec = sec[:end]
	}
	var problems []string
	if m := dgReMsg.FindStringSubmatch(sec); m != nil {
		d.Msg = m[1]
	} else {
		problems = append(problems, "2.9 節から msg の名前（`msg` は **`\"…\"`**）を取り出せない")
	}
	if m := dgReEnv.FindStringSubmatch(sec); m != nil {
		d.Env = m[1]
	} else {
		problems = append(problems, "2.9 節から環境変数の名前（環境変数 `…`）を取り出せない")
	}
	if m := dgReLogKey.FindStringSubmatch(sec); m != nil {
		d.LogKey = m[1]
	} else {
		problems = append(problems, "2.9 節から起動の行の項目の名前（項目 **`…`**）を取り出せない")
	}
	if m := dgReReadable.FindStringSubmatch(sec); m != nil {
		for _, b := range dgReBacktick.FindAllStringSubmatch(m[1], -1) {
			d.Readable = append(d.Readable, b[1])
		}
	}
	if len(d.Readable) == 0 {
		problems = append(problems, "2.9 節から読める値（読める値は **`…`・`…`…**）を取り出せない")
	}
	return d, problems
}

// dgCodeNames は、コード側の名前
type dgCodeNames struct {
	Msg      string
	Env      string
	Parse    func(string) (name string, ok bool) // 読める値を name にできるか（parseLogLevel）
	Literals map[string]bool                     // ソースの中の文字列の値（「log_level」があるか）
}

// dgCompareNames は、設計書の名前とコードの名前がちがう所を返す
func dgCompareNames(d dgDocNames, c dgCodeNames) []string {
	var problems []string
	if d.Msg != c.Msg {
		problems = append(problems, fmt.Sprintf("msg：設計書 %q・コード（refusedLogMsg）%q", d.Msg, c.Msg))
	}
	if d.Env != c.Env {
		problems = append(problems, fmt.Sprintf("環境変数：設計書 %q・コード（envLogLevel）%q", d.Env, c.Env))
	}
	if !c.Literals[d.LogKey] {
		problems = append(problems, fmt.Sprintf("起動の行の項目 %q が、コードの文字列にない", d.LogKey))
	}
	if len(d.Readable) != 2 {
		problems = append(problems, fmt.Sprintf("読める値の数：設計書 %v（debug・info の 2 つのはず）", d.Readable))
	}
	for _, v := range d.Readable {
		if name, ok := c.Parse(v); !ok || name != v {
			problems = append(problems, fmt.Sprintf("読める値 %q：コード（parseLogLevel）は name=%q・ok=%v", v, name, ok))
		}
	}
	return problems
}

// dgStringLiterals は、ソースの中の文字列の値（コメントの中は数えない）
func dgStringLiterals(files map[string]string) (map[string]bool, error) {
	out := map[string]bool{}
	for name, src := range files {
		f, err := parser.ParseFile(token.NewFileSet(), name, src, 0)
		if err != nil {
			return nil, err
		}
		ast.Inspect(f, func(n ast.Node) bool {
			if bl, ok := n.(*ast.BasicLit); ok && bl.Kind == token.STRING {
				if s, err := strconv.Unquote(bl.Value); err == nil {
					out[s] = true
				}
			}
			return true
		})
	}
	return out, nil
}

// 悪い例の表：DG21 の部品
func TestDG21_CompareNamesStopsOnBadDocsAndCode(t *testing.T) {
	good := "## 2.9 DEBUG の行（DG）\n\n- 環境変数 `COOKSHARE_LOG_LEVEL` で、出す重さを決める。読める値は **`debug`・`info`・空（未設定）の 3 つだけ**。\n" +
		"- 項目 **`log_level`**（`\"debug\"` か `\"info\"`）。\n- `msg` は **`\"refused\"`**（ほかの行には使わない）。\n\n## 3. 守る決まり\n"
	okCode := dgCodeNames{Msg: "refused", Env: "COOKSHARE_LOG_LEVEL",
		Parse:    func(s string) (string, bool) { return s, s == "debug" || s == "info" },
		Literals: map[string]bool{"log_level": true}}
	run := func(doc string, c dgCodeNames) []string {
		d, p := dgReadDocNames(doc)
		return append(p, dgCompareNames(d, c)...)
	}
	if p := run(good, okCode); len(p) != 0 {
		t.Fatalf("良い例（設計書もコードも合う）で止まった: %v", p)
	}
	cases := []struct {
		name string
		doc  string
		code dgCodeNames
	}{
		{"設計書の msg を変えた", strings.Replace(good, "\"refused\"", "\"refuse\"", 1), okCode},
		{"設計書の環境変数を変えた", strings.ReplaceAll(good, "COOKSHARE_LOG_LEVEL", "COOKSHARE_LOGLEVEL"), okCode},
		{"設計書の項目名を変えた", strings.ReplaceAll(good, "log_level", "loglevel"), okCode},
		{"設計書に warn を足した", strings.Replace(good, "`info`・空", "`info`・`warn`・空", 1), okCode},
		{"設計書から読める値の文がない", strings.Replace(good, "読める値は", "使える値は", 1), okCode},
		{"設計書に 2.9 節がない", strings.Replace(good, "## 2.9 DEBUG の行（DG）", "## 2.9 別の題", 1), okCode},
		{"コードの msg がちがう", good, dgCodeNames{Msg: "refusal", Env: okCode.Env, Parse: okCode.Parse, Literals: okCode.Literals}},
		{"コードの環境変数がちがう", good, dgCodeNames{Msg: okCode.Msg, Env: "COOKSHARE_LEVEL", Parse: okCode.Parse, Literals: okCode.Literals}},
		{"コードに log_level の文字列がない", good, dgCodeNames{Msg: okCode.Msg, Env: okCode.Env, Parse: okCode.Parse, Literals: map[string]bool{}}},
		{"コードが debug を読めない", good, dgCodeNames{Msg: okCode.Msg, Env: okCode.Env, Literals: okCode.Literals,
			Parse: func(s string) (string, bool) { return "info", true }}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if p := run(c.doc, c.code); len(p) == 0 {
				t.Errorf("止まらない")
			}
		})
	}
	t.Run("文字列の取り出し：コメントの中は数えない", func(t *testing.T) {
		lits, err := dgStringLiterals(map[string]string{"a.go": "package p\n// \"in_comment\"\nvar x = \"log_level\""})
		if err != nil || !lits["log_level"] || lits["in_comment"] {
			t.Errorf("取り出し = %v（%v）", lits, err)
		}
	})
}

func TestDG21_DocNamesMatchCode(t *testing.T) {
	b, err := os.ReadFile("../docs/scenarios-logging.md")
	if err != nil {
		t.Fatal(err)
	}
	d, problems := dgReadDocNames(string(b))
	for _, p := range problems {
		t.Error(p)
	}
	lits, err := dgStringLiterals(dgSourceFiles(t))
	if err != nil {
		t.Fatal(err)
	}
	code := dgCodeNames{
		Msg: refusedLogMsg,
		Env: envLogLevel,
		Parse: func(s string) (string, bool) {
			_, name, ok := parseLogLevel(s)
			return name, ok
		},
		Literals: lits,
	}
	for _, p := range dgCompareNames(d, code) {
		t.Error(p)
	}
	// 設計書側の名前が、このテスト全体で使う値（dgRefusedMsg・dgEnvName・dgLogKey）と同じ（片方だけ変えると止まる）
	if d.Msg != dgRefusedMsg || d.Env != dgEnvName || d.LogKey != dgLogKey {
		t.Errorf("設計書の名前 (%q, %q, %q) が、テストの定数 (%q, %q, %q) とちがう", d.Msg, d.Env, d.LogKey, dgRefusedMsg, dgEnvName, dgLogKey)
	}
}
