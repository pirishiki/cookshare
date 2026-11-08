package main

// このファイルは、2026-11-08 のレビュー（docs/checklist-before-writing.md を観点にした Opus のレビュー）で
// 見つかった指摘 #1〜#6 の再発を止めるテスト。指摘ごとに、直す前に落ちることを確かめてから直した。

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// #1 ログインのロック（5 回）が、同時に送られても効く
// ---------------------------------------------------------------------------

func TestReview1_LoginLockHoldsUnderConcurrency(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)

	// ちがうパスワードを 40 本、いっせいに送る。5 回を超えて照合されてはいけない
	recs := runConcurrent(40, func(i int) *httptest.ResponseRecorder {
		return e.login(s.email, "wrong-password1")
	})
	var n401, n429 int
	for _, rec := range recs {
		switch rec.Code {
		case 401:
			n401++
		case 429:
			n429++
		default:
			t.Fatalf("想定外の状態番号 %d。本文: %s", rec.Code, rec.Body.String())
		}
	}
	if n401 != lockThreshold || n429 != 40-lockThreshold {
		t.Errorf("401 が %d 本・429 が %d 本。期待は 401 が %d 本・429 が %d 本", n401, n429, lockThreshold, 40-lockThreshold)
	}
}

func TestReview1_LoginLockHoldsForUnknownEmail(t *testing.T) {
	e := newTestEnv(t)
	// 登録されていないメールも、同じように数える
	recs := runConcurrent(20, func(i int) *httptest.ResponseRecorder {
		return e.login("nobody@example.com", "wrong-password1")
	})
	n401 := 0
	for _, rec := range recs {
		if rec.Code == 401 {
			n401++
		}
	}
	if n401 != lockThreshold {
		t.Errorf("401 が %d 本。期待は %d 本", n401, lockThreshold)
	}
}

// ---------------------------------------------------------------------------
// #3 期限が、秒の切り捨てで短くならない（本物の時計は秒の途中を指す）
// ---------------------------------------------------------------------------

func setClock(c *fakeClock, t time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = t
}

func TestReview3_ExpiriesNeverShorterThanPromised(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)

	now := time.Date(2026, 11, 6, 6, 7, 31, 700_000_000, time.UTC) // 31.7 秒
	setClock(e.clock, now)

	// ロック：5 回目の失敗から 1 分より短くならない
	for i := 0; i < lockThreshold; i++ {
		assertErr(t, e.login(s.email, "wrong-password1"), 401, "bad_credentials")
	}
	until, err := parseTS(e.queryString(t, "SELECT locked_until FROM login_attempts WHERE email = ?", s.email))
	if err != nil {
		t.Fatalf("locked_until が読めない: %v", err)
	}
	if until.Before(now.Add(lockDuration)) {
		t.Errorf("locked_until = %v。失敗の時刻 %v から 1 分より短い", until, now)
	}
	// 59 秒後は、まだロック中
	e.clock.Advance(59 * time.Second)
	assertErr(t, e.login(s.email, s.password), 429, "too_many")
	// 61 秒後は通る。そのときのアクセストークンとリフレッシュトークンの期限も確かめる
	e.clock.Advance(2 * time.Second)
	loginAt := e.clock.Now()
	m := okMap(t, e.login(s.email, s.password), 200)

	_, claims, _ := jwtParts(t, m["accessToken"].(string))
	expNum, _ := claims["exp"].(json.Number)
	exp, _ := expNum.Int64()
	if time.Unix(exp, 0).Before(loginAt.Add(accessTTL)) {
		t.Errorf("アクセストークンの exp = %v。発行 %v から 15 分より短い", time.Unix(exp, 0), loginAt)
	}
	refreshExp, err := parseTS(e.queryString(t, "SELECT expires_at FROM refresh_tokens WHERE token_hash = ?", sha256hex(m["refreshToken"].(string))))
	if err != nil {
		t.Fatalf("expires_at が読めない: %v", err)
	}
	if refreshExp.Before(loginAt.Add(refreshTTL)) {
		t.Errorf("リフレッシュトークンの期限 = %v。発行 %v から 7 日より短い", refreshExp, loginAt)
	}
}

// ---------------------------------------------------------------------------
// #4 ユニーク制約に断られたとき、どの欄が重なったかを、エラーの文から決める
// ---------------------------------------------------------------------------

func TestReview4_UniqueFieldsFromError(t *testing.T) {
	cases := []struct {
		msg  string
		want map[string]string
	}{
		{"constraint failed: UNIQUE constraint failed: users.email (2067)", map[string]string{"email": textEmailDup}},
		{"constraint failed: UNIQUE constraint failed: users.username_lower (2067)", map[string]string{"username": textUserDup}},
		{"constraint failed: UNIQUE constraint failed: users.email, users.username_lower (2067)", map[string]string{"email": textEmailDup, "username": textUserDup}},
	}
	for _, c := range cases {
		got := uniqueFieldsFromError(errors.New(c.msg))
		if len(got) != len(c.want) {
			t.Errorf("%q → %v、期待 %v", c.msg, got, c.want)
			continue
		}
		for k, v := range c.want {
			if got[k] != v {
				t.Errorf("%q → %v、期待 %v", c.msg, got, c.want)
			}
		}
	}
}

// ---------------------------------------------------------------------------
// #2 #5 止めるときは返事を待ってから DB を閉じる／起動に失敗したらエラーを返す
// ---------------------------------------------------------------------------

