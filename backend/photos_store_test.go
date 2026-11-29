package main

// 3-5 写真（サーバー）の落ちるテスト その 2：番号札・保存の順番と失敗・消す道・掃除・上限・詳細と一覧の photo。
// 決まりの本体は docs/photo-design.md の 3 節・4 節、docs/api-design-stage3.md の 1 節・8 節・9 節・12 節。
// 名前の約束・決めたこと（D1〜D12）は photos_helpers_test.go の先頭。

import (
	"fmt"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// onPhoto は、「置き場に置いたあと・DB のトランザクションの前」（beforeTxHook の "photo"）に 1 回だけ f を動かす。
// hook の中でも、要求は同じ goroutine で順に進む（置き場に置いた物がある・DB の行はまだない、の時点を固定できる）
func (e *phEnv) onPhoto(called *bool, f func()) {
	// sync.Once は使わない：f の中でさらに写真の要求を送る（替えている間に別の替え）と、その要求の hook が Once の中で待って止まるため
	var fired atomic.Bool
	e.app.beforeTxHook = func(op string) {
		if op != "photo" || !fired.CompareAndSwap(false, true) {
			return
		}
		*called = true
		f()
	}
}

// ---------------------------------------------------------------------------
// 1. 同じ番号札の 2 回目
// ---------------------------------------------------------------------------

func TestPhotos_Replay_SecondTimeReturnsFirstReply(t *testing.T) {
	e := newPhEnv(t)
	key := nextKey()
	rec1 := e.putImg(e.o.access, e.r, key, phJPEG(20, 10))
	assertStatus(t, rec1, 201)
	url1, w1, h1 := phPhoto(t, rec1)
	after1 := e.state(t)

	// 中身がちがっても（別の写真を同じ札で送っても）、最初の返事をそのまま返し、置き場に 2 回置かない
	rec2 := e.putImg(e.o.access, e.r, key, phPNGReal(30, 30))
	assertStatus(t, rec2, 200)
	url2, w2, h2 := phPhoto(t, rec2)
	if url2 != url1 || w2 != w1 || h2 != h1 {
		t.Errorf("2 回目の photo = %s %d×%d、期待 最初と同じ %s %d×%d", url2, w2, h2, url1, w1, h1)
	}
	e.assertSame(t, "同じ札の 2 回目", after1)
	if n := len(e.objects(t)); n != 1 {
		t.Errorf("置き場の物 = %d 個、期待 1（2 回置かない）", n)
	}

	// 別の札で替えたあとに、最初の札をもう一度送っても、最初の返事（photo_json）のまま。写真はそのまま新しいほう
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phJPEG(9, 9)), 200)
	afterReplace := e.state(t)
	rec3 := e.putImg(e.o.access, e.r, key, phJPEG(20, 10))
	assertStatus(t, rec3, 200)
	if url3, _, _ := phPhoto(t, rec3); url3 != url1 {
		t.Errorf("替えたあとの最初の札の 2 回目 = %s、期待 最初の返事 %s", url3, url1)
	}
	e.assertSame(t, "替えたあとの古い札の 2 回目", afterReplace)
}

func TestPhotos_Replay_DifferentUsersSameKeyAreIndependent(t *testing.T) {
	e := newPhEnv(t)
	rx := e.newRecipe(t, e.x)
	key := nextKey()
	assertStatus(t, e.putImg(e.o.access, e.r, key, phTinyJPEG()), 201)
	assertStatus(t, e.putImg(e.x.access, rx, key, phTinyJPEG()), 201) // 札は (人, 札) ごと
	if e.photoRows(t) != 2 || e.photoKeyRows(t) != 2 || len(e.objects(t)) != 2 {
		t.Errorf("行 %d・番号札 %d・置き場 %d、期待 2・2・2", e.photoRows(t), e.photoKeyRows(t), len(e.objects(t)))
	}
}

func TestPhotos_Replay_ConcurrentSameKeyMakesOne(t *testing.T) {
	e := newPhEnv(t)
	key := nextKey()
	data := phJPEG(24, 24)
	recs := runConcurrent(8, func(int) *httptest.ResponseRecorder { return e.putImg(e.o.access, e.r, key, data) })
	got := statusCounts(recs)
	if got[201] != 1 || got[200] != 7 {
		t.Fatalf("状態番号 = %v、期待 201 が 1・200 が 7", got)
	}
	urls := map[string]bool{}
	for _, r := range recs {
		u, _, _ := phPhoto(t, r)
		urls[u] = true
	}
	if len(urls) != 1 {
		t.Errorf("返事の photo.url が %d 通り（全部同じのはず）: %v", len(urls), urls)
	}
	if e.photoRows(t) != 1 || e.photoKeyRows(t) != 1 || len(e.objects(t)) != 1 {
		t.Errorf("行 %d・番号札 %d・置き場 %d、期待 1・1・1（同時でも 2 回置かない）", e.photoRows(t), e.photoKeyRows(t), len(e.objects(t)))
	}
}

