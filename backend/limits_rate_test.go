package main

// L3（1 人 1 時間 30 件・post_log・Retry-After・掃除）の落ちるテスト。
// 場面は docs/scenarios-limits.md の LM8〜LM14。決まりの本体は docs/api-design-limits.md（2・5・6 節）。
// 時計は固定の時計（fakeClock）。アクセストークンは 15 分で切れるので、時計を大きく進めたあとは relogin する。
// T0 は newTestEnv の時計の最初の時刻。

import (
	"testing"
	"time"
)

// LM8：T0 から 30 件（1 件ずつ・時計は進めない。A のレシピは合計 30 件で L2 にはかからない）→ 31 件目（T0 + 10 分）は 429 post_rate。
// Retry-After は 3,000 秒（いちばん古い T0 ＋ 3,600 − (T0 + 600) ＝ 3,000）。断った 31 件目は何も残さない
func TestLimits_LM8_31stIsPostRate(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.postN(t, a.access, 30) // 「ある」の側：1 件ごとに post_log が増え、30 行になる
	if got := e.postLogOf(t, a.id); got != 30 {
		t.Fatalf("30 件投稿したあとの post_log = %d 行、期待 30", got)
	}
	e.clock.Advance(10 * time.Minute)
	a = e.relogin(t, a)
	before := e.lim(t)
	key := nextKey()
	assertLimit(t, e.postRecipe(a.access, validRecipe(), key), "post_rate", limMsgPostRate, 3000)
	if got := e.lim(t); got != before {
		t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM idempotency_keys WHERE user_id = ? AND key = ?", a.id, key); got != 0 {
		t.Errorf("断ったのに番号札の行ができた")
	}
	if got := e.recipesOf(t, a.id); got != 30 {
		t.Errorf("A のレシピ = %d 件、期待 30", got)
	}
}

// LM9：LM8 のあと、T0 + 1 時間ちょうど → 通る（ちょうど 1 時間前の行は数えない。境目は出ていく側）。
// 1 秒前（T0 + 59 分 59 秒）は 429（Retry-After 1）
func TestLimits_LM9_BoundaryIsExiting(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.postN(t, a.access, 30)

	e.clock.Advance(59*time.Minute + 59*time.Second)
	a = e.relogin(t, a)
	assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 1)
	if got := e.postLogOf(t, a.id); got != 30 {
		t.Errorf("断ったあとの post_log = %d 行、期待 30", got)
	}

	e.clock.Advance(time.Second) // T0 + 1 時間ちょうど
	a = e.relogin(t, a)
	okMap(t, e.attempt(a.access), 201)
	if got := e.postLogOf(t, a.id); got != 31 {
		t.Errorf("通ったあとの post_log = %d 行、期待 31（古い行はまだ残っていて、掃除で消える）", got)
	}
	// 通ったあとは、新しい 1 件 + 古い 0 件（全部出ていった）なので、続けて 29 件通り、そのあと 30 件目の次で止まる
	for i := 0; i < 29; i++ {
		okMap(t, e.attempt(a.access), 201)
	}
	assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3600)
}

// LM10：A が 30 件作り、全部削除して、31 件目を投稿（T0 + 10 分）→ 429 post_rate（削除しても post_log は減らない）。Retry-After 3,000
func TestLimits_LM10_DeleteDoesNotRefund(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	ids := e.postN(t, a.access, 30)
	for _, id := range ids {
		e.mustDelete(t, a.access, id)
	}
	if got := e.recipesOf(t, a.id); got != 0 {
		t.Fatalf("全部削除したあとの A のレシピ = %d 件、期待 0", got)
	}
	if got := e.postLogOf(t, a.id); got != 30 {
		t.Fatalf("削除したあとの post_log = %d 行、期待 30（減らない）", got)
	}
	e.clock.Advance(10 * time.Minute)
	a = e.relogin(t, a)
	before := e.lim(t)
	assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3000)
	if got := e.lim(t); got != before {
		t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
	}
}

// LM11：A が 30 件作った。B が投稿 → 201（人ごと）。A はまだ 429（対）
func TestLimits_LM11_PerUser(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	e.postN(t, a.access, 30)
	okMap(t, e.attempt(b.access), 201)
	if got := e.postLogOf(t, b.id); got != 1 {
		t.Errorf("B の post_log = %d 行、期待 1", got)
	}
	assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3600)
}

// LM12：Retry-After の端。残りが 0.4 秒 → 1（切り上げ・最小 1）。対：残りが 1.5 秒 → 2（切り上げが効いている）
func TestLimits_LM12_RetryAfterRoundsUp(t *testing.T) {
	cases := []struct {
		name string
		step time.Duration // T0 からの進み。いちばん古い行は T0（秒に切った値）
		want int
	}{
		{"残り 0.4 秒 → 1", 3599*time.Second + 600*time.Millisecond, 1},
		{"残り 1.5 秒 → 2", 3598*time.Second + 500*time.Millisecond, 2},
		{"残り 1 秒ちょうど → 1", 3599 * time.Second, 1},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newTestEnv(t)
			a := e.signup(t, 1)
			e.postN(t, a.access, 30)
			e.clock.Advance(c.step)
			a = e.relogin(t, a)
			assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, c.want)
		})
	}
}

