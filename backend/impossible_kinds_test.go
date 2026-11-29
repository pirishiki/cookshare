package main

// 全マスの表の「ありえない」で除く理由の種類（2026-11-27 にユーザーが決定。3-4 で「除きすぎ」が 2 回続いたため）と、
// 道ごとの返る状態の一覧（testdata/road_statuses.json）。
//   - 理由の文の頭に、種類（返らない・押せない・製品にない道・定義上ない）と「：」を必ず付ける。「結果が別のマスと同じ」の言い回しは止める。
//     種類と止める言い回しの本体は、画面の frontend/src/testing/matrixRows.ts（IMPOSSIBLE_KINDS・SAME_RESULT_WORDS）。ここは同じかを確かめる。
//   - 道ごとの返る状態の一覧は、本物のサーバーの全マスの表（social_matrix_test.go の規則）から作る。画面の表の「返らない」の主張は、この一覧と突き合わせる
//     （frontend/src/testing/neverProofs.ts）。一覧に載せるのは、返す状態を全部覆う軸（上限・満杯・本文の壊れ方）を持つ表の道だけ。

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

var impossibleKinds = []string{"返らない", "押せない", "製品にない道", "定義上ない"}
var sameResultWords = []string{"結果が同じ", "効かない", "同じ動き", "同じ見え方", "区別がつかない", "同じ判定を通る"}

// impossibleReasonProblems は、ありえない組み合わせの理由の文の問題を返す（空なら問題なし）。純粋な関数。画面の reasonProblems と同じ決まり
func impossibleReasonProblems(why string) []string {
	kind := ""
	for _, k := range impossibleKinds {
		if strings.HasPrefix(why, k+"：") {
			kind = k
		}
	}
	if kind == "" {
		return []string{"理由の頭に種類（" + strings.Join(impossibleKinds, "・") + "）と「：」がない"}
	}
	var p []string
	if utf8.RuneCountInString(strings.TrimSpace(strings.TrimPrefix(why, kind+"："))) < 10 {
		p = append(p, "理由が短い（10 字以上で、なぜ起きないかを書く）")
	}
	for _, w := range sameResultWords {
		if strings.Contains(why, w) {
			p = append(p, "「"+w+"」は除く理由にならない（起きるマスなら流して確かめる）")
		}
	}
	return p
}

func TestImpossibleReason_BadExamples(t *testing.T) {
	good := []string{"定義上ない：お気に入りの行は、ログインした人とレシピの組でだけできる", "返らない：書く道は 403 を返さない（本物の表）"}
	for _, g := range good {
		if p := impossibleReasonProblems(g); len(p) != 0 {
			t.Errorf("良い例「%s」に問題：%v", g, p)
		}
	}
	bad := []struct{ why, want string }{
		{"人がいないので行がない", "種類"},
		{"定義上ない:半角のコロン", "種類"},
		{"たぶんない：そういうことは起きないと思う", "種類"},
		{"押せない：ない", "短い"},
		{"定義上ない：札切れでも結果が同じなので除く", "結果が同じ"},
		{"定義上ない：順番は効かないので、そのままで見る", "効かない"},
		{"定義上ない：札切れと人が変わったの区別がつかない", "区別がつかない"},
	}
	for _, b := range bad {
		p := strings.Join(impossibleReasonProblems(b.why), "／")
		if !strings.Contains(p, b.want) {
			t.Errorf("悪い例「%s」：問題「%s」に「%s」がない", b.why, p, b.want)
		}
	}
}

// 種類と止める言い回しが、画面の本体（matrixRows.ts）と同じ（写しが食いちがわない）
func TestImpossibleReason_SameAsFrontend(t *testing.T) {
	src, err := os.ReadFile("../frontend/src/testing/matrixRows.ts")
	if err != nil {
		t.Fatal(err)
	}
	read := func(name string) []string {
		m := regexp.MustCompile(`export const ` + name + ` = \[([^\]]*)\]`).FindSubmatch(src)
		if m == nil {
			t.Fatalf("matrixRows.ts に %s がない", name)
		}
		var out []string
		for _, q := range regexp.MustCompile(`'([^']*)'`).FindAllSubmatch(m[1], -1) {
			out = append(out, string(q[1]))
		}
		return out
	}
	if got := read("IMPOSSIBLE_KINDS"); !reflect.DeepEqual(got, impossibleKinds) {
		t.Errorf("種類：画面 %v、サーバー %v", got, impossibleKinds)
	}
	if got := read("SAME_RESULT_WORDS"); !reflect.DeepEqual(got, sameResultWords) {
		t.Errorf("止める言い回し：画面 %v、サーバー %v", got, sameResultWords)
	}
}

