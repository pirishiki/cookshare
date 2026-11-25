package main

// 第 3 段階 3-1「作ってみた」（サーバー）の落ちるテスト。
// 場面は docs/scenarios-stage3.md の CK1〜CK20（CK20 のテストは photos_review1_test.go）・GL1〜GL8、決まりの本体は docs/api-design-stage3.md（1・2・3・8・9 節）。
// 本番のコードは使わず、HTTP 越し（NewHandler）と SQL だけで確かめる。
// 実装が作る名前：表 cooks・cook_keys・tips・write_log、package 変数 maxCooksPerHour・maxTipsPerHour。
// 書く道：POST /api/recipes/{id}/cooks・GET /api/recipes/{id}/cooks/mine・DELETE /api/cooks/{id}。
// 詳細（GET /api/recipes/{id}）の返事の最上段に cookers（全員）・failReasons（作者本人だけ）・myLast（ログイン中の本人だけ）。

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const (
	ckMsgCookRate = "短い間に、たくさん記録されました。1 時間に「作ってみた」を記録できるのは 30 件までです。しばらくしてから、もう一度記録してください"
	ckMsgTipRate  = "短い間に、たくさんのコツが書かれました。1 時間に書けるコツは 20 件までです。しばらくしてから、もう一度書いてください"
)

// ckEnv は、O（レシピの作者）と R（O のレシピ）を作った環境。
type ckEnv struct {
	*testEnv
	o session
	r int64
}

func newCkEnv(t *testing.T) *ckEnv {
	t.Helper()
	e := newTestEnv(t)
	o := e.signup(t, 1)
	r := asInt(e.mustRecipe(t, o.access, validRecipe())["id"])
	return &ckEnv{testEnv: e, o: o, r: r}
}

func (e *ckEnv) cook(token string, recipe int64, body any, key string) *httptest.ResponseRecorder {
	target := fmt.Sprintf("/api/recipes/%d/cooks", recipe)
	if key == "" {
		return e.call("POST", target, body, token)
	}
	return e.call("POST", target, body, token, "Idempotency-Key", key)
}

func (e *ckEnv) good(t *testing.T, token string) map[string]any {
	t.Helper()
	return okMap(t, e.cook(token, e.r, map[string]any{"result": "good"}, nextKey()), 201)
}

func (e *ckEnv) fail(t *testing.T, token string, reasons ...string) map[string]any {
	t.Helper()
	return okMap(t, e.cook(token, e.r, map[string]any{"result": "fail", "reasons": reasons}, nextKey()), 201)
}

func (e *ckEnv) detail(t *testing.T, token string) map[string]any {
	t.Helper()
	return okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d", e.r), nil, token), 200)
}

func (e *ckEnv) cooks(t *testing.T) int     { return e.count(t, "SELECT COUNT(*) FROM cooks") }
func (e *ckEnv) cookKeys(t *testing.T) int  { return e.count(t, "SELECT COUNT(*) FROM cook_keys") }
func (e *ckEnv) tipsN(t *testing.T) int     { return e.count(t, "SELECT COUNT(*) FROM tips") }
func (e *ckEnv) writeLogN(t *testing.T) int { return e.count(t, "SELECT COUNT(*) FROM write_log") }

