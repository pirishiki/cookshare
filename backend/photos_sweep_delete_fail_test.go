package main

// 写真の掃除で孤児を消せなかった回の知らせ（docs/photo-design.md の 4 節の掃除。2026-11-27 にユーザーが決定）。
// 消すのが失敗し続けると、利用者が消した・替えた写真が残り、URL を知っていれば読める。1 回でアラームが鳴る。

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// この文は infra/app/monitor.tf のフィルターが数える
const phDeleteFailedMsg = "写真の掃除で、消せない孤児があった"

// phFailDeleteStore は、n 回目（1 から）の Delete の返事を、場面ごとに決める
type phFailDeleteStore struct {
	PhotoStore
	calls    int
	onDelete func(n int) error // nil を返したら、本物の Delete を呼ぶ
}

func (s *phFailDeleteStore) Delete(ctx context.Context, key string) error {
	s.calls++
	if err := s.onDelete(s.calls); err != nil {
		return err
	}
	return s.PhotoStore.Delete(ctx, key)
}

// phOrphans は、消される古さの孤児を n 個置く
func phOrphans(t *testing.T, e *phEnv, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		key := "photos/" + strings.Repeat(string(rune('a'+i)), 32) + ".jpg"
		if err := phLocalStore(e).Put(context.Background(), key, []byte("x"), "image/jpeg"); err != nil {
			t.Fatalf("前提：孤児を置けない: %v", err)
		}
	}
	e.clock.Advance(photoOrphanAge + time.Hour)
}

func TestPhotos_SweepDelete_Outcomes(t *testing.T) {
	boom := errors.New("AccessDenied")
	cases := []struct {
		name string
		// n 回目の削除の返事。stop は、サーバーを止める合図を出す
		onDelete        func(n int, stop context.CancelFunc) error
		msg, level      string
		deleted, failed float64
		calls           int
	}{
		{"全部成功", func(int, context.CancelFunc) error { return nil }, "写真の掃除", "INFO", 3, 0, 3},
		{"1 つ失敗（残りは続ける）", func(n int, _ context.CancelFunc) error {
			if n == 1 {
				return boom
			}
			return nil
		}, phDeleteFailedMsg, "WARN", 2, 1, 3},
		{"全部失敗", func(int, context.CancelFunc) error { return boom }, phDeleteFailedMsg, "WARN", 0, 3, 3},
		{"1 つの時間切れは知らせる", func(n int, _ context.CancelFunc) error {
			if n == 2 {
				return context.DeadlineExceeded
			}
			return nil
		}, phDeleteFailedMsg, "WARN", 2, 1, 3},
		{"サーバーを止める合図で打ち切り（数えない・残りは呼ばない）", func(n int, stop context.CancelFunc) error {
			if n == 2 {
				stop()
				return context.Canceled
			}
			return nil
		}, phInterruptedMsg, "INFO", 1, 0, 2},
		{"本物の失敗のあとに打ち切り（失敗は知らせる）", func(n int, stop context.CancelFunc) error {
			if n == 1 {
				return boom
			}
			stop()
			return context.Canceled
		}, phDeleteFailedMsg, "WARN", 0, 1, 2},
		{"合図が出ていても、原因が打ち切りでない失敗は知らせる", func(n int, stop context.CancelFunc) error {
			if n == 1 {
				stop()
				return boom
			}
			return nil
		}, phDeleteFailedMsg, "WARN", 2, 1, 3},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			e.livePhoto(t) // 掃除の歯止め（DB の写真が 0 枚）にかからない、ふつうの形（DB が指すので削除は呼ばない）
			phOrphans(t, e, 3)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			st := &phFailDeleteStore{PhotoStore: phLocalStore(e), onDelete: func(n int) error { return c.onDelete(n, cancel) }}
			lines := phSweepLines(t, ctx, e, st)
			if len(lines) != 1 {
				t.Fatalf("掃除の行が %d 行（期待 1）: %v", len(lines), lines)
			}
			l := lines[0]
			if l["msg"] != c.msg || l["level"] != c.level || l["deleted"] != c.deleted || l["failed"] != c.failed {
				t.Errorf("msg=%v level=%v deleted=%v failed=%v、期待 %q・%s・%v・%v", l["msg"], l["level"], l["deleted"], l["failed"], c.msg, c.level, c.deleted, c.failed)
			}
			if st.calls != c.calls {
				t.Errorf("削除を %d 回呼んだ（期待 %d）", st.calls, c.calls)
			}
		})
	}
}

func TestPhotos_SweepDelete_AlarmFilterMatchesMessage(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "infra", "app", "monitor.tf"))
	if err != nil {
		t.Fatalf("monitor.tf を読めない: %v", err)
	}
	want := `{ $.msg = \"` + phDeleteFailedMsg + `\" }`
	if !strings.Contains(string(b), want) {
		t.Errorf("monitor.tf に、フィルター %s がない", want)
	}
}
