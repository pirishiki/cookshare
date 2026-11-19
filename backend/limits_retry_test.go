package main

// Retry-After の、数が上限より多いとき（時計が戻った・上限の数を下げた）の確かめ。
// 決まりの本体は docs/api-design-limits.md の「Retry-After」の節（数が上限より 1 少なくなる時刻まで）。
// 数がちょうど上限のときは「いちばん古い行」と同じなので、ほかの LM のテストが確かめている。ここは上限より多いときだけ。

import (
	"testing"
	"time"
)

// 31 行（上限 30）：いちばん古い行は 50 分前、残り 30 行は「いま」。
// いちばん古い行で決めると 600 秒になるが、600 秒あとも 30 行が残って断られる。正しくは、2 番目に古い行が出ていく 3,600 秒
func TestLimits_RetryAfterWhenOverLimit(t *testing.T) {
	t.Run("post_rate", func(t *testing.T) {
		e := newTestEnv(t)
		a := e.signup(t, 1)
		now := e.clock.Now()
		e.fillPostLog(t, a.id, 1, now.Add(-50*time.Minute))
		e.fillPostLog(t, a.id, 30, now)
		assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3600)

		// 対：600 秒あと（いちばん古い 1 行だけ出ていった）も、まだ 30 行で断る（上で 600 と言っていたら、ここで約束が破れる）
		e.clock.Advance(600 * time.Second)
		a = e.relogin(t, a)
		assertLimit(t, e.attempt(a.access), "post_rate", limMsgPostRate, 3000)
	})
	t.Run("signup_rate", func(t *testing.T) {
		e := newTestEnv(t)
		registerMany(t, e, 20)                                                                                  // 20 人とも「いま」
		e.exec(t, "UPDATE users SET created_at = ? WHERE id = 1", formatTS(e.clock.Now().Add(-50*time.Minute))) // 1 人目だけ 50 分前
		e.exec(t, `INSERT INTO users (email, password_hash, username, username_lower, display_name, created_at)
			VALUES ('extra@example.com', 'x', 'extra', 'extra', 'extra', ?)`, formatTS(e.clock.Now())) // 21 人（上限 20 より多い）
		assertLimit(t, e.register(defaultReg(30)), "signup_rate", limMsgSignupRate, 3600)
	})
}
