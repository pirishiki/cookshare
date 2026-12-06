package main

// DEBUG の行（断った理由の行）の一括の確かめ。決まりの本体は docs/scenarios-logging.md の 2.9 節の DG6・DG10。
//   - DG6：全部の道の壊れた入力の一括（broken_inputs_sweep_test.go の bsRoutes・bsCells・bsCheck を、DEBUG にして流す）
//   - DG10：100 本の同時（半分が 400 番台）
// 個別の場面（DG1〜DG5 など）は、一括が届く状態しか見ないので、debug_log_test.go が見る。

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// dgLast は、直前の 1 回の返事（状態番号と本文）。一括の bsCheck は返事を返さないので、ハンドラーを包んで覚える
type dgLast struct {
	code int
	body string
}

func dgRecordHandler(inner http.Handler, last *dgLast) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// panic が漏れても覚える（defer）。一括は panic も 1 マスの失敗として扱う
		defer func() {
			if rec, ok := w.(*httptest.ResponseRecorder); ok {
				last.code, last.body = rec.Code, rec.Body.String()
			}
		}()
		inner.ServeHTTP(w, r)
	})
}

// dgCheckCell は、1 マス（1 回の要求）のログを確かめる純粋な関数。
// アクセスログがちょうど 1 行。400 番台なら、同じ request_id・同じ status の refused がちょうど 1 行で、code が返事の本文の code と同じ。
// 400 番台でなければ refused は 0 行。作りのまちがいの ERROR（refused_without_code）は 0 行。問題の文（なければ空）と、400 番台なら 1 を返す
func dgCheckCell(lines []map[string]any, code int, body string) (problem string, n400 int) {
	accs := lgAccess(lines)
	if len(accs) != 1 {
		return fmt.Sprintf("アクセスログが %d 行（期待 1 行）", len(accs)), 0
	}
	acc := accs[0]
	st, _ := acc["status"].(float64)
	var refs []map[string]any
	for _, m := range lines {
		if m["msg"] == dgRefusedMsg {
			refs = append(refs, m)
		}
		if m["refused_without_code"] != nil {
			return "refused_without_code の ERROR が出た（作りのまちがい）", 0
		}
	}
	if st < 400 || st >= 500 {
		if len(refs) != 0 {
			return fmt.Sprintf("status %v なのに refused が %d 行", st, len(refs)), 0
		}
		return "", 0
	}
	if len(refs) != 1 {
		return fmt.Sprintf("status %v の要求に refused が %d 行（期待 ちょうど 1 行）", st, len(refs)), 1
	}
	ref := refs[0]
	if ref["request_id"] != acc["request_id"] || ref["request_id"] == nil {
		return "refused の request_id がアクセスログとちがう", 1
	}
	if ref["status"] != st || float64(code) != st {
		return fmt.Sprintf("status が合わない（refused %v・アクセスログ %v・返事 %d）", ref["status"], st, code), 1
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		return "返事の本文が JSON として読めない（code を比べられない）", 1
	}
	if bodyCode, _ := m["code"].(string); bodyCode == "" || ref["code"] != bodyCode {
		return fmt.Sprintf("refused の code = %v、返事の本文の code = %v", ref["code"], m["code"]), 1
	}
	return "", 1
}

