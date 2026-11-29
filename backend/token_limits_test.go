package main

// 4-1 全体の見直しのサーバーの F5：外から 1 要求ごとに行が増える表に、上限がなかった。
// 決まりの本体は docs/api-design-minimum.md の 4 節「札の決まり」の「増える行の上限」の箇条。
//   - F5a：refresh_tokens（ログインのたびに 1 行・7 日残る）→ 1 人 maxRefreshTokensPerUser 本まで。超えたら古い順に消す
//
// 「ある」の対：上限ちょうどまでは消さない・ほかの人の札は消さない。

import (
	"testing"
)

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
