package main

// 「DB の接続を持ったまま、返事もログも書かない」を、コードの形で確かめる（2026-11-27。3-4 の再レビューで作り直し、追加の再レビューの S4・O1 で穴をふさいだ）。
// conn_and_body_sweep_test.go は本物の返事で確かめるが、500 の道（行の読み取りの失敗など）は、データで起こせない所があり通らない。
// 接続は 1 本なので、返事やログの行き先が詰まると、ほかの要求が全部待つ。
//
// 決まり（この決まりの本体はここだけ）：**接続を持つ関数**は、
//   1. 返事の書き先（http.ResponseWriter・*logWriter・io.Writer・*json.Encoder・http.Flusher・*http.ResponseController）を引数に持たない
//      （中の無名の関数の引数も。返事の部品はどれも書き先がないと呼べないので、部品の名前を並べなくてよい）
//   2. ログを書かない（slog・log の呼び出し全部・logger の Error などの名前・reqLogger・heldLogs の flush・os.Stdout・os.Stderr・logOutput）
// 接続を持つ関数＝次のどれかに当たる関数（パッケージの変数に置いた無名の関数も、1 つの関数として数える）：
//   - Query・QueryContext・Begin・BeginTx・Conn を呼ぶ（中の無名の関数の中も）
//   - *sql.Tx・*sql.Rows・*sql.Conn・queryer を引数に受ける（中の無名の関数の引数も）
//   - *sql.Tx・*sql.Rows・*sql.Conn を返す関数（全部のソースから先に集める）を呼ぶ
// 直し方は、読むだけの関数に分け、返事とログは、その関数を抜けて（接続が返って）から呼び出し元で書くこと。
// あわせて、全部の関数で：heldLogs の flush は defer でも呼ぶ（S1）・flush(nil) は書かない（request_id のない行になる）。
//
// この検査が見ないもの（限界）：
//   - QueryRow・Exec だけの関数（QueryRow は Scan で接続が返る）
//   - 書き先やログを、引数でなく構造体の欄・パッケージの変数・any に入れて渡す形（型を調べないので、見分けられない）
//   - 接続を持つ関数から、書き先を受けずに中でログを書く別の関数を呼ぶ形（呼び出しの先はたどらない）
//   - 関数の値を変数に入れてから呼ぶ・別のパッケージの関数が接続を返す形（名前で集めるのは、このパッケージの関数だけ）
// 接続を持つ関数は、件数でなく名前の一覧（chWantHolders）で比べる（件数だけだと、増えた分と減った分が打ち消す。O1）。

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"log/slog"
	"net/http"
	"net/http/httptest"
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

// 返したら「接続を返す関数」とみなす型（queryer は *sql.DB のこともあるので入れない）
var chReturnTypes = map[string]bool{"*sql.Tx": true, "*sql.Rows": true, "*sql.Conn": true}

// 返事の書き先の型
var chWriterTypes = map[string]bool{
	"http.ResponseWriter": true, "*logWriter": true, "io.Writer": true, "*json.Encoder": true,
	"http.Flusher": true, "*http.ResponseController": true,
}

// ログを書く呼び出しの名前（引数が 1 つ以上のものだけ。err.Error() は引数がない）
var chLogNames = map[string]bool{
	"Error": true, "Warn": true, "Info": true, "Debug": true, "Log": true, "LogAttrs": true,
	"ErrorContext": true, "WarnContext": true, "InfoContext": true, "DebugContext": true,
	"Print": true, "Printf": true, "Println": true, "Fatal": true, "Fatalf": true, "Fatalln": true,
	"Panic": true, "Panicf": true, "Panicln": true, "Handle": true,
}

// chFunc は、調べる 1 つの関数（宣言した関数か、パッケージの変数に置いた無名の関数）
type chFunc struct {
	name string // 「(*App).listRecipes」「listRecipes」「var h」の形
	typ  *ast.FuncType
	body *ast.BlockStmt
	node ast.Node // 中身を全部たどる起点
}