func TestPhotos_Replay_KeyExpiresLikeIdempotencyKeys(t *testing.T) {
	e := newPhEnv(t)
	key := nextKey()
	assertStatus(t, e.putImg(e.o.access, e.r, key, phTinyJPEG()), 201)
	// 期限の 1 秒前までは残る（api-design-arrange.md の番号札と同じ期限＝idempotencyKeyTTL。端は「以前」を消す側）
	e.clock.Advance(idempotencyKeyTTL - time.Second)
	if err := e.store.Cleanup(e.clock.Now()); err != nil {
		t.Fatal(err)
	}
	if n := e.photoKeyRows(t); n != 1 {
		t.Errorf("期限の 1 秒前に番号札が %d 行（期待 1）", n)
	}
	e.clock.Advance(time.Second)
	if err := e.store.Cleanup(e.clock.Now()); err != nil {
		t.Fatal(err)
	}
	if n := e.photoKeyRows(t); n != 0 {
		t.Errorf("期限になっても番号札が %d 行残っている（期待 0。掃除しないと増え続ける）", n)
	}
	// 期限をすぎた同じ札は、新しい保存として扱う（最初の返事を返さない）
	o := e.loginSession(t, e.o)
	rec := e.putImg(o.access, e.r, key, phPNGReal(8, 8))
	assertStatus(t, rec, 200)
	if r, _ := e.row(t, e.r); !strings.HasSuffix(r.key, ".png") {
		t.Errorf("期限後の同じ札で替わっていない（行 %+v）", r)
	}
}

// ---------------------------------------------------------------------------
// 2. 保存の順番：S3（置き場）に先に置き、DB は後
// ---------------------------------------------------------------------------

func TestPhotos_Save_PlacedBeforeRowIsMade(t *testing.T) {
	e := newPhEnv(t)
	var called bool
	e.onPhoto(&called, func() {
		if n := len(e.objects(t)); n != 1 {
			t.Errorf("DB の前の時点で、置き場の物 = %d 個、期待 1（先に置く）", n)
		}
		if e.photoRows(t) != 0 || e.photoKeyRows(t) != 0 {
			t.Errorf("DB の前の時点で、行 %d・番号札 %d、期待 0・0（DB は後）", e.photoRows(t), e.photoKeyRows(t))
		}
	})
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), 201)
	if !called {
		t.Fatalf("beforeTxHook(\"photo\") が呼ばれていない（置いたあと・DB のトランザクションの前に呼ぶ約束）")
	}
	if e.photoRows(t) != 1 {
		t.Errorf("行が作られていない")
	}
}

func TestPhotos_Save_ReplaceDeletesOldKey(t *testing.T) {
	e := newPhEnv(t)
	u1, _, _ := e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	old, _ := e.row(t, e.r)
	u2, _, _ := e.putOK(t, e.o.access, e.r, phPNGReal(10, 10))
	cur, _ := e.row(t, e.r)
	if u1 == u2 || old.key == cur.key {
		t.Fatalf("替えたのに、キー・url が同じ")
	}
	objs := e.objects(t)
	if _, still := objs[old.key]; still || len(objs) != 1 {
		t.Errorf("古いキーが置き場に残っている（置き場 %v）", phKeys(objs))
	}
	if _, ok := objs[cur.key]; !ok {
		t.Errorf("新しいキーの物が置き場にない")
	}
}

// 替えたとき、古いキーの削除に失敗しても、替えは成功（200）。古い物は孤児として残り、掃除（24 時間たってから）が消す
func TestPhotos_Save_OldKeyDeleteFailureLeavesOrphan(t *testing.T) {
	e := newPhEnv(t)
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	old, _ := e.row(t, e.r)
	e.stuckDelete(t, old.key)
	rec := e.putImg(e.o.access, e.r, nextKey(), phPNGReal(10, 10))
	assertStatus(t, rec, 200)
	cur, _ := e.row(t, e.r)
	if cur.key == old.key || !strings.HasSuffix(cur.key, ".png") {
		t.Errorf("DB が新しいキーになっていない: %+v", cur)
	}
	if _, err := os.Stat(filepath.Join(e.dir, filepath.FromSlash(old.key))); err != nil {
		t.Errorf("消せなかった古い物（孤児）が見えない: %v", err)
	}
	if _, err := os.Stat(filepath.Join(e.dir, filepath.FromSlash(cur.key))); err != nil {
		t.Errorf("新しい物が置き場にない: %v", err)
	}
}

