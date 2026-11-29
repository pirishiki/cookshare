package main

// 3-4 の全マスの表（docs/scenarios-stage3.md の 4.1 節）を機械にしたテスト。
// 4 つの道ごとに、軸の値を全部掛け合わせて 1 マスずつ流し、「上から見て最初に当てはまる行」（下の規則の並び）の返事と DB の変わり方を確かめる。
// 規則の「番号・状態・code」は設計書の表と突き合わせる（TestSocialMatrix_RulesMatchDoc）。使われない行があっても落ちる。
// ありえない組み合わせは、設計書の「ありえない組み合わせ」に理由を書いたものだけを impossible で除く。

import (
	"fmt"
	"net/http/httptest"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
)

// 呼ぶ人
const (
	soNone     = "ログインなし"
	soBad      = "正しくない札"
	soSelf     = "本人・書く人"
	soOther    = "他人"
	soOwner    = "レシピの作者"
	soSelfOwns = "書いた人＝レシピの作者"
	// soGone は、本人（W）の札で送り、札の確認のあと・保存のトランザクションの前（差しこみ口）に本人が（手で）消された
	// （4-1 全体の見直しのサーバーの F7。決まりの本体は docs/api-design-stage3.md の 7 節の F8 と分かれ道 G7：どの道も 401）
	soGone = "本人・途中で消えた"
)

// 対象
const (
	stOK         = "ある"
	stMissing    = "ない"
	stGone       = "消えた"
	stDeleted    = "コメントを消した"
	stRecipeGone = "レシピごと消えた"
	stUnreadable = "番号として読めない"
)

type soRule[C any] struct {
	id     string
	status int
	code   string // 成功は "-"
	when   func(C) bool
}

// soFirst は、上から見て最初に当てはまる行を返す。どれにも当てはまらなければ落ちる
func soFirst[C any](t *testing.T, rules []soRule[C], c C, used map[string]int) soRule[C] {
	t.Helper()
	for _, r := range rules {
		if r.when(c) {
			used[r.id]++
			return r
		}
	}
	t.Fatalf("どの行にも当てはまらないマス：%+v", c)
	return soRule[C]{}
}

func soAllUsed[C any](t *testing.T, rules []soRule[C], used map[string]int) {
	t.Helper()
	for _, r := range rules {
		if used[r.id] == 0 {
			t.Errorf("どのマスも当てはまらない行があります：%s", r.id)
		}
	}
}

func soIDs[C any](rules []soRule[C]) []string {
	out := make([]string, len(rules))
	for i, r := range rules {
		out[i] = fmt.Sprintf("%s %d %s", r.id, r.status, r.code)
	}
	return out
}

// soDocRows は、設計書の表から「番号 状態 code」の行を、書いてある順に取り出す（prefix＋数字で始まる行だけ）
func soDocRows(doc, prefix string) []string {
	re := regexp.MustCompile(`(?m)^\| (` + regexp.QuoteMeta(prefix) + `[0-9]+) \|[^|\n]*\| ([0-9]{3}) \| ([a-z_]+|-) \|\r?$`)
	var out []string
	for _, m := range re.FindAllStringSubmatch(doc, -1) {
		out = append(out, m[1]+" "+m[2]+" "+m[3])
	}
	return out
}

func TestSocialMatrix_DocRowsParser(t *testing.T) {
	doc := "| FP1 | 条件 | 401 | unauthorized |\r\n| FP2 | 条件 | 204 | - |\n| CP1 | 条件 | 404 | not_found |\n" +
		"| FP3 | 状態の列がない | unauthorized |\n本文の FP4 | x | 200 | - |\n"
	if got, want := strings.Join(soDocRows(doc, "FP"), ","), "FP1 401 unauthorized,FP2 204 -"; got != want {
		t.Errorf("表の読み方がおかしい：%q、期待 %q", got, want)
	}
	if got := soDocRows(doc, "CL"); len(got) != 0 {
		t.Errorf("ない表から行が読めた：%v", got)
	}
}

func TestSocialMatrix_RulesMatchDoc(t *testing.T) {
	b, err := os.ReadFile("../docs/scenarios-stage3.md")
	if err != nil {
		t.Fatal(err)
	}
	for prefix, rules := range map[string][]string{
		"FP": soIDs(favRules), "CP": soIDs(postRules), "CD": soIDs(delRules), "CL": soIDs(listRules),
	} {
		if got, want := strings.Join(soDocRows(string(b), prefix), "\n"), strings.Join(rules, "\n"); got != want {
			t.Errorf("%s の表が設計書とテストで食いちがっています\n設計書:\n%s\nテスト:\n%s", prefix, got, want)
		}
	}
}

