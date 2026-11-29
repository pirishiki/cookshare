package main

// 写真の掃除の歯止め（4-1 全体の見直しのインフラの M2）。決まりの本体は docs/photo-design.md の 4 節「掃除の歯止め」の箇条。
// 空の DB・古い版から始めると、24 時間後の掃除が、DB にない写真（新しい写真の全部・その版より後の写真）を一度に消し、
// INFO の 1 行だけで 7 日後に戻せなくなっていた。消す候補（DB にない・24 時間たった物）が
//   - DB の写真のキーが 0 件、または
//   - 10 個以上で、置き場の全部の 20% を超える
// ときは、消さずに「写真の掃除をやめた」（WARN。アラームが鳴る）。人が調べて、DB と同じフォルダに .photo-sweep-allow を置くと、
// 次の 1 回だけ歯止めを外して消し、全部消せたら印を消す。
// 「ある」の対：候補が少ない・ちょうど 20%・若い物だけ、のときは今までどおり消す（または何もしない）。

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"
)

// sgStore は、置き場の偽物。物の作った時刻を決められ、消した物を覚える
type sgStore struct {
	objs      map[string]time.Time
	deleted   []string
	deleteErr map[string]error
}

func (s *sgStore) Put(context.Context, string, []byte, string) error {
	return errors.New("使わない")
}
func (s *sgStore) Delete(_ context.Context, key string) error {
	if err := s.deleteErr[key]; err != nil {
		return err
	}
	delete(s.objs, key)
	s.deleted = append(s.deleted, key)
	return nil
}
func (s *sgStore) List(context.Context) ([]photoObject, error) {
	var out []photoObject
	for k, m := range s.objs {
		out = append(out, photoObject{key: k, modified: m})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].key < out[j].key })
	return out, nil
}

// sgWorld は、DB に写真の行を refs 枚、置き場に「DB にある物」refs 個と、24 時間たった孤児 old 個・できたての孤児 young 個を置く
func sgWorld(t *testing.T, refs, old, young int) (*phEnv, *sgStore) {
	t.Helper()
	e := newPhEnv(t)
	st := &sgStore{objs: map[string]time.Time{}, deleteErr: map[string]error{}}
	now := e.clock.Now()
	ids := []int64{}
	if refs > 0 {
		ids = e.seedRecipes(t, e.o.access, refs, "写真の歯止め")
	}
	for i, id := range ids {
		key := fmt.Sprintf("photos/%032x.jpg", i+1)
		e.exec(t, `INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at)
		           VALUES (?, ?, ?, 10, 1, 1, 'image/jpeg', ?)`, e.o.id, id, key, formatTS(now))
		st.objs[key] = now.Add(-48 * time.Hour) // DB にある物は古くても消さない
	}
	for i := 0; i < old; i++ {
		st.objs[fmt.Sprintf("photos/%032x.jpg", 1000+i)] = now.Add(-photoOrphanAge - time.Minute)
	}
	for i := 0; i < young; i++ {
		st.objs[fmt.Sprintf("photos/%032x.jpg", 2000+i)] = now.Add(-time.Hour)
	}
	return e, st
}

// sgRun は、掃除を 1 回動かして、「写真の掃除」で始まる行を返す
func sgRun(t *testing.T, e *phEnv, st *sgStore) []map[string]any {
	t.Helper()
	return phSweepLines(t, context.Background(), e, st)
}

// sgAborted は、行がちょうど 1 行の「写真の掃除をやめた」（WARN）で、何も消していないかを確かめる
func sgAborted(t *testing.T, lines []map[string]any, st *sgStore) {
	t.Helper()
	if len(lines) != 1 || lines[0]["msg"] != phAbortedMsg || lines[0]["level"] != "WARN" {
		t.Fatalf("掃除の行 = %v、期待「%s」の WARN 1 行", lines, phAbortedMsg)
	}
	if len(st.deleted) != 0 {
		t.Errorf("歯止めが効かず、%d 個消した", len(st.deleted))
	}
}