// 置けない（S3 の失敗）→ 502・DB は変えない・番号札は記録しない（同じ札で送り直せる）
func TestPhotos_Save_PlaceFailureIs502AndChangesNothing(t *testing.T) {
	for _, existing := range []bool{false, true} {
		t.Run(fmt.Sprintf("すでに写真がある=%v", existing), func(t *testing.T) {
			e := newPhEnv(t)
			if existing {
				e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
			}
			before := e.state(t)
			saved := e.breakDir(t)
			key := nextKey()
			rec := e.putImg(e.o.access, e.r, key, phJPEG(12, 12))
			phAssertErr(t, rec, 502, phCodeBadGateway)
			if got := decodeMap(t, rec)["detail"]; got != phMsgSaveFail {
				t.Errorf("detail = %v、期待 %q", got, phMsgSaveFail)
			}
			if e.photoRows(t) != map[bool]int{false: 0, true: 1}[existing] || e.photoKeyRows(t) != before.keyRows {
				t.Errorf("502 なのに DB が変わった: 行 %d・番号札 %d", e.photoRows(t), e.photoKeyRows(t))
			}
			e.repairDir(t, saved)
			e.assertSame(t, "502 のあと（置き場を直した）", before)
			// 同じ札で送り直せる（断られた札は記録されていない）
			want := map[bool]int{false: 201, true: 200}[existing]
			assertStatus(t, e.putImg(e.o.access, e.r, key, phJPEG(12, 12)), want)
		})
	}
}

// DB が失敗したら → 500・今置いた物を消す・古い写真はそのまま・番号札は記録しない（直したあとに同じ札で送れる）
func TestPhotos_Save_DBFailureRemovesPlacedObject(t *testing.T) {
	triggers := map[string][]string{
		"photos への書き込みが失敗": {
			`CREATE TRIGGER ph_fail_ins BEFORE INSERT ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`,
			`CREATE TRIGGER ph_fail_upd BEFORE UPDATE ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`,
		},
		"番号札（photo_keys）の記録が失敗": {
			`CREATE TRIGGER ph_fail_keys BEFORE INSERT ON photo_keys BEGIN SELECT RAISE(ABORT, 'ph-test'); END`,
		},
	}
	drop := []string{"ph_fail_ins", "ph_fail_upd", "ph_fail_keys"}
	for name, sqls := range triggers {
		for _, existing := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s・すでに写真がある=%v", name, existing), func(t *testing.T) {
				e := newPhEnv(t)
				if existing {
					e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
				}
				before := e.state(t)
				for _, s := range sqls {
					e.exec(t, s)
				}
				key := nextKey()
				rec := e.putImg(e.o.access, e.r, key, phPNGReal(12, 12))
				phAssertErr(t, rec, 500, phCodeServer)
				assertJSONHeader(t, rec)
				e.assertSame(t, "DB の失敗（今置いた物を消し、古い写真を残す）", before)
				for _, d := range drop {
					e.exec(t, "DROP TRIGGER IF EXISTS "+d)
				}
				want := map[bool]int{false: 201, true: 200}[existing]
				assertStatus(t, e.putImg(e.o.access, e.r, key, phPNGReal(12, 12)), want)
			})
		}
	}
}

// 送っている間にレシピが消えたら 404。置いた物は消し、行も番号札も残さない
func TestPhotos_Save_RecipeVanishesWhileSending(t *testing.T) {
	e := newPhEnv(t)
	var called bool
	e.onPhoto(&called, func() { assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204) })
	key := nextKey()
	phAssertErr(t, e.putImg(e.o.access, e.r, key, phTinyJPEG()), 404, "not_found")
	if !called {
		t.Fatalf("beforeTxHook(\"photo\") が呼ばれていない")
	}
	if e.photoRows(t) != 0 || e.photoKeyRows(t) != 0 || len(e.objects(t)) != 0 {
		t.Errorf("行 %d・番号札 %d・置き場 %d、期待 0・0・0", e.photoRows(t), e.photoKeyRows(t), len(e.objects(t)))
	}
	// 同じ札の送り直しも 404（レシピがないので）
	phAssertErr(t, e.putImg(e.o.access, e.r, key, phTinyJPEG()), 404, "not_found")
}

// ---------------------------------------------------------------------------
// 3. 消す道（DELETE）
// ---------------------------------------------------------------------------

func TestPhotos_Delete_Basics(t *testing.T) {
	e := newPhEnv(t)
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	rec := e.del(e.o.access, e.r)
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 なのに本文がある: %s", rec.Body.String())
	}
	if e.photoRows(t) != 0 || len(e.objects(t)) != 0 {
		t.Errorf("消したのに 行 %d・置き場 %d（期待 0・0）", e.photoRows(t), len(e.objects(t)))
	}
	// 写真がなくても 204（何回押しても同じ）。番号札は要らず、付けても見ない
	for i := 0; i < 3; i++ {
		assertStatus(t, e.del(e.o.access, e.r), 204)
	}
	assertStatus(t, e.raw("DELETE", e.r, e.o.access, "any-key-is-ignored", phReq{}), 204)
	if e.photoRows(t) != 0 || e.photoKeyRows(t) != 1 {
		// 番号札は、消す前の PUT の 1 行のまま（消す道は触らない）
		t.Errorf("行 %d・番号札 %d、期待 0・1", e.photoRows(t), e.photoKeyRows(t))
	}
}

