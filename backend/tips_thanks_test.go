package main

// 第 3 段階 3-2 の PR ①（サーバーだけ）の落ちるテスト：コツの一覧・なるほど・コツを消す。
// 場面は docs/scenarios-stage3.md の TP1・TP4〜TP8（なるほど・一覧）と TP14〜TP22（この PR で足した場面）。
// 決まりの本体は docs/api-design-stage3.md の 4 節（みんなのコツ・なるほど）・8 節（上限）・9 節（削除したとき）・12 節（戻したとき）。
// 全部の出来事 × 結果 × 状況 × 対象の全マスは tips_matrix_test.go（docs/scenarios-stage3.md の 2.2 節）。
//
// 本番のコードは使わず、HTTP 越し（NewHandler）と SQL だけで確かめる（道・表がなくても、コンパイルは通り、404・405 や SQL の失敗で落ちる）。
// 実装が作るもの：
//   - 表 tip_thanks（主キー (tip_id, user_id)。tip_id は tips、user_id は users への ON DELETE CASCADE）
//   - GET /api/recipes/{id}/tips?before=（返事 {items, nextBefore}。recipes の一覧と同じ包み）
//   - PUT・DELETE /api/tips/{id}/thanks、DELETE /api/cooks/{id}/tip
//   - トランザクションの前の差しこみ口（runBeforeTxHook）の名前：PUT なるほど＝"thanks"、DELETE なるほど＝"thanks-delete"、
//     DELETE コツ＝"tip-delete"（記録の削除の "cook-delete"・レシピの削除の "delete" は今の名前のまま）

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

func (e *ckEnv) thank(token string, tip int64) *httptest.ResponseRecorder {
	return e.call("PUT", fmt.Sprintf("/api/tips/%d/thanks", tip), nil, token)
}

func (e *ckEnv) unthank(token string, tip int64) *httptest.ResponseRecorder {
	return e.call("DELETE", fmt.Sprintf("/api/tips/%d/thanks", tip), nil, token)
}

func (e *ckEnv) delTip(token string, cook int64) *httptest.ResponseRecorder {
	return e.call("DELETE", fmt.Sprintf("/api/cooks/%d/tip", cook), nil, token)
}

func (e *ckEnv) listTipsOf(token string, recipe int64, query string) *httptest.ResponseRecorder {
	return e.call("GET", fmt.Sprintf("/api/recipes/%d/tips%s", recipe, query), nil, token)
}

func (e *ckEnv) listTips(token, query string) *httptest.ResponseRecorder {
	return e.listTipsOf(token, e.r, query)
}

func (e *ckEnv) thanksN(t *testing.T) int { return e.count(t, "SELECT COUNT(*) FROM tip_thanks") }

func (e *ckEnv) thanksOf(t *testing.T, tip int64) int {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM tip_thanks WHERE tip_id = ?", tip)
}

// newTipIn は、token の人が recipe に good を記録して、コツを付ける（記録の番号とコツの番号を返す）
func (e *ckEnv) newTipIn(t *testing.T, token string, recipe int64, body string) (cook, tip int64) {
	t.Helper()
	m := okMap(t, e.cook(token, recipe, map[string]any{"result": "good", "tip": body}, nextKey()), 201)
	cook = asInt(dig(m, "cook", "id"))
	tip = int64(e.count(t, "SELECT id FROM tips WHERE cook_id = ?", cook))
	return cook, tip
}

func (e *ckEnv) newTip(t *testing.T, token, body string) (cook, tip int64) {
	t.Helper()
	return e.newTipIn(t, token, e.r, body)
}

// noRates は、記録・コツ・投稿の速さの上限を、このテストの間だけ外す（上限とは別の決まりを確かめるテスト用）
func noRates(t *testing.T) {
	t.Helper()
	noWriteRate(t)
	noPostRateLimit(t)
	swapVar(t, &maxTipsPerHour, 1<<30)
}

// newCkHookEnv は、トランザクションの前の差しこみ口（beforeTxHook）を使える ckEnv
func newCkHookEnv(t *testing.T) (*ckEnv, *App) {
	t.Helper()
	base, app := hookEnv(t)
	o := base.signup(t, 1)
	r := asInt(base.mustRecipe(t, o.access, validRecipe())["id"])
	return &ckEnv{testEnv: base, o: o, r: r}, app
}

// tipListOf は、一覧の成功の返事を読む。返事の最上段は {items, nextBefore} だけ（recipes の一覧と同じ包み）
func tipListOf(t *testing.T, rec *httptest.ResponseRecorder) (items []map[string]any, next any) {
	t.Helper()
	m := okMap(t, rec, 200)
	if len(m) != 2 {
		t.Errorf("一覧の返事の最上段が items・nextBefore の 2 つではない: %s", rec.Body.String())
	}
	arr, ok := m["items"].([]any)
	if !ok {
		t.Fatalf("返事に items（配列。空でも null にしない）がない: %s", rec.Body.String())
	}
	nb, has := m["nextBefore"]
	if !has {
		t.Fatalf("返事に nextBefore がない（最後のページは null）: %s", rec.Body.String())
	}
	for _, x := range arr {
		row, ok := x.(map[string]any)
		if !ok {
			t.Fatalf("items の要素がオブジェクトでない: %v", x)
		}
		items = append(items, row)
	}
	return items, nb
}

// assertTipRowShape は、一覧の 1 行の形（api-design-stage3.md の 4 節「一覧」）：
// {id, author: {id, displayName}, body, thanks, thankedByMe, mine} だけ。メール・記録の番号などを足さない
func assertTipRowShape(t *testing.T, row map[string]any) {
	t.Helper()
	// 2026-11-22：mine が真の行にだけ cookId が付く（api-design-stage3.md の 4 節「一覧」）。ここでは「あってもよい」だけを許す
	// （付くこと・他人の行に付かないことは tips_cookid_test.go が確かめる。ここで必須にすると、付ける前の実装で既存のテストが全部落ちる）
	want := []string{"author", "body", "id", "mine", "thankedByMe", "thanks"}
	var got []string
	for k := range row {
		if k == "cookId" && row["mine"] == true {
			continue
		}
		got = append(got, k)
	}
	sort.Strings(got)
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Errorf("1 行のキー = %v、期待 %v", got, want)
	}
	au, ok := row["author"].(map[string]any)
	if !ok {
		t.Errorf("author がオブジェクトでない: %v", row["author"])
		return
	}
	var ak []string
	for k := range au {
		ak = append(ak, k)
	}
	sort.Strings(ak)
	if strings.Join(ak, ",") != "displayName,id" {
		t.Errorf("author のキー = %v、期待 [displayName id]（メール・ユーザー名を返さない）", ak)
	}
	if _, ok := row["thankedByMe"].(bool); !ok {
		t.Errorf("thankedByMe が真偽でない: %v", row["thankedByMe"])
	}
	if _, ok := row["mine"].(bool); !ok {
		t.Errorf("mine が真偽でない: %v", row["mine"])
	}
	if _, ok := row["thanks"].(float64); !ok {
		t.Errorf("thanks が数でない: %v", row["thanks"])
	}
}

func rowIDs(items []map[string]any) []int64 {
	var out []int64
	for _, r := range items {
		out = append(out, asInt(r["id"]))
	}
	return out
}

func joinIDs(ids []int64) string {
	var s []string
	for _, id := range ids {
		s = append(s, fmt.Sprint(id))
	}
	return strings.Join(s, ",")
}