// CK1：good を記録 → 201。cookers 1・firstTime true。作者の詳細の failReasons は全部 0
func TestCooks_CK1_GoodFirst(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	m := e.good(t, a.access)
	if asInt(m["cookers"]) != 1 || m["firstTime"] != true {
		t.Fatalf("cookers=%v firstTime=%v、期待 1・true", m["cookers"], m["firstTime"])
	}
	c, _ := m["cook"].(map[string]any)
	if c == nil || c["result"] != "good" || asInt(c["recipeId"]) != e.r {
		t.Fatalf("cook の中身がちがう: %v", m)
	}
	if rs, ok := c["reasons"].([]any); !ok || len(rs) != 0 {
		t.Errorf("good の reasons は [] のはず: %v", c["reasons"])
	}
	assertISOUTC(t, c["createdAt"], "cook.createdAt")
	d := e.detail(t, e.o.access)
	fr, ok := d["failReasons"].(map[string]any)
	if !ok {
		t.Fatalf("作者の詳細に failReasons がない: %v", d)
	}
	for _, k := range []string{"taste", "moisture", "heat", "other"} {
		if v, present := fr[k]; !present || asInt(v) != 0 {
			t.Errorf("failReasons.%s = %v、期待 0（キーはある）", k, v)
		}
	}
	if got := e.count(t, "SELECT COUNT(*) FROM write_log WHERE user_id = ? AND kind = 'cook'", a.id); got != 1 {
		t.Errorf("write_log(cook) = %d 行、期待 1", got)
	}
}

// CK2：同じ番号札の 2 回目 → 200（最初の記録）。記録・write_log は 1 件のまま
func TestCooks_CK2_SameKeyReplays(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	key := nextKey()
	m1 := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 201)
	m2 := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"taste"}}, key), 200)
	id1, id2 := asInt(dig(m1, "cook", "id")), asInt(dig(m2, "cook", "id"))
	if id1 != id2 || dig(m2, "cook", "result") != "good" {
		t.Errorf("2 回目は最初の記録のはず: 1 回目 %v、2 回目 %v", m1["cook"], m2["cook"])
	}
	if asInt(m2["cookers"]) != 1 || m2["firstTime"] != true {
		t.Errorf("2 回目の cookers=%v firstTime=%v、期待 1・true（最初の記録そのまま）", m2["cookers"], m2["firstTime"])
	}
	if e.cooks(t) != 1 || e.writeLogN(t) != 1 || e.cookKeys(t) != 1 {
		t.Errorf("件数 cooks=%d write_log=%d cook_keys=%d、期待 1・1・1", e.cooks(t), e.writeLogN(t), e.cookKeys(t))
	}
}

// CK3：作った人の数は人数。A・B・C → A がもう 1 回（3 のまま・firstTime false）→ D（4・true）。記録の件数は 5
func TestCooks_CK3_CookersArePeople(t *testing.T) {
	e := newCkEnv(t)
	a, b, c, d := e.signup(t, 2), e.signup(t, 3), e.signup(t, 4), e.signup(t, 5)
	for i, s := range []session{a, b, c} {
		m := e.good(t, s.access)
		if asInt(m["cookers"]) != int64(i+1) || m["firstTime"] != true {
			t.Fatalf("%d 人目: cookers=%v firstTime=%v", i+1, m["cookers"], m["firstTime"])
		}
	}
	m := e.good(t, a.access)
	if asInt(m["cookers"]) != 3 || m["firstTime"] != false {
		t.Errorf("A の 2 回目: cookers=%v firstTime=%v、期待 3・false", m["cookers"], m["firstTime"])
	}
	m = e.good(t, d.access)
	if asInt(m["cookers"]) != 4 || m["firstTime"] != true {
		t.Errorf("D: cookers=%v firstTime=%v、期待 4・true", m["cookers"], m["firstTime"])
	}
	if e.cooks(t) != 5 {
		t.Errorf("記録の件数 = %d、期待 5", e.cooks(t))
	}
	// 詳細（誰が見ても）の cookers も人の数
	if got := asInt(e.detail(t, b.access)["cookers"]); got != 4 {
		t.Errorf("詳細の cookers = %d、期待 4", got)
	}
	// fail の人は「作った人」に数えない
	e2 := newCkEnv(t)
	x := e2.signup(t, 2)
	e2.fail(t, x.access, "taste")
	if got := asInt(e2.detail(t, x.access)["cookers"]); got != 0 {
		t.Errorf("fail だけのとき cookers = %d、期待 0", got)
	}
}

