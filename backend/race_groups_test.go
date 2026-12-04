package main

// `go test -race` を複数の job に分けて動かす仕組み（scripts/race-groups.sh と .github/workflows/ci.yml）の検査。
// 目的：名前の書きまちがい・消したテストの名前の残り・グループの重なり・script の配線のまちがい・
// CI がグループを動かし忘れる形を、普通の `go test` の段階で止める
// （-race の job は数分かかり、書きまちがいに気づくのが遅いため。しかも -run は何も合わなくても成功する＝黙って緑になる）。
// 決まりの本体：名前の一覧は scripts/race-groups.sh だけに書く（ここには書き写さない）。
// 作り：検査を「文字列を受け取って問題の一覧を返す関数」にし、実物に当てるテストと、
// 悪い例で落ちる・良い例で落ちない表のテストを対にする（docs/test-quality-lint.md の「悪い例は止まる・良い例は止まらない」）。

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// 数を文字にする（問題の文に入れる）
func itoa(n int) string { return strconv.Itoa(n) }

var raceArrayNames = []string{"SLOW_TESTS", "HEAVY_TESTS"}

// script の名前の配列を読む。配列は 1 回だけ定義し、+= で足さない（足すと、検査が読まない名前が script だけで使われる）
func parseRaceArrays(script string) (map[string][]string, []string) {
	groups := map[string][]string{}
	var problems []string
	nameRe := regexp.MustCompile(`^Test[A-Za-z0-9_]+$`)
	for _, arr := range raceArrayNames {
		if n := len(regexp.MustCompile(`(?m)^`+arr+`=\(`).FindAllString(script, -1)); n != 1 {
			problems = append(problems, arr+" の定義が "+itoa(n)+" 個です（ちょうど 1 個）")
			continue
		}
		if regexp.MustCompile(`(?m)^\s*` + arr + `\+=`).MatchString(script) {
			problems = append(problems, arr+" に += で足す形があります（検査が読めない）")
		}
		// 1 行で閉じていること（複数行は、G1〜G12 のテストの読み取り〔lib.sh の script_table_list〕が読めない）
		m := regexp.MustCompile(`(?m)^` + arr + `=\(([^)\n]*)\)`).FindStringSubmatch(script)
		if m == nil {
			problems = append(problems, arr+" の配列を 1 行で読めません（複数行に分けている・閉じのかっこがない・中に ) がある）")
			continue
		}
		names := strings.Fields(m[1])
		if len(names) == 0 {
			problems = append(problems, arr+" が空です（空のグループは、何も確かめずに緑になる）")
		}
		for _, n := range names {
			if !nameRe.MatchString(n) {
				problems = append(problems, arr+" の「"+n+"」はテスト名の形ではありません")
			}
		}
		groups[arr] = names
	}
	return groups, problems
}

// 名前が実在する最上位のテストとちょうど 1 個ずつ一致し、グループの内外で重ならない
func checkRaceNames(groups map[string][]string, existing map[string]int) []string {
	var problems []string
	seen := map[string]string{}
	for _, arr := range raceArrayNames {
		for _, name := range groups[arr] {
			if existing[name] != 1 {
				problems = append(problems, arr+" の「"+name+"」は、最上位のテストとして "+itoa(existing[name])+" 個あります（ちょうど 1 個）")
			}
			if prev, dup := seen[name]; dup {
				problems = append(problems, "「"+name+"」が "+prev+" と "+arr+" の重なりで 2 回入っています")
			}
			seen[name] = arr
		}
	}
	return problems
}

// script の配線：名前の配列を group の名前から引く（行ごとの手書きは、slow と heavy の取りちがいを許す）。
// rest は両方の配列を -skip で外す
func checkRaceWiring(script string) []string {
	var problems []string
	if !regexp.MustCompile(`(?m)^\s*slow \| heavy\)`).MatchString(script) {
		problems = append(problems, "case に「slow | heavy)」の 1 行がありません")
	}
	if !strings.Contains(script, `declare -n tests="${group^^}_TESTS"`) {
		problems = append(problems, `配列を group の名前から引く行（declare -n tests="${group^^}_TESTS"）がありません`)
	}
	rest := regexp.MustCompile(`(?s)\n\s*rest\)\n(.*?)\n\s*;;`).FindStringSubmatch(script)
	switch {
	case rest == nil:
		problems = append(problems, "case に rest) の枝がありません")
	case !strings.Contains(rest[1], "-skip") || !strings.Contains(rest[1], "${SLOW_TESTS[@]}") || !strings.Contains(rest[1], "${HEAVY_TESTS[@]}"):
		problems = append(problems, "rest) の枝が、-skip で SLOW_TESTS と HEAVY_TESTS の両方を外していません")
	}
	return problems
}