func chFuncs(file *ast.File) []chFunc {
	var out []chFunc
	for _, d := range file.Decls {
		switch x := d.(type) {
		case *ast.FuncDecl:
			if x.Body == nil {
				continue
			}
			name := x.Name.Name
			if x.Recv != nil && len(x.Recv.List) > 0 {
				name = "(" + types.ExprString(x.Recv.List[0].Type) + ")." + name
			}
			out = append(out, chFunc{name: name, typ: x.Type, body: x.Body, node: x})
		case *ast.GenDecl:
			for _, s := range x.Specs {
				vs, ok := s.(*ast.ValueSpec)
				if !ok {
					continue
				}
				for i, v := range vs.Values {
					if fl, ok := v.(*ast.FuncLit); ok && i < len(vs.Names) {
						out = append(out, chFunc{name: "var " + vs.Names[i].Name, typ: fl.Type, body: fl.Body, node: fl})
					}
				}
			}
		}
	}
	return out
}

// chReturners は、接続を返す関数の名前（メソッドも、名前だけ）を集める
func chReturners(files []*ast.File) map[string]bool {
	out := map[string]bool{}
	for _, file := range files {
		for _, d := range file.Decls {
			f, ok := d.(*ast.FuncDecl)
			if !ok || f.Type.Results == nil {
				continue
			}
			for _, r := range f.Type.Results.List {
				if chReturnTypes[types.ExprString(r.Type)] {
					out[f.Name.Name] = true
				}
			}
		}
	}
	return out
}

// chCallName は、呼び出しの関数の名前（f(…) の f、x.f(…) の f）
func chCallName(call *ast.CallExpr) string {
	switch fun := call.Fun.(type) {
	case *ast.Ident:
		return fun.Name
	case *ast.SelectorExpr:
		return fun.Sel.Name
	}
	return ""
}

func chIsHolding(fn chFunc, returners map[string]bool) bool {
	holding := false
	ast.Inspect(fn.node, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.FuncType: // 自分の引数と、中の無名の関数の引数
			for _, p := range x.Params.List {
				if chHoldingTypes[types.ExprString(p.Type)] {
					holding = true
				}
			}
		case *ast.CallExpr:
			name := chCallName(x)
			if _, sel := x.Fun.(*ast.SelectorExpr); sel && chHoldingCalls[name] && (len(x.Args) > 0 || name == "Begin") {
				holding = true
			}
			if returners[name] {
				holding = true
			}
		}
		return true
	})
	return holding
}

// chPkgCall は、x が pkg.名前 の形のとき true（slog.Error・log.Printf・os.Stderr など）
func chPkgSel(e ast.Expr, pkg string) (string, bool) {
	sel, ok := e.(*ast.SelectorExpr)
	if !ok {
		return "", false
	}
	id, ok := sel.X.(*ast.Ident)
	if !ok || id.Name != pkg {
		return "", false
	}
	return sel.Sel.Name, true
}

