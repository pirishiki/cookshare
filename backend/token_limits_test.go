package main

// 4-1 全体の見直しのサーバーの F5：外から 1 要求ごとに行が増える表に、上限がなかった。
// 決まりの本体は docs/api-design-minimum.md の 4 節「札の決まり」の「増える行の上限」の箇条。
//   - F5a：refresh_tokens（ログインのたびに 1 行・7 日残る）→ 1 人 maxRefreshTokensPerUser 本まで。超えたら古い順に消す
//   - F5b：login_attempts（でたらめなメールの失敗のたびに 1 行・7 日残る）→ 全体で maxLoginAttemptRows 行まで。
//     新しいメールの行を入れるとき、ロック中でない古い行（updated_at の古い順）から消す。ロック中の行は消さない
//
// 「ある」の対：上限ちょうどまでは消さない・ほかの人の札は消さない・同じメールの失敗は行を増やさない。

import (
	"fmt"
	"testing"
	"time"
)

func TestTokenLimits_LoginAttemptRows(t *testing.T) {
	e := newTestEnv(t)
	swapVar(t, &maxLoginAttemptRows, 5)
	s := e.signup(t, 1)
	fail := func(email string) {
		t.Helper()
		if rec := e.login(email, "wrong-password1"); rec.Code != 401 {
			t.Fatalf("%s の失敗 = %d、期待 401", email, rec.Code)
		}
	}
	// ロックされたメール（5 回の失敗）。いちばん古い行にする
	for i := 0; i < lockThreshold; i++ {
		fail(s.email)
	}
	e.clock.Advance(time.Second)
	// 上限ちょうど（ロックの行 + 4 行）：消さない
	for i := 1; i <= 4; i++ {
		fail(fmt.Sprintf("nobody%d@example.com", i))
		e.clock.Advance(time.Second)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM login_attempts"); n != 5 {
		t.Fatalf("上限ちょうどの行 = %d、期待 5", n)
	}
	// 同じメールの失敗は、行を増やさず、消しもしない
	fail("nobody4@example.com")
	if n := e.count(t, "SELECT COUNT(*) FROM login_attempts"); n != 5 {
		t.Errorf("同じメールの失敗のあとの行 = %d、期待 5", n)
	}
	// 新しいメール：ロック中でない、いちばん古い行（nobody1）が消える
	fail("nobody5@example.com")
	if n := e.count(t, "SELECT COUNT(*) FROM login_attempts"); n != 5 {
		t.Errorf("上限を超えたあとの行 = %d、期待 5", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM login_attempts WHERE email = 'nobody1@example.com'"); n != 0 {
		t.Errorf("いちばん古い、ロック中でない行が残っている")
	}
	// でたらめなメールを何十回送っても、行は上限のまま。ロック中の行は残り、正しいパスワードでも 429 のまま
	for i := 6; i < 40; i++ {
		fail(fmt.Sprintf("nobody%d@example.com", i))
	}
	if n := e.count(t, "SELECT COUNT(*) FROM login_attempts"); n != 5 {
		t.Errorf("繰り返したあとの行 = %d、期待 5", n)
	}
	if rec := e.login(s.email, s.password); rec.Code != 429 {
		t.Errorf("ロック中の行が消され、ロックが外れた：%d（期待 429）", rec.Code)
	}
}

func TestTokenLimits_RefreshTokensPerUser(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)     // 1 本目（登録のあとのログイン）
	other := e.signup(t, 2) // ほかの人の 1 本
	sessions := []session{s}
	for i := 1; i < maxRefreshTokensPerUser; i++ {
		sessions = append(sessions, e.loginSession(t, s))
	}
	// 上限ちょうど：消さない（全部の札で取り直せる）
	if n := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", s.id); n != maxRefreshTokensPerUser {
		t.Fatalf("上限ちょうどの札 = %d 本、期待 %d 本", n, maxRefreshTokensPerUser)
	}
	for i, ss := range sessions {
		if rec := e.refresh(ss.refresh); rec.Code != 200 {
			t.Errorf("上限ちょうどのとき、%d 本目の札で取り直せない：%d", i+1, rec.Code)
		}
	}
	// 上限 + 1 本目のログイン：いちばん古い 1 本だけ消える
	newest := e.loginSession(t, s)
	if n := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", s.id); n != maxRefreshTokensPerUser {
		t.Errorf("上限を超えたあとの札 = %d 本、期待 %d 本", n, maxRefreshTokensPerUser)
	}
	if rec := e.refresh(sessions[0].refresh); rec.Code != 401 {
		t.Errorf("いちばん古い札で、まだ取り直せる：%d（期待 401）", rec.Code)
	}
	for i, ss := range append(sessions[1:], newest) {
		if rec := e.refresh(ss.refresh); rec.Code != 200 {
			t.Errorf("新しいほうから %d 本目の札で取り直せない：%d", maxRefreshTokensPerUser-i, rec.Code)
		}
	}
	// ほかの人の札は消さない
	if rec := e.refresh(other.refresh); rec.Code != 200 {
		t.Errorf("ほかの人の札が消えた：%d", rec.Code)
	}
	// 何度ログインしても、行は上限のまま増えない
	for i := 0; i < 5; i++ {
		e.loginSession(t, s)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", s.id); n != maxRefreshTokensPerUser {
		t.Errorf("繰り返しログインしたあとの札 = %d 本、期待 %d 本", n, maxRefreshTokensPerUser)
	}
}
