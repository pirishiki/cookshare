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
	"os"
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
	add := func(table, why string) {
		if why != "" {
			reasons[table+"｜"+why]++
		}
	}
	for _, c := range favCells() {
		add("お気に入り", favImpossible(c))
	}
	for _, c := range postCells() {
		add("コメントを書く", postImpossible(c))
	}
	for _, c := range phAllCells() {
		add("写真", phImpossible(c))
	}
	for _, a := range tmActors {
		for _, s := range tmStates {
			if why, imp := tmImpossible(a, s); imp {
				add("コツ", why)
			}
		}
	}
	total := 0
	for k, n := range reasons {
		total += n
		why := k[strings.Index(k, "｜")+len("｜"):]
		if p := impossibleReasonProblems(why); len(p) != 0 {
			t.Errorf("%s：%v", k, p)
		}
	}
	// 数はちょうど（お気に入り 256−160＝96・書く 2688−1536＝1152・写真 18900−5376・コツ 3 組）。読み出しが壊れて 0 件で緑にならないように
	if want := 96 + 1152 + (18900 - 5376) + 3; total != want {
		t.Errorf("除いたマスの数 = %d、期待 %d", total, want)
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
	out := map[string][]int{}
	for road, set := range m {
		for st := range set {
			out[road] = append(out[road], st)
		}
		slices.Sort(out[road])
	}
	return out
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