// 悪い例の表：一括の確かめの部品が、本当に「止まる」こと（実物にだけ当てると、部品が壊れても緑になる）
func TestDG6_CheckCellStopsOnBadLogs(t *testing.T) {
	acc := func(status int, id string) map[string]any {
		return map[string]any{"msg": "request", "status": float64(status), "request_id": id}
	}
	ref := func(status int, id, code string) map[string]any {
		return map[string]any{"msg": dgRefusedMsg, "status": float64(status), "request_id": id, "code": code}
	}
	body := `{"code":"invalid","detail":"x"}`
	cases := []struct {
		name     string
		lines    []map[string]any
		code     int
		body     string
		wantBad  bool
		want400s int
	}{
		{"良い：400 と refused が合う", []map[string]any{ref(400, "a", "invalid"), acc(400, "a")}, 400, body, false, 1},
		{"良い：200 で refused なし", []map[string]any{acc(200, "a")}, 200, `{}`, false, 0},
		{"悪い：400 に refused がない", []map[string]any{acc(400, "a")}, 400, body, true, 1},
		{"悪い：400 に refused が 2 行", []map[string]any{ref(400, "a", "invalid"), ref(400, "a", "invalid"), acc(400, "a")}, 400, body, true, 1},
		{"悪い：request_id がちがう", []map[string]any{ref(400, "b", "invalid"), acc(400, "a")}, 400, body, true, 1},
		{"悪い：status がちがう", []map[string]any{ref(404, "a", "invalid"), acc(400, "a")}, 400, body, true, 1},
		{"悪い：code がちがう", []map[string]any{ref(400, "a", "conflict"), acc(400, "a")}, 400, body, true, 1},
		{"悪い：200 なのに refused", []map[string]any{ref(200, "a", "invalid"), acc(200, "a")}, 200, `{}`, true, 0},
		{"悪い：アクセスログがない", []map[string]any{ref(400, "a", "invalid")}, 400, body, true, 0},
		{"悪い：作りのまちがいの ERROR", []map[string]any{{"msg": "x", "level": "ERROR", "refused_without_code": true}, acc(400, "a"), ref(400, "a", "invalid")}, 400, body, true, 0},
		{"悪い：返事の本文が JSON でない", []map[string]any{ref(400, "a", "invalid"), acc(400, "a")}, 400, "not json", true, 1},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			problem, n := dgCheckCell(c.lines, c.code, c.body)
			if (problem != "") != c.wantBad {
				t.Errorf("問題 = %q、止まるはずか = %v", problem, c.wantBad)
			}
			if n != c.want400s {
				t.Errorf("数えた 400 番台 = %d、期待 %d", n, c.want400s)
			}
		})
	}
}

// DG6：全部の道の壊れた入力を DEBUG で流す。400 番台のアクセスログ 1 行ごとに、同じ request_id の refused がちょうど 1 行
func TestDG6_SweepEveryFourHundredHasOneRefused(t *testing.T) {
	c := newBsCtx(t)
	// 準備（登録・投稿など）は INFO のハンドラーで済ませてある。ここから DEBUG の出力先と、新しいハンドラーに差しかえる
	buf := dgCapture(t)
	last := &dgLast{}
	c.buf = buf
	c.h = dgRecordHandler(NewHandler(c.store, c.clock, testJWTSecret), last)

	total, n400 := 0, 0
	var problems []string
	run := func(r *bsRoute, place bsPlace, mode bsMode, req bsReq) {
		if msg := c.bsCheck(t, r, place, mode, req); msg != "" {
			problems = append(problems, msg)
		}
		// bsCheck の最後の状態：buf は、このマスの分だけ入っている（bsCheck が流す前に空にする）
		lines := lgLines(t, buf)
		problem, n := dgCheckCell(lines, last.code, last.body)
		if problem != "" {
			problems = append(problems, fmt.Sprintf("[%s／%s／%s] %s", r.name, place, req.label, problem))
		}
		n400 += n
		total++
	}
	for _, r := range bsRoutes {
		for _, place := range bsAllPlaces {
			cells, mode, ok := bsCells(t, c, r, place)
			if !ok {
				continue
			}
			for _, req := range cells {
				run(r, place, mode, req)
			}
		}
	}
	for _, m := range []string{"GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"} {
		for _, p := range bsUnknownPaths {
			r := &bsRoute{name: "知らない道 " + m, method: m}
			run(r, plPath, modeReject, bsReq{label: p[:min(len(p), 40)], method: m, target: p})
		}
	}

	// 流したマスの数は、既存の一括の下限（bsMinCells・bsMinUnknown）の合計以上（表が空・短くなったら落ちる）
	minTotal := bsMinUnknown
	for _, m := range bsMinCells {
		minTotal += m
	}
	if total < minTotal {
		t.Errorf("流したマスが %d 個しかない（%d 個以上のはず。表が空・短くなっていないか）", total, minTotal)
	}
	// 下限は実数に近づける（レビュー R6。「1 以上」だけだと、ほとんどのマスが 400 番台でなくなっても通る）。
	// 2026-12-06 の実数：マス 3751 個のうち 400 番台 3440 件（約 92%）。壊れた入力の一括なので、ほとんどが断りになるはず
	if n400*10 < total*8 {
		t.Errorf("数えた 400 番台が %d 件（流したマス %d 個の 8 割より少ない。壊れた入力が断られなくなっていないか。一括の表に、断りにならないマスをたくさん足したときは、この下限を見直す）", n400, total)
	}
	// 0 件のまま合格にしない：数えた 400 番台が 1 以上
	if n400 < 1 {
		t.Fatalf("数えた 400 番台が %d 件（1 件以上のはず）。空振りの合格になっている", n400)
	}
	const maxShown = 30
	for i, p := range problems {
		if i == maxShown {
			t.Errorf("…ほか %d 件", len(problems)-maxShown)
			break
		}
		t.Error(p)
	}
	t.Logf("流したマス %d 個・400 番台 %d 件・問題 %d 件", total, n400, len(problems))
}