// LM13：時計が戻って、post_log に今より先の行がある（30 件）→ 投稿 → 429（数に入れる＝安全側）。
// Retry-After は、いちばん古い行（T0 + 10 分）＋ 1 時間 − 今（T0）＝ 4,200。対：先の行が 29 行なら通る
func TestLimits_LM13_ClockWentBack(t *testing.T) {
	setup := func(t *testing.T, n int) (*testEnv, session) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		e.clock.Advance(10 * time.Minute)
		e.postN(t, a.access, n) // T0 + 10 分に n 件
		e.clock.Advance(-10 * time.Minute)
		a = e.relogin(t, a) // 時計は T0 に戻っている。post_log の行は今より 10 分先
		if got := e.postLogOf(t, a.id); got != n {
			t.Fatalf("準備：post_log = %d 行、期待 %d", got, n)
		}
		return e, a
	}
	t.Run("30 行が先 → 429（4,200 秒）", func(t *testing.T) {
		e, a := setup(t, 30)
		before := e.lim(t)
		assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 4200)
		if got := e.lim(t); got != before {
			t.Errorf("断ったのに件数が変わった: 前 %+v 後 %+v", before, got)
		}
	})
	t.Run("対：29 行が先 → 201", func(t *testing.T) {
		e, a := setup(t, 29)
		okMap(t, e.attempt(a.access), 201)
		if got := e.postLogOf(t, a.id); got != 30 {
			t.Errorf("通ったあとの post_log = %d 行、期待 30", got)
		}
	})
}

// LM14：A が 30 件作った 1 時間 1 秒あと、掃除が動く → 古い post_log の行が消える。同じ掃除をもう 1 回動かしても結果は同じ。
// 掃除は「数に入らない行」（created_at <= 今 − 1 時間）だけを消す。ちょうど 1 時間前は消え、1 秒だけ新しい行は残る（< と <= のとりちがいを防ぐ）
func TestLimits_LM14_CleanupRemovesOnlyOldRows(t *testing.T) {
	t.Run("30 件のあと 1 時間 1 秒", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		b := e.signup(t, 2)
		e.postN(t, a.access, 30)
		e.clock.Advance(30 * time.Minute)
		b = e.relogin(t, b)
		okMap(t, e.attempt(b.access), 201) // B の行は T0 + 30 分（このあと 1 時間 1 秒の時点でも数に入る）
		e.clock.Advance(31*time.Minute + time.Second)
		if got := e.count(t, "SELECT COUNT(*) FROM post_log"); got != 31 { // 「ある」の側：掃除の前は 31 行
			t.Fatalf("掃除の前の post_log = %d 行、期待 31", got)
		}
		for round := 1; round <= 2; round++ { // 2 回動かしても同じ
			if err := e.store.Cleanup(e.clock.Now()); err != nil {
				t.Fatal(err)
			}
			if got := e.postLogOf(t, a.id); got != 0 {
				t.Errorf("%d 回目の掃除のあと、A の post_log = %d 行、期待 0", round, got)
			}
			if got := e.postLogOf(t, b.id); got != 1 {
				t.Errorf("%d 回目の掃除のあと、B の post_log = %d 行、期待 1（まだ数に入る行は消さない）", round, got)
			}
		}
		// 掃除のあとも、A は投稿できる（古い行は数に入っていなかった）
		a = e.relogin(t, a)
		okMap(t, e.attempt(a.access), 201)
	})
	t.Run("境目：ちょうど 1 時間前は消え、1 秒だけ新しい行は残る", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		now := e.clock.Now()
		e.fillPostLog(t, a.id, 2, now.Add(-time.Hour))             // ちょうど 1 時間前（消える）
		e.fillPostLog(t, a.id, 3, now.Add(-time.Hour+time.Second)) // 1 秒だけ新しい（残る）
		if err := e.store.Cleanup(now); err != nil {
			t.Fatal(err)
		}
		if got := e.count(t, "SELECT COUNT(*) FROM post_log WHERE user_id = ? AND created_at = ?", a.id, formatTS(now.Add(-time.Hour))); got != 0 {
			t.Errorf("ちょうど 1 時間前の行が %d 行残った、期待 0", got)
		}
		if got := e.count(t, "SELECT COUNT(*) FROM post_log WHERE user_id = ? AND created_at = ?", a.id, formatTS(now.Add(-time.Hour+time.Second))); got != 3 {
			t.Errorf("1 秒だけ新しい行が %d 行、期待 3（消してはいけない）", got)
		}
	})
}