func TestPhotos_Delete_OtherUserAndMissingRecipe(t *testing.T) {
	e := newPhEnv(t)
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	before := e.state(t)
	phAssertErr(t, e.del(e.x.access, e.r), 403, "forbidden")
	phAssertErr(t, e.del("", e.r), 401, "unauthorized")
	phAssertErr(t, e.del(e.o.access, 999999), 404, "not_found")
	e.assertSame(t, "断られた消す道", before)
	assertStatus(t, e.del(e.o.access, e.r), 204) // 「ある」の対
}

// 戻した直後（DB の行が、S3 にない物を指す）でも、消せる・替えられる
func TestPhotos_Delete_AfterRestoreMissingObject(t *testing.T) {
	e := newPhEnv(t)
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	cur, _ := e.row(t, e.r)
	if err := os.Remove(filepath.Join(e.dir, filepath.FromSlash(cur.key))); err != nil {
		t.Fatal(err)
	}
	e.markRestore(t, e.clock.Now())
	assertStatus(t, e.del(e.o.access, e.r), 204)
	if e.photoRows(t) != 0 {
		t.Errorf("行が残っている")
	}
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), 201)
}

func TestPhotos_Delete_ObjectDeleteFailureIsStill204(t *testing.T) {
	e := newPhEnv(t)
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	cur, _ := e.row(t, e.r)
	e.stuckDelete(t, cur.key)
	assertStatus(t, e.del(e.o.access, e.r), 204)
	if e.photoRows(t) != 0 {
		t.Errorf("置き場の削除に失敗しても、DB の行は消える（孤児→掃除）")
	}
	if _, err := os.Stat(filepath.Join(e.dir, filepath.FromSlash(cur.key))); err != nil {
		t.Errorf("消せなかった物が見えない（孤児として残るはず）: %v", err)
	}
}

func TestPhotos_Delete_DBFailureChangesNothing(t *testing.T) {
	e := newPhEnv(t)
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	before := e.state(t)
	e.exec(t, `CREATE TRIGGER ph_fail_del BEFORE DELETE ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`)
	phAssertErr(t, e.del(e.o.access, e.r), 500, phCodeServer)
	e.assertSame(t, "DB の失敗（消す道）", before)
	e.exec(t, "DROP TRIGGER ph_fail_del")
	assertStatus(t, e.del(e.o.access, e.r), 204)
}

// レシピを消すと、行は CASCADE で消える。置き場の物は、掃除が消すまで残る（P10）
func TestPhotos_Delete_RecipeDeleteLeavesObjectForSweep(t *testing.T) {
	e := newPhEnv(t)
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	if e.photoRows(t) != 0 {
		t.Errorf("レシピを消したのに photos の行が残っている")
	}
	if len(e.objects(t)) != 1 {
		t.Errorf("置き場の物 = %d 個、期待 1（掃除が消すまで残る）", len(e.objects(t)))
	}
}

// ---------------------------------------------------------------------------
// 4. 掃除（孤児）：1 時間ごと・DB にないキーかつ 24 時間以上たった物だけ
// ---------------------------------------------------------------------------

func TestPhotos_Sweep_Interval(t *testing.T) {
	if cleanupInterval != time.Hour {
		t.Errorf("cleanupInterval = %v、期待 1 時間（写真の掃除も同じ cleanupLoop で動かす）", cleanupInterval)
	}
}

func TestPhotos_Sweep_OnlyOldOrphansAreDeleted(t *testing.T) {
	e := newPhEnv(t)
	now := e.clock.Now()
	// DB が指す物（とても古くても残る）
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	ref, _ := e.row(t, e.r)
	e.place(t, ref.key, e.objects(t)[ref.key], now.Add(-100*time.Hour))
	// 孤児：年齢ごと
	type orphan struct {
		name    string
		age     time.Duration
		deleted bool
	}
	orphans := []orphan{
		{"25 時間", 25 * time.Hour, true},
		{"ちょうど 24 時間", 24 * time.Hour, true},
		{"24 時間より 1 秒若い", 24*time.Hour - time.Second, false},
		{"23 時間", 23 * time.Hour, false},
		{"できたて（置いている最中の物）", 0, false},
		{"時計より新しい（時計が戻った）", -time.Hour, false},
	}
	keys := make([]string, len(orphans))
	for i, o := range orphans {
		keys[i] = phNewKey("jpg")
		e.place(t, keys[i], []byte("orphan"), now.Add(-o.age))
	}
	e.sweep()
	objs := e.objects(t)
	if _, ok := objs[ref.key]; !ok {
		t.Errorf("DB が指している物（100 時間前）が消された")
	}
	for i, o := range orphans {
		_, present := objs[keys[i]]
		if present == o.deleted {
			t.Errorf("孤児（%s）：残っている=%v、期待 消える=%v", o.name, present, o.deleted)
		}
	}
	// 2 回目は何も変えない（何回動かしても同じ）
	before := e.state(t)
	e.sweep()
	e.assertSame(t, "掃除の 2 回目", before)
	if e.photoRows(t) != 1 {
		t.Errorf("掃除が photos の行を触った")
	}
}