// callRawQuery は、httptest.NewRequest が受けつけない ? の値（%zz など）を、そのまま入れて送る
func (s *soWorld) callRawQuery(method, path, raw, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	req.URL.RawQuery = raw
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	s.h.ServeHTTP(rec, req)
	return rec
}

// soWorld は、O（レシピの作者）・W（書く人）・X（他人）がいる環境。上限は外してある
type soWorld struct {
	*ckEnv
	app  *App // 差しこみ口（beforeTxHook）を付ける
	w, x session
	wRow flUserRow // 「途中で消えた」のマスのあとに W を同じ番号・同じ札で戻す
}

func newSoWorld(t *testing.T) *soWorld {
	t.Helper()
	base, app := hookEnv(t)
	o := base.signup(t, 1)
	e := &ckEnv{testEnv: base, o: o, r: asInt(base.mustRecipe(t, o.access, validRecipe())["id"])}
	noRates(t)
	swapVar(t, &maxCommentsPerHour, 1<<30)
	s := &soWorld{ckEnv: e, app: app, w: e.signup(t, 2), x: e.signup(t, 3)}
	s.wRow = s.userRow(t, s.w.id)
	return s
}

// goneAt は、呼ぶ人が soGone のとき、差しこみ口 hook で W を消す。返す関数は、差しこみ口が呼ばれたかを確かめて
// （reached＝そのマスが差しこみ口まで進むはずか）、W を戻す。soGone でなければ何もしない
func (s *soWorld) goneAt(t *testing.T, actor, hook string) func(reached bool) {
	t.Helper()
	if actor != soGone {
		return func(bool) {}
	}
	var fired atomic.Bool
	s.app.beforeTxHook = func(op string) {
		if op == hook && fired.CompareAndSwap(false, true) {
			s.dropUser(t, s.w.id)
		}
	}
	return func(reached bool) {
		t.Helper()
		s.app.beforeTxHook = nil
		if fired.Load() != reached {
			t.Errorf("差しこみ口 %q が呼ばれた = %v、期待 %v（判定の順が表とちがう）", hook, fired.Load(), reached)
		}
		s.reviveUser(t, s.wRow)
	}
}

// userRows は、user の行の数（table の user_id の列で数える）
func (s *soWorld) userRows(t *testing.T, table string, user int64) int {
	t.Helper()
	return s.count(t, "SELECT COUNT(*) FROM "+table+" WHERE user_id = ?", user)
}

func (s *soWorld) who(actor string) (token string, user session) {
	switch actor {
	case soNone:
		return "", s.w
	case soBad:
		return "bad-token", s.w
	case soOther:
		return s.x.access, s.x
	case soOwner, soSelfOwns:
		return s.o.access, s.o
	}
	return s.w.access, s.w
}

func (s *soWorld) newRecipe(t *testing.T) int64 {
	t.Helper()
	return asInt(s.mustRecipe(t, s.o.access, validRecipe())["id"])
}

func (s *soWorld) removeRecipe(t *testing.T, id int64) {
	t.Helper()
	assertStatus(t, s.deleteRecipe(s.o.access, id), 204)
}

// wipe は、マスごとにまっさらにする（前のマスの行で、数える結果が変わらないように）
func (s *soWorld) wipe(t *testing.T) {
	t.Helper()
	for _, q := range []string{"DELETE FROM recipes", "DELETE FROM write_log", "DELETE FROM comment_keys", "DELETE FROM comments", "DELETE FROM favorites"} {
		s.exec(t, q)
	}
}

func (s *soWorld) comment(token string, recipe int64, body any, key string) *httptest.ResponseRecorder {
	target := fmt.Sprintf("/api/recipes/%d/comments", recipe)
	if key == "" {
		return s.call("POST", target, body, token)
	}
	return s.call("POST", target, body, token, "Idempotency-Key", key)
}

func (s *soWorld) mustComment(t *testing.T, token string, recipe int64, key string) int64 {
	t.Helper()
	return asInt(okMap(t, s.comment(token, recipe, map[string]any{"body": "前のコメント"}, key), 201)["id"])
}