// サーバーの全マスの表の、ありえないマスの理由が全部、種類つきで「結果が同じ」の形でない（数もちょうど）
func TestImpossibleReason_AllServerTables(t *testing.T) {
	reasons := map[string]int{} // 理由 → 除いたマスの数
	// 読む表は serverExclusionTables から引く（一覧に名前だけ足して、ここで読み忘れる形を作らない。2026-11-28、再レビュー 1 回目の F3）
	for _, name := range serverExclusionFuncs {
		read, ok := serverExclusionTables[name]
		if !ok {
			t.Fatalf("除く関数 %s の理由を読む部品が serverExclusionTables にない", name)
		}
		for _, why := range read() {
			if why != "" {
				reasons[name+"｜"+why]++
			}
		}
	}
	if len(serverExclusionTables) != len(serverExclusionFuncs) {
		t.Errorf("serverExclusionTables（%d）と serverExclusionFuncs（%d）の数がちがう", len(serverExclusionTables), len(serverExclusionFuncs))
	}
	total := 0
	for k, n := range reasons {
		total += n
		why := k[strings.Index(k, "｜")+len("｜"):]
		if p := impossibleReasonProblems(why); len(p) != 0 {
			t.Errorf("%s：%v", k, p)
		}
	}
	// 数はちょうど（お気に入り 320−208＝112・書く 3360−1920＝1440・写真 18900−5684・コツ 3 組・コツの途中で消えた人 1 組・フォロー 640−352＝288。
	// お気に入りと書くは、4-1 の F7 で呼ぶ人に「本人・途中で消えた」を足して増えた）。読み出しが壊れて 0 件で緑にならないように
	if want := 112 + 1440 + (18900 - 5684) + 3 + 1 + (640 - 352); total != want {
		t.Errorf("除いたマスの数 = %d、期待 %d", total, want)
	}
}

// ---------------------------------------------------------------- 除く関数の一覧（網から漏れる表を止める）

// serverExclusionFuncs は、TestImpossibleReason_AllServerTables が理由を読む、マスを除く関数の名前（足したら、ここと上のテストの両方に足す）
var serverExclusionFuncs = []string{"favImpossible", "foImpossible", "phImpossible", "postImpossible", "tgImpossible", "tmImpossible"}

// serverExclusionTables は、除く関数ごとに、全部のマスの理由（除かないマスは空）を返す部品。TestImpossibleReason_AllServerTables はここから読む
var serverExclusionTables = map[string]func() []string{
	"favImpossible": func() []string {
		var out []string
		for _, c := range favCells() {
			out = append(out, favImpossible(c))
		}
		return out
	},
	"foImpossible": func() []string {
		var out []string
		for _, c := range foCells() {
			out = append(out, foImpossible(c))
		}
		return out
	},
	"postImpossible": func() []string {
		var out []string
		for _, c := range postCells() {
			out = append(out, postImpossible(c))
		}
		return out
	},
	"phImpossible": func() []string {
		var out []string
		for _, c := range phAllCells() {
			out = append(out, phImpossible(c))
		}
		return out
	},
	"tmImpossible": func() []string {
		var out []string
		for _, a := range tmActors {
			for _, s := range tmStates {
				if why, imp := tmImpossible(a, s); imp {
					out = append(out, why)
				}
			}
		}
		return out
	},
	"tgImpossible": func() []string {
		var out []string
		for _, r := range tgRoles {
			for _, s := range tmStates {
				if why, imp := tgImpossible(r, s); imp {
					out = append(out, why)
				}
			}
		}
		return out
	},
}