// DG10：100 本の同時（半分が 400 番台）。refused は 400 番台の数とちょうど同じ。request_id が 1 対 1。全部の行が JSON
func TestDG10_Concurrent100HalfRefused(t *testing.T) {
	e, buf := dgEnv(t)
	e.signup(t, 1)
	buf.Reset()
	const n = 100
	kinds := []struct {
		method, target string
		body           any
		status         int
	}{
		{"POST", "/api/auth/register", "{壊れた", 400},
		{"GET", "/api/auth/me", nil, 401},
		{"GET", "/api/recipes/99999", nil, 404},
		{"GET", "/api/auth/login", nil, 405},
	}
	recs := runConcurrent(n, func(i int) *httptest.ResponseRecorder {
		if i%2 == 0 {
			return e.call("GET", "/api/recipes", nil, "") // 成功（200）
		}
		k := kinds[(i/2)%len(kinds)]
		return e.call(k.method, k.target, k.body, "")
	})
	want4xx := 0
	for i, r := range recs {
		if i%2 == 0 {
			assertStatus(t, r, 200)
		} else {
			assertStatus(t, r, kinds[(i/2)%len(kinds)].status)
			want4xx++
		}
	}
	if want4xx != n/2 {
		t.Fatalf("（前提）400 番台の数 = %d、期待 %d", want4xx, n/2)
	}

	// 1 回の書き込み = ちょうど 1 行（途中で混ざらない）
	for i, w := range buf.Writes() {
		if strings.Count(w, "\n") != 1 || !strings.HasSuffix(w, "\n") {
			t.Fatalf("%d 回目の書き込みが 1 行になっていない: %q", i, w)
		}
	}
	lines := lgLines(t, buf) // 全部の行が JSON として読めること
	if got := len(lgAccess(lines)); got != n {
		t.Fatalf("アクセスログが %d 行（期待 %d 行）", got, n)
	}
	if got := dgAssertPaired(t, lines); got != n/2 {
		t.Errorf("数えた 400 番台が %d 件（期待 %d 件）", got, n/2)
	}
	if got := dgCount(lines, dgRefusedMsg); got != n/2 {
		t.Errorf("refused が %d 行（400 番台の数 %d とちょうど同じはず）", got, n/2)
	}
	seen := map[string]bool{}
	for _, m := range lines {
		if m["msg"] != dgRefusedMsg {
			continue
		}
		id, _ := m["request_id"].(string)
		if !lgReqID.MatchString(id) || seen[id] {
			t.Errorf("refused の request_id が不正か重なった: %q", id)
		}
		seen[id] = true
	}
}