// CK4：失敗の理由のまとめ（人の数）。作者にだけ付く
func TestCooks_CK4_FailReasonsForOwnerOnly(t *testing.T) {
	e := newCkEnv(t)
	a, b, c := e.signup(t, 2), e.signup(t, 3), e.signup(t, 4)
	e.fail(t, a.access, "moisture")
	e.fail(t, b.access, "moisture", "heat")
	e.fail(t, c.access, "heat")
	e.fail(t, a.access, "moisture") // A の 2 回目は数えない
	fr, _ := e.detail(t, e.o.access)["failReasons"].(map[string]any)
	want := map[string]int64{"taste": 0, "moisture": 2, "heat": 2, "other": 0}
	for k, v := range want {
		if asInt(fr[k]) != v {
			t.Errorf("failReasons.%s = %v、期待 %d", k, fr[k], v)
		}
	}
	for name, tok := range map[string]string{"A": a.access, "B": b.access, "未ログイン": ""} {
		d := e.detail(t, tok)
		if _, has := d["failReasons"]; has {
			t.Errorf("%s の詳細に failReasons が付いている: %v", name, d["failReasons"])
		}
	}
}

// CK5：メモ（note）は本人だけ。本人の mine には出て、B・O の返事（詳細・mine・自分の記録）には出ない
func TestCooks_CK5_NoteIsPrivate(t *testing.T) {
	e := newCkEnv(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	const note = "塩が多かった"
	m := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"taste"}, "note": note}, nextKey()), 201)
	if dig(m, "cook", "note") != note {
		t.Errorf("記録した本人の返事に note がない: %v", m)
	}
	mine := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), nil, a.access), 200)
	if !strings.Contains(fmt.Sprint(mine), note) {
		t.Errorf("A 本人の mine に note がない: %v", mine)
	}
	for name, tok := range map[string]string{"O": e.o.access, "B": b.access, "未ログイン": ""} {
		if body := e.call("GET", fmt.Sprintf("/api/recipes/%d", e.r), nil, tok).Body.String(); strings.Contains(body, note) {
			t.Errorf("%s の詳細に note が出ている", name)
		}
	}
	for name, tok := range map[string]string{"O": e.o.access, "B": b.access} {
		rec := e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), nil, tok)
		assertStatus(t, rec, 200)
		if strings.Contains(rec.Body.String(), note) {
			t.Errorf("%s の mine に A の note が出ている", name)
		}
	}
	// myLast（A 本人の詳細）には note が出る。B には出ない
	if got := dig(e.detail(t, a.access), "myLast", "note"); got != note {
		t.Errorf("A の詳細の myLast.note = %v、期待 %q", got, note)
	}
	if _, has := e.detail(t, b.access)["myLast"]; has {
		t.Errorf("記録のない B の詳細に myLast が付いている")
	}
}

// CK6：fail の返事に、リベンジへの誘導（revenge 系の欄）がない
func TestCooks_CK6_NoRevengeNudge(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	rec := e.cook(a.access, e.r, map[string]any{"result": "fail"}, nextKey())
	assertStatus(t, rec, 201)
	if strings.Contains(strings.ToLower(rec.Body.String()), "revenge") {
		t.Errorf("fail の返事に revenge が入っている: %s", rec.Body.String())
	}
}