// レシピを消したあとの孤児：消した直後は残り、24 時間たつと消える（P10）
func TestPhotos_Sweep_RecipeDeletedOrphanWaits24Hours(t *testing.T) {
	e := newPhEnv(t)
	live := e.livePhoto(t) // ほかの人の生きている写真（掃除の歯止め〔DB の写真が 0 枚〕にかからない、ふつうの形）
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	e.sweep()
	if len(e.objectsExcept(t, live)) != 1 {
		t.Fatalf("消した直後の掃除で、置き場の物が消えた（24 時間たつまで消さない）")
	}
	e.clock.Advance(23 * time.Hour)
	e.sweep()
	if len(e.objectsExcept(t, live)) != 1 {
		t.Fatalf("23 時間後の掃除で消えた")
	}
	e.clock.Advance(2 * time.Hour)
	e.sweep()
	if _, ok := e.objects(t)[live]; !ok {
		t.Errorf("生きている写真が消えた")
	}
	if n := len(e.objectsExcept(t, live)); n != 0 {
		t.Errorf("25 時間後の掃除のあと、置き場の物が %d 個（期待 0）", n)
	}
}

// バックアップから戻した直後の 24 時間は、何も消さない（DB の行が、まだ S3 にある物と食いちがうかもしれないため）
func TestPhotos_Sweep_NothingDeletedRightAfterRestore(t *testing.T) {
	cases := []struct {
		name      string
		markerAge time.Duration // 戻しの印ができてからの時間（印なしは -1）
		deleted   bool
	}{
		{"戻した 1 時間後", time.Hour, false},
		{"戻した 23 時間後", 23 * time.Hour, false},
		{"戻して 25 時間たった", 25 * time.Hour, true},
		{"印がない", -1, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			e.livePhoto(t) // 掃除の歯止め（DB の写真が 0 枚）にかからない、ふつうの形
			now := e.clock.Now()
			key := phNewKey("jpg")
			e.place(t, key, []byte("orphan"), now.Add(-30*time.Hour))
			if c.markerAge >= 0 {
				e.markRestore(t, now.Add(-c.markerAge))
			}
			e.sweep()
			_, present := e.objects(t)[key]
			if present == c.deleted {
				t.Errorf("孤児（30 時間前）：残っている=%v、期待 消える=%v", present, c.deleted)
			}
		})
	}
}

// 掃除が書き込みと重なっても、置いている最中の物（行がまだない）を消さない。
// 対：同じ掃除が、24 時間以上たった孤児は消す（掃除が動いていないのですり抜けたのではない）
func TestPhotos_Sweep_DuringSaveKeepsInFlightObject(t *testing.T) {
	e := newPhEnv(t)
	live := e.livePhoto(t) // 掃除の歯止め（DB の写真が 0 枚）にかからない、ふつうの形
	stale := phNewKey("jpg")
	e.place(t, stale, []byte("orphan"), e.clock.Now().Add(-25*time.Hour))
	var called bool
	var midKeys []string
	e.onPhoto(&called, func() {
		e.sweep()
		midKeys = phKeys(e.objectsExcept(t, live))
	})
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phJPEG(10, 10)), 201)
	if !called {
		t.Fatalf("beforeTxHook(\"photo\") が呼ばれていない")
	}
	if len(midKeys) != 1 || midKeys[0] == stale {
		t.Errorf("掃除の直後（置いている最中）の置き場 = %v、期待 置いている最中の 1 個だけ（古い孤児は消える）", midKeys)
	}
	cur, ok := e.row(t, e.r)
	if !ok {
		t.Fatalf("行がない")
	}
	if got := e.objectsExcept(t, live); len(got) != 1 || got[cur.key] == nil {
		t.Errorf("保存のあとの置き場 %v、期待 行が指す 1 個 %s（置いている最中に消されて、行が S3 にない物を指す）", phKeys(got), cur.key)
	}
}

