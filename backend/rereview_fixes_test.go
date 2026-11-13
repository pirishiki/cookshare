package main

// このファイルは、指摘 #1〜#6 の修正を差分だけ再レビュー（Sonnet）して出た指摘への、追加のテスト。
// 元のテストは review_fixes_test.go。

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// ロックの鍵を待っている間に相手が切断したら、パスワードを照合せずにやめる
func TestReReview_LoginWaitStopsWhenClientDisconnects(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	a := newApp(e.store, e.clock, testJWTSecret)

	slot := a.loginSlot(s.email)
	slot <- struct{}{} // 別のログインが鍵を持っている状態にする
	defer func() { <-slot }()

	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest("POST", "/api/auth/login",
		strings.NewReader(`{"email":"`+s.email+`","password":"wrong-password1"}`)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	waiting := make(chan struct{})
	a.loginWaitHook = func() { close(waiting) } // 鍵の待ちに入った合図（時間の長さで当てない）
	done := make(chan struct{})
	go func() { a.serve(rec, req); close(done) }()

	select {
	case <-waiting:
	case <-time.After(5 * time.Second):
		t.Fatal("ログインが鍵の待ちに入らなかった")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("切断されても、鍵の待ちが終わらない")
	}
	if rec.Body.Len() != 0 {
		t.Errorf("切断されたのに返事を書いた: %s", rec.Body.String())
	}
	if n := e.count(t, "SELECT COUNT(*) FROM login_attempts WHERE email = ?", s.email); n != 0 {
		t.Errorf("切断されたログインが、失敗として数えられた（%d 行）", n)
	}
}

// 失敗の回数は最後の失敗から 7 日で忘れる。掃除が走っていなくても結果は同じ
func TestReReview_FailureCountForgottenWithoutCleanup(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	now := e.clock.Now()

	// 最後の失敗が 7 日より前：4 回の記録があっても、次の失敗は 1 回目として数える
	e.exec(t, "INSERT INTO login_attempts (email, failed_count, locked_until, updated_at) VALUES (?, 4, NULL, ?)",
		s.email, formatTS(now.Add(-failureMemoryTTL)))
	assertErr(t, e.login(s.email, "wrong-password1"), 401, "bad_credentials")
	if n := e.count(t, "SELECT failed_count FROM login_attempts WHERE email = ?", s.email); n != 1 {
		t.Errorf("7 日前の失敗が忘れられていない（failed_count = %d、期待 1）", n)
	}
	assertStatus(t, e.login(s.email, s.password), 200) // ロックされていない

	// 最後の失敗が 7 日以内：4 回の記録に 1 回足して 5 回、ロックされる
	e.exec(t, "INSERT OR REPLACE INTO login_attempts (email, failed_count, locked_until, updated_at) VALUES (?, 4, NULL, ?)",
		s.email, formatTS(now.Add(-failureMemoryTTL+time.Second)))
	assertErr(t, e.login(s.email, "wrong-password1"), 401, "bad_credentials")
	assertErr(t, e.login(s.email, s.password), 429, "too_many")
}

// 登録が重なったとき、重なった欄だけを返す（まちがった欄を返さない）
func TestReReview_RegisterConflictFieldsUnderConcurrency(t *testing.T) {
	cases := []struct {
		name       string
		body       func(i int) map[string]any
		wantFields []string
	}{
		{"同じユーザー名・ちがうメール", func(i int) map[string]any {
			return withOver(defaultReg(i+10), map[string]any{"username": "same_name"})
		}, []string{"username"}},
		{"同じメール・ちがうユーザー名", func(i int) map[string]any {
			return withOver(defaultReg(i+10), map[string]any{"email": "same@example.com"})
		}, []string{"email"}},
		{"同じメール・同じユーザー名", func(i int) map[string]any {
			return withOver(defaultReg(i+10), map[string]any{"email": "same@example.com", "username": "same_name"})
		}, []string{"email", "username"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newTestEnv(t)
			recs := runConcurrent(10, func(i int) *httptest.ResponseRecorder { return e.register(c.body(i)) })
			n201 := 0
			for _, rec := range recs {
				if rec.Code == 201 {
					n201++
					continue
				}
				fields := assertErr(t, rec, 409, "conflict")
				if len(fields) != len(c.wantFields) {
					t.Errorf("fields = %v、期待の欄 %v", fields, c.wantFields)
				}
				for _, f := range c.wantFields {
					if fields[f] == "" {
						t.Errorf("fields.%s がない。fields=%v", f, fields)
					}
				}
			}
			if n201 != 1 {
				t.Errorf("201 が %d 本、期待 1", n201)
			}
		})
	}
}

// 期限の切り上げは「1 秒未満」だけ。切り上げすぎない
func TestReReview_ExpiriesRoundedUpByLessThanOneSecond(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	now := time.Date(2026, 11, 6, 6, 7, 31, 700_000_000, time.UTC)
	setClock(e.clock, now)
	for i := 0; i < lockThreshold; i++ {
		assertErr(t, e.login(s.email, "wrong-password1"), 401, "bad_credentials")
	}
	until, _ := parseTS(e.queryString(t, "SELECT locked_until FROM login_attempts WHERE email = ?", s.email))
	if !until.Before(now.Add(lockDuration + time.Second)) {
		t.Errorf("locked_until = %v。1 分 + 1 秒未満のはず（%v から）", until, now)
	}
	e.clock.Advance(61 * time.Second)
	loginAt := e.clock.Now()
	m := okMap(t, e.login(s.email, s.password), 200)
	_, claims, _ := jwtParts(t, m["accessToken"].(string))
	exp, _ := claims["exp"].(json.Number).Int64()
	if !time.Unix(exp, 0).Before(loginAt.Add(accessTTL + time.Second)) {
		t.Errorf("exp = %v。15 分 + 1 秒未満のはず", time.Unix(exp, 0))
	}
	refreshExp, _ := parseTS(e.queryString(t, "SELECT expires_at FROM refresh_tokens WHERE token_hash = ?", sha256hex(m["refreshToken"].(string))))
	if !refreshExp.Before(loginAt.Add(refreshTTL + time.Second)) {
		t.Errorf("リフレッシュトークンの期限 = %v。7 日 + 1 秒未満のはず", refreshExp)
	}
}

// 掃除の境界：ちょうどの行は消え、1 秒だけ先の行は残る（<= と < のとりちがいに気づけるように）
func TestReReview_CleanupBoundaries(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	now := e.clock.Now()
	at := func(d time.Duration) string { return formatTS(now.Add(d)) }

	e.exec(t, "INSERT INTO revoked_tokens (jti, expires_at) VALUES ('exact', ?), ('later', ?)", at(0), at(time.Second))
	e.exec(t, "INSERT INTO refresh_tokens (user_id, token_hash, revoked, expires_at) VALUES (?, 'exact', 0, ?), (?, 'later', 0, ?)",
		s.id, at(0), s.id, at(time.Second))
	e.exec(t, `INSERT INTO login_attempts (email, failed_count, locked_until, updated_at) VALUES
		('lock-exact', 5, ?, ?), ('lock-later', 5, ?, ?), ('upd-exact', 2, NULL, ?), ('upd-later', 2, NULL, ?)`,
		at(0), at(-time.Minute), at(time.Second), at(-time.Minute), at(-failureMemoryTTL), at(-failureMemoryTTL+time.Second))
	e.exec(t, "INSERT INTO recipes (user_id, title, created_at, updated_at) VALUES (?, 'r', ?, ?)", s.id, at(0), at(0))
	rid := e.count(t, "SELECT id FROM recipes WHERE title = 'r'")
	e.exec(t, "INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (?, 'exact', ?, ?), (?, 'later', ?, ?)",
		s.id, rid, at(-idempotencyKeyTTL), s.id, rid, at(-idempotencyKeyTTL+time.Second))

	if err := e.store.Cleanup(now); err != nil {
		t.Fatal(err)
	}
	checks := []struct {
		query string
		want  int
	}{
		{"SELECT COUNT(*) FROM revoked_tokens WHERE jti = 'exact'", 0},
		{"SELECT COUNT(*) FROM revoked_tokens WHERE jti = 'later'", 1},
		{"SELECT COUNT(*) FROM refresh_tokens WHERE token_hash = 'exact'", 0},
		{"SELECT COUNT(*) FROM refresh_tokens WHERE token_hash = 'later'", 1},
		{"SELECT COUNT(*) FROM login_attempts WHERE email = 'lock-exact'", 0},
		{"SELECT COUNT(*) FROM login_attempts WHERE email = 'lock-later'", 1},
		{"SELECT COUNT(*) FROM login_attempts WHERE email = 'upd-exact'", 0},
		{"SELECT COUNT(*) FROM login_attempts WHERE email = 'upd-later'", 1},
		{"SELECT COUNT(*) FROM idempotency_keys WHERE key = 'exact'", 0},
		{"SELECT COUNT(*) FROM idempotency_keys WHERE key = 'later'", 1},
	}
	for _, c := range checks {
		if got := e.count(t, c.query); got != c.want {
			t.Errorf("%s = %d、期待 %d", c.query, got, c.want)
		}
	}
}

// 掃除は、起動時に 1 回、そのあと一定の間隔で動き、ctx が終わったら止まる
func TestReReview_CleanupLoopRunsPeriodicallyAndStops(t *testing.T) {
	e := newTestEnv(t)
	expired := formatTS(e.clock.Now().Add(-time.Second))
	waitCount := func(want int) {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			if e.count(t, "SELECT COUNT(*) FROM revoked_tokens") == want {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("revoked_tokens が %d 行にならない（いま %d 行）", want, e.count(t, "SELECT COUNT(*) FROM revoked_tokens"))
	}

	e.exec(t, "INSERT INTO revoked_tokens (jti, expires_at) VALUES ('a', ?)", expired)
	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	go func() { cleanupLoop(ctx, e.store, e.clock, 20*time.Millisecond); close(stopped) }()
	waitCount(0) // 起動時の 1 回で消える

	e.exec(t, "INSERT INTO revoked_tokens (jti, expires_at) VALUES ('b', ?)", expired)
	waitCount(0) // 間隔ごとの掃除で消える

	cancel()
	select {
	case <-stopped:
	case <-time.After(2 * time.Second):
		t.Fatal("ctx が終わっても掃除が止まらない")
	}
	e.exec(t, "INSERT INTO revoked_tokens (jti, expires_at) VALUES ('c', ?)", expired)
	time.Sleep(100 * time.Millisecond)
	if n := e.count(t, "SELECT COUNT(*) FROM revoked_tokens"); n != 1 {
		t.Errorf("止まったあとも掃除が動いた（revoked_tokens = %d 行、期待 1）", n)
	}
}

// 返事を待ちきれなかったら、強制的に止めて、エラーを返し、DB も閉じる
func TestReReview_ShutdownGraceExceeded(t *testing.T) {
	store, err := OpenStore(fileDSN(filepath.Join(t.TempDir(), "grace.db")))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })

	started := make(chan struct{})
	release := make(chan struct{})
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release // 終わらない処理
	})
	defer close(release)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- runServer(ctx, &http.Server{Handler: handler}, ln, store, newFakeClock(), 100*time.Millisecond)
	}()
	go func() { _, _ = http.Get("http://" + ln.Addr().String() + "/") }()
	<-started
	cancel()

	select {
	case err := <-done:
		if err == nil {
			t.Errorf("待ちきれなかったのに、runServer がエラーを返さない")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("待ちきれなかったのに、runServer が終わらない")
	}
	if store.DB().Ping() == nil {
		t.Errorf("強制終了のあとも DB が開いている")
	}
}

// 起動の入口：鍵が短い・ポートが使われているときは、終了コード 1
func TestReReview_RealMainExitCodes(t *testing.T) {
	t.Setenv("COOKSHARE_DB", filepath.Join(t.TempDir(), "main.db"))

	t.Setenv("JWT_SECRET", "short")
	if code := realMain(); code != 1 {
		t.Errorf("鍵が短いときの終了コード = %d、期待 1", code)
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	t.Setenv("JWT_SECRET", testJWTSecret)
	t.Setenv("COOKSHARE_ADDR", ln.Addr().String()) // すでに使われているポート
	if code := realMain(); code != 1 {
		t.Errorf("ポートが使われているときの終了コード = %d、期待 1", code)
	}
}
