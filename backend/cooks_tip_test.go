package main

// 第 3 段階 3-1 の画面の PR で足した道：PUT /api/cooks/{id}/tip（あとからコツを付ける・置きかえる）。
// 決まりの本体は docs/api-design-stage3.md の 4 節（本人の good の記録だけ・置きかえ・fail は 400・成功は 204）と 8 節（tip の速さ・満杯）。
// 場面は docs/scenarios-stage3.md の TP2（付ける・置きかえ）・TP3（fail は 400）・TP9〜TP13（この PR で足した場面）。
// 実装より先に書いた落ちるテスト。HTTP 越し（NewHandler）と SQL だけで確かめる。

import (
	"fmt"
	"net/http/httptest"
	"testing"
)

const (
	tipMsgEmpty  = "コツを入れてください"
	tipMsgLong   = "コツは200文字以内で入力してください"
	tipMsgOnFail = "失敗の記録には、コツを付けられません"
)

func (e *ckEnv) putTip(token string, cookID int64, body any) *httptest.ResponseRecorder {
	return e.call("PUT", fmt.Sprintf("/api/cooks/%d/tip", cookID), body, token)
}

func (e *ckEnv) tipBody(t *testing.T, cookID int64) string {
	t.Helper()
	return e.queryString(t, "SELECT body FROM tips WHERE cook_id = ?", cookID)
}

// TP2：本人の good の記録に、あとから付ける → 204（本文なし）。もう一度送ると置きかえ（行は 1 つのまま・番号も同じ）
func TestCooks_TP2_PutTipAddsAndReplaces(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	id := asInt(dig(e.good(t, a.access), "cook", "id"))
	rec := e.putTip(a.access, id, map[string]any{"body": "水を少なめに"})
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 の本文が空でない: %q", rec.Body.String())
	}
	if got := e.tipBody(t, id); got != "水を少なめに" {
		t.Fatalf("tips.body = %q", got)
	}
	tipID := e.count(t, "SELECT id FROM tips WHERE cook_id = ?", id)
	assertStatus(t, e.putTip(a.access, id, map[string]any{"body": "  水をもっと少なめに  "}), 204)
	if got := e.tipBody(t, id); got != "水をもっと少なめに" {
		t.Errorf("置きかえのあとの tips.body = %q（前後の空白は取る）", got)
	}
	if n := e.tipsN(t); n != 1 {
		t.Errorf("tips = %d 行、期待 1（置きかえ。2 つ目を作らない）", n)
	}
	if got := e.count(t, "SELECT id FROM tips WHERE cook_id = ?", id); got != tipID {
		t.Errorf("置きかえでコツの番号が変わった: %d → %d（なるほど〔3-2〕が付く先が変わる）", tipID, got)
	}
	// 記録と一緒に付けたコツも、あとから置きかえられる
	id2 := asInt(dig(okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "最初のコツ"}, nextKey()), 201), "cook", "id"))
	assertStatus(t, e.putTip(a.access, id2, map[string]any{"body": "直したコツ"}), 204)
	if got := e.tipBody(t, id2); got != "直したコツ" {
		t.Errorf("記録と一緒に付けたコツの置きかえ: %q", got)
	}
	// 成功したときだけ write_log に tip が 1 行ずつ（POST の tip つき 1 行 ＋ PUT 3 回）
	if got := e.count(t, "SELECT COUNT(*) FROM write_log WHERE user_id = ? AND kind = 'tip'", a.id); got != 4 {
		t.Errorf("write_log(tip) = %d 行、期待 4", got)
	}
}

// TP3：fail の記録には付けられない → 400（fields.tip）。tips も write_log も増えない
func TestCooks_TP3_PutTipOnFailIs400(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	id := asInt(dig(e.fail(t, a.access, "taste"), "cook", "id"))
	before := e.writeLogN(t)
	assertFieldErr(t, e.putTip(a.access, id, map[string]any{"body": "コツ"}), "tip", tipMsgOnFail)
	if e.tipsN(t) != 0 || e.writeLogN(t) != before {
		t.Errorf("400 なのに増えた（tips=%d write_log=%d→%d）", e.tipsN(t), before, e.writeLogN(t))
	}
}

