package main

import (
	"context"
	"log/slog"
	"time"
)

// 古い行を残しておく長さ。どれも、ログインの期限（refreshTTL）に合わせる（設定を 1 か所にするため）
const (
	idempotencyKeyTTL = refreshTTL // 番号札：この期間をすぎた同じ番号札は、新しい投稿として扱う
	failureMemoryTTL  = refreshTTL // ログインの失敗の回数：最後の失敗からこの期間で忘れる
	cleanupInterval   = time.Hour  // 掃除の間隔
)

// Cleanup は、もう使われない古い行を消す。何回動かしても同じ結果になる。
//   - revoked_tokens: 札の期限が過ぎたもの（期限切れの札は、取り消さなくても通らない）
//   - refresh_tokens: 期限が過ぎたもの（取り消し済みも含む）
//   - login_attempts: ロックが明けたもの（次の失敗は 0 から数え直すので、消しても結果は同じ）と、
//     ロックされないまま最後の失敗から failureMemoryTTL たったもの
//   - idempotency_keys: idempotencyKeyTTL たったもの（レシピは消さない）
//   - cook_keys は消さない（消した記録を同じ番号札で生き返らせないため。api-design-stage3.md の 9 節。記録 1 件につき 1 行なので、増え方は記録と同じ）
//   - write_log: 作ってみた・コツ・コメントの速さ（8 節。api-design-stage3.md）の数に入らなくなったもの（post_log と同じ境目）
//   - post_log: 投稿の速さ（L3）の数に入らなくなったもの（created_at <= 今 − 1 時間。数える側の「より後」と同じ境目）。
//     数に入る行は消さないので、投稿のトランザクションと順番が前後しても、数える結果は同じ
//
// 時刻は「2026-11-06T06:07:31Z」の形の文字で、辞書順の比べで時間の前後が分かる
func (s *Store) Cleanup(now time.Time) error {
	nowTS := formatTS(now)
	stmts := []struct {
		sql  string
		args []any
	}{
		{"DELETE FROM revoked_tokens WHERE expires_at <= ?", []any{nowTS}},
		{"DELETE FROM refresh_tokens WHERE expires_at <= ?", []any{nowTS}},
		{`DELETE FROM login_attempts
		  WHERE (locked_until IS NOT NULL AND locked_until <= ?)
		     OR (locked_until IS NULL AND updated_at <= ?)`, []any{nowTS, formatTS(now.Add(-failureMemoryTTL))}},
		{"DELETE FROM idempotency_keys WHERE created_at <= ?", []any{formatTS(now.Add(-idempotencyKeyTTL))}},
		{"DELETE FROM post_log WHERE created_at <= ?", []any{formatTS(now.Add(-limitWindow))}},
		{"DELETE FROM write_log WHERE created_at <= ?", []any{formatTS(now.Add(-limitWindow))}},
	}
	for _, st := range stmts {
		if _, err := s.db.Exec(st.sql, st.args...); err != nil {
			return err
		}
	}
	return nil
}

// cleanupLoop は、起動時に 1 回、そのあとは interval ごとに掃除する。ctx が終わったら止まる
func cleanupLoop(ctx context.Context, store *Store, clock Clock, interval time.Duration) {
	run := func() {
		if err := store.Cleanup(clock.Now()); err != nil {
			// 次の回にまたやるので、止めずに WARN で知らせる
			slog.Warn("古い行の掃除に失敗", "err", err)
		}
	}
	run()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run()
		}
	}
}
