package main

// L4（登録 全体 1 時間 20 人）の落ちるテスト。
// 場面は docs/scenarios-limits.md の LM15〜LM22。決まりの本体は docs/api-design-limits.md（2・4・5・6 節）。
// 全員を T0（時計の最初の時刻）に登録する。登録の確かめは、通ったときは users が増え、断ったときは増えない（対）。
// bcrypt を呼ばないこと（LM21）は、実装が増やす呼び出し回数 bcryptCalls（atomic.Int64）の増え方で確かめる。

import (
	"net/http/httptest"
	"testing"
	"time"
)

// registerMany は、1〜n 番の人を登録する（全員 T0）。
func registerMany(t *testing.T, e *testEnv, n int) []session {
	t.Helper()
	out := make([]session, 0, n)
	for i := 1; i <= n; i++ {
		out = append(out, e.signup(t, i))
	}
	return out
}

// LM15：1 時間に 19 人登録済み。20 人目を登録 → 201（「ある」の側：users が 20 人になる）
func TestLimits_LM15_20thPasses(t *testing.T) {
	e := newTestEnv(t)
	registerMany(t, e, 19)
	before := e.lim(t)
	okMap(t, e.register(defaultReg(20)), 201)
	if got, want := e.lim(t), before.plus(0, 0, 0, 1); got != want {
		t.Errorf("登録したあとの件数 = %+v、期待 %+v", got, want)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 20 {
		t.Errorf("users = %d 人、期待 20", got)
	}
}

// LM16：1 時間に 20 人登録済み。21 人目を登録 → 429 signup_rate・Retry-After は、いちばん古い登録から 1 時間までの秒。ユーザーは増えない。
// （T0 に登録・T0 + 10 分に 21 人目 → 3,000 秒）。対は LM15（19 人なら通る）・LM17（1 時間あと）
func TestLimits_LM16_21stIsSignupRate(t *testing.T) {
	e := newTestEnv(t)
	registerMany(t, e, 20)
	e.clock.Advance(10 * time.Minute)
	before := e.lim(t)
	assertLimit(t, e.register(defaultReg(21)), "signup_rate", limMsgSignupRate, 3000)
	if got := e.lim(t); got != before {
		t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM users WHERE email = ?", "user21@example.com"); got != 0 {
		t.Errorf("断ったのに users に行ができた")
	}
}

// LM17：LM16 の 1 時間あと → 201。1 秒前（59 分 59 秒）は 429（Retry-After 1）
func TestLimits_LM17_AfterAnHour(t *testing.T) {
	e := newTestEnv(t)
	registerMany(t, e, 20)
	e.clock.Advance(59*time.Minute + 59*time.Second)
	assertLimit(t, e.register(defaultReg(21)), "signup_rate", limMsgSignupRate, 1)
	if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 20 {
		t.Fatalf("断ったあとの users = %d 人、期待 20", got)
	}
	e.clock.Advance(time.Second) // 1 時間ちょうど（境目は出ていく側）
	okMap(t, e.register(defaultReg(21)), 201)
	if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 21 {
		t.Errorf("通ったあとの users = %d 人、期待 21", got)
	}
}

// LM18：20 人登録済み。メールが重なる登録 → 429（上限が先。重なりの 409 ではない）。ユーザー名が重なる場合も同じ。
// 対：19 人なら、同じ入力が 409（重なり）
func TestLimits_LM18_LimitBeforeConflict(t *testing.T) {
	t.Run("20 人：メールが重なる → 429", func(t *testing.T) {
		e := newTestEnv(t)
		registerMany(t, e, 20)
		before := e.lim(t)
		assertLimit(t, e.register(defaultReg(1)), "signup_rate", limMsgSignupRate, 3600)
		assertLimit(t, e.register(withOver(defaultReg(21), map[string]any{"username": "user_2"})), "signup_rate", limMsgSignupRate, 3600)
		if got := e.lim(t); got != before {
			t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
		}
	})
	t.Run("対：19 人なら、メールが重なると 409", func(t *testing.T) {
		e := newTestEnv(t)
		registerMany(t, e, 19)
		fields := assertErr(t, e.register(defaultReg(1)), 409, "conflict")
		if fields["email"] != msgEmailDup {
			t.Errorf("fields.email = %q、期待 %q", fields["email"], msgEmailDup)
		}
	})
}

// LM19：20 人登録済み。形がまちがった登録（メール欄が空・壊れた JSON）→ 400（形の確認が先）。対：形が正しければ 429
func TestLimits_LM19_BadShapeBeforeLimit(t *testing.T) {
	e := newTestEnv(t)
	registerMany(t, e, 20)
	before := e.lim(t)
	assertFieldErr(t, e.register(withOver(defaultReg(21), map[string]any{"email": ""})), "email", msgEmailEmpty)
	rec := e.register("{これは JSON ではない")
	assertStatus(t, rec, 400)
	assertJSONHeader(t, rec)
	if got := e.lim(t); got != before {
		t.Errorf("400 なのに件数が変わった: 前 %+v 後 %+v", before, got)
	}
	assertLimit(t, e.register(defaultReg(21)), "signup_rate", limMsgSignupRate, 3600)
}

// LM20：19 人登録済み。同時に 2 本（別のメール）登録 → 201 が 1 本・429 が 1 本。ユーザーは 20 人。
// 前確認だけだと 21 人になる。2 本が、前確認（L1 → L4）と bcrypt を終えて、トランザクションを開く前（beforeTxHook の "register"）に
// そろってから、先へ進める（合図で重ねる）。そろえる位置は、api-design-limits.md の 4 節「順番（本体）」の「トランザクションを開き、中で L1 → L4 をもう一度確かめて」の直前
func TestLimits_LM20_ConcurrentLastSlot(t *testing.T) {
	e, app := hookEnv(t)
	registerMany(t, e, 19)
	ov := newLimOverlap(2)
	app.beforeTxHook = func(op string) {
		if op == "register" {
			ov.arrive()
		}
	}
	recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder { return e.register(defaultReg(20 + i)) })
	app.beforeTxHook = nil
	if got := ov.arrived(); got != 2 {
		t.Errorf("beforeTxHook の \"register\" に着いたのは %d 本、期待 2（登録が hook を呼ばないと、2 本を前確認のあとで重ねられない）", got)
	}
	if got := statusCounts(recs); got[201] != 1 || got[429] != 1 {
		t.Fatalf("状態番号の数 = %v、期待 201 が 1 本・429 が 1 本", got)
	}
	assertLimit(t, pickStatus(t, recs, 429), "signup_rate", limMsgSignupRate, 3600)
	if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 20 {
		t.Errorf("最後の users = %d 人、期待 20（21 人になっていない）", got)
	}
}