// ci.yml：matrix の group が slow・heavy・rest のちょうど 3 つで、script を matrix.group つきで呼ぶ。
// RACE_FLAG は、-race を外す手元用の逃げ道なので、ci.yml に書かない
func checkRaceMatrix(ci string) []string {
	var problems []string
	m := regexp.MustCompile(`group:\s*\[([^\]]*)\]`).FindStringSubmatch(ci)
	if m == nil {
		return []string{"ci.yml に matrix の group: [ ... ] がありません"}
	}
	got := map[string]int{}
	total := 0
	for _, g := range strings.Split(m[1], ",") {
		got[strings.TrimSpace(g)]++
		total++
	}
	for _, want := range []string{"slow", "heavy", "rest"} {
		if got[want] != 1 {
			problems = append(problems, "matrix の group に「"+want+"」が "+itoa(got[want])+" 個あります（ちょうど 1 個）")
		}
	}
	if total != 3 {
		problems = append(problems, "matrix の group が "+itoa(total)+" 個です（3 個だけ。増やしたらこの検査も直す）")
	}
	if !strings.Contains(ci, "scripts/race-groups.sh ${{ matrix.group }}") {
		problems = append(problems, "ci.yml が scripts/race-groups.sh を matrix.group つきで呼んでいません")
	}
	if strings.Contains(ci, "RACE_FLAG") {
		problems = append(problems, "ci.yml に RACE_FLAG があります（-race が黙って外れる）")
	}
	// 1 つのグループが失敗しても、ほかは最後まで動かす（失敗の全体が 1 回で分かる）
	if !strings.Contains(ci, "fail-fast: false") {
		problems = append(problems, "matrix に fail-fast: false がありません")
	}
	return problems
}

// ci.yml のまとめ役の job（人が PR で見る -race の印はこの 1 つだけ）：3 つのグループを待ち、成功以外は全部失敗にする。
// always() がないと、グループが失敗したときこの job は「飛ばした」になり、PR の印が赤にならず失敗に気づけない
// （必須のチェックへ登録する名前なので、この形と名前を保つ）
// （逆に、結果を success と比べないと、取り消し・飛ばしが緑に見える）
func checkRaceAggregate(ci string) []string {
	m := regexp.MustCompile(`(?s)\n  backend-race:\n(.*?)(?:\n  [a-z][a-z-]*:\n|$)`).FindStringSubmatch(ci)
	if m == nil {
		return []string{"ci.yml に、まとめ役の job（backend-race:）がありません"}
	}
	var problems []string
	for _, want := range []string{
		// 人が PR で見る印の名前で、必須のチェックへ登録する名前でもあるので、変えない
		"name: backend-race（go test -race）\n",
		"needs: backend-race-groups",
		"if: ${{ always() && github.event_name == 'pull_request' }}", // main への push ではグループを動かさないので、この job も PR のときだけ
		"needs.backend-race-groups.result",
		`!= "success"`,
		"exit 1",
	} {
		if !strings.Contains(m[1], want) {
			problems = append(problems, "まとめ役の job に「"+want+"」がありません")
		}
	}
	if !strings.Contains(ci, "\n  backend-race-groups:\n") {
		problems = append(problems, "ci.yml に、グループの job（backend-race-groups:）がありません")
	}
	return problems
}

// backend/ の下のテストファイルから、最上位の Test 関数の名前と個数を集める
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

func readRepoFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s を読めません：%v", path, err)
	}
	return strings.ReplaceAll(string(b), "\r", "")
}

// 実物（scripts/race-groups.sh・ci.yml・テストの名前）が、上の検査を全部通る
func TestRaceGroups_RealFilesAreConsistent(t *testing.T) {
	script := readRepoFile(t, "../scripts/race-groups.sh")
	groups, problems := parseRaceArrays(script)
	problems = append(problems, checkRaceNames(groups, topLevelTestNames(t))...)
	problems = append(problems, checkRaceWiring(script)...)
	ci := readRepoFile(t, "../.github/workflows/ci.yml")
	problems = append(problems, checkRaceMatrix(ci)...)
	problems = append(problems, checkRaceAggregate(ci)...)
	for _, p := range problems {
		t.Error(p)
	}
	// 「問題なし」が、空の読み取りで偽に通っていない（実物から名前が読めている）
	if len(groups["SLOW_TESTS"]) == 0 || len(groups["HEAVY_TESTS"]) == 0 {
		t.Errorf("実物の script から名前を読めていません：%v", groups)
	}
}