// CK7：形のまちがいは 400。番号札は記録せず、直して同じ番号札で送れる
func TestCooks_CK7_BadShapes(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	cases := []struct {
		name  string
		body  any
		field string
	}{
		{"result なし", map[string]any{}, "result"},
		{"result がちがう値", map[string]any{"result": "great"}, "result"},
		{"result が数", map[string]any{"result": 1}, "result"},
		{"fail の reasons に知らない理由", map[string]any{"result": "fail", "reasons": []string{"salty"}}, "reasons"},
		{"fail の reasons が重複", map[string]any{"result": "fail", "reasons": []string{"taste", "taste"}}, "reasons"},
		{"reasons が配列でない", map[string]any{"result": "fail", "reasons": "taste"}, "reasons"},
		{"good に reasons", map[string]any{"result": "good", "reasons": []string{"taste"}}, "reasons"},
		{"good に note", map[string]any{"result": "good", "note": "メモ"}, "note"},
		{"fail に tip", map[string]any{"result": "fail", "tip": "コツ"}, "tip"},
		{"note が文字でない", map[string]any{"result": "fail", "note": 5}, "note"},
		{"tip が文字でない", map[string]any{"result": "good", "tip": 5}, "tip"},
	}
	for _, c := range cases {
		key := nextKey()
		rec := e.cook(a.access, e.r, c.body, key)
		fields := assertErr(t, rec, 400, "invalid")
		if _, ok := fields[c.field]; !ok {
			t.Errorf("%s: fields.%s がない: %v", c.name, c.field, fields)
		}
		if e.cookKeys(t) != 0 || e.cooks(t) != 0 || e.writeLogN(t) != 0 {
			t.Fatalf("%s: 400 なのに記録が残った（cooks=%d keys=%d write_log=%d）", c.name, e.cooks(t), e.cookKeys(t), e.writeLogN(t))
		}
	}
	// 本文が壊れている・オブジェクトでない → 400（fields なし）
	for _, body := range []any{"{", "[]", "null", `"x"`} {
		assertErr(t, e.cook(a.access, e.r, body, nextKey()), 400, "invalid")
	}
	// 直して同じ番号札で送れる
	key := nextKey()
	assertErr(t, e.cook(a.access, e.r, map[string]any{"result": "great"}, key), 400, "invalid")
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 201)
}

// CK8：存在しない・削除されたレシピ → 404。cooks は増えない
func TestCooks_CK8_NoRecipe(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	assertErr(t, e.cook(a.access, 99999, map[string]any{"result": "good"}, nextKey()), 404, "not_found")
	gone := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/recipes/%d", gone), nil, e.o.access), 204)
	assertErr(t, e.cook(a.access, gone, map[string]any{"result": "good"}, nextKey()), 404, "not_found")
	if e.cooks(t) != 0 || e.writeLogN(t) != 0 {
		t.Errorf("404 なのに記録が増えた（cooks=%d write_log=%d）", e.cooks(t), e.writeLogN(t))
	}
	// 番号として読めない道は、メソッドによらず 404
	assertErr(t, e.call("POST", "/api/recipes/abc/cooks", map[string]any{"result": "good"}, a.access), 404, "not_found")
	// ログインなしは 401
	assertErr(t, e.cook("", e.r, map[string]any{"result": "good"}, nextKey()), 401, "unauthorized")
	assertErr(t, e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), nil, ""), 401, "unauthorized")
	assertErr(t, e.call("DELETE", "/api/cooks/1", nil, ""), 401, "unauthorized")
}

// CK9：作者が自分のレシピに good → 201。cookers に 1 人として数える
func TestCooks_CK9_OwnerCanCook(t *testing.T) {
	e := newCkEnv(t)
	m := e.good(t, e.o.access)
	if asInt(m["cookers"]) != 1 {
		t.Errorf("cookers = %v、期待 1", m["cookers"])
	}
}