// soCheck は、返事が行のとおりかを確かめる
func soCheck(t *testing.T, rec *httptest.ResponseRecorder, id string, status int, code string) {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("%s：状態 %d、期待 %d（%s）", id, rec.Code, status, rec.Body.String())
	}
	if code != "-" {
		assertErr(t, rec, status, code)
	}
}

// ---------------------------------------------------------------------------
// お気に入り
// ---------------------------------------------------------------------------

type favCell struct {
	event, actor, target string
	hasRow, atCap, full  bool
}

func favNoPerson(c favCell) bool { return c.actor == soNone || c.actor == soBad }
func favNoTarget(c favCell) bool {
	return c.target == stMissing || c.target == stGone || c.target == stUnreadable
}

var favRules = []soRule[favCell]{
	{"FP1", 401, "unauthorized", favNoPerson},
	// 番号は足した順（FP7 は 4-1 で足した）。上から見る順は、この並び（設計書の表も同じ並び）
	{"FP7", 401, "unauthorized", func(c favCell) bool { return c.actor == soGone && c.target != stUnreadable }},
	{"FP2", 404, "not_found", favNoTarget},
	{"FP3", 204, "-", func(c favCell) bool { return c.event == "DELETE" }},
	{"FP4", 204, "-", func(c favCell) bool { return c.hasRow }},
	{"FP5", 429, "collection_limit", func(c favCell) bool { return c.atCap }},
	{"FP6", 204, "-", func(c favCell) bool { return true }},
}

// favImpossible は、ありえないマスの理由（空ならありえる）。理由の頭の種類は impossible_kinds_test.go が確かめる
func favImpossible(c favCell) string {
	if c.hasRow && favNoPerson(c) {
		return "定義上ない：お気に入りの行は、ログインした人の行。ログインなし・正しくない札の呼ぶ人には、その人の行がない"
	}
	if c.hasRow && (c.target == stMissing || c.target == stUnreadable) {
		return "定義上ない：お気に入りの行は、あるレシピに付く。作られたことがない番号・番号として読めないものには、行がない（消えたレシピ×行ありは、行を付けてからレシピを消す形で流す）"
	}
	return ""
}

// favCells は、お気に入りの表の全部のマス（ありえないマスもふくむ）。道ごとの状態の一覧（impossible_kinds_test.go）も使う
func favCells() []favCell {
	var out []favCell
	bools := []bool{false, true}
	for _, ev := range []string{"PUT", "DELETE"} {
		for _, actor := range []string{soNone, soBad, soSelf, soOwner, soGone} {
			for _, target := range []string{stOK, stMissing, stGone, stUnreadable} {
				for _, hasRow := range bools {
					for _, atCap := range bools {
						for _, full := range bools {
							out = append(out, favCell{ev, actor, target, hasRow, atCap, full})
						}
					}
				}
			}
		}
	}
	return out
}

func TestSocialMatrix_Favorite(t *testing.T) {
	s := newSoWorld(t)
	used := map[string]int{}
	cells := 0
	for _, c := range favCells() {
		if favImpossible(c) != "" {
			continue
		}
		cells++
		t.Run(fmt.Sprintf("%s/%s/%s/行%v/上限%v/満杯%v", c.event, c.actor, c.target, c.hasRow, c.atCap, c.full), func(t *testing.T) {
			s.runFav(t, c, soFirst(t, favRules, c, used))
		})
	}
	soAllUsed(t, favRules, used)
	// 全部で 2×5×4×2×2×2＝320 マス。ありえないのは「行あり」のうち、人がいない（2 人×4 対象）と、人がいて対象がない・読めない
	// （本人・作者・途中で消えた本人の 3 人×2 対象）の 14 組 × 出来事 2 × 上限 2 × 満杯 2 ＝ 112
	if cells != 208 {
		t.Errorf("流したマス = %d、期待 208", cells)
	}
}

