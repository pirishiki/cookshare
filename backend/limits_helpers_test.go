package main

// 作成数・DB の大きさの上限（第 2 段階のあと）の「落ちるテスト」が共通で使う道具。
// 決まりの本体は docs/api-design-limits.md（数・順番・返事・文言・数え方）、場面は docs/scenarios-limits.md（LM1〜LM42）。
// 本番のコードは使わず、HTTP 越し（NewHandler・newApp）と store.DB() の SQL だけで確かめる。
// 実装が作る名前（このテストが使うもの）：
//   limits.go の package 変数 maxRecipesPerUser・maxPostsPerHour・maxSignupsPerHour・maxDBBytes・dbUsedBytes（型 queryer）
//   表 post_log(user_id, created_at)、呼び出し回数 bcryptCalls（atomic.Int64）
// 数の変数の型（int か int64）にはよらない書き方にしてある（swapVar は型をそのまま受ける）。

import (
	"fmt"
	"net/http/httptest"
	"sort"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// 返事の文言（api-design-limits.md 3 節の表の detail。定数名を作らず、文字そのもので比べる）
// ---------------------------------------------------------------------------

const (
	limMsgStorageFull = "いま、保存の場所がいっぱいで、新しい登録・投稿を受け付けられません。運営が対応するまで、しばらくお待ちください"
	limMsgRecipeLimit = "1 人が持てるレシピは 200 件までです。いらないレシピを削除してから、もう一度投稿してください"
	limMsgPostRate    = "短い間に、たくさん投稿されました。1 時間に投稿できるのは 30 件までです。しばらくしてから、もう一度投稿してください"
	limMsgSignupRate  = "いま、登録が混み合っています。しばらくしてから、もう一度登録してください"
)

// retryNone は、Retry-After が付かないことを表す（storage_full・recipe_limit）。
const retryNone = -1

// ---------------------------------------------------------------------------
// 上限の差しかえ
// ---------------------------------------------------------------------------

// swapVar は、package 変数を v に差しかえ、テストの終わりに元へ戻す（t.Parallel は使わないので、ほかのテストには見えない）。
func swapVar[T any](t *testing.T, p *T, v T) {
	t.Helper()
	old := *p
	*p = v
	t.Cleanup(func() { *p = old })
}

// fakeStorage は、DB の大きさの測定（dbUsedBytes）を差しかえた状態。used を変えれば「いまの大きさ」が変わる。
// calls は、測定が呼ばれた回数（上限の確認が本当に測っているかを確かめるため。常に通る定数ですり抜けないように）。
type fakeStorage struct {
	used  atomic.Int64
	calls atomic.Int64
}

// newFakeStorage は、上限 max・いまの大きさ used に差しかえる。
func newFakeStorage(t *testing.T, max, used int64) *fakeStorage {
	t.Helper()
	fs := &fakeStorage{}
	fs.used.Store(used)
	swapVar(t, &maxDBBytes, max)
	swapVar(t, &dbUsedBytes, func(q queryer) (int64, error) {
		fs.calls.Add(1)
		return fs.used.Load(), nil
	})
	return fs
}

// ---------------------------------------------------------------------------
// 件数・準備
// ---------------------------------------------------------------------------

// limState は、「断ったときに何も増えない」ことを、前後で比べるための件数のまとめ。
type limState struct {
	recipes, postLog, keys, users int
}

func (e *testEnv) lim(t *testing.T) limState {
	t.Helper()
	return limState{
		recipes: e.count(t, "SELECT COUNT(*) FROM recipes"),
		postLog: e.count(t, "SELECT COUNT(*) FROM post_log"),
		keys:    e.count(t, "SELECT COUNT(*) FROM idempotency_keys"),
		users:   e.count(t, "SELECT COUNT(*) FROM users"),
	}
}

// plus は、s に r・p・k・u を足した件数（「保存できたときは増える」の側の期待を作る）。
func (s limState) plus(r, p, k, u int) limState {
	return limState{s.recipes + r, s.postLog + p, s.keys + k, s.users + u}
}

func (e *testEnv) recipesOf(t *testing.T, uid int64) int {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM recipes WHERE user_id = ?", uid)
}

func (e *testEnv) postLogOf(t *testing.T, uid int64) int {
	t.Helper()
	return e.count(t, "SELECT COUNT(*) FROM post_log WHERE user_id = ?", uid)
}

// fillRecipes は、uid のレシピを n 件、SQL で直接足す（API を通さないので post_log は増えない。L2 の「いま在る数」だけを作る）。
func (e *testEnv) fillRecipes(t *testing.T, uid int64, n int) {
	t.Helper()
	ts := formatTS(e.clock.Now())
	e.exec(t, `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ?)
		INSERT INTO recipes (user_id, title, created_at, updated_at) SELECT ?, 'filler' || n, ?, ? FROM c`, n, uid, ts, ts)
}

// fillPostLog は、uid の投稿の記録（post_log）を n 行、時刻 at で直接足す。
func (e *testEnv) fillPostLog(t *testing.T, uid int64, n int, at time.Time) {
	t.Helper()
	e.exec(t, `WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < ?)
		INSERT INTO post_log (user_id, created_at) SELECT ?, ? FROM c`, n, uid, formatTS(at))
}

// postN は、API を通して n 件投稿する（時計は進めない。1 件ごと 201 を確かめる）。作ったレシピの id を返す。
func (e *testEnv) postN(t *testing.T, token string, n int) []int64 {
	t.Helper()
	ids := make([]int64, 0, n)
	for i := 0; i < n; i++ {
		body := validRecipe()
		body["title"] = fmt.Sprintf("投稿%d", i+1)
		ids = append(ids, asInt(e.mustRecipe(t, token, body)["id"]))
	}
	return ids
}

// attempt は、新しい番号札で 1 件投稿する（結果は呼び出し側が確かめる）。
func (e *testEnv) attempt(token string) *httptest.ResponseRecorder {
	return e.postRecipe(token, validRecipe(), nextKey())
}

// relogin は、時計を大きく進めたあと（札は 15 分で切れる）に、同じ人でログインし直す。
func (e *testEnv) relogin(t *testing.T, s session) session {
	t.Helper()
	return e.loginSession(t, s)
}

// bigRecipe は、材料 30 行・手順 20 個・説明 1000 字の、1 件でいちばん大きい形のレシピ（約 40KB。LM26 で DB を大きくする）。
func bigRecipe(n int) map[string]any {
	ings := make([]map[string]any, 30)
	for i := range ings {
		ings[i] = ing(rep("あ", 50), rep("い", 30))
	}
	steps := make([]string, 20)
	for i := range steps {
		steps[i] = rep("う", 500)
	}
	return map[string]any{
		"title":          fmt.Sprintf("大きなレシピ%d", n),
		"description":    rep("え", 1000),
		"ingredients":    ings,
		"steps":          steps,
		"cookingMinutes": 30,
		"servings":       2,
	}
}

// ---------------------------------------------------------------------------
// 返事の確かめ
// ---------------------------------------------------------------------------

// assertLimit は、上限の 429 の返事（api-design-limits.md 3 節）を確かめる：
// 429・JSON・code と detail（表のとおり）・キーは code と detail だけ（fields なし）・Retry-After は retryAfter 秒（retryNone なら付かない）。
func assertLimit(t *testing.T, rec *httptest.ResponseRecorder, code, detail string, retryAfter int) {
	t.Helper()
	fields := assertErr(t, rec, 429, code)
	if fields != nil {
		t.Errorf("429 の返事に fields が付いている: %s", rec.Body.String())
	}
	if got := decodeMap(t, rec)["detail"]; got != detail {
		t.Errorf("detail = %v、期待 %q", got, detail)
	}
	vals := rec.Header().Values("Retry-After")
	if retryAfter == retryNone {
		if len(vals) != 0 {
			t.Errorf("Retry-After が付いている（%s は付けない）: %v", code, vals)
		}
		return
	}
	if len(vals) != 1 || vals[0] != strconv.Itoa(retryAfter) {
		t.Errorf("Retry-After = %v、期待 [%d]", vals, retryAfter)
	}
}

// statusCounts は、返事の状態番号ごとの数。
func statusCounts(recs []*httptest.ResponseRecorder) map[int]int {
	out := map[int]int{}
	for _, r := range recs {
		out[r.Code]++
	}
	return out
}

// pickStatus は、recs の中から、状態番号が code の最初の返事を返す（なければテストを止める）。
func pickStatus(t *testing.T, recs []*httptest.ResponseRecorder, code int) *httptest.ResponseRecorder {
	t.Helper()
	for _, r := range recs {
		if r.Code == code {
			return r
		}
	}
	codes := []int{}
	for _, r := range recs {
		codes = append(codes, r.Code)
	}
	sort.Ints(codes)
	t.Fatalf("状態番号 %d の返事がない（出た番号: %v）", code, codes)
	return nil
}

// ---------------------------------------------------------------------------
// 「同時」を重ねる合図
// ---------------------------------------------------------------------------

// limOverlap は、want 本の要求が、トランザクションの前（beforeTxHook）にそろうまで待たせる合図。
// 全員がそろったら、合図（チャネルを閉じる）でいっせいに先へ進める。sleep の時間には頼らない。
// 5 秒の上限は「そろわない作り（先頭で 1 本ずつにしている）でも固まらない」ための保険で、通常はそろった合図で抜ける。
type limOverlap struct {
	want int32
	n    atomic.Int32
	done chan struct{}
}

func newLimOverlap(want int) *limOverlap {
	return &limOverlap{want: int32(want), done: make(chan struct{})}
}

// arrive は、hook の中から呼ぶ。そろうまで待つ。
func (o *limOverlap) arrive() {
	if o.n.Add(1) == o.want {
		close(o.done)
	}
	select {
	case <-o.done:
	case <-time.After(5 * time.Second):
	}
}

// arrived は、hook に着いた本数。
func (o *limOverlap) arrived() int { return int(o.n.Load()) }