// chViolations は、ソースの決まりの破りと、接続を持つ関数の名前（「ファイル:名前」）を返す
func chViolations(srcs map[string]string) (out []string, holders []string, err error) {
	fset := token.NewFileSet()
	names := make([]string, 0, len(srcs))
	for n := range srcs {
		names = append(names, n)
	}
	sort.Strings(names)
	files := make([]*ast.File, 0, len(names))
	for _, n := range names {
		f, err := parser.ParseFile(fset, n, srcs[n], 0)
		if err != nil {
			return nil, nil, err
		}
		files = append(files, f)
	}
	returners := chReturners(files)
	for i, file := range files {
		fileName := names[i]
		for _, fn := range chFuncs(file) {
			add := func(pos token.Pos, what string) {
				out = append(out, fmt.Sprintf("%s:%d %s %s", fileName, fset.Position(pos).Line, fn.name, what))
			}
			chCheckFlush(fn, add)
			if !chIsHolding(fn, returners) {
				continue
			}
			holders = append(holders, fileName+":"+fn.name)
			ast.Inspect(fn.node, func(n ast.Node) bool {
				switch x := n.(type) {
				case *ast.FuncType:
					for _, p := range x.Params.List {
						if t := types.ExprString(p.Type); chWriterTypes[t] {
							add(p.Pos(), "が接続を持つのに "+t+" を受ける")
						}
					}
				case *ast.SelectorExpr:
					if name, ok := chPkgSel(x, "os"); ok && (name == "Stdout" || name == "Stderr") {
						add(x.Pos(), "が接続を持つ関数の中で os."+name+" を使う")
					}
				case *ast.Ident:
					if x.Name == "logOutput" {
						add(x.Pos(), "が接続を持つ関数の中で logOutput を使う")
					}
				case *ast.CallExpr:
					name := chCallName(x)
					_, isSlog := chPkgSel(x.Fun, "slog")
					_, isLog := chPkgSel(x.Fun, "log")
					switch {
					case isSlog || isLog:
						add(x.Pos(), "が接続を持つ関数の中でログ（"+types.ExprString(x.Fun)+"）")
					case name == "reqLogger" || name == "flush":
						add(x.Pos(), "が接続を持つ関数の中でログ（"+name+"）")
					case chLogNames[name] && len(x.Args) > 0:
						if _, sel := x.Fun.(*ast.SelectorExpr); sel {
							add(x.Pos(), "が接続を持つ関数の中でログ（"+types.ExprString(x.Fun)+"）")
						}
					}
				}
				return true
			})
		}
	}
	sort.Strings(out)
	sort.Strings(holders)
	return out, holders, nil
}

// chCheckFlush は、全部の関数で、heldLogs の flush の決まりを見る（S1）：
// defer でも呼ぶこと（途中で panic すると、すぐ後ろの flush まで来ず、ためた ERROR が消える）・nil を渡さないこと。
// すぐ後ろの flush（順番を今のままにするため）は、あってもよい。flush は出したあと空にするので、2 回出さない
func chCheckFlush(fn chFunc, add func(token.Pos, string)) {
	flushed, deferred := map[string]token.Pos{}, map[string]bool{}
	ast.Inspect(fn.body, func(n ast.Node) bool {
		if ds, ok := n.(*ast.DeferStmt); ok {
			if sel, ok := ds.Call.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "flush" {
				deferred[types.ExprString(sel.X)] = true
			}
		}
		if call, ok := n.(*ast.CallExpr); ok {
			if sel, ok := call.Fun.(*ast.SelectorExpr); ok && sel.Sel.Name == "flush" {
				recv := types.ExprString(sel.X)
				if _, seen := flushed[recv]; !seen {
					flushed[recv] = call.Pos()
				}
				for _, a := range call.Args {
					if id, ok := a.(*ast.Ident); ok && id.Name == "nil" {
						add(call.Pos(), "が "+recv+".flush(nil) を呼ぶ（request_id のない行になる）")
					}
				}
			}
		}
		return true
	})
	recvs := make([]string, 0, len(flushed))
	for r := range flushed {
		recvs = append(recvs, r)
	}
	sort.Strings(recvs)
	for _, recv := range recvs {
		if !deferred[recv] {
			add(flushed[recv], "が "+recv+".flush を defer で呼んでいない（panic のとき、ためた行が消える）")
		}
	}
}