func (s *soWorld) runFav(t *testing.T, c favCell, want soRule[favCell]) {
	s.wipe(t)
	token, user := s.who(c.actor)
	filler := s.newRecipe(t)
	s.exec(t, "INSERT INTO favorites (user_id, recipe_id, created_at) VALUES (?, ?, ?)", user.id, filler, formatTS(s.clock.Now()))
	var recipe int64 = 999999
	if c.target == stOK || c.target == stGone {
		recipe = s.newRecipe(t)
		if c.hasRow {
			s.exec(t, "INSERT INTO favorites (user_id, recipe_id, created_at) VALUES (?, ?, ?)", user.id, recipe, "2026-11-01T00:00:00Z")
		}
		if c.target == stGone {
			s.removeRecipe(t, recipe)
		}
	}
	rows := func() int {
		return s.count(t, "SELECT COUNT(*) FROM favorites WHERE user_id = ? AND recipe_id = ?", user.id, recipe)
	}
	total := func() int { return s.count(t, "SELECT COUNT(*) FROM favorites") }
	beforeRows, beforeTotal := rows(), total()
	limit := 1000
	if c.atCap {
		limit = s.count(t, "SELECT COUNT(*) FROM favorites WHERE user_id = ?", user.id)
	}
	swapVar(t, &maxFavoritesPerUser, limit)
	if c.full {
		newFakeStorage(t, 100, 100)
	}
	id := strconv.FormatInt(recipe, 10)
	if c.target == stUnreadable {
		id = "abc"
	}
	hook := "favorite"
	if c.event == "DELETE" {
		hook = "favorite-delete"
	}
	done := s.goneAt(t, c.actor, hook)
	rec := s.call(c.event, "/api/recipes/"+id+"/favorite", nil, token)
	// 差しこみ口まで進むのは、途中で消えた本人で、番号が読めるとき（読めない番号は、差しこみ口の前の 404）
	reached := c.actor == soGone && c.target != stUnreadable
	if reached {
		// 消えた人の行は CASCADE で全部消え（このマスの行は全部 W の行）、この要求では何も書かない（外部キーの失敗の 500・黙った 204 にしない）
		if got := total(); got != 0 {
			t.Errorf("%s：消えた人のあとに favorites が %d 行", want.id, got)
		}
	}
	done(reached)
	soCheck(t, rec, want.id, want.status, want.code)
	if reached {
		return
	}
	if want.id == "FP5" {
		assertLimit(t, rec, "collection_limit", textFavoriteLimit, retryNone)
	}
	wantRows := beforeRows
	switch want.id {
	case "FP3":
		wantRows = 0
	case "FP6":
		wantRows = 1
	}
	if got := rows(); got != wantRows {
		t.Errorf("%s：対象の行 %d、期待 %d", want.id, got, wantRows)
	}
	if got := total(); got != beforeTotal-beforeRows+wantRows {
		t.Errorf("%s：関係のない行が変わった（全体 %d → %d）", want.id, beforeTotal, got)
	}
	if want.id == "FP4" {
		if got := s.queryString(t, "SELECT created_at FROM favorites WHERE user_id = ? AND recipe_id = ?", user.id, recipe); got != "2026-11-01T00:00:00Z" {
			t.Errorf("2 回目の PUT で付けた日時が変わった：%s", got)
		}
	}
}

// ---------------------------------------------------------------------------
// コメントを書く
// ---------------------------------------------------------------------------

const (
	keyNone       = "札なし"
	keyNew        = "新しい札"
	keyBad        = "形がまちがい"
	keyDone       = "済みでコメントがある"
	keyDeleted    = "済みでコメントを消した"
	keyRecipeGone = "済みでレシピごと消えた"
	keyElsewhere  = "済みで別のレシピ"

	bodyOK        = "正しい"
	bodyWrong     = "まちがい"
	bodyNotObject = "オブジェクトでない"
)

type postCell struct {
	actor, key, target, body string
	full, atCap, atRate      bool
}

var postRules = []soRule[postCell]{
	{"CP1", 404, "not_found", func(c postCell) bool { return c.target == stUnreadable }},
	{"CP2", 401, "unauthorized", func(c postCell) bool { return c.actor == soNone || c.actor == soBad }},
	{"CP3", 400, "invalid", func(c postCell) bool { return c.key == keyBad }},
	{"CP4", 200, "-", func(c postCell) bool { return c.key == keyDone }},
	{"CP5", 404, "not_found", func(c postCell) bool { return c.key == keyDeleted || c.key == keyRecipeGone }},
	{"CP6", 409, "conflict", func(c postCell) bool { return c.key == keyElsewhere }},
	{"CP7", 400, "invalid", func(c postCell) bool { return c.body == bodyNotObject }},
	{"CP8", 400, "invalid", func(c postCell) bool { return c.body == bodyWrong }},
	// 番号は足した順（CP14 は 4-1 で足した）。番号札・本文の確かめ（CP3〜CP8）は差しこみ口の前なので、そちらが先に返る
	{"CP14", 401, "unauthorized", func(c postCell) bool { return c.actor == soGone }},
	{"CP9", 404, "not_found", func(c postCell) bool { return c.target == stMissing || c.target == stGone }},
	{"CP10", 429, "storage_full", func(c postCell) bool { return c.full }},
	{"CP11", 429, "collection_limit", func(c postCell) bool { return c.atCap }},
	{"CP12", 429, "write_rate", func(c postCell) bool { return c.atRate }},
	{"CP13", 201, "-", func(c postCell) bool { return true }},
}