// CK10：note・tip の長さと文字。500 字・200 字は通り、超えたら 400。使えない字は 400。見えない字だけは「空」＝付けない
func TestCooks_CK10_TextLimits(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	post := func(body map[string]any) *httptest.ResponseRecorder { return e.cook(a.access, e.r, body, nextKey()) }
	assertErr(t, post(map[string]any{"result": "fail", "note": rep("あ", 501)}), 400, "invalid")
	assertErr(t, post(map[string]any{"result": "good", "tip": rep("あ", 201)}), 400, "invalid")
	assertErr(t, post(map[string]any{"result": "fail", "note": "a\u0000b"}), 400, "invalid")
	assertErr(t, post(map[string]any{"result": "good", "tip": "a\u0000b"}), 400, "invalid")
	if e.cooks(t) != 0 {
		t.Fatalf("400 なのに記録が増えた")
	}
	okMap(t, post(map[string]any{"result": "fail", "note": rep("あ", 500)}), 201)
	okMap(t, post(map[string]any{"result": "good", "tip": rep("あ", 200)}), 201)
	// 見えない字だけ・空白だけは「空」。付けずに記録できる（note・tip の行は作らない）
	before := e.tipsN(t)
	zw := string(rune(0x200B)) // 幅のない空白（ソースに生の字を書かない）
	m := okMap(t, post(map[string]any{"result": "fail", "note": " " + zw + " "}), 201)
	if _, has := dig(m, "cook").(map[string]any)["note"]; has {
		t.Errorf("見えない字だけの note が保存された: %v", m)
	}
	okMap(t, post(map[string]any{"result": "good", "tip": zw}), 201)
	if e.tipsN(t) != before {
		t.Errorf("見えない字だけの tip で tips が増えた")
	}
}

// CK10 の続き：tip を付けると同じ記録に tips が 1 行（公開のコツ）。write_log に tip の行も
func TestCooks_CK18_TipSavedWithGood(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "弱火でじっくり"}, nextKey()), 201)
	if e.tipsN(t) != 1 {
		t.Fatalf("tips = %d 行、期待 1", e.tipsN(t))
	}
	if got := e.queryString(t, "SELECT body FROM tips"); got != "弱火でじっくり" {
		t.Errorf("tips.body = %q", got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM write_log WHERE kind = 'tip'"); got != 1 {
		t.Errorf("write_log(tip) = %d 行、期待 1", got)
	}
}

// CK11：本人が DELETE → 204。tips も消え、cookers はそのつど数え直す。2 回目は 404
func TestCooks_CK11_DeleteOwn(t *testing.T) {
	e := newCkEnv(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	m := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "コツ"}, nextKey()), 201)
	e.good(t, b.access)
	id := asInt(dig(m, "cook", "id"))
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", id), nil, a.access), 204)
	if e.tipsN(t) != 0 {
		t.Errorf("記録を消したのに tips が残っている")
	}
	if got := asInt(e.detail(t, b.access)["cookers"]); got != 1 {
		t.Errorf("A の記録を消したあとの cookers = %d、期待 1", got)
	}
	assertErr(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", id), nil, a.access), 404, "not_found")
	// write_log は消さない（作って消すを繰り返しても数が戻らない）
	if got := e.count(t, "SELECT COUNT(*) FROM write_log WHERE user_id = ?", a.id); got != 2 {
		t.Errorf("削除のあとの write_log(A) = %d 行、期待 2（cook と tip）", got)
	}
}