func TestReview2_ShutdownWaitsForInFlightRequests(t *testing.T) {
	store, err := OpenStore(fileDSN(filepath.Join(t.TempDir(), "shutdown.db")))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	started := make(chan struct{})
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		time.Sleep(300 * time.Millisecond) // 止める合図が来たあとも、まだ処理中
		// 処理の最後に DB を使う。先に DB が閉じられていたら失敗する
		var one int
		if err := store.DB().QueryRow("SELECT 1").Scan(&one); err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: handler}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	done := make(chan error, 1)
	go func() { done <- runServer(ctx, srv, ln, store, newFakeClock(), 5*time.Second) }()

	status := make(chan int, 1)
	go func() {
		resp, err := http.Get("http://" + ln.Addr().String() + "/")
		if err != nil {
			status <- -1
			return
		}
		_ = resp.Body.Close()
		status <- resp.StatusCode
	}()
	<-started
	cancel() // 処理の途中で、止める合図

	if got := <-status; got != http.StatusOK {
		t.Errorf("処理中のリクエストの結果 = %d、期待 200（返事を待たずに DB を閉じた疑い）", got)
	}
	if err := <-done; err != nil {
		t.Errorf("runServer = %v、期待 nil", err)
	}
	if err := store.DB().Ping(); err == nil {
		t.Errorf("runServer が終わったあとも DB が開いている")
	}
}

func TestReview5_ServeFailureIsReturnedAndDBClosed(t *testing.T) {
	store, err := OpenStore(fileDSN(filepath.Join(t.TempDir(), "fail.db")))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_ = ln.Close() // 閉じた入口で動かそうとして、失敗させる

	err = runServer(context.Background(), &http.Server{Handler: http.NotFoundHandler()}, ln, store, newFakeClock(), time.Second)
	if err == nil {
		t.Errorf("runServer = nil。起動の失敗がエラーとして返らない")
	}
	if store.DB().Ping() == nil {
		t.Errorf("失敗したあとも DB が開いている")
	}
}

// ---------------------------------------------------------------------------
// #6 古い行の掃除
// ---------------------------------------------------------------------------

func TestReview6_CleanupRemovesOnlyExpiredRows(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	now := e.clock.Now()
	old := formatTS(now.Add(-time.Second))
	future := formatTS(now.Add(time.Hour))
	longAgo := formatTS(now.Add(-refreshTTL - time.Second))
	recent := formatTS(now.Add(-time.Hour))

	// 取り消した札：期限が過ぎたものだけ消える
	e.exec(t, "INSERT INTO revoked_tokens (jti, expires_at) VALUES ('old', ?), ('live', ?)", old, future)
	// リフレッシュトークン：期限が過ぎたものだけ消える（signup で入った有効な 1 件は残る）
	e.exec(t, "INSERT INTO refresh_tokens (user_id, token_hash, revoked, expires_at) VALUES (?, 'h-old', 0, ?), (?, 'h-old-revoked', 1, ?)", s.id, old, s.id, old)
	// ログインの失敗の記録：ロックが明けたもの・7 日以上前の最後の失敗は消える。ロック中・最近のものは残る
	e.exec(t, `INSERT INTO login_attempts (email, failed_count, locked_until, updated_at) VALUES
		('lock-ended', 5, ?, ?), ('lock-live', 5, ?, ?), ('stale', 2, NULL, ?), ('recent', 2, NULL, ?)`,
		old, recent, future, recent, longAgo, recent)

	if err := e.store.Cleanup(now); err != nil {
		t.Fatalf("Cleanup: %v", err)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM revoked_tokens"); n != 1 {
		t.Errorf("revoked_tokens = %d 行、期待 1", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE token_hash IN ('h-old','h-old-revoked')"); n != 0 {
		t.Errorf("期限切れの refresh_tokens が %d 行残っている", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE token_hash = ?", sha256hex(s.refresh)); n != 1 {
		t.Errorf("有効な refresh_tokens が消えた")
	}
	if n := e.count(t, "SELECT COUNT(*) FROM login_attempts WHERE email IN ('lock-live','recent')"); n != 2 {
		t.Errorf("残すべき login_attempts が消えた（残り %d 行）", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM login_attempts WHERE email IN ('lock-ended','stale')"); n != 0 {
		t.Errorf("消すべき login_attempts が %d 行残っている", n)
	}
}

func TestReview6_CleanupKeysExpireButRecipesStay(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	assertStatus(t, e.postRecipe(s.access, validRecipe(), "key-1"), 201)

	// 7 日たつ前は、番号札を残す
	e.clock.Advance(refreshTTL - time.Second)
	if err := e.store.Cleanup(e.clock.Now()); err != nil {
		t.Fatal(err)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM idempotency_keys"); n != 1 {
		t.Errorf("7 日たつ前に番号札が消えた（%d 行）", n)
	}
	// 7 日たったら番号札は消えるが、レシピは残る
	e.clock.Advance(2 * time.Second)
	if err := e.store.Cleanup(e.clock.Now()); err != nil {
		t.Fatal(err)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM idempotency_keys"); n != 0 {
		t.Errorf("7 日たった番号札が %d 行残っている", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 1 {
		t.Errorf("番号札の掃除でレシピが %d 件になった（期待 1）", n)
	}
}
