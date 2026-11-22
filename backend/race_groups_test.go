package main

// `go test -race` を複数の job に分けて動かす仕組み（scripts/race-groups.sh と .github/workflows/ci.yml）の検査。
// 目的：名前の書きまちがい・消したテストの名前の残り・グループの重なり・CI がグループを動かし忘れる形を、
// 普通の `go test` の段階で止める（-race の job は 8 分近くかかり、書きまちがいに気づくのが遅いため）。
// 決まりの本体：名前の一覧は scripts/race-groups.sh だけに書く（ここには書き写さない）。

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// script の「名前の配列」（NAME=( ... )）を読む。配列が見つからないのは検査の失敗（空で通さない）
func readRaceGroup(t *testing.T, script, arrayName string) []string {
	t.Helper()
	re := regexp.MustCompile(`(?m)^` + arrayName + `=\(([^)]*)\)`)
	m := re.FindStringSubmatch(script)
	if m == nil {
		t.Fatalf("scripts/race-groups.sh に %s=( ... ) の配列がありません", arrayName)
	}
	names := strings.Fields(m[1])
	if len(names) == 0 {
		t.Fatalf("%s が空です（空のグループは、何も確かめずに緑になる）", arrayName)
	}
	return names
}

// backend/ の下のテストファイルから、最上位の Test 関数の名前を全部集める
func topLevelTestNames(t *testing.T) map[string]int {
	t.Helper()
	files, err := filepath.Glob("*_test.go")
	if err != nil || len(files) == 0 {
		t.Fatalf("テストのファイルが見つかりません：%v", err)
	}
	found := map[string]int{}
	fset := token.NewFileSet()
	for _, f := range files {
		file, err := parser.ParseFile(fset, f, nil, 0)
		if err != nil {
			t.Fatalf("%s を読めません：%v", f, err)
		}
		for _, d := range file.Decls {
			fn, ok := d.(*ast.FuncDecl)
			if ok && fn.Recv == nil && strings.HasPrefix(fn.Name.Name, "Test") {
				found[fn.Name.Name]++
			}
		}
	}
	return found
}

func readRaceScript(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../scripts/race-groups.sh")
	if err != nil {
		t.Fatalf("scripts/race-groups.sh を読めません：%v", err)
	}
	return strings.ReplaceAll(string(b), "\r", "")
}

// 一覧の名前が、実在する最上位のテストと 1 つずつ一致する（書きまちがえると -run が何も選ばず、黙って緑になる）
func TestRaceGroups_NamesExistExactlyOnce(t *testing.T) {
	script := readRaceScript(t)
	existing := topLevelTestNames(t)
	for _, arr := range []string{"SLOW_TESTS", "HEAVY_TESTS"} {
		for _, name := range readRaceGroup(t, script, arr) {
			if existing[name] != 1 {
				t.Errorf("%s の「%s」は、最上位のテストとして %d 個あります（ちょうど 1 個でなければなりません）", arr, name, existing[name])
			}
		}
	}
}

// 同じ名前が 2 つのグループに入っていない（入っていると 2 回動いて、時間の見積もりもずれる）
func TestRaceGroups_NoOverlap(t *testing.T) {
	script := readRaceScript(t)
	seen := map[string]string{}
	for _, arr := range []string{"SLOW_TESTS", "HEAVY_TESTS"} {
		for _, name := range readRaceGroup(t, script, arr) {
			if prev, dup := seen[name]; dup {
				t.Errorf("「%s」が %s と %s の両方に入っています", name, prev, arr)
			}
			seen[name] = arr
		}
	}
}

// CI が 3 つのグループ（slow・heavy・rest）を全部動かす（1 つ抜けると、そのテストが -race にかからない）
func TestRaceGroups_CIRunsEveryGroup(t *testing.T) {
	b, err := os.ReadFile("../.github/workflows/ci.yml")
	if err != nil {
		t.Fatalf("ci.yml を読めません：%v", err)
	}
	ci := strings.ReplaceAll(string(b), "\r", "")
	m := regexp.MustCompile(`group:\s*\[([^\]]*)\]`).FindStringSubmatch(ci)
	if m == nil {
		t.Fatal("ci.yml に matrix の group: [ ... ] がありません")
	}
	got := map[string]bool{}
	for _, g := range strings.Split(m[1], ",") {
		got[strings.TrimSpace(g)] = true
	}
	for _, want := range []string{"slow", "heavy", "rest"} {
		if !got[want] {
			t.Errorf("ci.yml の matrix の group に「%s」がありません", want)
		}
	}
	if len(got) != 3 {
		t.Errorf("ci.yml の matrix の group が %d 個です（slow・heavy・rest の 3 個だけ。増やしたらこの検査も直す）", len(got))
	}
	if !strings.Contains(ci, "scripts/race-groups.sh ${{ matrix.group }}") {
		t.Error("ci.yml が scripts/race-groups.sh を matrix.group つきで呼んでいません")
	}
}