// allowSet は、Allow ヘッダーを並びによらない形（昇順・カンマ区切り）にする
func allowSet(rec *httptest.ResponseRecorder) string {
	var parts []string
	for _, p := range strings.Split(rec.Header().Get("Allow"), ",") {
		if p = strings.TrimSpace(p); p != "" {
			parts = append(parts, p)
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}

// assertNoThanksOrphans は、どの出来事のあとでも守られる不変条件：行き先のないなるほど・自分のコツへのなるほどがない
func (e *ckEnv) assertNoThanksOrphans(t *testing.T) {
	t.Helper()
	if n := e.count(t, "SELECT COUNT(*) FROM tip_thanks WHERE tip_id NOT IN (SELECT id FROM tips)"); n != 0 {
		t.Errorf("行き先のコツがないなるほどが %d 行ある", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM tip_thanks s JOIN tips p ON p.id = s.tip_id WHERE s.user_id = p.user_id"); n != 0 {
		t.Errorf("自分のコツへのなるほどが %d 行ある", n)
	}
}

// ---------------------------------------------------------------------------
// TP14：コツを消す DELETE /api/cooks/{id}/tip
// ---------------------------------------------------------------------------

// 本人の記録のコツを消す → 204（本文なし）。そのコツの tip_thanks も消え、記録は残る。write_log は変わらない。ほかのコツは巻き込まない
func TestTips_TP14_DeleteTip(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b, c := e.signup(t, 2), e.signup(t, 3), e.signup(t, 4)
	c1, t1 := e.newTip(t, a.access, "水を少なめに")
	_, t2 := e.newTip(t, b.access, "弱火でじっくり")
	assertStatus(t, e.thank(b.access, t1), 204)
	assertStatus(t, e.thank(c.access, t1), 204)
	assertStatus(t, e.thank(a.access, t2), 204)
	logBefore := e.writeLogN(t)
	rec := e.delTip(a.access, c1)
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 の本文が空でない: %q", rec.Body.String())
	}
	if n := e.count(t, "SELECT COUNT(*) FROM tips WHERE id = ?", t1); n != 0 {
		t.Errorf("コツが消えていない")
	}
	if n := e.thanksOf(t, t1); n != 0 {
		t.Errorf("消したコツの tip_thanks が %d 行残った", n)
	}
	if e.cooks(t) != 2 {
		t.Errorf("記録まで消えた（cooks = %d、期待 2）", e.cooks(t))
	}
	mine := okMap(t, e.call("GET", fmt.Sprintf("/api/recipes/%d/cooks/mine", e.r), nil, a.access), 200)
	if list, _ := mine["cooks"].([]any); len(list) != 1 {
		t.Errorf("A の cooks/mine = %d 件、期待 1（記録は残る）", len(list))
	}
	if e.writeLogN(t) != logBefore {
		t.Errorf("コツを消したのに write_log が変わった（消す道は数えない）")
	}
	// 「ある」の対：ほかのコツとそのなるほどは残る
	if e.thanksOf(t, t2) != 1 || e.tipsN(t) != 1 {
		t.Errorf("ほかのコツ・なるほどが巻き込まれた（tips=%d thanks(t2)=%d）", e.tipsN(t), e.thanksOf(t, t2))
	}
	e.assertNoThanksOrphans(t)
	items, _ := tipListOf(t, e.listTips(b.access, ""))
	if len(items) != 1 || asInt(items[0]["id"]) != t2 {
		t.Errorf("一覧が消したコツを返す・残りを返さない: %v", rowIDs(items))
	}
}

// 他人・ない・消した・読めない・ログインなし
func TestTips_TP14_DeleteTipWhoAndWhich(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	c1, t1 := e.newTip(t, a.access, "コツ")
	assertErr(t, e.delTip(b.access, c1), 404, "not_found")
	assertErr(t, e.delTip(e.o.access, c1), 404, "not_found") // 作者でも他人の記録のコツは消せない
	assertErr(t, e.delTip(a.access, 999999), 404, "not_found")
	assertErr(t, e.delTip("", c1), 401, "unauthorized")
	assertErr(t, e.delTip("", 999999), 401, "unauthorized")
	for _, id := range []string{"abc", "0", "-1", "99999999999999999999", "1.5"} {
		assertErr(t, e.call("DELETE", "/api/cooks/"+id+"/tip", nil, a.access), 404, "not_found")
		assertErr(t, e.call("DELETE", "/api/cooks/"+id+"/tip", nil, ""), 404, "not_found") // 番号として読めないものは札の確認より先に 404（ほかの道と同じ）
	}
	if e.tipsN(t) != 1 || e.count(t, "SELECT COUNT(*) FROM tips WHERE id = ?", t1) != 1 {
		t.Fatalf("断ったのにコツが消えた")
	}
	// 消した記録のコツ
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c1), nil, a.access), 204)
	assertErr(t, e.delTip(a.access, c1), 404, "not_found")
	// メソッド：GET・POST は 405（Allow は PUT と DELETE）。DELETE が使えるようになった（これまでは 405 だった）
	c2, _ := e.newTip(t, a.access, "もう 1 つ")
	for _, m := range []string{"GET", "POST", "PATCH"} {
		rec := e.call(m, fmt.Sprintf("/api/cooks/%d/tip", c2), nil, a.access)
		assertErr(t, rec, 405, "method_not_allowed")
		if got := allowSet(rec); got != "DELETE,PUT" {
			t.Errorf("%s の Allow = %q、期待 DELETE と PUT", m, got)
		}
	}
	assertStatus(t, e.delTip(a.access, c2), 204) // 「ある」の対
}

// 2 回目・コツのない記録（fail・コツなしの good）の DELETE は 404（2026-11-21 にユーザーが A で決定。api-design-stage3.md の 4 節）。
// 何も壊さない（コツも記録も増減しない）
func TestTips_TP14_DeleteTipNoTipIsHarmless(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	c1, _ := e.newTip(t, a.access, "コツ")
	assertStatus(t, e.delTip(a.access, c1), 204)
	cookGood := asInt(dig(e.good(t, a.access), "cook", "id"))
	cookFail := asInt(dig(e.fail(t, a.access, "taste"), "cook", "id"))
	_, keep := e.newTip(t, a.access, "残るコツ")
	cooksBefore, tipsBefore := e.cooks(t), e.tipsN(t)
	for name, id := range map[string]int64{"2 回目": c1, "コツなしの good": cookGood, "fail の記録": cookFail} {
		rec := e.delTip(a.access, id)
		if rec.Code != 404 {
			t.Errorf("%s：状態番号 %d（404 のはず）: %s", name, rec.Code, rec.Body.String())
			continue
		}
		assertErr(t, rec, 404, "not_found")
	}
	if e.cooks(t) != cooksBefore || e.tipsN(t) != tipsBefore || e.count(t, "SELECT COUNT(*) FROM tips WHERE id = ?", keep) != 1 {
		t.Errorf("コツのない記録への DELETE で、記録・コツが変わった")
	}
}

// 消す道は、満杯（L1）・コツの速さの上限でも断らない（8 節：付ける・外す・読む・消す道は断らない）。「ある」の対：置きかえの PUT は同じ状態で 429
func TestTips_TP14_DeleteTipIgnoresLimits(t *testing.T) {
	e := newCkEnv(t)
	noWriteRate(t)
	swapVar(t, &maxTipsPerHour, 1)
	a := e.signup(t, 2)
	c1, _ := e.newTip(t, a.access, "1 つ目") // これで tip の上限いっぱい
	assertLimit(t, e.putTip(a.access, c1, map[string]any{"body": "置きかえ"}), "write_rate", ckMsgTipRate, 3600)
	assertStatus(t, e.delTip(a.access, c1), 204)
	swapVar(t, &maxTipsPerHour, 1<<30)
	c2, _ := e.newTip(t, a.access, "2 つ目")
	newFakeStorage(t, 100, 100)
	assertLimit(t, e.putTip(a.access, c2, map[string]any{"body": "置きかえ"}), "storage_full", limMsgStorageFull, retryNone)
	assertStatus(t, e.delTip(a.access, c2), 204)
}

// 途中で失敗したら、コツもなるほども残る（全部なかったことに）。500（JSON）
func TestTips_TP14_DeleteTipAtomic(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	c1, t1 := e.newTip(t, a.access, "コツ")
	assertStatus(t, e.thank(b.access, t1), 204)
	e.exec(t, `CREATE TRIGGER tp14_fail BEFORE DELETE ON tip_thanks BEGIN SELECT RAISE(ABORT, 'tp14'); END`)
	assertErr(t, e.delTip(a.access, c1), 500, "server_error")
	if e.tipsN(t) != 1 || e.thanksN(t) != 1 {
		t.Errorf("途中で失敗したのに消えた（tips=%d thanks=%d）", e.tipsN(t), e.thanksN(t))
	}
	e.exec(t, `DROP TRIGGER tp14_fail`)
	assertStatus(t, e.delTip(a.access, c1), 204) // 「ある」の対
	if e.tipsN(t) != 0 || e.thanksN(t) != 0 {
		t.Errorf("トリガーを外したのに消えない")
	}
}

// ---------------------------------------------------------------------------
// TP4・TP5・TP15：なるほど PUT／DELETE /api/tips/{id}/thanks
// ---------------------------------------------------------------------------