// LM21：20 人登録済み。登録の 429 のとき、bcrypt を呼ばない（前確認が先）。呼び出し回数（bcryptCalls）が増えない。
// 満杯（storage_full）の 429 も同じ。対：通る登録では bcrypt が呼ばれて回数が増える（数え方が生きている確かめ）
func TestLimits_LM21_NoBcryptWhenRefused(t *testing.T) {
	t.Run("signup_rate", func(t *testing.T) {
		e := newTestEnv(t)
		registerMany(t, e, 20)
		before := bcryptCalls.Load()
		assertLimit(t, e.register(defaultReg(21)), "signup_rate", limMsgSignupRate, 3600)
		if got := bcryptCalls.Load(); got != before {
			t.Errorf("429 なのに bcrypt が %d 回呼ばれた", got-before)
		}
	})
	t.Run("storage_full", func(t *testing.T) {
		e := newTestEnv(t)
		newFakeStorage(t, 1000, 1000)
		before := bcryptCalls.Load()
		assertLimit(t, e.register(defaultReg(1)), "storage_full", limMsgStorageFull, retryNone)
		if got := bcryptCalls.Load(); got != before {
			t.Errorf("429 なのに bcrypt が %d 回呼ばれた", got-before)
		}
	})
	t.Run("対：通る登録では bcrypt が呼ばれる", func(t *testing.T) {
		e := newTestEnv(t)
		before := bcryptCalls.Load()
		okMap(t, e.register(defaultReg(1)), 201)
		if got := bcryptCalls.Load(); got <= before {
			t.Errorf("登録が通ったのに bcryptCalls が増えていない（%d → %d）。数え方が実装に入っていない", before, got)
		}
	})
}

// LM22：20 人登録済み。ログイン・更新・ログアウトは通る（登録だけを断る）。対：同じ状態で登録は 429
func TestLimits_LM22_OtherAuthRoutesPass(t *testing.T) {
	e := newTestEnv(t)
	people := registerMany(t, e, 20)
	a := people[0]
	assertLimit(t, e.register(defaultReg(21)), "signup_rate", limMsgSignupRate, 3600)

	m := okMap(t, e.login(a.email, a.password), 200) // ログイン
	refreshToken, _ := m["refreshToken"].(string)
	access, _ := m["accessToken"].(string)
	m2 := okMap(t, e.refresh(refreshToken), 200) // 更新
	toLogout := refreshToken
	if r, _ := m2["refreshToken"].(string); r != "" { // 更新で札が入れかわる作りなら、新しい札でログアウトする
		toLogout = r
	}
	assertStatus(t, e.logout(access, toLogout), 204) // ログアウト
}