const goodRaceScript = `SLOW_TESTS=(TestA)
HEAVY_TESTS=(TestB TestC)
case "$group" in
  slow | heavy)
    declare -n tests="${group^^}_TESTS"
    run_named "${tests[@]}"
    ;;
  rest)
    go test -skip "$(join_regex "${SLOW_TESTS[@]}" "${HEAVY_TESTS[@]}")" ./...
    ;;
esac
`

const goodRaceCI = "fail-fast: false\nmatrix:\n  group: [slow, heavy, rest]\nrun: bash scripts/race-groups.sh ${{ matrix.group }}\n"

// 悪い例は止まり、良い例は止まらない：配列の読み取り
func TestRaceGroups_ParseArrays_BadAndGood(t *testing.T) {
	good, problems := parseRaceArrays(goodRaceScript)
	if len(problems) != 0 || len(good["SLOW_TESTS"]) != 1 || len(good["HEAVY_TESTS"]) != 2 {
		t.Fatalf("良い例が止まりました：%v %v", good, problems)
	}
	bad := map[string]string{
		"空の配列":        strings.Replace(goodRaceScript, "SLOW_TESTS=(TestA)", "SLOW_TESTS=()", 1),
		"配列が 2 回定義":   goodRaceScript + "SLOW_TESTS=(TestZ)\n",
		"+= で足す":      goodRaceScript + "HEAVY_TESTS+=(TestZ)\n",
		"配列がない":       strings.Replace(goodRaceScript, "HEAVY_TESTS=(TestB TestC)", "", 1),
		"配列の中に ) がある": strings.Replace(goodRaceScript, "TestB TestC", "TestB # (x) TestC", 1),
		"複数行に分けている":   strings.Replace(goodRaceScript, "TestB TestC", "TestB\n  TestC", 1),
		"テスト名の形でない":   strings.Replace(goodRaceScript, "TestA", "Test-A", 1),
	}
	for name, script := range bad {
		if _, p := parseRaceArrays(script); len(p) == 0 {
			t.Errorf("悪い例「%s」が止まりませんでした", name)
		}
	}
}

// 悪い例は止まり、良い例は止まらない：名前の実在・重なり
func TestRaceGroups_CheckNames_BadAndGood(t *testing.T) {
	existing := map[string]int{"TestA": 1, "TestB": 1, "TestC": 1}
	if p := checkRaceNames(map[string][]string{"SLOW_TESTS": {"TestA"}, "HEAVY_TESTS": {"TestB", "TestC"}}, existing); len(p) != 0 {
		t.Fatalf("良い例が止まりました：%v", p)
	}
	bad := map[string]map[string][]string{
		"実在しない名前（書きまちがい）":  {"SLOW_TESTS": {"TestAA"}, "HEAVY_TESTS": {"TestB"}},
		"2 グループに同じ名前":      {"SLOW_TESTS": {"TestA"}, "HEAVY_TESTS": {"TestA"}},
		"同じグループに同じ名前が 2 回": {"SLOW_TESTS": {"TestA", "TestA"}, "HEAVY_TESTS": {"TestB"}},
	}
	for name, groups := range bad {
		if len(checkRaceNames(groups, existing)) == 0 {
			t.Errorf("悪い例「%s」が止まりませんでした", name)
		}
	}
	// 同じ名前のテストが 2 個ある（Go ではコンパイルエラーだが、検査としては「ちょうど 1 個」で止める）
	if len(checkRaceNames(map[string][]string{"SLOW_TESTS": {"TestA"}, "HEAVY_TESTS": {"TestB"}}, map[string]int{"TestA": 2, "TestB": 1})) == 0 {
		t.Error("悪い例「テストが 2 個ある」が止まりませんでした")
	}
}