// exclusionDecls（下）は、Go のソースの中の、マスを除くように見える名前（どの深さでも。名前に下の exclusionWords の語を含むもの）を返す。
// 純粋な関数。2026-11-28（3-4 の画面の最初のレビュー M3）：画面では、別の書き方で除く表が、字で拾う検査の網から漏れていた。
// サーバーでも、除く関数を足して上のテストに入れ忘れると、その理由は種類の検査を通らない
// exclusionWords は、マスを除くように見える名前の語（小文字で比べる）。2026-11-28、再レビュー 1 回目の F4 で足した：除外・対象外・skip・omit・unreachable・notpossible
var exclusionWords = []string{"impossible", "exclud", "除く", "除き", "ありえない", "除外", "対象外", "skip", "omit", "unreachable", "notpossible"}

// exclusionName は、名前に除く語があるか。_ を外して比べる（not_possible を notpossible として拾う。2026-11-28、再レビュー 2 回目の R6）
func exclusionName(name string) bool {
	low := strings.ReplaceAll(strings.ToLower(name), "_", "")
	for _, w := range exclusionWords {
		if strings.Contains(low, w) {
			return true
		}
	}
	return false
}

// exclDecl は、名前を作る所 1 つ（名前と種類）。種類は allowedAt の「ファイル:名前:種類」に使う
type exclDecl struct{ name, kind string }

// exclusionDecls は、ファイルの中で名前を作る所のうち、名前に除く語があるものを、出てきた順に返す（名前だけ）。中身は exclusionDeclKinds
func exclusionDecls(src string) ([]string, error) {
	ds, err := exclusionDeclKinds(src)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(ds))
	for _, d := range ds {
		out = append(out, d.name)
	}
	return out, nil
}

// exclusionDeclKinds は、ファイルの中で名前を作る所のうち、名前に除く語があるものを、種類つきで出てきた順に返す。どの深さでも見る：
// 関数・メソッドの名前（func）、var・const（var。関数の中もふくむ）、:= と = の左辺（assign。名前と、x.名前）、構造体の値の欄のキー（key）、
// range の変数（range）、構造体の型の欄（field）、インターフェースのメソッド（method）、ラベル（label）、import の別名（import）。
// 型の名前と関数の引数は見ない（それだけではマスを除く手段にならない）。読めないソースはエラー。
// 見えない限界（名前を手がかりにする網なので、ふさげない）：位置で並べる構造体の値（row{func…}）・地図のキーを変数で作る形。表の作りは人が見る。
// テストそのもの（Test で始まり、引数が *testing.T・*testing.B・*testing.F の 1 つだけの関数）の名前は数えない（中は見る）。
// 2026-11-28、再レビュー 2 回目の R6：前は行ごとの正規表現で、var ( … ) の 1 行に並べた 2 つ目の名前（a, impossibleX = 1, 2）を見ていなかった。
// 2026-11-28、再レビュー 3 回目の推奨 3（ユーザー決定 B）：前は一番外の段の宣言だけを見ていて、テストの関数の中の impossible := func(…) や、
// Test で始まるだけの補助関数（TestableImpossible）を見逃した。いまは ast.Inspect で全部の段をたどる。
// 2026-11-28、再レビュー 4 回目・5 回目の小さい指摘：range・構造体の型の欄・インターフェース・ラベル・import の別名を足し、種類を返すようにした
func exclusionDeclKinds(src string) ([]exclDecl, error) {
	f, err := parser.ParseFile(token.NewFileSet(), "", src, parser.SkipObjectResolution)
	if err != nil {
		return nil, err
	}
	var out []exclDecl
	add := func(id *ast.Ident, kind string) {
		if id != nil && id.Name != "_" && exclusionName(id.Name) {
			out = append(out, exclDecl{id.Name, kind})
		}
	}
	addExpr := func(e ast.Expr, kind string) {
		switch e := e.(type) {
		case *ast.Ident:
			add(e, kind)
		case *ast.SelectorExpr: // x.名前 = …
			add(e.Sel, kind)
		}
	}
	ast.Inspect(f, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.FuncDecl:
			if !isTestFunc(n) {
				add(n.Name, "func")
			}
		case *ast.ValueSpec: // var・const（一番外でも、関数の中の var でも）
			for _, id := range n.Names {
				add(id, "var")
			}
		case *ast.AssignStmt: // := と =（関数の中で、除く関数・一覧を作る形）
			for _, l := range n.Lhs {
				addExpr(l, "assign")
			}
		case *ast.KeyValueExpr: // 構造体の値の欄（{impossible: func(…) …}）。地図のキーの文字は名前ではないので数えない
			if id, ok := n.Key.(*ast.Ident); ok {
				add(id, "key")
			}
		case *ast.RangeStmt:
			addExpr(n.Key, "range")
			addExpr(n.Value, "range")
		case *ast.StructType:
			for _, fl := range n.Fields.List {
				for _, id := range fl.Names {
					add(id, "field")
				}
			}
		case *ast.InterfaceType:
			for _, fl := range n.Methods.List {
				for _, id := range fl.Names {
					add(id, "method")
				}
			}
		case *ast.LabeledStmt:
			add(n.Label, "label")
		case *ast.ImportSpec:
			add(n.Name, "import")
		}
		return true
	})
	return out, nil
}