// TP4：B・C が A のコツに PUT、B がもう 1 回 → 数は 2（B の 2 回目は 1 行のまま・204）。B が DELETE すると 1。何回押しても同じ
func TestTips_TP4_ThanksAreOnePerPerson(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b, c := e.signup(t, 2), e.signup(t, 3), e.signup(t, 4)
	_, tip := e.newTip(t, a.access, "水を少なめに")
	count := func(token string) (int64, bool) {
		items, _ := tipListOf(t, e.listTips(token, ""))
		if len(items) != 1 {
			t.Fatalf("一覧が %d 件、期待 1", len(items))
		}
		return asInt(items[0]["thanks"]), items[0]["thankedByMe"] == true
	}
	rec := e.thank(b.access, tip)
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 の本文が空でない: %q", rec.Body.String())
	}
	assertStatus(t, e.thank(c.access, tip), 204)
	assertStatus(t, e.thank(b.access, tip), 204) // 2 回目
	if n, me := count(b.access); n != 2 || !me {
		t.Errorf("B から見た thanks=%d thankedByMe=%v、期待 2・true", n, me)
	}
	if n, me := count(a.access); n != 2 || me {
		t.Errorf("A から見た thanks=%d thankedByMe=%v、期待 2・false", n, me)
	}
	if e.thanksN(t) != 2 {
		t.Errorf("tip_thanks = %d 行、期待 2（B の 2 回目で増えない）", e.thanksN(t))
	}
	assertStatus(t, e.unthank(b.access, tip), 204)
	if n, me := count(b.access); n != 1 || me {
		t.Errorf("外したあとの B から見た thanks=%d thankedByMe=%v、期待 1・false", n, me)
	}
	assertStatus(t, e.unthank(b.access, tip), 204) // 付いていないときの DELETE も 204（何も起きない）
	if e.thanksN(t) != 1 {
		t.Errorf("2 回目の DELETE で行が変わった（%d 行、期待 1）", e.thanksN(t))
	}
	// 書き足す道ではない：write_log に何も足さない（8 節に、なるほどの速さの上限はない）
	if n := e.count(t, "SELECT COUNT(*) FROM write_log WHERE kind NOT IN ('cook','tip')"); n != 0 {
		t.Errorf("write_log に cook・tip 以外の行がある")
	}
	if got := e.count(t, "SELECT COUNT(*) FROM write_log"); got != 2 {
		t.Errorf("write_log = %d 行、期待 2（記録 1・コツ 1。なるほどは足さない）", got)
	}
	e.assertNoThanksOrphans(t)
}

// TP5：自分のコツに PUT → 403（code は forbidden）。数は変わらない。レシピの作者 O でも、コツの作者でなければ付けられる
func TestTips_TP5_OwnTipIs403(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	_, tip := e.newTip(t, a.access, "コツ")
	assertErr(t, e.thank(a.access, tip), 403, "forbidden")
	if e.thanksN(t) != 0 {
		t.Fatalf("403 なのに tip_thanks が増えた")
	}
	assertStatus(t, e.thank(e.o.access, tip), 204) // 「ある」の対：レシピの作者でも、コツの作者ではないので付けられる
	if e.thanksN(t) != 1 {
		t.Errorf("O の PUT で行が増えない")
	}
	// 自分のコツへの DELETE：204 で何も起きない（PUT は 403 のまま。2026-11-21 にユーザーが A で決定。api-design-stage3.md の 4 節）。行は変わらない
	rec := e.unthank(a.access, tip)
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 の本文が空でない: %q", rec.Body.String())
	}
	if e.thanksN(t) != 1 {
		t.Errorf("自分のコツへの DELETE で行が変わった")
	}
}

// TP15：なるほどの道の形：ログインなし 401・ないコツ 404・読めない id 404・メソッド 405・別の道 404
func TestTips_TP15_ThanksRoutes(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	c1, tip := e.newTip(t, a.access, "コツ")
	for name, f := range map[string]func(string, int64) *httptest.ResponseRecorder{"PUT": e.thank, "DELETE": e.unthank} {
		assertErr(t, f("", tip), 401, "unauthorized")
		assertErr(t, f("garbage", tip), 401, "unauthorized")
		assertErr(t, f(b.access, 999999), 404, "not_found")
		assertErr(t, f("", 999999), 401, "unauthorized") // ログインの確認が、ないことの確認より先
		for _, id := range []string{"abc", "0", "-1", "99999999999999999999", "1.5", "%00", "%FF"} {
			rec := e.call(name, "/api/tips/"+id+"/thanks", nil, b.access)
			assertErr(t, rec, 404, "not_found")
			assertErr(t, e.call(name, "/api/tips/"+id+"/thanks", nil, ""), 404, "not_found") // 札の確認より先（ほかの道と同じ）
		}
	}
	if e.thanksN(t) != 0 {
		t.Fatalf("断ったのに tip_thanks が増えた")
	}
	// メソッド：GET・POST・PATCH は 405（Allow は PUT と DELETE）
	for _, m := range []string{"GET", "POST", "PATCH"} {
		rec := e.call(m, fmt.Sprintf("/api/tips/%d/thanks", tip), nil, b.access)
		assertErr(t, rec, 405, "method_not_allowed")
		if got := allowSet(rec); got != "DELETE,PUT" {
			t.Errorf("%s の Allow = %q、期待 DELETE と PUT", m, got)
		}
	}
	// 別の道：下の道がちがうものは、メソッドによらず 404（405 にしない）
	for _, p := range []string{"/api/tips/%d", "/api/tips/%d/thank", "/api/tips/%d/thanks/", "/api/tips/%d/thanks/x", "/api/tips/%d/Thanks", "/api/tips/", "/api/tips"} {
		target := p
		if strings.Contains(p, "%d") {
			target = fmt.Sprintf(p, tip)
		}
		for _, m := range []string{"GET", "PUT", "DELETE"} {
			assertErr(t, e.call(m, target, nil, b.access), 404, "not_found")
		}
	}
	// 消したコツ・記録を消したあとのコツ
	assertStatus(t, e.thank(b.access, tip), 204)
	assertStatus(t, e.delTip(a.access, c1), 204)
	assertErr(t, e.thank(b.access, tip), 404, "not_found")
	assertErr(t, e.unthank(b.access, tip), 404, "not_found")
	if e.thanksN(t) != 0 {
		t.Errorf("コツを消したあとに tip_thanks が残った・増えた")
	}
	// 本文は読まない（付いていても無視。形のまちがいで 400 にしない）
	_, tip2 := e.newTip(t, a.access, "もう 1 つ")
	assertStatus(t, e.call("PUT", fmt.Sprintf("/api/tips/%d/thanks", tip2), `{"x":`, b.access), 204)
}

// ---------------------------------------------------------------------------
// TP16：なるほどの同時の場面（先後を差しこみ口で決めて、両方の順を 1 回ずつ通す）
// ---------------------------------------------------------------------------

// 2 つのタブから同時に PUT（トランザクションの前に 2 本がそろってから先へ進める）→ どちらも 204・1 行
func TestTips_TP16_TwoTabsPutSameThanks(t *testing.T) {
	e, app := newCkHookEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	_, tip := e.newTip(t, a.access, "コツ")
	ov := newLimOverlap(2)
	app.beforeTxHook = func(op string) {
		if op == "thanks" {
			ov.arrive()
		}
	}
	recs := runConcurrent(2, func(int) *httptest.ResponseRecorder { return e.thank(b.access, tip) })
	if ov.arrived() != 2 {
		t.Fatalf("PUT なるほどが runBeforeTxHook(\"thanks\") を呼んでいない／2 本がそろわない（着いた本数 %d）", ov.arrived())
	}
	if c := statusCounts(recs); c[204] != 2 {
		t.Fatalf("状態番号 %v、期待 204 が 2", c)
	}
	if e.thanksN(t) != 1 {
		t.Errorf("tip_thanks = %d 行、期待 1", e.thanksN(t))
	}
	items, _ := tipListOf(t, e.listTips(b.access, ""))
	if len(items) != 1 || asInt(items[0]["thanks"]) != 1 {
		t.Errorf("一覧の thanks がそのつどの数（1）ではない: %v", items)
	}
	// 別の人 2 人が同時に → 2 行
	c := e.signup(t, 4)
	recs = runConcurrent(2, func(i int) *httptest.ResponseRecorder {
		return e.thank([]string{b.access, c.access}[i], tip)
	})
	if cnt := statusCounts(recs); cnt[204] != 2 {
		t.Fatalf("状態番号 %v、期待 204 が 2", cnt)
	}
	if e.thanksN(t) != 2 {
		t.Errorf("2 人が同時に押したのに tip_thanks = %d 行、期待 2（B の分は 1 行のまま）", e.thanksN(t))
	}
}