// 悪い例は止まり、良い例は止まらない：script の配線（slow と heavy の取りちがい・rest の外し忘れ）
func TestRaceGroups_CheckWiring_BadAndGood(t *testing.T) {
	if p := checkRaceWiring(goodRaceScript); len(p) != 0 {
		t.Fatalf("良い例が止まりました：%v", p)
	}
	bad := map[string]string{
		"行ごとの手書きで取りちがえる": strings.Replace(goodRaceScript, "  slow | heavy)\n    declare -n tests=\"${group^^}_TESTS\"\n    run_named \"${tests[@]}\"",
			"  slow)\n    run_named \"${SLOW_TESTS[@]}\"\n    ;;\n  heavy)\n    run_named \"${SLOW_TESTS[@]}\"", 1),
		"配列を引く行がない":          strings.Replace(goodRaceScript, `declare -n tests="${group^^}_TESTS"`, `tests=(TestA)`, 1),
		"rest が HEAVY を外さない": strings.Replace(goodRaceScript, ` "${HEAVY_TESTS[@]}"`, "", 1),
		"rest が SLOW を外さない":  strings.Replace(goodRaceScript, `"${SLOW_TESTS[@]}" `, "", 1),
		"rest が -skip でない":   strings.Replace(goodRaceScript, "-skip", "-run", 1),
		"rest の枝がない":         strings.Replace(goodRaceScript, "  rest)\n", "  other)\n", 1),
	}
	for name, script := range bad {
		if len(checkRaceWiring(script)) == 0 {
			t.Errorf("悪い例「%s」が止まりませんでした", name)
		}
	}
}

// 悪い例は止まり、良い例は止まらない：ci.yml の matrix
func TestRaceGroups_CheckMatrix_BadAndGood(t *testing.T) {
	if p := checkRaceMatrix(goodRaceCI); len(p) != 0 {
		t.Fatalf("良い例が止まりました：%v", p)
	}
	bad := map[string]string{
		"matrix がない":         "run: bash scripts/race-groups.sh ${{ matrix.group }}\n",
		"2 個だけ":              strings.Replace(goodRaceCI, "[slow, heavy, rest]", "[slow, heavy]", 1),
		"4 個に増えた":            strings.Replace(goodRaceCI, "[slow, heavy, rest]", "[slow, heavy, rest, extra]", 1),
		"名前のタイポ":             strings.Replace(goodRaceCI, "heavy", "hevy", 1),
		"同じ名前が 2 回で 3 個":     strings.Replace(goodRaceCI, "[slow, heavy, rest]", "[slow, slow, rest]", 1),
		"script を呼ばない":       strings.Replace(goodRaceCI, "scripts/race-groups.sh ${{ matrix.group }}", "go test -race ./...", 1),
		"matrix.group を渡さない": strings.Replace(goodRaceCI, " ${{ matrix.group }}", "", 1),
		"RACE_FLAG が入る":      goodRaceCI + "env:\n  RACE_FLAG: \"\"\n",
		"fail-fast が外れた":     strings.Replace(goodRaceCI, "fail-fast: false\n", "", 1),
	}
	for name, ci := range bad {
		if len(checkRaceMatrix(ci)) == 0 {
			t.Errorf("悪い例「%s」が止まりませんでした", name)
		}
	}
}

const goodAggregateCI = `jobs:
  backend-race-groups:
    name: x
  backend-race:
    name: backend-race（go test -race）
    needs: backend-race-groups
    if: ${{ always() && github.event_name == 'pull_request' }}
    steps:
      - run: |
          if [ "${{ needs.backend-race-groups.result }}" != "success" ]; then
            exit 1
          fi
  frontend:
    name: y
`

// ci.yml の、どの job を main への push でも動かすか（2026-11-22。非公開だったときに、GitHub Actions の無料枠を守るために分けた。2026-12-05 に公開したあとも、分け方は変えていない＝理由は ci.yml の冒頭）。
// 重い 5 つは PR のときだけ（`if: ... github.event_name == 'pull_request'`）、軽い 3 つはいつでも動かす
// （軽い側に条件が付くと、main に入ったあとの確かめが黙って消える）。名前の一覧のほかに書き写さない。
// chrome-all（本物の Chrome の通しの確認を全部。2026-12-02 に通し 1 本の chrome-flow として足し、2026-12-05 に全部に変えて
// 名前も変えた）。job の名前に数字を入れない（下の ciJobBlock が、
// job の区切りを英字とハイフンで探すので、数字の入った名前は区切りとして見つからない）
var raceHeavyJobs = []string{"backend-race-groups", "backend-race", "linux-build", "infra", "scripts-test", "chrome-all"}
var raceLightJobs = []string{"backend", "frontend", "docs"}