// isTestFunc は、go test が動かすテスト・ベンチマーク・ファズの関数か（名前が Test・Benchmark・Fuzz で始まり、引数が testing の 1 つだけ）
func isTestFunc(d *ast.FuncDecl) bool {
	if d.Recv != nil || d.Type.Params == nil || len(d.Type.Params.List) != 1 || len(d.Type.Params.List[0].Names) > 1 {
		return false
	}
	star, ok := d.Type.Params.List[0].Type.(*ast.StarExpr)
	if !ok {
		return false
	}
	sel, ok := star.X.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	pkg, ok := sel.X.(*ast.Ident)
	if !ok || pkg.Name != "testing" {
		return false
	}
	name := d.Name.Name
	return (sel.Sel.Name == "T" && strings.HasPrefix(name, "Test")) || (sel.Sel.Name == "B" && strings.HasPrefix(name, "Benchmark")) || (sel.Sel.Name == "F" && strings.HasPrefix(name, "Fuzz"))
}

func TestExclusionDecls_BadExamples(t *testing.T) {
	src := "package x\nfunc fooImpossible(c x) string { return \"\" }\nvar excludedCells = 1\nconst 除くマス = 2\nfunc (w *world) isImpossible() bool {\n\tvar impossibleLocal = 3\n\treturn impossibleLocal > 0\n}\n// func commentImpossible()\nfunc fine() {}\nfunc TestImpossibleThing(t *testing.T) {}\n" +
		"var (\n\tskipCells = 1\n\tfine2 = 2\n)\nconst (\n\t除外マス = 1\n)\nfunc unreachableRows() {}\nvar omitted = 1\nvar 対象外 = 1\nfunc notPossible() {}\n" +
		// 2026-11-28、再レビュー 2 回目の R6 で足した悪い例（前はすり抜けた）：_ の入った名前・かっこの中に並べた 2 つ目・1 行に並べた 2 つ目
		"func not_possible() {}\nvar (\n\tfine3, impossibleRows = 1, 2\n)\nvar fine4, excludedTwo = 1, 2\n" +
		// 2026-11-28、再レビュー 3 回目の推奨 3 で足した悪い例（前は一番外の段だけを見ていて、すり抜けた）：テストの中の := の関数・関数の中の var・
		// init の中・Test で始まるだけの補助関数・x.名前 への代入・構造体の値の欄。地図のキーの文字・型の名前・引数は数えない
		"func TestThing(t *testing.T) {\n\timpossibleCell := func(c int) bool { return c > 0 }\n\tvar excludedLocal = 1\n\t_ = m[\"impossible\"]\n\t_, _ = impossibleCell, excludedLocal\n}\n" +
		"func init() { skipRows := 1; _ = skipRows }\nfunc TestableImpossible() {}\nfunc fill(w *world) { w.omitCells = nil }\nvar tbl = []row{{impossible: func(c int) bool { return true }}}\n" +
		"type impossibleType struct{}\nfunc takes(impossibleArg int) {}\nvar mp = map[string]int{\"除く\": 1}\n" +
		// 2026-11-28、再レビュー 4 回目の小さい指摘で足した悪い例：range の変数・構造体の型の欄・インターフェースのメソッド・ラベル・import の別名
		"func r(xs []int) {\n\tfor _, impossibleX := range xs {\n\t\t_ = impossibleX\n\t}\nexcludeLoop:\n\tfor {\n\t\tbreak excludeLoop\n\t}\n}\n" +
		"type row struct{ skipCell func(int) bool }\ntype judge interface{ isExcluded(int) bool }\n"
	want := []string{"fooImpossible", "excludedCells", "除くマス", "isImpossible", "impossibleLocal", "skipCells", "除外マス", "unreachableRows", "omitted", "対象外", "notPossible", "not_possible", "impossibleRows", "excludedTwo",
		"impossibleCell", "excludedLocal", "skipRows", "TestableImpossible", "omitCells", "impossible",
		"impossibleX", "excludeLoop", "skipCell", "isExcluded"}
	// import の別名は、package の宣言のすぐあとにしか書けないので、別のソースで確かめる
	if got, err := exclusionDecls("package x\nimport impossibleFmt \"fmt\"\nvar _ = impossibleFmt.Sprint\n"); err != nil || !reflect.DeepEqual(got, []string{"impossibleFmt"}) {
		t.Errorf("import の別名：%v（%v）、期待 [impossibleFmt]", got, err)
	}
	got, err := exclusionDecls(src)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("exclusionDecls = %v、期待 %v（コメント・地図のキーの文字・型の名前・引数・テストの関数の名前は見ない）", got, want)
	}
	if _, err := exclusionDecls("func broken( {"); err == nil {
		t.Error("読めないソースは、エラーにする（黙って 0 件にしない）")
	}
}