// sgDeleted は、行がちょうど 1 行の「写真の掃除」（INFO）で、want 個消したかを確かめる
func sgDeleted(t *testing.T, lines []map[string]any, st *sgStore, want int) {
	t.Helper()
	if len(lines) != 1 || lines[0]["msg"] != "写真の掃除" || lines[0]["level"] != "INFO" {
		t.Fatalf("掃除の行 = %v、期待「写真の掃除」の INFO 1 行", lines)
	}
	if len(st.deleted) != want {
		t.Errorf("消した数 = %d、期待 %d", len(st.deleted), want)
	}
}

func TestPhotos_SweepGuard(t *testing.T) {
	t.Run("DB の写真が 0 枚で、24 時間たった物がある：消さずに知らせる", func(t *testing.T) {
		e, st := sgWorld(t, 0, 3, 0)
		sgAborted(t, sgRun(t, e, st), st)
	})
	t.Run("DB の写真が 0 枚でも、できたての物だけなら：何も消さず、知らせない", func(t *testing.T) {
		e, st := sgWorld(t, 0, 0, 3)
		sgDeleted(t, sgRun(t, e, st), st, 0)
	})
	t.Run("候補が 10 個未満：割合が大きくても消す（ふつうの掃除）", func(t *testing.T) {
		e, st := sgWorld(t, 2, 9, 0)
		sgDeleted(t, sgRun(t, e, st), st, 9)
	})
	// テストの名前に % を入れない（一時フォルダの名前に入り、DB を開く file: の書き方で % が特別な字として読まれて開けない）
	t.Run("候補が 10 個で、ちょうど 20 パーセント：消す", func(t *testing.T) {
		e, st := sgWorld(t, 40, 10, 0)
		sgDeleted(t, sgRun(t, e, st), st, 10)
	})
	t.Run("候補が 10 個で、20 パーセントを超える：消さずに知らせる", func(t *testing.T) {
		e, st := sgWorld(t, 39, 10, 0)
		sgAborted(t, sgRun(t, e, st), st)
	})
	t.Run("できたての物は、割合の分母にだけ入り、候補に数えない", func(t *testing.T) {
		// 候補 10・全部 10＋30＋10＝50 で、ちょうど 20%：消す
		e, st := sgWorld(t, 30, 10, 10)
		sgDeleted(t, sgRun(t, e, st), st, 10)
	})
	t.Run("人が印（.photo-sweep-allow）を置くと、1 回だけ歯止めを外して消し、印を消す", func(t *testing.T) {
		e, st := sgWorld(t, 0, 12, 0)
		allow := filepath.Join(e.dbDir, photoSweepAllowMarker)
		if err := os.WriteFile(allow, nil, 0o644); err != nil {
			t.Fatal(err)
		}
		sgDeleted(t, sgRun(t, e, st), st, 12)
		if _, err := os.Stat(allow); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("全部消せたのに印が残っている（%v）", err)
		}
		// 印が消えたので、次にまた多すぎれば止まる
		for i := 0; i < 3; i++ {
			st.objs[fmt.Sprintf("photos/%032x.jpg", 3000+i)] = e.clock.Now().Add(-photoOrphanAge - time.Minute)
		}
		before := len(st.deleted)
		lines := sgRun(t, e, st)
		if len(lines) != 1 || lines[0]["msg"] != phAbortedMsg {
			t.Errorf("印が消えたあとの掃除の行 = %v、期待「%s」", lines, phAbortedMsg)
		}
		if len(st.deleted) != before {
			t.Errorf("印が消えたあとも歯止めが効かず、%d 個消した", len(st.deleted)-before)
		}
	})
	t.Run("印があっても、消せない物があれば印は残す（次の回にまた消す）", func(t *testing.T) {
		e, st := sgWorld(t, 0, 12, 0)
		allow := filepath.Join(e.dbDir, photoSweepAllowMarker)
		if err := os.WriteFile(allow, nil, 0o644); err != nil {
			t.Fatal(err)
		}
		st.deleteErr[fmt.Sprintf("photos/%032x.jpg", 1000)] = errors.New("消せない")
		_ = sgRun(t, e, st)
		if _, err := os.Stat(allow); err != nil {
			t.Errorf("消せない物があったのに印が消えた（%v）", err)
		}
	})
}