// 掃除の結果（消した件数・失敗）は 1 行のログに出す
func TestPhotos_Sweep_LogsOneLine(t *testing.T) {
	e := newPhEnv(t)
	buf := &lgBuf{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	e.livePhoto(t) // 掃除の歯止め（DB の写真が 0 枚）にかからない、ふつうの形
	now := e.clock.Now()
	for i := 0; i < 2; i++ {
		e.place(t, phNewKey("png"), []byte("o"), now.Add(-48*time.Hour))
	}
	e.place(t, phNewKey("webp"), []byte("young"), now)
	e.sweep()
	var lines []map[string]any
	for _, m := range lgParse(t, buf.String()) {
		if msg, _ := m["msg"].(string); strings.Contains(msg, "写真の掃除") {
			lines = append(lines, m)
		}
	}
	if len(lines) != 1 {
		t.Fatalf("「写真の掃除」の行が %d 行（期待 1 行）。ログ: %s", len(lines), buf.String())
	}
	if asInt(lines[0]["deleted"]) != 2 || asInt(lines[0]["failed"]) != 0 {
		t.Errorf("deleted=%v failed=%v、期待 2・0", lines[0]["deleted"], lines[0]["failed"])
	}
}

// ---------------------------------------------------------------------------
// 5. 上限（429）
// ---------------------------------------------------------------------------

func TestPhotos_Limit_TwentyPerHour(t *testing.T) {
	e := newPhEnv(t)
	rx := e.newRecipe(t, e.x)
	keys := []string{}
	// 数えないもの：断られた分（検査・403・502）。先に 8 回試しても、20 回は残る
	phAssertErr(t, e.put(e.o.access, e.r, nextKey(), phFile("a.gif", "image/gif", []byte("GIF89a....."))), 415, phCodeUnsupported)
	phAssertFileField(t, e.put(e.o.access, e.r, nextKey(), phFile("a.jpg", "image/jpeg", nil)), "空")
	for i := 0; i < 6; i++ {
		phAssertErr(t, e.putImg(e.o.access, rx, nextKey(), phTinyJPEG()), 403, "forbidden")
	}
	for i := 0; i < 20; i++ {
		k := nextKey()
		keys = append(keys, k)
		rec := e.putImg(e.o.access, e.r, k, phJPEG(8+i%3, 8))
		if rec.Code != 201 && rec.Code != 200 {
			t.Fatalf("%d 回目が %d（20 回までは通る）: %s", i+1, rec.Code, rec.Body.String())
		}
	}
	// 数えないもの：同じ札の 2 回目
	for _, k := range keys[:5] {
		assertStatus(t, e.putImg(e.o.access, e.r, k, phTinyJPEG()), 200)
	}
	before := e.state(t)
	rec := e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG())
	phAssertRate(t, rec, phCodeWriteRate, true)
	if got := rec.Header().Get("Retry-After"); got != "3600" {
		t.Errorf("Retry-After = %q、期待 3600（20 回とも同じ秒に保存したので、1 時間後）", got)
	}
	e.assertSame(t, "21 回目の 429（置き場も DB も変えない）", before)
	// 済みの札は、上限の前に最初の結果（200）
	assertStatus(t, e.putImg(e.o.access, e.r, keys[7], phTinyJPEG()), 200)
	// 消す道は、上限でも断らない。別の人は影響を受けない
	assertStatus(t, e.del(e.o.access, e.r), 204)
	assertStatus(t, e.putImg(e.x.access, rx, nextKey(), phTinyJPEG()), 201)
	// 消しても、保存した回数は戻らない（付け直しは 429 のまま）
	phAssertRate(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), phCodeWriteRate, true)
}

func TestPhotos_Limit_WindowSlidesAtOneHour(t *testing.T) {
	e := newPhEnv(t)
	save := func(s session, n int) {
		for i := 0; i < n; i++ {
			want := 200
			if e.photoRows(t) == 0 {
				want = 201 // 写真がまだないときだけ「初めて」
			}
			assertStatus(t, e.putImg(s.access, e.r, nextKey(), phTinyJPEG()), want)
		}
	}
	save(e.o, 10)
	e.clock.Advance(40 * time.Minute)
	o := e.loginSession(t, e.o)
	save(o, 10)
	rec := e.putImg(o.access, e.r, nextKey(), phTinyJPEG())
	phAssertRate(t, rec, phCodeWriteRate, true)
	if got := rec.Header().Get("Retry-After"); got != "1200" {
		t.Errorf("Retry-After = %q、期待 1200（いちばん古い保存が 1 時間前になるまで）", got)
	}
	e.clock.Advance(20*time.Minute - time.Second)
	o = e.loginSession(t, o)
	phAssertRate(t, e.putImg(o.access, e.r, nextKey(), phTinyJPEG()), phCodeWriteRate, true) // 1 時間にあと 1 秒
	e.clock.Advance(time.Second)
	o = e.loginSession(t, o)
	save(o, 10) // ちょうど 1 時間前の 10 回は数えない（出ていく側）
	phAssertRate(t, e.putImg(o.access, e.r, nextKey(), phTinyJPEG()), phCodeWriteRate, true)
}