// 検査の部品が、悪い例で止まり、よい例を通すことを確かめる
func TestConnHeldStatic_Examples(t *testing.T) {
	const head = "package main\n"
	const w = "w http.ResponseWriter"
	for name, c := range map[string]struct {
		body string
		bad  bool
	}{
		"rows を開いたまま返事":           {"func f(" + w + "){ rows,_ := db.Query(\"q\"); defer rows.Close(); serverError(w, \"x\", nil) }", true},
		"defer のない Close":         {"func f(" + w + "){ rows,_ := db.Query(\"q\"); http.Error(w, \"x\", 500); rows.Close() }", true},
		"別の名前の変数":                 {"func f(" + w + "){ t,_ := db.Begin(); defer t.Rollback(); w.Write(nil) }", true},
		"w を渡す別の名前の関数":            {"func (a *A) f(" + w + "){ tx,_ := a.db.Begin(); defer tx.Rollback(); a.requireUser(w, nil) }", true},
		"defer がクロージャ":            {"func f(" + w + "){ tx,_ := db.Begin(); defer func(){ tx.Rollback() }(); pe.write(w) }", true},
		"中の無名の関数が接続を持つ":           {"func f(" + w + "){ g := func(){ tx,_ := db.Begin(); _ = tx }; g(); writeJSON(w, 200, nil) }", true},
		"中の無名の関数が w を受ける":         {"func f(){ tx,_ := db.Begin(); g := func(" + w + "){}; _, _ = tx, g }", true},
		"中の無名の関数が tx を受けてログ":      {"func f(){ withTx(func(t *sql.Tx) error { slog.Error(\"x\"); return nil }) }", true},
		"中の無名の関数が tx を受け、外が返事":    {"func f(" + w + "){ withTx(func(t *sql.Tx) error { return nil }); writeJSON(w, 200, nil) }", true},
		"rows を返す補助を呼んで返事":        {"func open() (*sql.Rows, error) { return nil, nil }\nfunc f(" + w + "){ rs,_ := open(); defer rs.Close(); writeJSON(w, 200, nil) }", true},
		"tx を返すメソッドを呼んでログ":        {"func (a *A) begin() (*sql.Tx, error) { return nil, nil }\nfunc (a *A) f(){ t,_ := a.begin(); defer t.Rollback(); logger.Warn(\"x\") }", true},
		"パッケージ変数の無名の関数":           {"var h = func(" + w + "){ rows,_ := db.Query(\"q\"); _ = rows }", true},
		"rows を引数で受けて返事":          {"func f(" + w + ", rs *sql.Rows){ json.NewEncoder(w).Encode(1) }", true},
		"tx を引数で受けて返事":            {"func f(" + w + ", t *sql.Tx){ methodNotAllowed(w, \"GET\") }", true},
		"queryer を引数で受けて返事":       {"func f(" + w + ", q queryer){}", true},
		"書き先が io.Writer":          {"func f(o io.Writer, t *sql.Tx){}", true},
		"書き先が *logWriter":         {"func f(lw *logWriter, t *sql.Tx){}", true},
		"書き先が *json.Encoder":      {"func f(e *json.Encoder, t *sql.Tx){}", true},
		"書き先が ResponseController": {"func f(rc *http.ResponseController, t *sql.Tx){}", true},
		"接続を持ったまま slog":           {"func f(){ tx,_ := db.Begin(); defer tx.Rollback(); slog.Error(\"x\") }", true},
		"接続を持ったまま slog.Default":   {"func f(t *sql.Tx){ _ = slog.Default() }", true},
		"接続を持ったまま logger":         {"func f(t *sql.Tx){ logger.Warn(\"x\") }", true},
		"接続を持ったまま log.Printf":     {"func f(t *sql.Tx){ log.Printf(\"x\") }", true},
		"接続を持ったまま log.Fatal":      {"func f(t *sql.Tx){ log.Fatal(\"x\") }", true},
		"接続を持ったまま os.Stderr":      {"func f(t *sql.Tx){ fmt.Fprintf(os.Stderr, \"x\") }", true},
		"接続を持ったまま logOutput":      {"func f(t *sql.Tx){ fmt.Fprintln(logOutput, \"x\") }", true},
		"接続を持ったまま Handle":         {"func f(t *sql.Tx){ h.Handle(ctx, rec) }", true},
		"接続を持ったまま flush":          {"func f(t *sql.Tx, logs *heldLogs){ defer logs.flush(nil) }", true},
		"QueryContext":            {"func f(" + w + "){ c.QueryContext(ctx, \"q\") }", true},
		"Conn":                    {"func f(" + w + "){ db.Conn(ctx) }", true},
		"flush を defer しない":       {"func f(" + w + "){ var logs heldLogs; read(&logs); logs.flush(w) }", true},
		"別のものだけ defer":            {"func f(" + w + "){ var a, b heldLogs; defer a.flush(w); read(&b); b.flush(w) }", true},
		"flush(nil)":              {"func f(){ var logs heldLogs; defer logs.flush(nil); read(&logs) }", true},
		"flush を defer する":        {"func f(" + w + "){ var logs heldLogs; defer logs.flush(w); read(&logs); logs.flush(w) }", false},
		"読むだけの関数":                 {"func f() error { tx,err := db.Begin(); if err != nil { return fmt.Errorf(\"x %s\", err.Error()) }; defer tx.Rollback(); return read(tx) }", false},
		"手元の文字に Fprintf":          {"func f(t *sql.Tx) string { var b strings.Builder; fmt.Fprintf(&b, \"x\"); return b.String() }", false},
		"分けた呼び出し元":                {"func f(" + w + "){ items := read(); writeJSON(w, 200, items); slog.Error(\"x\") }", false},
		"URL の Query は DB ではない":   {"func f(" + w + ", r *http.Request){ v := r.URL.Query(); writeJSON(w, 200, v) }", false},
		"QueryRow だけ（Scan で返る）":   {"func f(" + w + "){ _ = db.QueryRow(\"q\").Scan(); writeJSON(w, 200, nil) }", false},
		"*sql.DB を返す関数は数えない":      {"func open() (*sql.DB, error) { return nil, nil }\nfunc f(" + w + "){ d,_ := open(); _ = d; writeJSON(w, 200, nil) }", false},
	} {
		got, _, err := chViolations(map[string]string{"x.go": head + c.body})
		if err != nil {
			t.Fatalf("%s：%v", name, err)
		}
		if (len(got) > 0) != c.bad {
			t.Errorf("%s：落ちるべきか %v、結果 %v", name, c.bad, got)
		}
	}
}