// どのテストのファイルにも、上の一覧にない「除く」宣言がない（検査そのものの部品・数え用の名前は、理由つきで許す）
func TestExclusionDecls_AllRegistered(t *testing.T) {
	allowed := map[string]string{
		"impossibleReasonProblems": "理由の文を調べる部品（除かない）",
		"impossibleKinds":          "理由の種類の一覧（除かない）",
		"exclusionDecls":           "この検査の部品",
		"serverExclusionFuncs":     "この検査の一覧",
		"serverExclusionTables":    "この検査の一覧（理由を読む部品）",
		"exclusionWords":           "この検査の語の一覧",
		"exclusionName":            "この検査の部品",
		"allowedSkips":             "テストの t.Skip を数える検査（test_quality_test.go）の一覧。マスを除かない",
		"countSkips":               "テストの t.Skip を数える検査（test_quality_test.go）の部品。マスを除かない",
	}
	// ファイルの中の、数え・旗の名前（2026-11-28、再レビュー 3 回目の推奨 3 で関数の中まで見るようにして見つかった）。
	// 名前だけで許すと、ほかのファイルで同じ名前の一覧を作ってマスを除けるので、「ファイル:名前:種類」の組で許す
	// （種類は exclusionDeclKinds の種類。同じファイルに同じ名前の関数を足しても通らない。2026-11-28、再レビュー 5 回目の小さい指摘）
	allowedAt := map[string]string{
		"broken_inputs_sweep_test.go:skipLogin:assign":    "ログインの道だけ login_attempts の表を比べない旗（マスではなく、DB の表）",
		"photos_matrix_test.go:wantImpossible:var":        "ありえないマスの数の期待（数で縛る。除くのは phImpossible）",
		"photos_matrix_test.go:impossible:field":          "phCounts の、ありえないマスを数える int の欄（数で縛る。除くのは phImpossible）",
		"tips_matrix_doc_test.go:impossiblePairs:field":   "ありえない（状態 × 呼ぶ人）の組を数える int の欄（設計書の数と突き合わせる）",
		"tips_matrix_doc_test.go:impossibleGroups:field":  "ありえない組の数を数える int の欄（設計書の数と突き合わせる）",
		"tips_matrix_doc_test.go:impossibleGroups:assign": "上の欄に数を入れる所（c.impossibleGroups = …）",
		"tips_matrix_doc_test.go:impossibleCells:field":   "ありえないマスの数を数える int の欄（設計書の数と突き合わせる）",
		"tips_matrix_doc_test.go:impossibleCells:assign":  "上の欄に数を入れる所（c.impossibleCells = …）",
		"tips_matrix_test.go:skipped:assign":              "tmImpossible で除いた組の数を数える（数で縛る。除くのは tmImpossible）",
		"tips_caller_gone_matrix_test.go:skipped:assign":  "tgImpossible で除いた組の数を数える（数で縛る。除くのは tgImpossible）",
	}
	files, err := filepath.Glob("*_test.go")
	if err != nil {
		t.Fatal(err)
	}
	var found []string
	usedAt := map[string]bool{}
	readAll := false // 全部のファイルを読み終えたか（途中の t.Fatal で止まったときは、使われない許しを数えない）
	defer func() {
		// 途中で止まったときは、まだ読んでいないファイルの許しが「使われない」に見えて、本当の原因を隠す（再レビュー 4 回目の小さい指摘）
		if !readAll {
			return
		}
		// 許す組のうち、もう見つからないもの（名前を変えた・消した）は、一覧から外す（古い許しが残ると、同じ名前の新しい一覧を通す）
		for k := range allowedAt {
			if !usedAt[k] {
				t.Errorf("allowedAt の「%s」が、もうどのファイルにもない（一覧から外す）", k)
			}
		}
	}()
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		decls, err := exclusionDeclKinds(string(b))
		if err != nil {
			t.Fatalf("%s：%v", f, err)
		}
		for _, d := range decls {
			name := d.name
			if _, ok := allowed[name]; ok {
				continue
			}
			key := f + ":" + name + ":" + d.kind
			if _, ok := allowedAt[key]; ok {
				usedAt[key] = true
				continue
			}
			found = append(found, name)
			if !slices.Contains(serverExclusionFuncs, name) {
				t.Errorf("%s：マスを除く宣言「%s」が serverExclusionFuncs にない（TestImpossibleReason_AllServerTables で理由を読み、一覧にも足す）", f, name)
			}
		}
	}
	readAll = true
	slices.Sort(found)
	if !reflect.DeepEqual(found, serverExclusionFuncs) {
		t.Errorf("見つかった除く関数 %v と一覧 %v がちがう（一覧に、もうない名前が残っている）", found, serverExclusionFuncs)
	}
}