// postImpossible は、ありえないマスの理由（空ならありえる）
func postImpossible(c postCell) string {
	// 消した・レシピごと消えた番号札は、どの宛先にも送れる（前のコメントを書いたレシピと、宛先は別の軸）
	if c.key == keyDone && c.target != stOK {
		return "定義上ない：「済みでコメントがある」の札は、宛先のレシピにそのコメントがある形。宛先がない・消えた・読めないときの同じ札は、「済みで別のレシピ」「レシピごと消えた」の札の値で流す"
	}
	if c.atCap && c.target != stOK {
		return "定義上ない：上限は宛先のレシピのコメントの数。宛先のレシピがない・消えた・読めないときは、数えるコメントがなく、上限に達した状態を作れない"
	}
	return ""
}

// postCells は、書くの表の全部のマス（ありえないマスもふくむ）
func postCells() []postCell {
	var out []postCell
	bools := []bool{false, true}
	for _, actor := range []string{soNone, soBad, soSelf, soOwner, soGone} {
		for _, key := range []string{keyNone, keyNew, keyBad, keyDone, keyDeleted, keyRecipeGone, keyElsewhere} {
			for _, target := range []string{stOK, stMissing, stGone, stUnreadable} {
				for _, body := range []string{bodyOK, bodyWrong, bodyNotObject} {
					for _, full := range bools {
						for _, atCap := range bools {
							for _, atRate := range bools {
								out = append(out, postCell{actor, key, target, body, full, atCap, atRate})
							}
						}
					}
				}
			}
		}
	}
	return out
}

func TestSocialMatrix_CommentPost(t *testing.T) {
	s := newSoWorld(t)
	used := map[string]int{}
	cells := 0
	for _, c := range postCells() {
		if postImpossible(c) != "" {
			continue
		}
		cells++
		t.Run(fmt.Sprintf("%s/%s/%s/%s/満杯%v/上限%v/速さ%v", c.actor, c.key, c.target, c.body, c.full, c.atCap, c.atRate), func(t *testing.T) {
			s.runPost(t, c, soFirst(t, postRules, c, used))
		})
	}
	soAllUsed(t, postRules, used)
	// （番号札, 対象）で行けるのは、「済みでコメントがある」の 1 組と、ほかの 6 種の各 4 組 ＝ 25 組。
	// 「上限」の軸は対象が「ある」の 7 組（番号札の 7 種）だけ 2 通り（25＋7＝32）。32 × 呼ぶ人 5 × 本文 3 × 満杯 2 × 速さ 2 ＝ 1920
	if cells != 1920 {
		t.Errorf("流したマス = %d、期待 1920", cells)
	}
}

