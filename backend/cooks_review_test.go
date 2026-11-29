package main

// 3-1 の PR 前レビュー（Opus）の指摘で足したテスト：札の期限切れ・上限の端（GL2・GL6・GL10）・道の形・firstTime の見方・番号の引きつぎ。

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

func (e *ckEnv) detailURL() string { return fmt.Sprintf("/api/recipes/%d", e.r) }

// 詳細：札が付いているのに正しくない（期限切れ・壊れた札・ログアウト済み）→ 401（200 にして作者の欄を黙って消さない）。
// 札がなければ今までどおり 200。取り直した札なら failReasons が付く
func TestCooks_Detail_BadTokenIs401(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	e.fail(t, a.access, "taste")
	oldO := e.o.access
	e.clock.Advance(16 * time.Minute) // 札は 15 分で切れる
	assertErr(t, e.call("GET", e.detailURL(), nil, oldO), 401, "unauthorized")
	assertErr(t, e.call("GET", e.detailURL(), nil, "garbage.token.value"), 401, "unauthorized")
	okMap(t, e.call("GET", e.detailURL(), nil, ""), 200) // 札なしは 200
	o := e.relogin(t, e.o)
	if _, has := okMap(t, e.call("GET", e.detailURL(), nil, o.access), 200)["failReasons"]; !has {
		t.Errorf("取り直した札で、作者の詳細に failReasons がない")
	}
	// ログアウト済みの札
	a = e.relogin(t, a)
	assertStatus(t, e.logout(a.access, a.refresh), 204)
	assertErr(t, e.call("GET", e.detailURL(), nil, a.access), 401, "unauthorized")
	// Authorization が Bearer でない形も、札が付いているので 401
	assertErr(t, e.call("GET", e.detailURL(), nil, "", "Authorization", "Basic abc"), 401, "unauthorized")
}

// 詳細：札の確認中の DB の失敗は 500（401・未ログインの 200 にしない）
func TestCooks_Detail_TokenCheckDBFailureIs500(t *testing.T) {
	e := newCkEnv(t)
	e.exec(t, "ALTER TABLE refresh_tokens RENAME TO refresh_tokens_x") // 札の確認が読む表（4-1 の見直しの F5 で revoked_tokens から変わった）
	assertErr(t, e.call("GET", e.detailURL(), nil, e.o.access), 500, "server_error")
	okMap(t, e.call("GET", e.detailURL(), nil, ""), 200) // 札なしは、札の表を読まないので 200
}

// GL2：削除しても数える。30 件記録して全部消し、31 件目は 429（write_log は減らない）
func TestCooks_GL2_DeleteDoesNotResetRate(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	var ids []int64
	for i := 0; i < 30; i++ {
		ids = append(ids, asInt(dig(e.good(t, a.access), "cook", "id")))
	}
	for _, id := range ids {
		assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", id), nil, a.access), 204)
	}
	if e.cooks(t) != 0 {
		t.Fatalf("（準備）全部消えていない")
	}
	assertLimit(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, nextKey()), "write_rate", ckMsgCookRate, 3600)
}

// GL10：時計が戻る（write_log の created_at が今より先）でも数に入れる（安全側）
func TestCooks_GL10_FutureRowsStillCount(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	future := formatTS(e.clock.Now().Add(time.Hour))
	e.exec(t, `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 30)
		INSERT INTO write_log (user_id, kind, created_at) SELECT ?, 'cook', ? FROM c`, a.id, future)
	rec := e.cook(a.access, e.r, map[string]any{"result": "good"}, nextKey())
	assertErr(t, rec, 429, "write_rate")
	if rec.Header().Get("Retry-After") == "" {
		t.Errorf("Retry-After がない")
	}
}

// GL6：番号札が済んでいれば、速さの上限に当たっていても先に 200（最初の記録）
func TestCooks_GL6_DoneKeyBeatsRateLimit(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	key := nextKey()
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 201)
	for i := 0; i < 29; i++ {
		e.good(t, a.access)
	}
	assertLimit(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, nextKey()), "write_rate", ckMsgCookRate, 3600)
	okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 200)
}