// 同じ人の PUT と DELETE の先後：両方の順を 1 回ずつ。どちらも 204。あとの操作の結果が残る
func TestTips_TP16_PutAndDeleteOrdered(t *testing.T) {
	t.Run("DELETE が先（付いていないので何も起きず）→ PUT：付く", func(t *testing.T) {
		e, app := newCkHookEnv(t)
		noRates(t)
		a, b := e.signup(t, 2), e.signup(t, 3)
		_, tip := e.newTip(t, a.access, "コツ")
		var once sync.Once
		var inner *httptest.ResponseRecorder
		app.beforeTxHook = func(op string) {
			if op == "thanks" {
				once.Do(func() { inner = e.unthank(b.access, tip) })
			}
		}
		assertStatus(t, e.thank(b.access, tip), 204)
		if inner == nil {
			t.Fatalf("PUT なるほどが runBeforeTxHook(\"thanks\") を呼んでいない")
		}
		assertStatus(t, inner, 204)
		if e.thanksN(t) != 1 {
			t.Errorf("tip_thanks = %d 行、期待 1（PUT が後）", e.thanksN(t))
		}
	})
	t.Run("PUT が先 → DELETE：外れる", func(t *testing.T) {
		e, app := newCkHookEnv(t)
		noRates(t)
		a, b := e.signup(t, 2), e.signup(t, 3)
		_, tip := e.newTip(t, a.access, "コツ")
		var once sync.Once
		var inner *httptest.ResponseRecorder
		app.beforeTxHook = func(op string) {
			if op == "thanks-delete" {
				once.Do(func() { inner = e.thank(b.access, tip) })
			}
		}
		assertStatus(t, e.unthank(b.access, tip), 204)
		if inner == nil {
			t.Fatalf("DELETE なるほどが runBeforeTxHook(\"thanks-delete\") を呼んでいない")
		}
		assertStatus(t, inner, 204)
		if e.thanksN(t) != 0 {
			t.Errorf("tip_thanks = %d 行、期待 0（DELETE が後）", e.thanksN(t))
		}
	})
}

// 本物の同時：4 人が、押す・外すを 8 回ずつ重ねる。どれも 204 で、最後の行数と一覧の数が合う（二重・ずれがない）
func TestTips_TP16_Storm(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	users := []session{e.signup(t, 3), e.signup(t, 4), e.signup(t, 5), e.signup(t, 6)}
	_, tip := e.newTip(t, a.access, "コツ")
	recs := runConcurrent(32, func(i int) *httptest.ResponseRecorder {
		u := users[i%len(users)]
		if (i/len(users))%2 == 0 {
			return e.thank(u.access, tip)
		}
		return e.unthank(u.access, tip)
	})
	if c := statusCounts(recs); c[204] != 32 {
		t.Fatalf("状態番号 %v、期待 204 が 32", c)
	}
	rows := e.thanksN(t)
	if rows < 0 || rows > len(users) {
		t.Errorf("tip_thanks = %d 行（0〜%d のはず）", rows, len(users))
	}
	items, _ := tipListOf(t, e.listTips(a.access, ""))
	if len(items) != 1 || int(asInt(items[0]["thanks"])) != rows {
		t.Errorf("一覧の thanks と tip_thanks の行数（%d）が合わない: %v", rows, items)
	}
	e.assertNoThanksOrphans(t)
}

// PUT の途中でコツが（記録・レシピごと）消える：両方の順を 1 回ずつ。消えたあとの PUT は 404・行は残らない。PUT のあとの削除は、なるほども一緒に消える
func TestTips_TP16_ThanksVersusDeletes(t *testing.T) {
	kinds := []struct {
		name    string
		hookOp  string // その削除の道が、トランザクションの前に呼ぶ差しこみ口の名前
		deleter func(e *ckEnv, cook int64, a session) *httptest.ResponseRecorder
	}{
		{"コツの削除", "tip-delete", func(e *ckEnv, cook int64, a session) *httptest.ResponseRecorder { return e.delTip(a.access, cook) }},
		{"記録の削除", "cook-delete", func(e *ckEnv, cook int64, a session) *httptest.ResponseRecorder {
			return e.call("DELETE", fmt.Sprintf("/api/cooks/%d", cook), nil, a.access)
		}},
		{"レシピの削除", "delete", func(e *ckEnv, cook int64, a session) *httptest.ResponseRecorder {
			return e.deleteRecipe(e.o.access, e.r)
		}},
	}
	for _, k := range kinds {
		t.Run(k.name+"が先：PUT は 404・行は残らない", func(t *testing.T) {
			e, app := newCkHookEnv(t)
			noRates(t)
			a, b := e.signup(t, 2), e.signup(t, 3)
			cook, tip := e.newTip(t, a.access, "コツ")
			fired := false
			var once sync.Once
			app.beforeTxHook = func(op string) {
				if op == "thanks" {
					once.Do(func() { fired = true; assertStatus(t, k.deleter(e, cook, a), 204) })
				}
			}
			rec := e.thank(b.access, tip)
			if !fired {
				t.Fatalf("PUT なるほどが runBeforeTxHook(\"thanks\") を呼んでいない")
			}
			assertErr(t, rec, 404, "not_found") // 500 にしない（外部キーの失敗を 404 にする）
			if e.thanksN(t) != 0 || e.tipsN(t) != 0 {
				t.Errorf("tip_thanks=%d tips=%d、期待 0・0", e.thanksN(t), e.tipsN(t))
			}
			e.assertNoThanksOrphans(t)
		})
		t.Run("PUT が先→"+k.name+"：なるほども一緒に消える", func(t *testing.T) {
			e, app := newCkHookEnv(t)
			noRates(t)
			a, b := e.signup(t, 2), e.signup(t, 3)
			cook, tip := e.newTip(t, a.access, "コツ")
			var once sync.Once
			var inner *httptest.ResponseRecorder
			app.beforeTxHook = func(op string) {
				if op == k.hookOp {
					once.Do(func() { inner = e.thank(b.access, tip) })
				}
			}
			assertStatus(t, k.deleter(e, cook, a), 204)
			if inner == nil {
				t.Fatalf("%s が runBeforeTxHook(%q) を呼んでいない", k.name, k.hookOp)
			}
			assertStatus(t, inner, 204)
			if e.thanksN(t) != 0 || e.tipsN(t) != 0 {
				t.Errorf("tip_thanks=%d tips=%d、期待 0・0（消えたコツになるほどが残った）", e.thanksN(t), e.tipsN(t))
			}
			e.assertNoThanksOrphans(t)
		})
	}
}

// ---------------------------------------------------------------------------
// TP6・TP7・TP17・TP18：一覧 GET /api/recipes/{id}/tips
// ---------------------------------------------------------------------------

// TP6：並び＝なるほどの多い順・同数は新しい順（tips.id の大きい順。時計が戻っても番号で決まる）。
// X（2・古い）・Y（2・新しい）・Z（5・いちばん古い）・W（0・いちばん新しい）→ Z → Y → X → W
func TestTips_TP6_Order(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	th := []session{e.signup(t, 3), e.signup(t, 4), e.signup(t, 5), e.signup(t, 6), e.signup(t, 7)}
	_, z := e.newTip(t, a.access, "Z")
	e.clock.Advance(time.Minute)
	_, x := e.newTip(t, a.access, "X")
	e.clock.Advance(-2 * time.Hour) // 時計が戻っても、順は番号（新しい＝番号が大きい）で決まる
	_, y := e.newTip(t, a.access, "Y")
	e.clock.Advance(2 * time.Hour)
	_, w := e.newTip(t, a.access, "W")
	for i := 0; i < 5; i++ {
		assertStatus(t, e.thank(th[i].access, z), 204)
	}
	for i := 0; i < 2; i++ {
		assertStatus(t, e.thank(th[i].access, x), 204)
		assertStatus(t, e.thank(th[i+1].access, y), 204)
	}
	items, next := tipListOf(t, e.listTips(th[0].access, ""))
	if got, want := joinIDs(rowIDs(items)), joinIDs([]int64{z, y, x, w}); got != want {
		t.Errorf("並び = %s、期待 %s（Z → Y → X → W）", got, want)
	}
	if next != nil {
		t.Errorf("4 件で終わりなのに nextBefore = %v", next)
	}
	wantThanks := []int64{5, 2, 2, 0}
	for i, r := range items {
		assertTipRowShape(t, r)
		if asInt(r["thanks"]) != wantThanks[i] {
			t.Errorf("%d 番目の thanks = %v、期待 %d", i, r["thanks"], wantThanks[i])
		}
	}
	// 外す・付けると、順が入れかわる（そのつど数える）
	assertStatus(t, e.unthank(th[0].access, z), 204)
	for i := 2; i < 5; i++ {
		assertStatus(t, e.unthank(th[i].access, z), 204)
	} // Z は 1 になる
	for i := 2; i < 5; i++ {
		assertStatus(t, e.thank(th[i].access, w), 204)
	} // W は 3 になる
	items, _ = tipListOf(t, e.listTips(th[0].access, ""))
	if got, want := joinIDs(rowIDs(items)), joinIDs([]int64{w, y, x, z}); got != want {
		t.Errorf("付け外しのあとの並び = %s、期待 %s（W3 → Y2 → X2 → Z1）", got, want)
	}
}