// job の本文（`  名前:` から次の job の頭まで）を取り出す
func ciJobBlock(ci, job string) (string, bool) {
	m := regexp.MustCompile(`(?s)\n  ` + regexp.QuoteMeta(job) + `:\n(.*?)(?:\n  [a-z][a-z-]*:\n|$)`).FindStringSubmatch(ci)
	if m == nil {
		return "", false
	}
	return m[1], true
}

func checkCIPushScope(ci string) []string {
	var problems []string
	// 条件は行の全文で縛る（2026-11-23。`|| true` を足すと、いつでも真になってすり抜けたため）。行末の # コメントだけは許す。
	// まとめ役（backend-race）は always() つき、ほかの重い job は event_name だけの形に、ちょうど合うこと
	prOnly := regexp.MustCompile(`(?m)^    if: \$\{\{ github\.event_name == 'pull_request' \}\}(?: +#.*)?$`)
	aggOnly := regexp.MustCompile(`(?m)^    if: \$\{\{ always\(\) && github\.event_name == 'pull_request' \}\}(?: +#.*)?$`)
	anyIf := regexp.MustCompile(`(?m)^    if: `)
	for _, job := range raceHeavyJobs {
		block, ok := ciJobBlock(ci, job)
		want := prOnly
		if job == "backend-race" {
			want = aggOnly
		}
		switch {
		case !ok:
			problems = append(problems, "ci.yml に job「"+job+"」がありません")
		case !want.MatchString(block) || len(anyIf.FindAllString(block, -1)) != 1:
			problems = append(problems, "重い job「"+job+"」の条件が、PR のときだけ動かす形（"+want.String()+"）にちょうど合いません")
		}
	}
	for _, job := range raceLightJobs {
		block, ok := ciJobBlock(ci, job)
		switch {
		case !ok:
			problems = append(problems, "ci.yml に job「"+job+"」がありません")
		case strings.Contains(block, "github.event_name"):
			problems = append(problems, "軽い job「"+job+"」に event_name の条件があります（main に入ったあとの確かめが消える）")
		}
	}
	// main への push の取りこぼしを防ぐ：push のきっかけが残っていること
	if !regexp.MustCompile(`(?m)^  push:\n    branches: \[main\]`).MatchString(ci) {
		problems = append(problems, "ci.yml の on: に push（branches: [main]）がありません")
	}
	return problems
}

func TestRaceGroups_RealCIPushScope(t *testing.T) {
	for _, p := range checkCIPushScope(readRepoFile(t, "../.github/workflows/ci.yml")) {
		t.Error(p)
	}
}

const goodPushScopeCI = `on:
  pull_request:
  push:
    branches: [main]
jobs:
  backend:
    name: a
  backend-race-groups:
    name: b
    if: ${{ github.event_name == 'pull_request' }}
  backend-race:
    name: c
    if: ${{ always() && github.event_name == 'pull_request' }}
  frontend:
    name: d
  linux-build:
    name: e
    if: ${{ github.event_name == 'pull_request' }}
  infra:
    name: f
    if: ${{ github.event_name == 'pull_request' }}
  scripts-test:
    name: g
    if: ${{ github.event_name == 'pull_request' }}
  chrome-all:
    name: i
    if: ${{ github.event_name == 'pull_request' }}
  docs:
    name: h
`