// ためた行は、途中で panic しても出る・すぐの flush と defer の flush で 2 回出ない（S1）。
// flush が値で受ける形に戻ると、defer の時点の空の一覧を出して 0 行になり、ここで落ちる
func TestHeldLogs_FlushOnPanicAndOnce(t *testing.T) {
	newW := func(buf *bytes.Buffer) http.ResponseWriter {
		return &logWriter{ResponseWriter: httptest.NewRecorder(), st: &reqState{logger: slog.New(slog.NewJSONHandler(buf, nil))}}
	}
	// panic の場面：ためたあと、すぐの flush に来る前に panic する
	var panicked bytes.Buffer
	func() {
		defer func() { _ = recover() }()
		w := newW(&panicked)
		var logs heldLogs
		defer logs.flush(w)
		logs.add("ためた行")
		panic("途中の失敗")
	}()
	if n := strings.Count(panicked.String(), "ためた行"); n != 1 {
		t.Errorf("panic のとき、ためた行が %d 行（期待 1）：%s", n, panicked.String())
	}
	// ふつうの場面：すぐの flush と defer の flush の両方を通る
	var normal bytes.Buffer
	func() {
		w := newW(&normal)
		var logs heldLogs
		defer logs.flush(w)
		logs.add("ためた行")
		logs.flush(w)
	}()
	if n := strings.Count(normal.String(), "ためた行"); n != 1 {
		t.Errorf("ふつうのとき、ためた行が %d 行（期待 1。2 回出していないか）：%s", n, normal.String())
	}
}

// 読むソースの数。**ちょうど**で比べる（ファイルを読み落とす形を止める）。足したり減らしたりしたら、数を直す
const chWantFiles = 28