// TP7：コツが 25 件 → 20 件＋5 件・重複と飛ばしなし・次の目印は「なるほどの数-コツの番号」（最後の行のもの）。
// ちょうど 20 件で終わるときは nextBefore が null（21 件読んで決める）
func TestTips_TP7_Paging(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	th := []session{e.signup(t, 3), e.signup(t, 4), e.signup(t, 5)}
	type tipRow struct{ id, thanks int64 }
	var model []tipRow
	add := func(n int) {
		for i := 0; i < n; i++ {
			_, id := e.newTip(t, a.access, fmt.Sprintf("コツ %d", len(model)+1))
			k := (len(model) + 1) % 4 // 0〜3 人から（同数がまたぐ）
			for j := 0; j < k; j++ {
				assertStatus(t, e.thank(th[j].access, id), 204)
			}
			model = append(model, tipRow{id, int64(k)})
		}
	}
	expect := func() []int64 {
		cp := append([]tipRow{}, model...)
		sort.Slice(cp, func(i, j int) bool {
			if cp[i].thanks != cp[j].thanks {
				return cp[i].thanks > cp[j].thanks
			}
			return cp[i].id > cp[j].id
		})
		var out []int64
		for _, r := range cp {
			out = append(out, r.id)
		}
		return out
	}
	readAll := func() (pages [][]map[string]any, nexts []any) {
		query := ""
		for i := 0; i < 5; i++ {
			items, next := tipListOf(t, e.listTips(th[0].access, query))
			pages = append(pages, items)
			nexts = append(nexts, next)
			if next == nil {
				return
			}
			s, ok := next.(string)
			if !ok {
				t.Fatalf("nextBefore が文字でも null でもない: %v", next)
			}
			last := items[len(items)-1]
			if want := fmt.Sprintf("%d-%d", asInt(last["thanks"]), asInt(last["id"])); s != want {
				t.Errorf("nextBefore = %q、期待 %q（最後の行の なるほどの数-コツの番号）", s, want)
			}
			query = "?before=" + s
		}
		t.Fatalf("5 ページ読んでも終わらない")
		return
	}
	add(19)
	pages, _ := readAll()
	if len(pages) != 1 || len(pages[0]) != 19 {
		t.Fatalf("19 件：ページ %d・1 ページ目 %d 件（1 ページ・19 件のはず）", len(pages), len(pages[0]))
	}
	add(1) // ちょうど 20 件：続きなし
	pages, nexts := readAll()
	if len(pages) != 1 || len(pages[0]) != 20 || nexts[0] != nil {
		t.Errorf("ちょうど 20 件：ページ %d・nextBefore %v（1 ページで null のはず）", len(pages), nexts)
	}
	add(5) // 25 件
	pages, _ = readAll()
	if len(pages) != 2 || len(pages[0]) != 20 || len(pages[1]) != 5 {
		t.Fatalf("25 件：ページの件数 %d・%d、期待 20・5", len(pages), len(pages[0]))
	}
	var got []int64
	seen := map[int64]bool{}
	for _, p := range pages {
		for _, r := range p {
			id := asInt(r["id"])
			if seen[id] {
				t.Errorf("コツ %d が 2 回出た", id)
			}
			seen[id] = true
			got = append(got, id)
		}
	}
	if joinIDs(got) != joinIDs(expect()) {
		t.Errorf("読んだ順 = %s\n期待       = %s", joinIDs(got), joinIDs(expect()))
	}
}

// TP17：一覧の形・見る人ごとの mine と thankedByMe・コツがないレシピ・ないレシピ・メソッド・消えたものは出ない
func TestTips_TP17_ListShapeAndViewers(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	// コツのないレシピ：items は [] （null にしない）・nextBefore は null
	rec := e.listTips(b.access, "")
	if !strings.Contains(strings.ReplaceAll(rec.Body.String(), " ", ""), `"items":[]`) {
		t.Errorf("コツのないレシピの items が [] でない: %s", rec.Body.String())
	}
	if items, next := tipListOf(t, rec); len(items) != 0 || next != nil {
		t.Errorf("コツのないレシピ：items=%v nextBefore=%v", items, next)
	}
	cA, tA := e.newTip(t, a.access, "  水を少なめに  ")
	_, tB := e.newTip(t, b.access, "B のコツ")
	assertStatus(t, e.thank(b.access, tA), 204)
	// A から見る
	items, _ := tipListOf(t, e.listTips(a.access, ""))
	if len(items) != 2 {
		t.Fatalf("一覧が %d 件、期待 2", len(items))
	}
	byID := map[int64]map[string]any{}
	for _, r := range items {
		assertTipRowShape(t, r)
		byID[asInt(r["id"])] = r
	}
	ra, rb := byID[tA], byID[tB]
	if ra == nil || rb == nil {
		t.Fatalf("A・B のコツが一覧にない: %v", rowIDs(items))
	}
	if ra["body"] != "水を少なめに" || asInt(ra["thanks"]) != 1 || ra["mine"] != true || ra["thankedByMe"] != false {
		t.Errorf("A のコツ（A から見る）: %v（body は前後の空白を取った保存どおり・thanks 1・mine true・thankedByMe false）", ra)
	}
	if rb["mine"] != false || rb["thankedByMe"] != false || asInt(rb["thanks"]) != 0 {
		t.Errorf("B のコツ（A から見る）: %v（mine false・thankedByMe false・thanks 0）", rb)
	}
	if au := ra["author"].(map[string]any); asInt(au["id"]) != a.id || au["displayName"] != "ユーザー2" {
		t.Errorf("A のコツの author = %v", au)
	}
	// B から見る：自分が付けた A のコツは thankedByMe true、自分のコツは mine true
	items, _ = tipListOf(t, e.listTips(b.access, ""))
	for _, r := range items {
		switch asInt(r["id"]) {
		case tA:
			if r["thankedByMe"] != true || r["mine"] != false {
				t.Errorf("A のコツ（B から見る）: %v", r)
			}
		case tB:
			if r["mine"] != true || r["thankedByMe"] != false {
				t.Errorf("B のコツ（B から見る）: %v", r)
			}
		}
	}
	// 作者 O から見る：O はコツの作者ではないので mine はどれも false
	items, _ = tipListOf(t, e.listTips(e.o.access, ""))
	for _, r := range items {
		if r["mine"] != false {
			t.Errorf("O（レシピの作者）から見て mine が true: %v", r)
		}
	}
	// メール・パスワードが出ない
	// 2026-11-23（最初のレビューの推奨 1）：見る人 2 人で確かめる。
	// - 作者 O（コツを書いていない）：自分の行がないので cookId も出ない。返事そのままに同じ語を当てる
	// - B（コツを書いた）：B 自身の行（mine が真）にだけ cookId が付く（許された 1 つ）。それを取りのぞいた返事に、同じ語を当てる
	//   （取りのぞく前に、取りのぞく相手が mine の行のちょうど 1 つだけであることを確かめる＝何でも消して通さない）
	secrets := []string{"@example.com", "password1", "user_2", "cook"}
	checkSecrets := func(who, body string) {
		t.Helper()
		for _, secret := range secrets {
			if strings.Contains(body, secret) {
				t.Errorf("%s が見る一覧の返事に %q が出た（メール・ユーザー名・記録の番号を返さない）: %s", who, secret, body)
			}
		}
	}
	checkSecrets("O", e.listTips(e.o.access, "").Body.String())
	var bResp map[string]any
	if err := json.Unmarshal(e.listTips(b.access, "").Body.Bytes(), &bResp); err != nil {
		t.Fatalf("B の一覧の返事が JSON でない: %v", err)
	}
	stripped := 0
	for _, it := range bResp["items"].([]any) {
		row := it.(map[string]any)
		if _, has := row["cookId"]; has {
			if row["mine"] != true {
				t.Errorf("B から見て、他人の行に cookId がある: %v", row)
			}
			delete(row, "cookId")
			stripped++
		}
	}
	if stripped != 1 {
		t.Errorf("B から見て cookId が付いた行が %d 個、期待 1（B 自身の行だけ）", stripped)
	}
	bBody, _ := json.Marshal(bResp)
	checkSecrets("B（自分の行の cookId を取りのぞいたあと）", string(bBody))
	// ほかのレシピのコツは出ない
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	_, t2 := e.newTipIn(t, a.access, r2, "ほかのレシピのコツ")
	items, _ = tipListOf(t, e.listTips(b.access, ""))
	if len(items) != 2 {
		t.Errorf("ほかのレシピのコツが混ざった: %v（%d は r2 のコツ）", rowIDs(items), t2)
	}
	items, _ = tipListOf(t, e.listTipsOf(b.access, r2, ""))
	if len(items) != 1 || asInt(items[0]["id"]) != t2 {
		t.Errorf("r2 の一覧 = %v、期待 [%d]", rowIDs(items), t2)
	}
	// ログインなし：200 で読める（2026-11-21 にユーザーが A で決定。api-design-stage3.md の 1 節「認証」の例外）。
	// 見る人に依る欄（mine・thankedByMe）は偽。「ある」の対：同じコツを A・B から見ると、mine・thankedByMe が真のものがある（上で確かめた）
	rec = e.listTips("", "")
	noLogin, _ := tipListOf(t, rec)
	if len(noLogin) != 2 {
		t.Errorf("ログインなしの一覧が %d 件、期待 2（札なしでも同じコツが読める）", len(noLogin))
	}
	for _, r := range noLogin {
		assertTipRowShape(t, r)
		if r["mine"] != false || r["thankedByMe"] != false {
			t.Errorf("ログインなしなのに mine・thankedByMe が真: %v", r)
		}
		if asInt(r["id"]) == tA && asInt(r["thanks"]) != 1 {
			t.Errorf("ログインなしでも thanks は数える: %v", r)
		}
	}
	// 札が付いているのに正しくない：401（未ログインと同じ 200 にしない。api-design-stage3.md の 3 節「詳細の返事の形」と同じ考え方）
	assertErr(t, e.listTips("garbage", ""), 401, "unauthorized")
	// 消えたものは出ない：なるほど・コツ・記録
	assertStatus(t, e.delTip(a.access, cA), 204)
	items, _ = tipListOf(t, e.listTips(b.access, ""))
	if len(items) != 1 || asInt(items[0]["id"]) != tB {
		t.Errorf("コツを消したあとの一覧 = %v、期待 [%d]", rowIDs(items), tB)
	}
}