// ---------------------------------------------------------------- 道ごとの返る状態の一覧

// roadStatusesFromMatrix は、本物のサーバーの全マスの表から、道 → 返る状態の一覧を作る。
// 表の軸で作れないが、どの道でも返りうるものも足す：500（DB の失敗）と、JSON の本文を読む道の 415（Content-Type がちがう。下のテストで流して確かめる）
func roadStatusesFromMatrix(t *testing.T) map[string][]int {
	t.Helper()
	m := map[string]map[int]bool{}
	put := func(road string, st int) {
		if m[road] == nil {
			m[road] = map[int]bool{500: true}
		}
		m[road][st] = true
	}
	used := map[string]int{}
	for _, c := range favCells() {
		if favImpossible(c) == "" {
			put(c.event+" /api/recipes/{id}/favorite", soFirst(t, favRules, c, used).status)
		}
	}
	for _, c := range postCells() {
		if postImpossible(c) == "" {
			put("POST /api/recipes/{id}/comments", soFirst(t, postRules, c, used).status)
		}
	}
	put("POST /api/recipes/{id}/comments", 415)
	for _, c := range delCells() {
		put("DELETE /api/comments/{id}", soFirst(t, delRules, c, used).status)
	}
	for _, c := range listCells() {
		put("GET /api/recipes/{id}/comments", soFirst(t, listRules, c, used).status)
	}
	// 3-6 のフォロー（follow_matrix_test.go の FO の表。画面の follow-toggle-matrix の「返らない」がこの一覧と結びつく）
	for _, c := range foCells() {
		if foImpossible(c) == "" {
			put(c.event+" /api/users/{id}/follow", soFirst(t, foRules, c, used).status)
		}
	}
	out := map[string][]int{}
	for road, set := range m {
		for st := range set {
			out[road] = append(out[road], st)
		}
		slices.Sort(out[road])
	}
	return out
}

// ---------------------------------------------------------------- 条件つきの返る状態の一覧（2026-11-28、3-4 の画面の最初のレビュー R2）
// 画面の表の「返らない」で、条件（never.when）つきの主張は、前は偽のサーバーで流すだけで、本物の規則の表と結びついていなかった
// （偽のサーバーが本物とずれても緑になる）。そこで、条件ごとに本物の表で返る状態を作り、testdata/road_statuses_when.json に置く。
// 画面の行は never.real にこの条件の名前を書き、checkNever が「返らない」と言った状態が一覧にないことを確かめる（frontend/src/testing/matrixRows.ts）。
// 条件を足すときは、ここに足して、下のテストが出す一覧で JSON を書きかえる

