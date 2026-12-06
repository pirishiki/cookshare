package main

// テスト品質の検査（Go 側）。決まりの本体は docs/test-quality-lint.md。
// 画面のテストの lint（frontend/eslint.config.js）と同じ形：テストを黙って飛ばす t.Skip を、理由つきの一覧にあるものだけに止める。
// 飛ばしたテストは「通った」ことにならないのに、go test は緑になる（偽の合格）。

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
)

// allowedSkips は、t.Skip を呼んでよいテストファイルと、その数と理由。
// 足すときは、「飛ばしたまま緑になっても困らない」理由を書く（飛ばした結果、確かめていないことが残らないか）。
var allowedSkips = map[string]struct {
	count  int
	reason string
}{
	// 基準（X7/1）が取れていなければ X7/1 自身が失敗するので、飛ばしても緑にならない
	"logging_review2_test.go": {2, "基準の測定（X7/1）が失敗すれば、そのテスト自身が落ちるので、飛ばしは緑にならない"},
	// 正解表の作り直し用（COOKSHARE_UPDATE_GOLDEN=1 のときだけ動く）。確かめは GoMatchesGolden・GoldenSanity が毎回行う
	"validate_codepoints_test.go": {1, "正解表を作り直す道具で、確かめるテストではない。確かめは同じファイルの GoMatchesGolden・GoldenSanity が毎回動く"},
	// README の jq の例を実行するテスト（DG23）。手元に jq がないときだけ飛ぶ。CI（環境変数 CI がある所）では、jq がなければ失敗にする
	"debug_log_readme_test.go": {1, "手元に jq がないときだけ飛ぶ。CI では jq がなければ t.Fatal にしているので、飛ばしたまま CI が緑になることはない"},
	// 手元で画面をコピーした（build-linux.sh のあと）ときだけ飛ぶ。CI の backend job は画面をコピーしないので走る
	"web_review_test.go": {1, "backend/web/ に本物の index.html があるときだけ飛ぶ。CI の backend job は画面をコピーしないので、そこでは必ず走る"},
}

// countSkips は、Go のソースの中の t.Skip・t.Skipf・t.SkipNow の「参照」の数を返す（コメント・文字列の中は数えない）。
// 呼びだけでなく、`skip := t.Skip` のように呼ばずに別名へ取り出す形も数える（呼びだけを見ると、別名で回避される）
func countSkips(src string) (int, error) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "x_test.go", src, 0)
	if err != nil {
		return 0, err
	}
	n := 0
	ast.Inspect(f, func(node ast.Node) bool {
		sel, ok := node.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		switch sel.Sel.Name {
		case "Skip", "Skipf", "SkipNow":
			n++
		}
		return true
	})
	return n, nil
}

// 悪い例は数えられ、良い例（コメント・文字列・別の名前）は数えない（「ある」の対）
func TestTestQuality_CountSkipsFindsRealCallsOnly(t *testing.T) {
	cases := []struct {
		name string
		src  string
		want int
	}{
		{"t.Skip", "package p\nfunc T(t *testing.T) { t.Skip(\"x\") }", 1},
		{"t.Skipf", "package p\nfunc T(t *testing.T) { t.Skipf(\"x %d\", 1) }", 1},
		{"t.SkipNow", "package p\nfunc T(t *testing.T) { t.SkipNow() }", 1},
		{"サブテストの中の t.Skip", "package p\nfunc T(t *testing.T) { t.Run(\"a\", func(t *testing.T) { t.Skip() }) }", 1},
		{"呼ばずに別名へ取り出す（skip := t.Skip）", "package p\nfunc T(t *testing.T) { skip := t.Skip; skip(\"x\") }", 1},
		{"コメントの中は数えない", "package p\n// t.Skip(\"x\")\nfunc T(t *testing.T) {}", 0},
		{"文字列の中は数えない", "package p\nfunc T(t *testing.T) { _ = \"t.Skip()\" }", 0},
		{"別の名前（Skipper）は数えない", "package p\nfunc T(t *testing.T) { t.Skipper() }", 0},
	}
	for _, c := range cases {
		got, err := countSkips(c.src)
		if err != nil {
			t.Fatalf("%s: 読めない: %v", c.name, err)
		}
		if got != c.want {
			t.Errorf("%s: want %d, got %d", c.name, c.want, got)
		}
	}
}

// 全部のテストファイルを調べ、一覧にない t.Skip（と、一覧より増えた数）があれば落とす。
// 一覧にあるのに t.Skip がなくなったファイルも落とす（古い許可が残らないように）。
func TestTestQuality_NoUnlistedSkips(t *testing.T) {
	// backend/ の下の全部の .go を調べる（サブフォルダ・_test.go でない補助ファイルの t.Skip も見落とさない）。
	// 一覧のファイル名は、backend/ からの相対パス（/ 区切り）
	var files []string
	err := filepath.WalkDir(".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && strings.HasSuffix(p, ".go") {
			files = append(files, filepath.ToSlash(p))
		}
		return nil
	})
	if err != nil || len(files) < 20 {
		t.Fatalf("Go のファイルが見つからない（検査するものがない）: %v（%d 件）", err, len(files))
	}
	found := map[string]int{}
	for _, name := range files {
		b, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("%s を読めない: %v", name, err)
		}
		n, err := countSkips(string(b))
		if err != nil {
			t.Fatalf("%s を解釈できない: %v", name, err)
		}
		if n > 0 {
			found[name] = n
		}
	}
	var problems []string
	for name, n := range found {
		allow, ok := allowedSkips[name]
		if !ok {
			problems = append(problems, name+": 一覧にない t.Skip が "+strconv.Itoa(n)+" 件（黙って飛ばすと緑になる。外すか、allowedSkips に理由つきで足す）")
		} else if n != allow.count {
			problems = append(problems, name+": t.Skip が "+strconv.Itoa(n)+" 件で、一覧の "+strconv.Itoa(allow.count)+" 件と合わない（増やしたなら理由を見直す）")
		}
	}
	for name, allow := range allowedSkips {
		if _, ok := found[name]; !ok {
			problems = append(problems, name+": 一覧にあるのに t.Skip がない（一覧から外す）")
		}
		if strings.TrimSpace(allow.reason) == "" {
			problems = append(problems, name+": 理由が空")
		}
	}
	sort.Strings(problems)
	for _, p := range problems {
		t.Error(p)
	}
}