// CK12：他人の記録の DELETE → 404。記録は残る
func TestCooks_CK12_DeleteOthers(t *testing.T) {
	e := newCkEnv(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	id := asInt(dig(e.good(t, a.access), "cook", "id"))
	assertErr(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", id), nil, b.access), 404, "not_found")
	if e.cooks(t) != 1 {
		t.Errorf("他人の DELETE で記録が消えた")
	}
	assertErr(t, e.call("DELETE", "/api/cooks/abc", nil, b.access), 404, "not_found")
	assertErr(t, e.call("DELETE", "/api/cooks/99999", nil, b.access), 404, "not_found")
}

// CK13：記録 → 自分で DELETE → 同じ番号札で送り直し → 404（生き返らせない。cook_keys は残る）
func TestCooks_CK13_DeletedKeyDoesNotRevive(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	key := nextKey()
	m := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 201)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", asInt(dig(m, "cook", "id"))), nil, a.access), 204)
	assertErr(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 404, "not_found")
	if e.cooks(t) != 0 || e.cookKeys(t) != 1 {
		t.Errorf("cooks=%d cook_keys=%d、期待 0・1", e.cooks(t), e.cookKeys(t))
	}
}

// CK14：同時に同じ番号札 2 本 → 201 が 1 本・200 が 1 本。記録は 1 件
func TestCooks_CK14_ConcurrentSameKey(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	key := nextKey()
	recs := runConcurrent(2, func(int) *httptest.ResponseRecorder {
		return e.cook(a.access, e.r, map[string]any{"result": "good"}, key)
	})
	c := statusCounts(recs)
	if c[201] != 1 || c[200] != 1 {
		t.Fatalf("状態番号 %v、期待 201 が 1・200 が 1", c)
	}
	if e.cooks(t) != 1 || e.writeLogN(t) != 1 {
		t.Errorf("cooks=%d write_log=%d、期待 1・1", e.cooks(t), e.writeLogN(t))
	}
}

// CK15：記録の途中で書き込みが失敗 → 何も残らない（500）。tips の後（write_log）で失敗させる
func TestCooks_CK15_AtomicOnFailure(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	e.exec(t, `CREATE TRIGGER ck_fail BEFORE INSERT ON write_log BEGIN SELECT RAISE(ABORT, 'ck15'); END`)
	rec := e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "コツ"}, nextKey())
	assertErr(t, rec, 500, "server_error")
	if e.cooks(t) != 0 || e.cookKeys(t) != 0 || e.tipsN(t) != 0 || e.writeLogN(t) != 0 {
		t.Errorf("途中で失敗したのに残った（cooks=%d keys=%d tips=%d write_log=%d）", e.cooks(t), e.cookKeys(t), e.tipsN(t), e.writeLogN(t))
	}
	// 「ある」の対：トリガーを外せば通る
	e.exec(t, `DROP TRIGGER ck_fail`)
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "コツ"}, nextKey()), 201)
}

// 速さの上限（api-design-stage3.md の 8 節）：cook は 1 時間に 30 件。31 件目は 429 write_rate（Retry-After 付き）。
// 断ったときは何も残さない。1 時間たてば通る（ちょうど 1 時間前の行は数えない）
func TestCooks_GL1_WriteRateCook(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	for i := 0; i < 30; i++ {
		e.good(t, a.access)
	}
	before := e.cooks(t)
	key := nextKey()
	assertLimit(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), "write_rate", ckMsgCookRate, 3600)
	if e.cooks(t) != before || e.writeLogN(t) != 30 || e.count(t, "SELECT COUNT(*) FROM cook_keys WHERE key = ?", key) != 0 {
		t.Errorf("断ったのに記録が増えた")
	}
	e.clock.Advance(time.Hour)
	a = e.relogin(t, a)
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 201) // 同じ番号札で送り直せる
	// 別の人は影響を受けない
	b := e.signup(t, 3)
	e.good(t, b.access)
}

// 速さの上限：tip は 1 時間に 20 件（テストでは 2 件に差しかえる）。tip なしの記録は通る
func TestCooks_GL1_WriteRateTip(t *testing.T) {
	e := newCkEnv(t)
	swapVar(t, &maxTipsPerHour, 2)
	a := e.signup(t, 2)
	for i := 0; i < 2; i++ {
		okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "コツ"}, nextKey()), 201)
	}
	before := e.cooks(t)
	assertLimit(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "コツ"}, nextKey()), "write_rate", ckMsgTipRate, 3600)
	if e.cooks(t) != before || e.tipsN(t) != 2 {
		t.Errorf("tip の上限で断ったのに残った（cooks=%d tips=%d）", e.cooks(t), e.tipsN(t))
	}
	e.good(t, a.access) // tip なしは通る
}

// 掃除：write_log は 1 時間より古い行を消す。1 時間以内の行は消さない
func TestCooks_GL7_CleanupWriteLog(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	old := formatTS(e.clock.Now().Add(-time.Hour))
	recent := formatTS(e.clock.Now().Add(-time.Hour + time.Second))
	e.exec(t, "INSERT INTO write_log (user_id, kind, created_at) VALUES (?, 'cook', ?), (?, 'cook', ?)", a.id, old, a.id, recent)
	if err := e.store.Cleanup(e.clock.Now()); err != nil {
		t.Fatal(err)
	}
	if got := e.writeLogN(t); got != 1 {
		t.Errorf("掃除のあとの write_log = %d 行、期待 1（古い 1 行だけ消える）", got)
	}
}