type whenCond struct {
	road, name string
	statuses   func(t *testing.T) []int
}

func statusesWhere[C any](t *testing.T, rules []soRule[C], cells []C, keep func(C) bool, impossible func(C) string) []int {
	t.Helper()
	set := map[int]bool{}
	used := map[string]int{}
	n := 0
	for _, c := range cells {
		if !keep(c) || (impossible != nil && impossible(c) != "") {
			continue
		}
		n++
		set[soFirst(t, rules, c, used).status] = true
	}
	if n == 0 {
		t.Fatalf("条件に当たるマスが 0（条件の書きまちがい）")
	}
	var out []int
	for s := range set {
		out = append(out, s)
	}
	slices.Sort(out)
	return out
}

var whenConds = []whenCond{
	{"DELETE /api/comments/{id}", "レシピが消えた", func(t *testing.T) []int {
		return statusesWhere(t, delRules, delCells(), func(c delCell) bool { return c.target == stRecipeGone }, nil)
	}},
	{"POST /api/recipes/{id}/comments", "新しい番号札", func(t *testing.T) []int {
		return statusesWhere(t, postRules, postCells(), func(c postCell) bool { return c.key == keyNew }, postImpossible)
	}},
	{"POST /api/recipes/{id}/comments", "レシピがあり、番号札が新しい", func(t *testing.T) []int {
		return statusesWhere(t, postRules, postCells(), func(c postCell) bool { return c.key == keyNew && c.target == stOK }, postImpossible)
	}},
	{"POST /api/recipes/{id}/comments", "レシピが消えた・番号札が新しい", func(t *testing.T) []int {
		return statusesWhere(t, postRules, postCells(), func(c postCell) bool { return c.key == keyNew && c.target == stGone }, postImpossible)
	}},
	// 3-6 のフォロー：自分自身の 400 は、相手が自分自身のときだけ（画面の follow-toggle-matrix の「付ける・外すの 400（自分自身でない相手）」）
	{"PUT /api/users/{id}/follow", "相手が自分自身でない", func(t *testing.T) []int {
		return statusesWhere(t, foRules, foCells(), func(c foCell) bool { return c.event == "PUT" && c.target != foTSelf }, foImpossible)
	}},
	{"DELETE /api/users/{id}/follow", "相手が自分自身でない", func(t *testing.T) []int {
		return statusesWhere(t, foRules, foCells(), func(c foCell) bool { return c.event == "DELETE" && c.target != foTSelf }, foImpossible)
	}},
}

func TestRoadStatusesWhen_MatchMatrix(t *testing.T) {
	raw, err := os.ReadFile("testdata/road_statuses_when.json")
	if err != nil {
		t.Fatal(err)
	}
	var file map[string]map[string][]int
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	want := map[string]map[string][]int{}
	for _, w := range whenConds {
		if want[w.road] == nil {
			want[w.road] = map[string][]int{}
		}
		st := append([]int{500}, w.statuses(t)...) // 500（DB の失敗）はどの条件でも返りうる
		slices.Sort(st)
		want[w.road][w.name] = st
	}
	if !reflect.DeepEqual(file, want) {
		b, _ := json.MarshalIndent(want, "", "  ")
		t.Errorf("testdata/road_statuses_when.json が、全マスの表から作った一覧とちがう。表から作った一覧：\n%s", b)
	}
}

func TestRoadStatuses_MatchMatrix(t *testing.T) {
	raw, err := os.ReadFile("testdata/road_statuses.json")
	if err != nil {
		t.Fatal(err)
	}
	var file map[string][]int
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	want := roadStatusesFromMatrix(t)
	if !reflect.DeepEqual(file, want) {
		b, _ := json.MarshalIndent(want, "", "  ")
		t.Errorf("testdata/road_statuses.json が、全マスの表から作った一覧とちがう。表から作った一覧：\n%s", b)
	}
	// 足した 415 は、本当に返る（書く道は Content-Type が JSON でないと読まない）
	s := newSoWorld(t)
	recipe := s.newRecipe(t)
	rec := s.call("POST", fmt.Sprintf("/api/recipes/%d/comments", recipe), `{"body":"x"}`, s.w.access, "Content-Type", "text/plain", "Idempotency-Key", nextKey())
	assertErr(t, rec, 415, "unsupported_media_type")
}