func (s *soWorld) runPost(t *testing.T, c postCell, want soRule[postCell]) {
	s.wipe(t)
	token, user := s.who(c.actor)
	k := nextKey()
	var recipe int64 = 999999
	var prev int64
	if c.target == stOK || c.target == stGone {
		recipe = s.newRecipe(t)
		s.mustComment(t, s.x.access, recipe, nextKey()) // ほかの人のコメントが 1 件（巻き込まれないこと・数える相手）
		if c.key == keyDone {
			prev = s.mustComment(t, user.access, recipe, k)
		}
	}
	// 消した・レシピごと消えた番号札：前のコメントは、宛先があれば宛先に（なければ別のレシピに）書いてから消す
	if c.key == keyDeleted || c.key == keyRecipeGone {
		origin := recipe
		if c.target == stMissing || c.target == stUnreadable || (c.key == keyRecipeGone && c.target == stOK) {
			origin = s.newRecipe(t)
		}
		old := s.mustComment(t, user.access, origin, k)
		if c.key == keyDeleted {
			assertStatus(t, s.call("DELETE", fmt.Sprintf("/api/comments/%d", old), nil, user.access), 204)
		} else if origin != recipe {
			s.removeRecipe(t, origin)
		}
		// origin が宛先そのもの（対象が「消えた」）なら、このあとの宛先の削除でコメントも消える
	}
	if c.key == keyElsewhere {
		s.mustComment(t, user.access, s.newRecipe(t), k)
	}
	if c.target == stGone {
		s.removeRecipe(t, recipe)
	}
	// 速さの数え先が 0 件にならないように、呼ぶ人の write_log を 1 行足す
	s.exec(t, "INSERT INTO write_log (user_id, kind, created_at) VALUES (?, 'comment', ?)", user.id, formatTS(s.clock.Now()))

	capLimit, rateLimit := 1000, 1<<30
	if c.atCap {
		capLimit = s.count(t, "SELECT COUNT(*) FROM comments WHERE recipe_id = ?", recipe)
	}
	if c.atRate {
		rateLimit = s.count(t, "SELECT COUNT(*) FROM write_log WHERE user_id = ? AND kind = 'comment'", user.id)
	}
	swapVar(t, &maxCommentsPerRecipe, capLimit)
	swapVar(t, &maxCommentsPerHour, rateLimit)
	if c.full {
		newFakeStorage(t, 100, 100)
	}

	sendKey := k
	switch c.key {
	case keyNone:
		sendKey = ""
	case keyBad:
		sendKey = strings.Repeat("a", 256)
	}
	var body any = map[string]any{"body": "おいしそうです"}
	switch c.body {
	case bodyWrong:
		body = map[string]any{"body": "　 "}
	case bodyNotObject:
		body = `["おいしそうです"]`
	}
	snap := func() [3]int {
		return [3]int{s.count(t, "SELECT COUNT(*) FROM comments"), s.count(t, "SELECT COUNT(*) FROM write_log"), s.count(t, "SELECT COUNT(*) FROM comment_keys")}
	}
	before := snap()
	id := strconv.FormatInt(recipe, 10)
	if c.target == stUnreadable {
		id = "abc"
	}
	// 途中で消えた本人のマス：本人以外の行と、本人の write_log（外部キーがなく、消えても残る）の数を控える
	others := func() [3]int {
		return [3]int{s.count(t, "SELECT COUNT(*) FROM comments WHERE user_id != ?", user.id), s.count(t, "SELECT COUNT(*) FROM write_log WHERE user_id != ?", user.id), s.count(t, "SELECT COUNT(*) FROM comment_keys WHERE user_id != ?", user.id)}
	}
	beforeOthers, beforeOwnLog := others(), s.userRows(t, "write_log", user.id)
	done := s.goneAt(t, c.actor, "comment")
	var rec *httptest.ResponseRecorder
	if sendKey == "" {
		rec = s.call("POST", "/api/recipes/"+id+"/comments", body, token)
	} else {
		rec = s.call("POST", "/api/recipes/"+id+"/comments", body, token, "Idempotency-Key", sendKey)
	}
	if want.id == "CP14" {
		// 消えた人のコメント・番号札は CASCADE で消え、この要求では何も書かない（write_log も増えない）。ほかの人の行は変わらない
		if got := [2]int{s.userRows(t, "comments", user.id), s.userRows(t, "comment_keys", user.id)}; got != [2]int{} {
			t.Errorf("CP14：消えた人のコメント・番号札が残った %v", got)
		}
		if got := s.userRows(t, "write_log", user.id); got != beforeOwnLog {
			t.Errorf("CP14：消えた人の write_log %d → %d", beforeOwnLog, got)
		}
		if got := others(); got != beforeOthers {
			t.Errorf("CP14：ほかの人の行が変わった %v → %v", beforeOthers, got)
		}
	}
	done(want.id == "CP14")
	soCheck(t, rec, want.id, want.status, want.code)
	if want.id == "CP14" {
		return
	}

	wantSnap := before
	switch want.id {
	case "CP3":
		assertFieldErr(t, rec, "idempotencyKey", "")
	case "CP4":
		if got := asInt(okMap(t, rec, 200)["id"]); got != prev {
			t.Errorf("200 の id = %d、期待 %d（最初のコメント）", got, prev)
		}
	case "CP7":
		if f := assertErr(t, rec, 400, "invalid"); len(f) != 0 {
			t.Errorf("オブジェクトでない本文なのに fields がある：%v", f)
		}
	case "CP8":
		assertFieldErr(t, rec, "body", textCommentEmpty)
	case "CP10":
		assertLimit(t, rec, "storage_full", limMsgStorageFull, retryNone)
	case "CP11":
		assertLimit(t, rec, "collection_limit", textCommentLimit, retryNone)
	case "CP12":
		assertLimit(t, rec, "write_rate", textCommentRate, 3600)
	case "CP13":
		wantSnap[0]++
		wantSnap[1]++
		if sendKey != "" {
			wantSnap[2]++
		}
	}
	if got := snap(); got != wantSnap {
		t.Errorf("%s：DB（コメント・write_log・番号札の行）= %v、期待 %v", want.id, got, wantSnap)
	}
}