// TP17：道の形：ないレシピ 404・読めない id 404（メソッドによらず）・メソッド 405（Allow: GET）・消したレシピ 404
func TestTips_TP17_ListRoutes(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	e.newTip(t, a.access, "コツ")
	assertErr(t, e.listTipsOf(a.access, 999999, ""), 404, "not_found")
	for _, id := range []string{"abc", "0", "-1", "99999999999999999999", "1.5", "%00", "%FF"} {
		for _, m := range []string{"GET", "POST", "PUT", "DELETE"} {
			assertErr(t, e.call(m, "/api/recipes/"+id+"/tips", nil, a.access), 404, "not_found")
		}
	}
	for _, m := range []string{"POST", "PUT", "DELETE", "PATCH"} {
		rec := e.call(m, fmt.Sprintf("/api/recipes/%d/tips", e.r), nil, a.access)
		assertErr(t, rec, 405, "method_not_allowed")
		if got := allowSet(rec); got != "GET" {
			t.Errorf("%s の Allow = %q、期待 GET", m, got)
		}
	}
	// 別の道は 404：下の道・末尾の /・大文字
	for _, p := range []string{"/api/recipes/%d/tips/", "/api/recipes/%d/tips/x", "/api/recipes/%d/Tips", "/api/recipes/%d/tip"} {
		assertErr(t, e.call("GET", fmt.Sprintf(p, e.r), nil, a.access), 404, "not_found")
	}
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	assertErr(t, e.listTips(a.access, ""), 404, "not_found")
}

// TP18：続きの目印（before）：形は「半角数字 - 半角数字」だけ（recipes の「アレンジが多い順」と同じ読み方。なるほどの数は 0 でもよい・コツの番号は 1 以上）。
// 壊れた目印は 400（fields.before）。500 にならない。目印より「前」だけが続きに出る（目印の行そのものは出ない）
func TestTips_TP18_Cursor(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b, c := e.signup(t, 2), e.signup(t, 3), e.signup(t, 4)
	_, t1 := e.newTip(t, a.access, "1")
	_, t2 := e.newTip(t, a.access, "2")
	_, t3 := e.newTip(t, a.access, "3")
	assertStatus(t, e.thank(b.access, t1), 204)
	assertStatus(t, e.thank(c.access, t1), 204)
	assertStatus(t, e.thank(b.access, t2), 204)
	// 並び：t1(2) → t2(1) → t3(0)
	ids := func(q string) string {
		items, _ := tipListOf(t, e.listTips(b.access, q))
		return joinIDs(rowIDs(items))
	}
	if got := ids(""); got != joinIDs([]int64{t1, t2, t3}) {
		t.Fatalf("前提の並び = %s", got)
	}
	fixed := []struct{ cursor, want string }{
		{"0-1", ""}, // 目印がどのコツより後ろ：続きなし
		{"99-999999", joinIDs([]int64{t1, t2, t3})},                           // 目印がどのコツより前なら、全部
		{"99999999999999999-99999999999999999", joinIDs([]int64{t1, t2, t3})}, // 64 ビットに収まる大きな数は通る
		{"1763683200-5", joinIDs([]int64{t1, t2, t3})},                        // 更新順の目印（秒-番号）も、形が合えば 500 にならず通る
	}
	for _, cs := range fixed {
		if got := ids("?before=" + cs.cursor); got != cs.want {
			t.Errorf("before=%s：%q、期待 %q", cs.cursor, got, cs.want)
		}
	}
	// 目印の意味を、並びの定義から機械で確かめる：全部のコツを目印にして、「目印より前」の集合と一致する
	all := []struct{ id, thanks int64 }{{t1, 2}, {t2, 1}, {t3, 0}}
	for _, cur := range all {
		var want []int64
		for _, x := range all {
			if x.thanks < cur.thanks || (x.thanks == cur.thanks && x.id < cur.id) {
				want = append(want, x.id)
			}
		}
		if got := ids(fmt.Sprintf("?before=%d-%d", cur.thanks, cur.id)); got != joinIDs(want) {
			t.Errorf("before=%d-%d：%q、期待 %q", cur.thanks, cur.id, got, joinIDs(want))
		}
	}
	// 壊れた目印：400（fields.before）
	for _, bad := range []string{
		"", "42", "+3-4", "-3-4", " 3-4", "3-4 ", "3 -4", "3-4-5", "3-", "-4", "3-0", "-", "--", "a-b", "3-b", "a-4", "3.0-4", "3--4",
		"99999999999999999999-1", "1-99999999999999999999", "９-１", "3－4", "0x3-4", "3_000-4", "3-4\n", "3%20-4",
	} {
		q := "?before=" + strings.ReplaceAll(bad, "\n", "%0A")
		if bad == "3 -4" || bad == " 3-4" || bad == "3-4 " {
			q = "?before=" + strings.ReplaceAll(bad, " ", "%20")
		}
		if bad == "９-１" || bad == "3－4" {
			q = "?before=" + urlEscapeUTF8(bad)
		}
		assertFieldErr(t, e.listTips(b.access, q), "before", "")
	}
	// URL として読めない・UTF-8 でない目印は 400（500 にしない）
	for _, bad := range []string{"%", "%zz", "%0", "%00", "%FF", "%ED%A0%80", "%C0%AF", "1-%00"} {
		assertErr(t, e.listTips(b.access, "?before="+bad), 400, "invalid")
	}
	// 2 つ付いたときは最初の値を見る（recipes の一覧と同じ）：壊れた 1 つ目は 400、正しい 1 つ目は通る
	assertFieldErr(t, e.listTips(b.access, fmt.Sprintf("?before=x&before=2-%d", t1)), "before", "")
	if got := ids(fmt.Sprintf("?before=2-%d&before=x", t1)); got != joinIDs([]int64{t2, t3}) {
		t.Errorf("1 つ目が正しいとき：%q", got)
	}
	// before を読まない名前は無視される
	if got := ids("?after=x&limit=1"); got != joinIDs([]int64{t1, t2, t3}) {
		t.Errorf("知らない ? の値で並びが変わった: %q", got)
	}
}