// 道の形：メソッドちがいは 405（Allow 付き）、番号として読めないものは 404
func TestCooks_RouteShapes(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	rec := e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks", e.r), nil, a.access)
	assertErr(t, rec, 405, "method_not_allowed")
	if rec.Header().Get("Allow") != "POST" {
		t.Errorf("Allow = %q、期待 POST", rec.Header().Get("Allow"))
	}
	rec = e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), map[string]any{}, a.access)
	assertErr(t, rec, 405, "method_not_allowed")
	if rec.Header().Get("Allow") != "GET" {
		t.Errorf("Allow = %q、期待 GET", rec.Header().Get("Allow"))
	}
	assertErr(t, e.call("GET", "/api/cooks/1", nil, a.access), 405, "method_not_allowed")
	assertErr(t, e.call("GET", "/api/recipes/abc/cooks/mine", nil, a.access), 404, "not_found")
	assertErr(t, e.call("PUT", "/api/cooks/abc", nil, a.access), 404, "not_found")
	assertErr(t, e.call("GET", "/api/recipes/0/cooks/mine", nil, a.access), 404, "not_found")
}

// 形のまちがい：reasons の中身が文字でない
func TestCooks_CK7_ReasonsElementTypes(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	for _, raw := range []string{`{"result":"fail","reasons":[1]}`, `{"result":"fail","reasons":[null]}`, `{"result":"fail","reasons":[["taste"]]}`} {
		fields := assertErr(t, e.cook(a.access, e.r, raw, nextKey()), 400, "invalid")
		if _, ok := fields["reasons"]; !ok {
			t.Errorf("%s：fields.reasons がない: %v", raw, fields)
		}
	}
	if e.cooks(t) != 0 {
		t.Errorf("400 なのに記録が増えた")
	}
}

// firstTime は「いまある記録の中で、この記録より前にこの人の good がないこと」（設計書 3 節）。
// 前の good を消したあとの送り直し（同じ番号札）は true になりうる
func TestCooks_FirstTimeIsViewedNow(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	m1 := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, nextKey()), 201)
	key2 := nextKey()
	m2 := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key2), 201)
	if m2["firstTime"] != false {
		t.Fatalf("2 回目の firstTime = %v、期待 false", m2["firstTime"])
	}
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", asInt(dig(m1, "cook", "id"))), nil, a.access), 204)
	m3 := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key2), 200)
	if m3["firstTime"] != true {
		t.Errorf("前の good を消したあとの送り直しの firstTime = %v、期待 true（設計書 3 節の見方）", m3["firstTime"])
	}
}

// 戻したあとの番号：sqlite_sequence に cooks = 10 億の行があり cooks の表がない DB（足す前に取ったバックアップを戻した形）を
// サーバーが開くと、表を作ったあとの最初の記録の番号は 10 億 + 1（restore.sh が書いた行から始まる）
func TestCooks_SequenceRowSurvivesTableCreation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "restored.db")
	makeOldDB(t, path, `INSERT INTO sqlite_sequence (name, seq) VALUES ('cooks', 1000000000), ('tips', 1000000000)`)
	e := openTestEnvAt(t, path)
	o := e.signup(t, 1)
	r := asInt(e.mustRecipe(t, o.access, validRecipe())["id"])
	m := okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", r), map[string]any{"result": "good", "tip": "コツ"}, o.access, "Idempotency-Key", nextKey()), 201)
	if got := asInt(dig(m, "cook", "id")); got != 1000000001 {
		t.Errorf("最初の記録の番号 = %d、期待 1000000001", got)
	}
	if got := e.count(t, "SELECT id FROM tips"); got != 1000000001 {
		t.Errorf("最初のコツの番号 = %d、期待 1000000001", got)
	}
}
