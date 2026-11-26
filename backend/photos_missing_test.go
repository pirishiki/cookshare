package main

// 「DB にある写真が置き場にない」の知らせ（docs/photo-design.md の 4 節の掃除。2026-11-27）。
// 写真は消されても 7 日は戻せる（infrastructure.md の 4.7）が、気づかなければ戻せないので、掃除のたびに数えて知らせる。

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// この文は infra/app/monitor.tf のフィルターが数える（下の TestPhotos_Missing_AlarmFilterMatchesMessage が突き合わせる）
const phMissingMsg = "DB にある写真が置き場にありません"

func phLocalStore(e *phEnv) PhotoStore { return &dirPhotoStore{root: e.dir} }

// phHookStore は、一覧の直前・失敗を差しこむ置き場
type phHookStore struct {
	PhotoStore
	beforeList func()
	afterList  func()
	listErr    error
}

func (s *phHookStore) List(ctx context.Context) ([]photoObject, error) {
	if s.listErr != nil {
		return nil, s.listErr
	}
	if s.beforeList != nil {
		s.beforeList()
	}
	out, err := s.PhotoStore.List(ctx)
	if s.afterList != nil {
		s.afterList()
	}
	return out, err
}

func phSweepLogs(t *testing.T, e *phEnv, st PhotoStore) []map[string]any {
	t.Helper()
	buf := &lgBuf{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(buf, nil)))
	defer slog.SetDefault(old)
	sweepPhotos(context.Background(), e.store, st, e.clock)
	var out []map[string]any
	for _, m := range lgParse(t, buf.String()) {
		if msg, _ := m["msg"].(string); msg == phMissingMsg {
			out = append(out, m)
		}
	}
	return out
}

// phOnePhoto は、写真が 1 枚付いたレシピを作り、置き場の物のキーを返す
func phOnePhoto(t *testing.T, e *phEnv) string {
	t.Helper()
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	row, _ := e.row(t, e.r)
	return row.key
}

func phRemoveObject(t *testing.T, e *phEnv, key string) {
	t.Helper()
	if err := os.Remove(filepath.Join(e.dir, filepath.FromSlash(key))); err != nil {
		t.Fatalf("置き場の物を外せない: %v", err)
	}
}

func phAssertMissing(t *testing.T, lines []map[string]any, want int) {
	t.Helper()
	if want == 0 {
		if len(lines) != 0 {
			t.Errorf("足りない写真の行が %d 行（期待 0）: %v", len(lines), lines)
		}
		return
	}
	if len(lines) != 1 {
		t.Fatalf("足りない写真の行が %d 行（期待 1）: %v", len(lines), lines)
	}
	if lines[0]["level"] != "WARN" || asInt(lines[0]["missing"]) != int64(want) {
		t.Errorf("level=%v missing=%v、期待 WARN・%d", lines[0]["level"], lines[0]["missing"], want)
	}
}

func TestPhotos_Missing_WarnsWithCount(t *testing.T) {
	e := newPhEnv(t)
	local := phLocalStore(e)
	key := phOnePhoto(t, e)
	phAssertMissing(t, phSweepLogs(t, e, local), 0) // そろっていれば出さない
	phRemoveObject(t, e, key)
	phAssertMissing(t, phSweepLogs(t, e, local), 1)
	phAssertMissing(t, phSweepLogs(t, e, local), 1) // 直すまで毎回出す（アラームが鳴ったままになる）
	if e.photoRows(t) != 1 {
		t.Errorf("掃除が photos の行を触った")
	}
}

// 足りない写真が何枚もあるときは、その数を出す。そろっている写真は数えない
func TestPhotos_Missing_CountsEveryMissingPhoto(t *testing.T) {
	e := newPhEnv(t)
	local := phLocalStore(e)
	phOnePhoto(t, e) // 残す 1 枚
	var gone []string
	for i := 0; i < 3; i++ {
		r := e.newRecipe(t, e.o)
		e.putOK(t, e.o.access, r, phJPEG(10, 10))
		row, _ := e.row(t, r)
		gone = append(gone, row.key)
	}
	for _, key := range gone {
		phRemoveObject(t, e, key)
	}
	phAssertMissing(t, phSweepLogs(t, e, local), 3)
}

// 戻した直後（何も消さない 24 時間）こそ知らせる。消さないのは今までどおり
func TestPhotos_Missing_WarnsEvenRightAfterRestore(t *testing.T) {
	e := newPhEnv(t)
	local := phLocalStore(e)
	key := phOnePhoto(t, e)
	phRemoveObject(t, e, key)
	orphan := phNewKey("jpg")
	e.place(t, orphan, []byte("orphan"), e.clock.Now().Add(-48*time.Hour))
	e.markRestore(t, e.clock.Now())
	phAssertMissing(t, phSweepLogs(t, e, local), 1)
	if _, ok := e.objects(t)[orphan]; !ok {
		t.Errorf("戻した直後なのに、孤児を消した")
	}
}

// 一覧が読めないときは「足りない」と言わない（「ない」と「読めない」を分ける）
func TestPhotos_Missing_NotReportedWhenListFails(t *testing.T) {
	e := newPhEnv(t)
	st := &phHookStore{PhotoStore: phLocalStore(e), listErr: errors.New("一覧の失敗")}
	phOnePhoto(t, e)
	phAssertMissing(t, phSweepLogs(t, e, st), 0)
}

// 一覧を取ったあとに付いた写真は、一覧にないが「足りない」ではない
func TestPhotos_Missing_PhotoAddedDuringListIsNotMissing(t *testing.T) {
	e := newPhEnv(t)
	st := &phHookStore{PhotoStore: phLocalStore(e)}
	st.afterList = func() { phOnePhoto(t, e) }
	phAssertMissing(t, phSweepLogs(t, e, st), 0)
	if e.photoRows(t) != 1 {
		t.Fatalf("前提：一覧の間に写真が付いていない")
	}
}

// 一覧の直前に消された写真（行も物もない）は「足りない」ではない
func TestPhotos_Missing_PhotoRemovedDuringListIsNotMissing(t *testing.T) {
	e := newPhEnv(t)
	st := &phHookStore{PhotoStore: phLocalStore(e)}
	key := phOnePhoto(t, e)
	st.beforeList = func() {
		if _, err := e.store.DB().Exec("DELETE FROM photos"); err != nil {
			t.Fatal(err)
		}
		phRemoveObject(t, e, key)
	}
	phAssertMissing(t, phSweepLogs(t, e, st), 0)
	if e.photoRows(t) != 0 {
		t.Fatalf("前提：行が消えていない")
	}
}

// サーバーの文と、アラームのフィルターの文が同じ（片方だけ直すと、知らせが黙って届かなくなる）
func TestPhotos_Missing_AlarmFilterMatchesMessage(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "infra", "app", "monitor.tf"))
	if err != nil {
		t.Fatalf("monitor.tf を読めない: %v", err)
	}
	want := `{ $.msg = \"` + phMissingMsg + `\" }`
	if !strings.Contains(string(b), want) {
		t.Errorf("monitor.tf に、フィルター %s がない", want)
	}
}