// ---------------------------------------------------------------------------
// コメントを消す
// ---------------------------------------------------------------------------

type delCell struct {
	actor, target string
	full          bool
}

var delRules = []soRule[delCell]{
	{"CD1", 404, "not_found", func(c delCell) bool { return c.target == stUnreadable }},
	{"CD2", 401, "unauthorized", func(c delCell) bool { return c.actor == soNone || c.actor == soBad }},
	// 番号は足した順（CD6 は 4-1 で足した）。消えた人のコメントは一緒に消えていて 404 に見えるので、その前に 401
	{"CD6", 401, "unauthorized", func(c delCell) bool { return c.actor == soGone }},
	{"CD3", 404, "not_found", func(c delCell) bool { return c.target != stOK }},
	{"CD4", 403, "forbidden", func(c delCell) bool { return c.actor == soOther || c.actor == soOwner }},
	{"CD5", 204, "-", func(c delCell) bool { return true }},
}

// delCells は、消すの表の全部のマス（ありえないマスはない）
func delCells() []delCell {
	var out []delCell
	for _, actor := range []string{soNone, soBad, soSelf, soOther, soOwner, soSelfOwns, soGone} {
		for _, target := range []string{stOK, stMissing, stDeleted, stRecipeGone, stUnreadable} {
			for _, full := range []bool{false, true} {
				out = append(out, delCell{actor, target, full})
			}
		}
	}
	return out
}

func TestSocialMatrix_CommentDelete(t *testing.T) {
	s := newSoWorld(t)
	used := map[string]int{}
	for _, c := range delCells() {
		t.Run(fmt.Sprintf("%s/%s/満杯%v", c.actor, c.target, c.full), func(t *testing.T) {
			s.runDel(t, c, soFirst(t, delRules, c, used))
		})
	}
	soAllUsed(t, delRules, used)
}

func (s *soWorld) runDel(t *testing.T, c delCell, want soRule[delCell]) {
	s.wipe(t)
	token, _ := s.who(c.actor)
	author := s.w
	if c.actor == soSelfOwns {
		author = s.o
	}
	recipe := s.newRecipe(t)
	other := s.newRecipe(t)
	keep := s.mustComment(t, s.x.access, other, nextKey())
	id := s.mustComment(t, author.access, recipe, nextKey())
	switch c.target {
	case stDeleted:
		assertStatus(t, s.call("DELETE", fmt.Sprintf("/api/comments/%d", id), nil, author.access), 204)
	case stRecipeGone:
		s.removeRecipe(t, recipe)
	}
	path := fmt.Sprintf("/api/comments/%d", id)
	switch c.target {
	case stMissing:
		path = "/api/comments/999999"
	case stUnreadable:
		path = "/api/comments/abc"
	}
	if c.full {
		newFakeStorage(t, 100, 100)
		swapVar(t, &maxCommentsPerRecipe, 0)
		swapVar(t, &maxCommentsPerHour, 0)
	}
	n, logs, keys := s.count(t, "SELECT COUNT(*) FROM comments"), s.count(t, "SELECT COUNT(*) FROM write_log"), s.count(t, "SELECT COUNT(*) FROM comment_keys")
	otherComments := s.count(t, "SELECT COUNT(*) FROM comments WHERE user_id != ?", s.w.id)
	done := s.goneAt(t, c.actor, "comment-delete")
	rec := s.call("DELETE", path, nil, token)
	if want.id == "CD6" {
		// 消えた本人（＝コメントを書いた人）のコメントは CASCADE で消える。ほかの人のコメントは残る
		if got := s.userRows(t, "comments", s.w.id); got != 0 {
			t.Errorf("CD6：消えた人のコメントが %d 件残った", got)
		}
		if got := s.count(t, "SELECT COUNT(*) FROM comments WHERE user_id != ?", s.w.id); got != otherComments {
			t.Errorf("CD6：ほかの人のコメント %d → %d", otherComments, got)
		}
	}
	done(want.id == "CD6")
	soCheck(t, rec, want.id, want.status, want.code)
	if want.id == "CD6" {
		return
	}
	if want.id == "CD4" {
		if d := okMap(t, rec, 403)["detail"]; d != textCommentOther {
			t.Errorf("detail = %v、期待 %s", d, textCommentOther)
		}
	}
	wantN := n
	if want.id == "CD5" {
		wantN = n - 1
		if s.count(t, "SELECT COUNT(*) FROM comments WHERE id = ?", id) != 0 {
			t.Errorf("消したはずのコメントが残った")
		}
	}
	if got := s.count(t, "SELECT COUNT(*) FROM comments"); got != wantN {
		t.Errorf("%s：コメントの数 %d、期待 %d", want.id, got, wantN)
	}
	if s.count(t, "SELECT COUNT(*) FROM comments WHERE id = ?", keep) != 1 {
		t.Errorf("関係のないコメントが消えた")
	}
	if s.count(t, "SELECT COUNT(*) FROM write_log") != logs || s.count(t, "SELECT COUNT(*) FROM comment_keys") != keys {
		t.Errorf("消す道で write_log か comment_keys が変わった")
	}
}