// 悪い例は止まり、良い例は止まらない：どの job を main への push でも動かすか
func TestRaceGroups_CheckPushScope_BadAndGood(t *testing.T) {
	if p := checkCIPushScope(goodPushScopeCI); len(p) != 0 {
		t.Fatalf("良い例が止まりました：%v", p)
	}
	// 良い例：行末の # コメントは許す（本物の ci.yml の形）
	withComment := strings.Replace(goodPushScopeCI, "  infra:\n    name: f\n    if: ${{ github.event_name == 'pull_request' }}\n", "  infra:\n    name: f\n    if: ${{ github.event_name == 'pull_request' }}  # main への push では動かさない\n", 1)
	if withComment == goodPushScopeCI {
		t.Fatal("良い例（コメントつき）を作れていない")
	}
	if p := checkCIPushScope(withComment); len(p) != 0 {
		t.Fatalf("良い例（行末のコメントつき）が止まりました：%v", p)
	}
	cond := "    if: ${{ github.event_name == 'pull_request' }}\n"
	bad := map[string]string{
		"重い job（infra）の条件が消えた":        strings.Replace(goodPushScopeCI, "  infra:\n    name: f\n"+cond, "  infra:\n    name: f\n", 1),
		"重い job（linux-build）の条件が消えた":  strings.Replace(goodPushScopeCI, "  linux-build:\n    name: e\n"+cond, "  linux-build:\n    name: e\n", 1),
		"重い job（scripts-test）の条件が消えた": strings.Replace(goodPushScopeCI, "  scripts-test:\n    name: g\n"+cond, "  scripts-test:\n    name: g\n", 1),
		"重い job（chrome-all）の条件が消えた":   strings.Replace(goodPushScopeCI, "  chrome-all:\n    name: i\n"+cond, "  chrome-all:\n    name: i\n", 1),
		"グループの job の条件が消えた":           strings.Replace(goodPushScopeCI, "  backend-race-groups:\n    name: b\n"+cond, "  backend-race-groups:\n    name: b\n", 1),
		"まとめ役が always() だけ":           strings.Replace(goodPushScopeCI, "always() && github.event_name == 'pull_request'", "always()", 1),
		"軽い job（backend）に条件が付いた":      strings.Replace(goodPushScopeCI, "  backend:\n    name: a\n", "  backend:\n    name: a\n"+cond, 1),
		"軽い job（docs）に条件が付いた":         strings.Replace(goodPushScopeCI, "  docs:\n    name: h\n", "  docs:\n    name: h\n"+cond, 1),
		"push のきっかけが消えた":              strings.Replace(goodPushScopeCI, "  push:\n    branches: [main]\n", "", 1),
		"job の名前が変わった（検査から外れる）":       strings.Replace(goodPushScopeCI, "  infra:\n", "  infra-x:\n", 1),
		// 2026-11-23（最初のレビューの任意 1）：条件の後ろに足して、いつでも真にする形。行の全文で縛る
		"重い job（infra）の条件に || true":        strings.Replace(goodPushScopeCI, "  infra:\n    name: f\n"+cond, "  infra:\n    name: f\n    if: ${{ github.event_name == 'pull_request' || true }}\n", 1),
		"重い job（infra）の条件の前に true ||":      strings.Replace(goodPushScopeCI, "  infra:\n    name: f\n"+cond, "  infra:\n    name: f\n    if: ${{ true || github.event_name == 'pull_request' }}\n", 1),
		"まとめ役の条件に || true":                 strings.Replace(goodPushScopeCI, "always() && github.event_name == 'pull_request'", "always() && github.event_name == 'pull_request' || true", 1),
		"重い job（infra）にまとめ役の always() の条件": strings.Replace(goodPushScopeCI, "  infra:\n    name: f\n"+cond, "  infra:\n    name: f\n    if: ${{ always() && github.event_name == 'pull_request' }}\n", 1),
	}
	for name, ci := range bad {
		if len(checkCIPushScope(ci)) == 0 {
			t.Errorf("悪い例「%s」が止まりませんでした", name)
		}
	}
}

// 悪い例は止まり、良い例は止まらない：まとめ役の job
func TestRaceGroups_CheckAggregate_BadAndGood(t *testing.T) {
	if p := checkRaceAggregate(goodAggregateCI); len(p) != 0 {
		t.Fatalf("良い例が止まりました：%v", p)
	}
	bad := map[string]string{
		"まとめ役がない":                strings.Replace(goodAggregateCI, "  backend-race:\n", "  backend-other:\n", 1),
		"job の名前が変わった":           strings.Replace(goodAggregateCI, "name: backend-race（go test -race）", "name: backend-race", 1),
		"always() がない":           strings.Replace(goodAggregateCI, "    if: ${{ always() && github.event_name == 'pull_request' }}\n", "", 1),
		"always() だけ（PR の条件がない）": strings.Replace(goodAggregateCI, "always() && github.event_name == 'pull_request'", "always()", 1),
		"needs がない":              strings.Replace(goodAggregateCI, "    needs: backend-race-groups\n", "", 1),
		"結果を見ない":                 strings.Replace(goodAggregateCI, "needs.backend-race-groups.result", "needs.other.result", 1),
		"success 以外を失敗にしない":      strings.Replace(goodAggregateCI, `!= "success"`, `== "failure"`, 1),
		"失敗で終わらない":               strings.Replace(goodAggregateCI, "exit 1", "true", 1),
		"グループの job がない":          strings.Replace(goodAggregateCI, "  backend-race-groups:\n    name: x\n", "", 1),
	}
	for name, ci := range bad {
		if len(checkRaceAggregate(ci)) == 0 {
			t.Errorf("悪い例「%s」が止まりませんでした", name)
		}
	}
}