// 接続を持つと判定した関数の名前（「ファイル:名前」）。**名前で 1 つずつ**比べる（件数だけだと、増えた分と減った分が打ち消す。O1）。
// 接続を持つ関数を足し引き・改名したら、ここを直す（落ちたときの出力に、ちがう名前が出る）
var chWantHolders = []string{
	// CH_HOLDERS_BEGIN（この行と END の行の間を、出力に合わせて直す）
	"arrange.go:checkRevengeCook",
	"arrange.go:loadArrange",
	"arrange.go:resolveLiveParent",
	"arrange.go:resolveParent",
	"arrange_diff.go:(*App).loadDiff",
	"arrange_family.go:(*App).loadFamily",
	"arrange_family.go:countChildren",
	"arrange_family.go:existingIDs",
	"arrange_family.go:readFamilyContents",
	"arrange_family.go:readFamilyMembers",
	"auth.go:(*App).findDuplicates",
	"auth.go:(*App).insertRefreshToken",
	"auth.go:(*App).insertUser",
	"auth.go:(*App).recordFailure",
	"cooks.go:(*App).insertCook",
	"cooks.go:(*App).readMyCooks",
	"cooks.go:(*App).removeOwnCook",
	"cooks.go:(*App).replaceTip",
	"cooks.go:checkWriteRate",
	"cooks.go:cookDetailExtras",
	"cooks.go:countCookers",
	"cooks.go:failReasonCounts",
	"cooks.go:isFirstGood",
	"cooks.go:loadCook",
	"cooks.go:loadExistingCookFrom",
	"follow.go:(*App).changeFollow",
	"follow.go:(*App).readFollowPage",
	"follow.go:(*App).readUserProfile",
	"handler.go:checkCaller",
	"limits.go:checkPostLimits",
	"limits.go:checkRecipeCount",
	"limits.go:checkSignupLimits",
	"limits.go:checkStorage",
	"limits.go:checkWindow",
	"limits.go:measureDBUsedBytes",
	"limits.go:recordPost",
	"mine.go:(*App).addMark",
	"mine.go:(*App).readMarked",
	"mine.go:(*App).readWaitingSnapshot",
	"mine.go:(*App).removeMark",
	"mine.go:(*App).setDismissed",
	"mine.go:readWaiting",
	"mine.go:readWaitingPage",
	"photos.go:(*App).removePhotoRow",
	"photos.go:(*App).savePhotoRow",
	"photos.go:checkPhotoLimits",
	"photos.go:findPhotoKey",
	"photos.go:photoKeysInDB",
	"recipes.go:(*App).insertRecipe",
	"recipes.go:(*App).loadDetail",
	"recipes.go:(*App).loadRecipe",
	"recipes.go:(*App).readRecipeList",
	"recipes.go:(*App).removeRecipe",
	"recipes.go:(*App).saveEdit",
	"recipes.go:deleteChildren",
	"recipes.go:insertChildren",
	"recipes.go:loadRecipeFrom",
	"recipes.go:readChildren",
	"recipes.go:recipeOwner",
	"revenge.go:(*App).readStories",
	"revenge.go:readStoryRows",
	"social.go:(*App).insertComment",
	"social.go:(*App).readComments",
	"social.go:(*App).removeComment",
	"social.go:countFavorites",
	"social.go:findDoneComment",
	"store.go:migrate",
	"store.go:referencesTable",
	"store.go:tableColumns",
	"tips.go:(*App).changeThanks",
	"tips.go:(*App).readReceived",
	"tips.go:(*App).readTips",
	"tips.go:(*App).removeCookTip",
	// CH_HOLDERS_END
}

func TestConnHeldStatic_Sources(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatalf("ソースが読めない：%v", err)
	}
	srcs := map[string]string{}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		srcs[f] = string(b)
	}
	all, holders, err := chViolations(srcs)
	if err != nil {
		t.Fatal(err)
	}
	if len(srcs) != chWantFiles {
		t.Errorf("読んだソース %d 個（期待 %d）", len(srcs), chWantFiles)
	}
	want := append([]string(nil), chWantHolders...)
	sort.Strings(want)
	if strings.Join(holders, "\n") != strings.Join(want, "\n") {
		t.Errorf("接続を持つ関数の名前が合わない（%d 個・期待 %d 個）\n  増えた：%v\n  減った：%v",
			len(holders), len(want), chDiff(holders, want), chDiff(want, holders))
	}
	for _, v := range all {
		t.Errorf("接続を持つ関数の決まりの破り：%s", v)
	}
}

// chDiff は、a にあって b にない名前
func chDiff(a, b []string) []string {
	in := map[string]bool{}
	for _, x := range b {
		in[x] = true
	}
	var out []string
	for _, x := range a {
		if !in[x] {
			out = append(out, x)
		}
	}
	return out
}