// 1 人 200 枚（photos の user_id の行数）。いまは 1 レシピ 1 枚・1 人 200 レシピまでなので、ほかの人のレシピに付いた行を SQL で足して作る
func TestPhotos_Limit_TwoHundredPerUser(t *testing.T) {
	e := newPhEnv(t)
	e.fillRecipes(t, e.x.id, 199)
	rows, err := e.store.DB().Query("SELECT id FROM recipes WHERE user_id = ?", e.x.id)
	if err != nil {
		t.Fatal(err)
	}
	var ids []int64
	for rows.Next() {
		var id int64
		_ = rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	ts := formatTS(e.clock.Now())
	for _, id := range ids {
		e.exec(t, `INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at) VALUES (?, ?, ?, 100, 1, 1, 'image/jpeg', ?)`,
			e.o.id, id, phNewKey("jpg"), ts)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM photos WHERE user_id = ?", e.o.id); n != 199 {
		t.Fatalf("準備：o の写真の行 = %d、期待 199", n)
	}
	r2 := e.newRecipe(t, e.o)
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), 201) // 200 枚目は通る
	before := e.state(t)
	phAssertRate(t, e.putImg(e.o.access, r2, nextKey(), phTinyJPEG()), phCodeCollection, false) // 201 枚目は断る
	e.assertSame(t, "201 枚目の 429", before)
	// 「ある」の対：200 枚のまま替えるのは通る（枚数が増えない）・消す道は断らない・消せば 1 枚足せる
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), 200)
	assertStatus(t, e.del(e.o.access, e.r), 204)
	assertStatus(t, e.putImg(e.o.access, r2, nextKey(), phTinyJPEG()), 201)
}

// 全体の合計の大きさ（photos.bytes の合計）の上限は 2 GiB（photo-design.md 9 節の P11）。保存したあとの合計が 2 GiB ちょうどなら通り、
// +1 バイトで 429 storage_full（Retry-After なし）。合計は、ほかの人の行を SQL で足して作る。
// 置く道・替える道は断り、消す道は断らない。替える道は、古い写真の分を引いた「替えたあとの合計」で数える
const phTotalLimit = int64(2) << 30

func TestPhotos_Limit_TotalBytes(t *testing.T) {
	seed := func(e *phEnv, recipe int64, bytes int64) {
		e.exec(t, `INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at) VALUES (?, ?, ?, ?, 1, 1, 'image/jpeg', ?)`,
			e.x.id, recipe, phNewKey("jpg"), bytes, formatTS(e.clock.Now()))
	}
	img := phJPEG(12, 12)
	n := int64(len(img)) // メタ情報のない JPEG は、そのまま保存される（書き出し＝入力）
	t.Run("置く道：2 GiB ちょうどは通り、+1 バイトで 429", func(t *testing.T) {
		e := newPhEnv(t)
		rx := e.newRecipe(t, e.x)
		seed(e, rx, phTotalLimit-n+1) // 置くと 2 GiB + 1
		before := e.state(t)
		phAssertRate(t, e.putImg(e.o.access, e.r, nextKey(), img), phCodeStorageFull, false)
		e.assertSame(t, "storage_full の 429（+1 バイト）", before)
		e.exec(t, "UPDATE photos SET bytes = ? WHERE recipe_id = ?", phTotalLimit-n, rx) // 置くとちょうど 2 GiB
		assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), img), 201)
		if got := e.count(t, "SELECT COALESCE(SUM(bytes), 0) FROM photos"); int64(got) != phTotalLimit {
			t.Errorf("合計 = %d、期待 %d（2 GiB ちょうど）", got, phTotalLimit)
		}
	})
	t.Run("替える道：替えたあとの合計が 2 GiB を超えるなら 429、超えなければ通る", func(t *testing.T) {
		e := newPhEnv(t)
		rx := e.newRecipe(t, e.x)
		small := phJPEG(8, 8)
		e.putOK(t, e.o.access, e.r, small)
		old, _ := e.row(t, e.r)
		seed(e, rx, phTotalLimit-old.bytes) // いまの合計がちょうど 2 GiB
		bigger := phJPEG(24, 24)
		if int64(len(bigger)) <= old.bytes {
			t.Fatalf("準備：大きい画像が小さくない")
		}
		before := e.state(t)
		phAssertRate(t, e.putImg(e.o.access, e.r, nextKey(), bigger), phCodeStorageFull, false)
		e.assertSame(t, "替える道の storage_full", before)
		assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), small), 200) // 同じ大きさに替えるなら、合計は変わらず通る
	})
	t.Run("消す道は、合計が上限を超えていても断らない・減らせばまた置ける", func(t *testing.T) {
		e := newPhEnv(t)
		rx := e.newRecipe(t, e.x)
		e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
		seed(e, rx, phTotalLimit+1)
		r3 := e.newRecipe(t, e.o)
		phAssertRate(t, e.putImg(e.o.access, r3, nextKey(), phTinyJPEG()), phCodeStorageFull, false)
		assertStatus(t, e.del(e.o.access, e.r), 204)
		e.exec(t, "DELETE FROM photos WHERE recipe_id = ?", rx)
		assertStatus(t, e.putImg(e.o.access, r3, nextKey(), phTinyJPEG()), 201)
	})
}