// DB が満杯（L1）：書き足す道も 429 storage_full。番号札が済んでいれば先に 200。読む・消すは断らない
func TestCooks_GL4_GL6_StorageFull(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	key := nextKey()
	m := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 201)
	newFakeStorage(t, 100, 100)
	before := e.cooks(t)
	assertLimit(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, nextKey()), "storage_full", limMsgStorageFull, retryNone)
	if e.cooks(t) != before {
		t.Errorf("満杯で断ったのに増えた")
	}
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 200) // 番号札が済み → 先に 200
	okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), nil, a.access), 200)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", asInt(dig(m, "cook", "id"))), nil, a.access), 204)
}

// mine：自分の記録だけ・新しい順・50 件まで。ほかの人の記録は出ない
func TestCooks_CK16_MineOnlyOwnNewestFirst(t *testing.T) {
	e := newCkEnv(t)
	noWriteRate(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	var ids []int64
	for i := 0; i < 52; i++ {
		ids = append(ids, asInt(dig(e.good(t, a.access), "cook", "id")))
		e.clock.Advance(time.Second)
	}
	e.good(t, b.access)
	a = e.relogin(t, a)
	mine := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), nil, a.access), 200)
	list, _ := mine["cooks"].([]any)
	if len(list) != 50 {
		t.Fatalf("mine の件数 = %d、期待 50", len(list))
	}
	if first := asInt(list[0].(map[string]any)["id"]); first != ids[len(ids)-1] {
		t.Errorf("先頭は最新の記録のはず: %d、期待 %d", first, ids[len(ids)-1])
	}
	for _, it := range list {
		if asInt(it.(map[string]any)["recipeId"]) != e.r {
			t.Errorf("別のレシピの記録が混ざった")
		}
	}
	bm := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), nil, b.access), 200)
	if l, _ := bm["cooks"].([]any); len(l) != 1 {
		t.Errorf("B の mine = %d 件、期待 1（A の記録は出ない）", len(l))
	}
}

// myLast：ログイン中の本人の、このレシピの直近の記録（result・reasons・note）
func TestCooks_CK17_MyLastIsLatest(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	e.fail(t, a.access, "moisture")
	e.clock.Advance(time.Minute)
	a = e.relogin(t, a)
	e.good(t, a.access)
	e.clock.Advance(time.Second)
	a = e.relogin(t, a)
	ml, _ := e.detail(t, a.access)["myLast"].(map[string]any)
	if ml == nil || ml["result"] != "good" {
		t.Fatalf("myLast = %v、期待 直近の good", ml)
	}
	if _, has := e.detail(t, "")["myLast"]; has {
		t.Errorf("未ログインの詳細に myLast が付いている")
	}
}

// 表の作り：recipe_id に外部キーを付けない（レシピを消しても記録は残る）。tips は記録・レシピを消すと消える
func TestCooks_CK19_DeleteRecipeKeepsCooks(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "コツ"}, nextKey()), 201)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/recipes/%d", e.r), nil, e.o.access), 204)
	if e.cooks(t) != 1 {
		t.Errorf("レシピを消したら記録も消えた（残るはず）")
	}
	if e.tipsN(t) != 0 {
		t.Errorf("レシピを消したのに tips が残った")
	}
	if got := e.queryString(t, "SELECT recipe_title FROM cooks"); got != validRecipe()["title"] {
		t.Errorf("recipe_title = %q、期待 記録した時点の題名", got)
	}
}

// noWriteRate は、cook の速さの上限を、このテストの間だけ外す（上限とは別の決まりを確かめるテスト用）
func noWriteRate(t *testing.T) {
	t.Helper()
	swapVar(t, &maxCooksPerHour, 1<<30)
}