func urlEscapeUTF8(s string) string {
	var sb strings.Builder
	for _, b := range []byte(s) {
		fmt.Fprintf(&sb, "%%%02X", b)
	}
	return sb.String()
}

// ---------------------------------------------------------------------------
// TP19：置きかえ・消し直しと、なるほどが付く先
// ---------------------------------------------------------------------------

// 置きかえ（PUT /api/cooks/{id}/tip）はコツの番号を変えない → なるほどは残る。
// 消してから付け直すと別のコツ（新しい番号。AUTOINCREMENT）→ 前のなるほどは戻らない
func TestTips_TP19_ReplaceKeepsThanksDeleteDoesNot(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	cook, tip := e.newTip(t, a.access, "最初のコツ")
	assertStatus(t, e.thank(b.access, tip), 204)
	assertStatus(t, e.putTip(a.access, cook, map[string]any{"body": "直したコツ"}), 204)
	items, _ := tipListOf(t, e.listTips(b.access, ""))
	if len(items) != 1 || asInt(items[0]["id"]) != tip || asInt(items[0]["thanks"]) != 1 || items[0]["thankedByMe"] != true || items[0]["body"] != "直したコツ" {
		t.Errorf("置きかえのあとの一覧: %v（同じコツの番号・thanks 1・thankedByMe true・新しい本文のはず）", items)
	}
	assertStatus(t, e.delTip(a.access, cook), 204)
	assertStatus(t, e.putTip(a.access, cook, map[string]any{"body": "付け直したコツ"}), 204)
	items, _ = tipListOf(t, e.listTips(b.access, ""))
	if len(items) != 1 || asInt(items[0]["id"]) <= tip || asInt(items[0]["thanks"]) != 0 || items[0]["thankedByMe"] != false {
		t.Errorf("消して付け直したあとの一覧: %v（新しい番号・thanks 0・thankedByMe false のはず。前のなるほどが戻っている）", items)
	}
	if e.thanksOf(t, tip) != 0 {
		t.Errorf("消したコツの番号に tip_thanks が残っている")
	}
	assertErr(t, e.thank(b.access, tip), 404, "not_found") // 古い番号の画面からの操作は 404
	e.assertNoThanksOrphans(t)
}

// ---------------------------------------------------------------------------
// TP20：上限との関係（api-design-stage3.md の 8 節）
// ---------------------------------------------------------------------------

// なるほどには速さの上限がない（8 節の表にない）：コツ・記録の上限を超える数を 1 時間に押しても、全部 204。write_log を増やさない。
// 満杯（L1）でも、付ける・外す・読む・消すは通る（「ある」の対：書き足す道は 429）
func TestTips_TP20_ThanksAreNotRateLimited(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	var tips []int64
	for i := 0; i < 40; i++ {
		_, id := e.newTip(t, a.access, fmt.Sprintf("コツ %d", i))
		tips = append(tips, id)
	}
	// 本来の上限（記録 30・コツ 20）に戻しても、なるほどは通る
	swapVar(t, &maxCooksPerHour, 30)
	swapVar(t, &maxTipsPerHour, 20)
	logBefore := e.writeLogN(t)
	for _, id := range tips {
		assertStatus(t, e.thank(b.access, id), 204)
	}
	if e.thanksN(t) != 40 {
		t.Errorf("tip_thanks = %d 行、期待 40", e.thanksN(t))
	}
	if e.writeLogN(t) != logBefore {
		t.Errorf("なるほどで write_log が増えた（%d → %d）。書き足す道ではない", logBefore, e.writeLogN(t))
	}
	// 満杯
	newFakeStorage(t, 100, 100)
	assertLimit(t, e.cook(b.access, e.r, map[string]any{"result": "good"}, nextKey()), "storage_full", limMsgStorageFull, retryNone) // 対：書き足す道は断る
	assertStatus(t, e.unthank(b.access, tips[0]), 204)
	assertStatus(t, e.thank(b.access, tips[0]), 204)
	if rec := e.listTips(b.access, ""); rec.Code != 200 {
		t.Errorf("満杯のとき一覧が %d（読む道は通る）", rec.Code)
	}
	if rec := e.call("GET", "/api/me/received", nil, a.access); rec.Code != 200 {
		t.Errorf("満杯のとき届いたことが %d（読む道は通る）", rec.Code)
	}
}

// ---------------------------------------------------------------------------
// TP8・TP21：削除との関係（9 節）
// ---------------------------------------------------------------------------

// TP8：コツのあるレシピを O が削除 → tips・tip_thanks も消える。A の cooks は残る（題は recipe_title）。ほかのレシピのコツ・なるほどは残る
func TestTips_TP8_RecipeDeleteRemovesThanks(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	_, t1 := e.newTip(t, a.access, "消えるコツ")
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	_, t2 := e.newTipIn(t, a.access, r2, "残るコツ")
	assertStatus(t, e.thank(b.access, t1), 204)
	assertStatus(t, e.thank(b.access, t2), 204)
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	if e.thanksOf(t, t1) != 0 || e.count(t, "SELECT COUNT(*) FROM tips WHERE id = ?", t1) != 0 {
		t.Errorf("レシピを消したのにコツ・なるほどが残った")
	}
	if e.thanksOf(t, t2) != 1 || e.count(t, "SELECT COUNT(*) FROM tips WHERE id = ?", t2) != 1 {
		t.Errorf("ほかのレシピのコツ・なるほどが巻き込まれた")
	}
	if e.cooks(t) != 2 {
		t.Errorf("cooks = %d、期待 2（本人の記録は残る）", e.cooks(t))
	}
	e.assertNoThanksOrphans(t)
}

// CK11 の続き：記録の削除（DELETE /api/cooks/{id}）で、その記録のコツの tip_thanks も消える。同じ形のコツの削除・レシピの削除は TP14・TP8
func TestTips_CK11_CookDeleteRemovesThanks(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b, c := e.signup(t, 2), e.signup(t, 3), e.signup(t, 4)
	c1, t1 := e.newTip(t, a.access, "消えるコツ")
	_, t2 := e.newTip(t, c.access, "残るコツ")
	assertStatus(t, e.thank(b.access, t1), 204)
	assertStatus(t, e.thank(b.access, t2), 204)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c1), nil, a.access), 204)
	if e.thanksOf(t, t1) != 0 || e.thanksOf(t, t2) != 1 {
		t.Errorf("thanks(t1)=%d thanks(t2)=%d、期待 0・1", e.thanksOf(t, t1), e.thanksOf(t, t2))
	}
	// 途中で失敗したら、記録もコツもなるほども残る（500）。トリガーを外せば消える（「ある」の対）
	c3, t3 := e.newTip(t, c.access, "失敗する削除のコツ")
	assertStatus(t, e.thank(b.access, t3), 204)
	e.exec(t, `CREATE TRIGGER ck11_fail BEFORE DELETE ON tip_thanks BEGIN SELECT RAISE(ABORT, 'ck11'); END`)
	assertErr(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c3), nil, c.access), 500, "server_error")
	if e.count(t, "SELECT COUNT(*) FROM cooks WHERE id = ?", c3) != 1 || e.thanksOf(t, t3) != 1 {
		t.Errorf("途中で失敗したのに記録・なるほどが消えた")
	}
	e.exec(t, `DROP TRIGGER ck11_fail`)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c3), nil, c.access), 204)
	if e.thanksOf(t, t3) != 0 {
		t.Errorf("トリガーを外したのに消えない")
	}
}