// TP9：他人の記録・ない記録・消した記録は 404（あるかを教えない）。ログインなしは 401。道の形・メソッド
func TestCooks_TP9_PutTipOwnerAndRoute(t *testing.T) {
	e := newCkEnv(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	id := asInt(dig(e.good(t, a.access), "cook", "id"))
	assertErr(t, e.putTip(b.access, id, map[string]any{"body": "横取り"}), 404, "not_found")
	assertErr(t, e.putTip(e.o.access, id, map[string]any{"body": "作者でも他人の記録には付けない"}), 404, "not_found")
	assertErr(t, e.putTip(a.access, 99999, map[string]any{"body": "コツ"}), 404, "not_found")
	if e.tipsN(t) != 0 {
		t.Fatalf("404 なのに tips が増えた")
	}
	assertErr(t, e.putTip("", id, map[string]any{"body": "コツ"}), 401, "unauthorized")
	// メソッドちがいは 405（Allow: PUT）。番号として読めない・下の道がちがうものは、メソッドによらず 404
	rec := e.call("GET", fmt.Sprintf("/api/cooks/%d/tip", id), nil, a.access)
	assertErr(t, rec, 405, "method_not_allowed")
	if rec.Header().Get("Allow") != "PUT" {
		t.Errorf("Allow = %q、期待 PUT", rec.Header().Get("Allow"))
	}
	assertErr(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d/tip", id), nil, a.access), 405, "method_not_allowed") // DELETE は 3-2 で作る
	assertErr(t, e.call("PUT", "/api/cooks/abc/tip", map[string]any{"body": "x"}, a.access), 404, "not_found")
	assertErr(t, e.call("PUT", "/api/cooks/0/tip", map[string]any{"body": "x"}, a.access), 404, "not_found")
	assertErr(t, e.call("PUT", fmt.Sprintf("/api/cooks/%d/tips", id), map[string]any{"body": "x"}, a.access), 404, "not_found")
	assertErr(t, e.call("PUT", fmt.Sprintf("/api/cooks/%d/tip/x", id), map[string]any{"body": "x"}, a.access), 404, "not_found")
	// 既存の道（記録の削除）は変わらない
	assertErr(t, e.call("GET", fmt.Sprintf("/api/cooks/%d", id), nil, a.access), 405, "method_not_allowed")
	// 消した記録は 404（生き返らせない）
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", id), nil, a.access), 204)
	assertErr(t, e.putTip(a.access, id, map[string]any{"body": "コツ"}), 404, "not_found")
}

// TP10：本文の形・使えない字・長さ。数え方は画面（validate.ts の cpLen）と同じ「コードポイント」。空・見えない字だけは「コツを入れてください」。
// 壊れた入力でも 500 にしない。400 のときは何も残さない
func TestCooks_TP10_PutTipBodyRules(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	id := asInt(dig(e.good(t, a.access), "cook", "id"))
	zw := string(rune(0x200B))
	cases := []struct {
		name string
		body any
		msg  string // 空なら fields なしの 400
	}{
		{"空", map[string]any{"body": ""}, tipMsgEmpty},
		{"空白だけ", map[string]any{"body": "   "}, tipMsgEmpty},
		{"見えない字だけ", map[string]any{"body": " " + zw + " "}, tipMsgEmpty},
		{"201 字（絵文字）", map[string]any{"body": rep("🍙", 201)}, tipMsgLong},
		{"NUL", map[string]any{"body": "a\u0000b"}, textBadChars},
		{"body なし", map[string]any{}, ""},
		{"body が文字でない", map[string]any{"body": 5}, ""},
		{"body が null", map[string]any{"body": nil}, ""},
	}
	for _, c := range cases {
		rec := e.putTip(a.access, id, c.body)
		fields := assertErr(t, rec, 400, "invalid")
		if c.msg != "" && fields["body"] != c.msg {
			t.Errorf("%s: fields.body = %q、期待 %q", c.name, fields["body"], c.msg)
		}
		if c.msg == "" && fields["body"] == "" {
			t.Errorf("%s: fields.body がない: %v", c.name, fields)
		}
	}
	// 本文そのものが壊れている（JSON でない・オブジェクトでない・対でないサロゲートの \u エスケープ）→ 400
	for _, raw := range []string{"{", "[]", "null", `"x"`, `{"body":"\ud800"}`, `{"body":"a"} {}`} {
		assertErr(t, e.putTip(a.access, id, raw), 400, "invalid")
	}
	// 形式がちがう → 415
	assertErr(t, e.call("PUT", fmt.Sprintf("/api/cooks/%d/tip", id), `{"body":"x"}`, a.access, "Content-Type", "text/plain"), 415, "unsupported_media_type")
	if e.tipsN(t) != 0 || e.count(t, "SELECT COUNT(*) FROM write_log WHERE kind = 'tip'") != 0 {
		t.Fatalf("400・415 なのに残った")
	}
	// 200 字ちょうど（絵文字 200 個＝UTF-16 では 400）は通る（対）
	assertStatus(t, e.putTip(a.access, id, map[string]any{"body": rep("🍙", 200)}), 204)
	if got := e.tipBody(t, id); got != rep("🍙", 200) {
		t.Errorf("200 字の tips.body がちがう")
	}
}

// TP11：記録のレシピが消えていた（記録は残る）→ 404。tips の外部キーで 500 にしない
func TestCooks_TP11_PutTipRecipeDeleted(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	id := asInt(dig(e.good(t, a.access), "cook", "id"))
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/recipes/%d", e.r), nil, e.o.access), 204)
	assertErr(t, e.putTip(a.access, id, map[string]any{"body": "コツ"}), 404, "not_found")
	if e.tipsN(t) != 0 || e.cooks(t) != 1 {
		t.Errorf("tips=%d cooks=%d、期待 0・1", e.tipsN(t), e.cooks(t))
	}
}

// TP12：上限。tip の速さ（記録と一緒に付けたコツも同じ kind で数える）・満杯。断ったときは置きかえず、write_log も増えない
func TestCooks_TP12_PutTipLimits(t *testing.T) {
	e := newCkEnv(t)
	swapVar(t, &maxTipsPerHour, 2)
	a, b := e.signup(t, 2), e.signup(t, 3)
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good", "tip": "1 つ目"}, nextKey()), 201)
	id := asInt(dig(e.good(t, a.access), "cook", "id"))
	assertStatus(t, e.putTip(a.access, id, map[string]any{"body": "2 つ目"}), 204)
	before := e.writeLogN(t)
	assertLimit(t, e.putTip(a.access, id, map[string]any{"body": "3 つ目"}), "write_rate", ckMsgTipRate, 3600)
	if got := e.tipBody(t, id); got != "2 つ目" {
		t.Errorf("429 なのに置きかわった: %q", got)
	}
	if e.writeLogN(t) != before {
		t.Errorf("429 なのに write_log が増えた")
	}
	// 別の人は影響を受けない
	idB := asInt(dig(e.good(t, b.access), "cook", "id"))
	assertStatus(t, e.putTip(b.access, idB, map[string]any{"body": "B のコツ"}), 204)

	// 満杯：PUT も 429 storage_full（書き足す道）。形のまちがいは満杯より先に 400
	newFakeStorage(t, 100, 100)
	assertLimit(t, e.putTip(b.access, idB, map[string]any{"body": "満杯"}), "storage_full", limMsgStorageFull, retryNone)
	if got := e.tipBody(t, idB); got != "B のコツ" {
		t.Errorf("満杯なのに置きかわった: %q", got)
	}
	assertFieldErr(t, e.putTip(b.access, idB, map[string]any{"body": ""}), "body", tipMsgEmpty)
}

// レビュー指摘 7：記録の 404（レシピがない・番号札の記録が消された）の detail は「このレシピか、前の記録は削除されています」
// （画面の cookText.ts の COOK_GONE と同じ。TestStage3_ScreenMessagesMatchServer が突き合わせる）
func TestCooks_GoneDetailText(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	detailOf := func(rec *httptest.ResponseRecorder) string {
		assertErr(t, rec, 404, "not_found")
		m := decodeMap(t, rec)
		s, _ := m["detail"].(string)
		return s
	}
	key := nextKey()
	m := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 201)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", asInt(dig(m, "cook", "id"))), nil, a.access), 204)
	if got := detailOf(e.cook(a.access, e.r, map[string]any{"result": "good"}, key)); got != textCookGone {
		t.Errorf("消した記録の番号札の 404 の detail = %q、期待 %q", got, textCookGone)
	}
	if got := detailOf(e.cook(a.access, 99999, map[string]any{"result": "good"}, nextKey())); got != textCookGone {
		t.Errorf("ないレシピの 404 の detail = %q、期待 %q", got, textCookGone)
	}
}

// TP13：同時に 2 本（2 つのタブ・2 回押し）→ どちらも 204。行は 1 つ（UNIQUE の cook_id）。本文はどちらか一方。
// 途中で書き込みが失敗したら、置きかえも write_log も残らない（500）
func TestCooks_TP13_PutTipConcurrentAndAtomic(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	id := asInt(dig(e.good(t, a.access), "cook", "id"))
	bodies := []string{"タブ 1 のコツ", "タブ 2 のコツ"}
	recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder {
		return e.putTip(a.access, id, map[string]any{"body": bodies[i]})
	})
	if c := statusCounts(recs); c[204] != 2 {
		t.Fatalf("状態番号 %v、期待 204 が 2", c)
	}
	if e.tipsN(t) != 1 {
		t.Errorf("tips = %d 行、期待 1", e.tipsN(t))
	}
	if got := e.tipBody(t, id); got != bodies[0] && got != bodies[1] {
		t.Errorf("tips.body = %q（どちらかの本文のはず）", got)
	}
	prev := e.tipBody(t, id)
	e.exec(t, `CREATE TRIGGER tip_fail BEFORE INSERT ON write_log BEGIN SELECT RAISE(ABORT, 'tp13'); END`)
	assertErr(t, e.putTip(a.access, id, map[string]any{"body": "失敗する置きかえ"}), 500, "server_error")
	if got := e.tipBody(t, id); got != prev {
		t.Errorf("途中で失敗したのに置きかわった: %q", got)
	}
	e.exec(t, `DROP TRIGGER tip_fail`)
	assertStatus(t, e.putTip(a.access, id, map[string]any{"body": "通る置きかえ"}), 204) // 「ある」の対
}