// 場面の番号（G1〜Gn）が、テスト関数（scripts/test/test_race_groups.sh の test_G<番号>_）と、
// 場面の文書（docs/scenarios-race-groups.md の表の行）と、「G1〜Gn」と書いた他の場所で食いちがわない
func checkRaceScenes(testScript, doc string, mentions map[string]string) []string {
	var problems []string
	collect := func(re *regexp.Regexp, text string) map[int]bool {
		got := map[int]bool{}
		for _, m := range re.FindAllStringSubmatch(text, -1) {
			n, _ := strconv.Atoi(m[1])
			got[n] = true
		}
		return got
	}
	inTests := collect(regexp.MustCompile(`(?m)^test_G(\d+)_`), testScript)
	inDoc := collect(regexp.MustCompile(`(?m)^\| G(\d+) \|`), doc)
	if len(inTests) == 0 {
		problems = append(problems, "テスト関数 test_G<番号>_ が 1 つも見つかりません")
	}
	max := 0
	for n := range inTests {
		if !inDoc[n] {
			problems = append(problems, "G"+itoa(n)+" はテストにあるが、場面の文書の表にない")
		}
		if n > max {
			max = n
		}
	}
	for n := range inDoc {
		if !inTests[n] {
			problems = append(problems, "G"+itoa(n)+" は場面の文書の表にあるが、テストがない")
		}
	}
	for n := 1; n <= max; n++ {
		if !inTests[n] {
			problems = append(problems, "G"+itoa(n)+" が抜けています（番号は 1 から続ける）")
		}
	}
	for where, text := range mentions {
		for _, m := range regexp.MustCompile(`G1〜G(\d+)`).FindAllStringSubmatch(text, -1) {
			if n, _ := strconv.Atoi(m[1]); n != max {
				problems = append(problems, where+" の「G1〜G"+m[1]+"」が、実際の最大 G"+itoa(max)+" とちがいます")
			}
		}
	}
	return problems
}

func TestRaceGroups_RealScenesAreConsistent(t *testing.T) {
	problems := checkRaceScenes(
		readRepoFile(t, "../scripts/test/test_race_groups.sh"),
		readRepoFile(t, "../docs/scenarios-race-groups.md"),
		map[string]string{
			"README.md":                        readRepoFile(t, "../README.md"),
			"docs/requirements.md":             readRepoFile(t, "../docs/requirements.md"),
			"docs/scenarios-race-groups.md":    readRepoFile(t, "../docs/scenarios-race-groups.md"),
			"scripts/test/test_race_groups.sh": readRepoFile(t, "../scripts/test/test_race_groups.sh"),
		})
	for _, p := range problems {
		t.Error(p)
	}
}

// 悪い例は止まり、良い例は止まらない：場面の番号
func TestRaceGroups_CheckScenes_BadAndGood(t *testing.T) {
	const tests = "test_G1_a() {\n}\ntest_G2_b() {\n}\n"
	const doc = "| G1 | x | y |\n| G2 | x | y |\n"
	if p := checkRaceScenes(tests, doc, map[string]string{"readme": "場面 G1〜G2"}); len(p) != 0 {
		t.Fatalf("良い例が止まりました：%v", p)
	}
	bad := map[string][3]string{
		"文書に行がない":     {tests, "| G1 | x | y |\n", ""},
		"テストがない":      {"test_G1_a() {\n}\n", doc, ""},
		"番号が飛ぶ":       {"test_G1_a() {\n}\ntest_G3_b() {\n}\n", "| G1 | x | y |\n| G3 | x | y |\n", ""},
		"テストが 1 つもない": {"", doc, ""},
		"他の場所の範囲が古い":  {tests, doc, "場面 G1〜G1"},
	}
	for name, c := range bad {
		if len(checkRaceScenes(c[0], c[1], map[string]string{"readme": c[2]})) == 0 {
			t.Errorf("悪い例「%s」が止まりませんでした", name)
		}
	}
}