// 利用者が（手で）消されたとき：その人のなるほどが消え、その人のコツ（とそのなるほど）も消える。数は自動で正しくなる（FL6 と同じ形）
func TestTips_TP21_UserRemovedByHand(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b, c := e.signup(t, 2), e.signup(t, 3), e.signup(t, 4)
	_, tA := e.newTip(t, a.access, "A のコツ")
	_, tC := e.newTip(t, c.access, "C のコツ")
	assertStatus(t, e.thank(b.access, tA), 204)
	assertStatus(t, e.thank(c.access, tA), 204)
	assertStatus(t, e.thank(b.access, tC), 204)
	// B を消す：B のなるほど（tA・tC の 1 行ずつ）が消える。tA の数は 2 → 1
	e.exec(t, "DELETE FROM users WHERE id = ?", b.id)
	if e.thanksOf(t, tA) != 1 || e.thanksOf(t, tC) != 0 {
		t.Errorf("B を消したあと thanks(tA)=%d thanks(tC)=%d、期待 1・0", e.thanksOf(t, tA), e.thanksOf(t, tC))
	}
	items, _ := tipListOf(t, e.listTips(c.access, ""))
	for _, r := range items {
		if asInt(r["id"]) == tA && asInt(r["thanks"]) != 1 {
			t.Errorf("一覧の tA の thanks = %v、期待 1", r["thanks"])
		}
	}
	// A（コツの作者）を消す：A のコツと、そのなるほどが消える
	e.exec(t, "DELETE FROM users WHERE id = ?", a.id)
	if e.count(t, "SELECT COUNT(*) FROM tips WHERE id = ?", tA) != 0 || e.thanksOf(t, tA) != 0 {
		t.Errorf("A を消したのに A のコツ・なるほどが残った")
	}
	items, _ = tipListOf(t, e.listTips(c.access, ""))
	if len(items) != 1 || asInt(items[0]["id"]) != tC {
		t.Errorf("A を消したあとの一覧 = %v、期待 [%d]", rowIDs(items), tC)
	}
	e.assertNoThanksOrphans(t)
}

// ---------------------------------------------------------------------------
// TP22：表 tip_thanks の作り・移行・戻し（api-design-stage3.md の 2 節・12 節）
// ---------------------------------------------------------------------------

// 主キー (tip_id, user_id)・外部キー（tip → tips、user → users。どちらも ON DELETE CASCADE）。2 重・ない行き先は DB が断る
func TestTips_TP22_SchemaKeys(t *testing.T) {
	e := newCkEnv(t)
	noRates(t)
	a, b := e.signup(t, 2), e.signup(t, 3)
	_, tip := e.newTip(t, a.access, "コツ")
	pk := map[string]int{}
	rows, err := e.store.DB().Query("SELECT name, pk FROM pragma_table_info('tip_thanks')")
	if err != nil {
		t.Fatalf("pragma_table_info: %v", err)
	}
	for rows.Next() {
		var name string
		var p int
		if err := rows.Scan(&name, &p); err != nil {
			t.Fatal(err)
		}
		pk[name] = p
	}
	rows.Close()
	if len(pk) == 0 {
		t.Fatalf("表 tip_thanks がない（列が 0 個）")
	}
	if pk["tip_id"] != 1 || pk["user_id"] != 2 {
		t.Errorf("主キー（pk の並び）= %v、期待 tip_id=1・user_id=2", pk)
	}
	// 外部キー：ON DELETE CASCADE
	fks := map[string]string{}
	frows, err := e.store.DB().Query(`SELECT "from", "table", on_delete FROM pragma_foreign_key_list('tip_thanks')`)
	if err != nil {
		t.Fatalf("pragma_foreign_key_list: %v", err)
	}
	for frows.Next() {
		var from, table, onDelete string
		if err := frows.Scan(&from, &table, &onDelete); err != nil {
			t.Fatal(err)
		}
		fks[from] = table + "/" + onDelete
	}
	frows.Close()
	if fks["tip_id"] != "tips/CASCADE" || fks["user_id"] != "users/CASCADE" {
		t.Errorf("外部キー = %v、期待 tip_id→tips/CASCADE・user_id→users/CASCADE", fks)
	}
	// DB が断る：2 重・ないコツ・ない利用者
	e.exec(t, "INSERT INTO tip_thanks (tip_id, user_id) VALUES (?, ?)", tip, b.id)
	for name, args := range map[string][]any{"2 重": {tip, b.id}, "ないコツ": {999999, b.id}, "ない利用者": {tip, 999999}} {
		if _, err := e.store.DB().Exec("INSERT INTO tip_thanks (tip_id, user_id) VALUES (?, ?)", args...); err == nil {
			t.Errorf("%s の行を DB が受け入れた", name)
		}
	}
	if e.thanksN(t) != 1 {
		t.Errorf("tip_thanks = %d 行、期待 1", e.thanksN(t))
	}
}

// 前の形の DB（tip_thanks がない）を開くと表が足される（2 回開いても同じ）。途中で失敗したら、第 3 段階の表は 1 つも残らない
func TestTips_TP22_Migration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	makeOldDB(t, path, `INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`)
	for round := 1; round <= 2; round++ {
		e := openTestEnvAt(t, path)
		if n := e.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'tip_thanks'"); n != 1 {
			t.Errorf("%d 回目：表 tip_thanks が %d 個、期待 1", round, n)
		}
		if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 1 {
			t.Errorf("%d 回目：既存のレシピが %d 件、期待 1", round, n)
		}
		e.store.Close()
	}
	// 失敗：同じ名前の「表」があるので索引を作れない（CREATE TABLE IF NOT EXISTS は、同じ名前の view・表があると何もせず成功するので、
	// 索引の名前で失敗させる）。3-1 の表も tip_thanks も、1 つも残らない（1 つのトランザクション）。
	// 索引の名前は、移行の最初（cooks_recipe_result）と最後（write_log_user_kind_created）の 2 通り：tip_thanks をどこに置いても、
	// どちらかの失敗は、tip_thanks を作ったあとに起きる
	for _, clash := range []string{"cooks_recipe_result", "write_log_user_kind_created"} {
		path2 := filepath.Join(t.TempDir(), "old-"+clash+".db")
		makeOldDB(t, path2,
			`INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '一', '2026-11-01T00:00:01Z')`,
			`CREATE TABLE `+clash+` (x INTEGER)`)
		if s, err := OpenStore(fileDSN(path2)); err == nil {
			s.Close()
			t.Fatalf("%s：失敗するはずの移行が成功した", clash)
		}
		raw, err := sql.Open("sqlite", fileDSN(path2))
		if err != nil {
			t.Fatal(err)
		}
		for _, tb := range append(append([]string{}, cookTables...), "tip_thanks") {
			var n int
			if err := raw.QueryRow("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?", tb).Scan(&n); err != nil {
				t.Fatal(err)
			}
			if n != 0 {
				t.Errorf("%s：失敗したのに表 %s が残った", clash, tb)
			}
		}
		raw.Close()
	}
}

// 戻し・バックアップの script の表の一覧に tip_thanks が入っている（足す前の古いバックアップには無いので、必須ではなく ADDED_LATER_TABLES）。
// 番号を 10 億進める表（cooks・tips・comments）には入れない：tip_thanks は番号を持たない（主キーが (tip_id, user_id)）
func TestTips_TP22_ScriptsKnowTable(t *testing.T) {
	for _, script := range []string{"restore.sh", "backup.sh"} {
		raw, err := os.ReadFile(filepath.Join("..", "scripts", script))
		if err != nil {
			t.Fatalf("%s を読めない: %v", script, err)
		}
		body := string(raw)
		later, ok := shellArray(body, "ADDED_LATER_TABLES")
		if !ok {
			t.Fatalf("%s に ADDED_LATER_TABLES=(...) がない", script)
		}
		if !containsString(later, "tip_thanks") {
			t.Errorf("%s の ADDED_LATER_TABLES に tip_thanks がない: %v", script, later)
		}
		if script == "restore.sh" {
			// 番号を 10 億進める表（SEQ_TABLES）に tip_thanks を入れない（番号を持たない）。「ある」の対：cooks・tips は入っている
			seq, ok := shellArray(body, "SEQ_TABLES")
			if !ok {
				t.Fatalf("restore.sh に SEQ_TABLES=(...) がない")
			}
			if containsString(seq, "tip_thanks") {
				t.Errorf("restore.sh の SEQ_TABLES に tip_thanks がある（番号を持たない表）: %v", seq)
			}
			if !containsString(seq, "cooks") || !containsString(seq, "tips") {
				t.Errorf("restore.sh の SEQ_TABLES に cooks・tips がない: %v", seq)
			}
		}
		required, _ := shellArray(body, "REQUIRED_TABLES")
		if containsString(required, "tip_thanks") {
			t.Errorf("%s の REQUIRED_TABLES に tip_thanks がある（古いバックアップを戻せなくなる）", script)
		}
	}
}