// ---------------------------------------------------------------------------
// 6. 詳細・一覧の返事の photo（なければ null・あれば {url,width,height}）
// ---------------------------------------------------------------------------

func TestPhotos_Reply_DetailListCreateEdit(t *testing.T) {
	e := newPhEnv(t)
	other := e.newRecipe(t, e.o) // 写真のないレシピ

	photoOf := func(m map[string]any) (any, bool) { v, ok := m["photo"]; return v, ok }

	t.Run("写真がないレシピは null（欄はある）", func(t *testing.T) {
		d := e.getRecipe(t, e.r)
		if v, ok := photoOf(d); !ok || v != nil {
			t.Errorf("詳細の photo = %v（欄あり=%v）、期待 null", v, ok)
		}
	})
	url, w, h := e.putOK(t, e.o.access, e.r, phJPEG(30, 20))
	t.Run("写真があれば {url,width,height} だけ（札なしでも読める）", func(t *testing.T) {
		d := e.getRecipe(t, e.r)
		p, _ := d["photo"].(map[string]any)
		if len(p) != 3 || p["url"] != url || int(asInt(p["width"])) != w || int(asInt(p["height"])) != h {
			t.Errorf("詳細の photo = %v、期待 {url:%s width:%d height:%d}", d["photo"], url, w, h)
		}
		if strings.Contains(fmt.Sprint(d), "photos/") && !strings.Contains(fmt.Sprint(p), "photos/") {
			t.Errorf("キーが photo.url 以外にも出ている: %v", d)
		}
		m := okMap(t, e.call("GET", rid(e.r), nil, e.x.access), 200) // 他人の画面にも同じ
		if dig(m, "recipe", "photo", "url") != url {
			t.Errorf("他人が読んだ詳細の photo = %v", dig(m, "recipe", "photo"))
		}
	})
	t.Run("一覧：写真のあるレシピ・ないレシピ", func(t *testing.T) {
		_, _, m := e.listPage(t, 0)
		items, _ := m["items"].([]any)
		seen := map[int64]any{}
		for _, it := range items {
			obj, _ := it.(map[string]any)
			v, ok := obj["photo"]
			if !ok {
				t.Errorf("一覧の項目に photo の欄がない: %v", obj["id"])
			}
			seen[asInt(obj["id"])] = v
		}
		if p, _ := seen[e.r].(map[string]any); p == nil || p["url"] != url || len(p) != 3 {
			t.Errorf("一覧の写真のあるレシピの photo = %v", seen[e.r])
		}
		if v, ok := seen[other]; !ok || v != nil {
			t.Errorf("一覧の写真のないレシピの photo = %v、期待 null", v)
		}
	})
	t.Run("作成・編集の返事のレシピにも photo の欄（D12）", func(t *testing.T) {
		created := e.mustRecipe(t, e.o.access, validRecipe())
		if v, ok := created["photo"]; !ok || v != nil {
			t.Errorf("作成の返事の photo = %v（欄あり=%v）、期待 null", v, ok)
		}
		edited := e.mustPut(t, e.o.access, e.r, editBody(1, nil))
		if p, _ := edited["photo"].(map[string]any); p == nil || p["url"] != url {
			t.Errorf("編集の返事の photo = %v、期待 写真のまま %s（編集しても写真は消えない）", edited["photo"], url)
		}
	})
	t.Run("替える→新しい url・消す→null", func(t *testing.T) {
		url2, _, _ := e.putOK(t, e.o.access, e.r, phPNGReal(10, 10))
		if url2 == url || dig(map[string]any{"recipe": e.getRecipe(t, e.r)}, "recipe", "photo", "url") != url2 {
			t.Errorf("替えたあとの詳細の photo.url が新しくない")
		}
		assertStatus(t, e.del(e.o.access, e.r), 204)
		if v, ok := e.getRecipe(t, e.r)["photo"]; !ok || v != nil {
			t.Errorf("消したあとの詳細の photo = %v、期待 null", v)
		}
	})
	t.Run("戻した直後（行はあるが S3 に物がない）でも、詳細の photo は行のとおり", func(t *testing.T) {
		e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
		cur, _ := e.row(t, e.r)
		_ = os.Remove(filepath.Join(e.dir, filepath.FromSlash(cur.key)))
		if p, _ := e.getRecipe(t, e.r)["photo"].(map[string]any); p == nil || p["url"] != "/"+cur.key {
			t.Errorf("詳細の photo = %v", e.getRecipe(t, e.r)["photo"])
		}
	})
}

// 道具の確認（今も通る）：phKeys は並べ替えて返す
func TestPhotosFixtures_KeysSorted(t *testing.T) {
	got := phKeys(map[string][]byte{"b": nil, "a": nil, "c": nil})
	if !sort.StringsAreSorted(got) || len(got) != 3 {
		t.Errorf("phKeys = %v", got)
	}
}