// ---------------------------------------------------------------------------
// コメントを読む
// ---------------------------------------------------------------------------

const (
	beforeNone      = "なし"
	beforeOK        = "正しい"
	beforeWrong     = "形がまちがい"
	beforeUnparsing = "URL として読めない"
)

type listCell struct{ actor, target, before string }

var listRules = []soRule[listCell]{
	{"CL1", 404, "not_found", func(c listCell) bool { return c.target == stUnreadable }},
	{"CL2", 401, "unauthorized", func(c listCell) bool { return c.actor == soBad }},
	{"CL3", 400, "invalid", func(c listCell) bool { return c.before == beforeUnparsing }},
	{"CL4", 400, "invalid", func(c listCell) bool { return c.before == beforeWrong }},
	{"CL5", 404, "not_found", func(c listCell) bool { return c.target != stOK }},
	{"CL6", 200, "-", func(c listCell) bool { return true }},
}

func TestSocialMatrix_CommentList(t *testing.T) {
	s := newSoWorld(t)
	used := map[string]int{}
	queries := map[string]string{beforeNone: "", beforeOK: "?before=999999999", beforeWrong: "?before=abc", beforeUnparsing: "?before=%zz"}
	for _, c := range listCells() {
		t.Run(fmt.Sprintf("%s/%s/%s", c.actor, c.target, c.before), func(t *testing.T) {
			want := soFirst(t, listRules, c, used)
			s.wipe(t)
			token, _ := s.who(c.actor)
			recipe := s.newRecipe(t)
			cid := s.mustComment(t, s.w.access, recipe, nextKey())
			if c.target == stGone {
				s.removeRecipe(t, recipe)
			}
			id := strconv.FormatInt(recipe, 10)
			switch c.target {
			case stMissing:
				id = "999999"
			case stUnreadable:
				id = "abc"
			}
			req := s.call("GET", "/api/recipes/"+id+"/comments", nil, token)
			if q := queries[c.before]; q != "" {
				// %zz は httptest.NewRequest が URL として受けつけないので、RawQuery に直接入れる
				req = s.callRawQuery("GET", "/api/recipes/"+id+"/comments", strings.TrimPrefix(q, "?"), token)
			}
			soCheck(t, req, want.id, want.status, want.code)
			switch want.id {
			case "CL3":
				if f := assertErr(t, req, 400, "invalid"); len(f) != 0 {
					t.Errorf("URL として読めないのに fields がある：%v", f)
				}
			case "CL4":
				assertFieldErr(t, req, "before", "")
			case "CL6":
				items, next := tipListOf(t, req)
				if len(items) != 1 || asInt(items[0]["id"]) != cid || next != nil {
					t.Fatalf("一覧 = %v・next %v、期待 1 件（id %d）・next null", items, next, cid)
				}
				if got, wantMine := items[0]["mine"], c.actor == soSelf; got != wantMine {
					t.Errorf("mine = %v、期待 %v", got, wantMine)
				}
			}
		})
	}
	soAllUsed(t, listRules, used)
}

// listCells は、一覧の表の全部のマス（ありえないマスはない）
func listCells() []listCell {
	var out []listCell
	for _, actor := range []string{soNone, soBad, soSelf, soOther} {
		for _, target := range []string{stOK, stMissing, stGone, stUnreadable} {
			for _, before := range []string{beforeNone, beforeOK, beforeWrong, beforeUnparsing} {
				out = append(out, listCell{actor, target, before})
			}
		}
	}
	return out
}
