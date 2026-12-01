package main

// 3-6 の全マスの表（docs/scenarios-stage3.md の 5.1 節）を機械にしたテスト。
//   FO：付ける・外す（PUT・DELETE /api/users/{id}/follow）。軸 7 つで 640 マス。
//   FX：途中の割り込み（PUT・DELETE × 割り込み 5 通り × A→B の行〔なし・あり〕＝20 マス）
//   FU：ユーザーを読む（GET /api/users/{id}）。FR：人の一覧（/followers・/following）
// FO は social_matrix_test.go と同じ作り：軸の値を全部掛け合わせて 1 マスずつ流し、「上から見て最初に当てはまる行」（下の規則の並び）の返事と
// DB の変わり方を確かめる。規則の「番号・状態・code」は設計書の表と突き合わせる（TestFollowMatrix_RulesMatchDoc）。使われない行・どの行にも当たらないマスは落ちる。
// ありえない組み合わせは、foImpossible だけで除く（理由の頭は種類「定義上ない」。impossible_kinds_test.go の serverExclusionFuncs に登録してある）。
// 数は「ちょうど」で縛る（流すマス・除くマス・理由ごとの数）。本番のコードの名前は使わない（HTTP・SQL だけ）。
// 「状態を持つ」か：はい（同時の付け外し・500 人の数え・途中で消える人。割り込みは FX、同時は follow_test.go の FL1・FL12・FL13）。

import (
	"fmt"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
)

// 呼ぶ人・対象（soNone・soBad・stUnreadable は social_matrix_test.go と同じ値）
const (
	foActorGone = "消えた人の札"
	foActorSelf = "本人"

	foTOther   = "他人"
	foTSelf    = "自分自身"
	foTMissing = "ない番号"
	foTGone    = "消えた人"
)

type foCell struct {
	event, actor, target string
	ab, ba, atCap, full  bool
}

var foRules = []soRule[foCell]{
	{"FO1", 404, "not_found", func(c foCell) bool { return c.target == stUnreadable }},
	{"FO2", 401, "unauthorized", func(c foCell) bool { return c.actor == soNone || c.actor == soBad || c.actor == foActorGone }},
	{"FO3", 404, "not_found", func(c foCell) bool { return c.target == foTMissing || c.target == foTGone }},
	{"FO4", 400, "invalid", func(c foCell) bool { return c.target == foTSelf }},
	{"FO5", 204, "-", func(c foCell) bool { return c.event == "DELETE" }},
	{"FO6", 204, "-", func(c foCell) bool { return c.event == "PUT" && c.ab }},
	{"FO7", 429, "collection_limit", func(c foCell) bool { return c.event == "PUT" && c.atCap }},
	{"FO8", 204, "-", func(c foCell) bool { return c.event == "PUT" }},
}

const (
	foWhySelf    = "定義上ない：フォローの行は、データベースの CHECK（follower_id <> followee_id）で、自分自身との間には作れない。対象が自分自身のときは A→B も B→A も A→A のことなので、行があるマスは状態を作れない"
	foWhyMissing = "定義上ない：フォローの行は、2 人とも実在の利用者の間にだけある（外部キー）。ない番号の利用者との間の行（A→B・B→A）があるマスは、状態を作れない"
	foWhyUnread  = "定義上ない：番号として読めない id は利用者の番号ではなく、その id との間の行（A→B・B→A）があるマスは、状態を作れない"
)

// foImpossible は、ありえないマスの理由（空ならありえる）。理由の頭の種類は impossible_kinds_test.go が確かめる。
// 設計書の 5.1 節が除くと書いたのは「自分自身 × A→B の行あり」と「ない番号・読めない番号 × 行あり」。
// 「自分自身 × B→A の行だけあり」も、A→A の行で、同じ CHECK で作れないので、同じ理由で除く（設計書は A→B しか書いていない。報告に書いた食いちがい）
func foImpossible(c foCell) string {
	if !c.ab && !c.ba {
		return ""
	}
	switch c.target {
	case foTSelf:
		return foWhySelf
	case foTMissing:
		return foWhyMissing
	case stUnreadable:
		return foWhyUnread
	}
	return ""
}

// foCells は、FO の全部のマス（ありえないマスもふくむ）。順は 出来事・呼ぶ人・対象・A→B・B→A・持てる数・DB
func foCells() []foCell {
	var out []foCell
	bools := []bool{false, true}
	for _, ev := range []string{"PUT", "DELETE"} {
		for _, actor := range []string{soNone, soBad, foActorGone, foActorSelf} {
			for _, target := range []string{foTOther, foTSelf, foTMissing, foTGone, stUnreadable} {
				for _, ab := range bools {
					for _, ba := range bools {
						for _, atCap := range bools {
							for _, full := range bools {
								out = append(out, foCell{ev, actor, target, ab, ba, atCap, full})
							}
						}
					}
				}
			}
		}
	}
	return out
}

// ---------------------------------------------------------------------------
// 設計書との突き合わせ
// ---------------------------------------------------------------------------

// foDocRows は、設計書の FO の表から「行 状態 code」を、書いてある順に取り出す。code は、期待の欄の最初の `…`（なければ -）
func foDocRows(doc string) []string {
	re := regexp.MustCompile("(?m)^\\| (FO[0-9]+) \\|[^|\\n]*\\| *([0-9]{3})([^|\\n]*)\\|\\r?$")
	code := regexp.MustCompile("`([a-z_]+)`")
	var out []string
	for _, m := range re.FindAllStringSubmatch(doc, -1) {
		c := "-"
		if cm := code.FindStringSubmatch(m[3]); cm != nil {
			c = cm[1]
		}
		out = append(out, m[1]+" "+m[2]+" "+c)
	}
	return out
}

// foInlineRows は、設計書の 1 行に「FU1 … → 404／FU2 … → 405…」と並べた書き方から「行 状態」を取り出す（prefix は FU か FR）
func foInlineRows(doc, prefix string) []string {
	var out []string
	re := regexp.MustCompile("(" + prefix + "[0-9]+) [^→／\\n]*→ ([0-9]{3})")
	for _, ln := range strings.Split(doc, "\n") {
		if !strings.Contains(ln, "**"+prefix+"：") {
			continue
		}
		for _, m := range re.FindAllStringSubmatch(ln, -1) {
			out = append(out, m[1]+" "+m[2])
		}
	}
	return out
}

func TestFollowMatrix_DocParsersAndBadExamples(t *testing.T) {
	doc := "| FO1 | 条件 | 404 |\r\n| FO4 | 条件 | 400 `invalid`（`fields` なし） |\n| FO5 | 条件 | 204。行がなくなる |\n| FO6 | 列が足りない |\n本文の FO9 | x | 200 |\n" +
		"**FU：x**：FU1 番号 → 404／FU2 `GET` 以外 → 405・`Allow: GET`／FU3 札 → 401。\n別の行 FU9 → 200\n"
	if got, want := strings.Join(foDocRows(doc), ","), "FO1 404 -,FO4 400 invalid,FO5 204 -"; got != want {
		t.Errorf("FO の表の読み方がおかしい：%q、期待 %q", got, want)
	}
	if got, want := strings.Join(foInlineRows(doc, "FU"), ","), "FU1 404,FU2 405,FU3 401"; got != want {
		t.Errorf("FU の行の読み方がおかしい：%q、期待 %q", got, want)
	}
	if got := foInlineRows(doc, "FR"); len(got) != 0 {
		t.Errorf("ない表から行が読めた：%v", got)
	}
}

func readScenarios(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../docs/scenarios-stage3.md")
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func flStatuses[C any](rules []soRule[C]) []string {
	out := make([]string, len(rules))
	for i, r := range rules {
		out[i] = fmt.Sprintf("%s %d", r.id, r.status)
	}
	return out
}

func TestFollowMatrix_RulesMatchDoc(t *testing.T) {
	doc := readScenarios(t)
	// FO：行・状態は全部、code は設計書が書いている行だけ（書いてある code とテストの code が同じ）
	got := foDocRows(doc)
	if len(got) != len(foRules) {
		t.Fatalf("設計書の FO の行 %d 個、テストの規則 %d 個（%v）", len(got), len(foRules), got)
	}
	for i, r := range foRules {
		f := strings.Fields(got[i])
		if f[0] != r.id || f[1] != fmt.Sprint(r.status) || (f[2] != "-" && f[2] != r.code) {
			t.Errorf("FO の %d 行目が設計書とテストで食いちがっています\n設計書: %s\nテスト: %s %d %s", i+1, got[i], r.id, r.status, r.code)
		}
	}
	if !strings.Contains(doc, "軸は 7 つで 640 マス") {
		t.Errorf("設計書に「軸は 7 つで 640 マス」がありません（表の数が変わったなら、foCells と設計書を揃える）")
	}
	if got, want := strings.Join(foInlineRows(doc, "FU"), "\n"), strings.Join(flStatuses(fuRules), "\n"); got != want {
		t.Errorf("FU が設計書とテストで食いちがっています\n設計書:\n%s\nテスト:\n%s", got, want)
	}
	if got, want := strings.Join(foInlineRows(doc, "FR"), "\n"), strings.Join(flStatuses(frRules), "\n"); got != want {
		t.Errorf("FR が設計書とテストで食いちがっています\n設計書:\n%s\nテスト:\n%s", got, want)
	}
}

// ---------------------------------------------------------------------------
// FO：付ける・外す
// ---------------------------------------------------------------------------

// foWorld は、A（呼ぶ人）・B（他人）・C・G（札を持ったまま消える人）・X（対象として消える人）と、500 人のフォロー先の人（fillers）がいる環境
type foWorld struct {
	*flEnv
	g, x    session
	rows    []flUserRow // 毎回の最初に戻す人（A・B・G・X）
	fillers []int64
}

func newFoWorld(t *testing.T) *foWorld {
	t.Helper()
	e := newFlEnv(t)
	w := &foWorld{flEnv: e, g: e.signup(t, 4), x: e.signup(t, 5)}
	for _, id := range []int64{e.a.id, e.b.id, w.g.id, w.x.id} {
		w.rows = append(w.rows, e.userRow(t, id))
	}
	w.fillers = newUsersOn(t, e.testEnv, flMaxFollows)
	return w
}

// reset は、マスごとに、follows を空にして、消えた人を戻す
func (w *foWorld) reset(t *testing.T) {
	t.Helper()
	w.app.beforeTxHook = nil
	// 表 follows がまだ無いときは、空にする文だけを飛ばす（表がなければ空にするものもない）。行を足す準備のところで、「表がない」と言って止まる。
	// 行を足さないマスは、そのまま要求まで進み、返事（404 など）が期待とちがうことで落ちる
	if w.count(t, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'follows'") == 1 {
		w.exec(t, "DELETE FROM follows")
	}
	for _, u := range w.rows {
		w.reviveUser(t, u)
	}
}

func TestFollowMatrix_FO(t *testing.T) {
	w := newFoWorld(t)
	used := map[string]int{}
	cells, ran := 0, 0
	why := map[string]int{}
	for _, c := range foCells() {
		cells++
		if r := foImpossible(c); r != "" {
			why[r]++
			continue
		}
		ran++
		t.Run(fmt.Sprintf("%s/%s/%s/AB%v/BA%v/上限%v/満杯%v", c.event, c.actor, c.target, c.ab, c.ba, c.atCap, c.full), func(t *testing.T) {
			w.runFO(t, c, soFirst(t, foRules, c, used))
		})
	}
	soAllUsed(t, foRules, used)
	// 全部で 2×4×5×2×2×2×2＝640 マス。除くのは、行があるマス（A→B か B→A か両方＝3 通り）のうち、
	// 自分自身・ない番号・読めない番号の 3 対象 ×（出来事 2 × 呼ぶ人 4 × 行 3 × 持てる数 2 × DB 2＝96）＝288。流すのは 352
	if cells != 640 {
		t.Errorf("全部のマス = %d、期待 640", cells)
	}
	if ran != 352 {
		t.Errorf("流したマス = %d、期待 352", ran)
	}
	for _, r := range []string{foWhySelf, foWhyMissing, foWhyUnread} {
		if why[r] != 96 {
			t.Errorf("除いたマスの数（%.30s…）= %d、期待 96", r, why[r])
		}
	}
	if len(why) != 3 {
		t.Errorf("除く理由が %d 種類、期待 3 種類", len(why))
	}
}

func (w *foWorld) runFO(t *testing.T, c foCell, want soRule[foCell]) {
	w.reset(t)
	owner, token := w.a.id, w.a.access
	switch c.actor {
	case soNone:
		token = ""
	case soBad:
		token = "bad-token"
	case foActorGone:
		owner, token = w.g.id, w.g.access
	}
	var tid int64
	path := "abc"
	switch c.target {
	case foTOther:
		tid = w.b.id
	case foTSelf:
		tid = owner
	case foTMissing:
		tid = 999999
	case foTGone:
		tid = w.x.id
	}
	if c.target != stUnreadable {
		path = fmt.Sprint(tid)
	}
	const seeded = "2026-11-01T00:00:00Z"
	if c.ab {
		w.seedFollow(t, owner, tid, seeded)
	}
	if c.ba {
		w.seedFollow(t, tid, owner, "2026-11-02T00:00:00Z")
	}
	if c.atCap { // 呼ぶ人のフォローが 500 人ちょうど（A→B があれば、それも数えて）
		n := flMaxFollows
		if c.ab {
			n--
		}
		seedRange(t, w.testEnv, owner, w.fillers[:n], seeded)
	}
	// 消えた人：行を作ってから消す（外部キーで、その人の行も一緒に消える）
	if c.target == foTGone {
		w.dropUser(t, w.x.id)
	}
	if c.actor == foActorGone {
		w.dropUser(t, w.g.id)
	}
	if c.full {
		newFakeStorage(t, 100, 100)
	}
	before := w.followsTotalOrZero(t)
	rec := w.call(c.event, "/api/users/"+path+"/follow", nil, token)
	soCheck(t, rec, want.id, want.status, want.code)

	wantTotal := before
	switch want.id {
	case "FO4":
		flAssertSelf400(t, rec, want.id)
	case "FO5":
		wantTotal = before - flBoolInt(c.ab)
		flNoBody(t, rec)
		if c.ba {
			if n := w.rowsBetween(t, tid, owner); n != 1 {
				t.Errorf("FO5：DELETE で B→A の行が %d 行になった（そのまま 1 行）", n)
			}
		}
	case "FO6":
		flNoBody(t, rec)
		if got := w.queryString(t, "SELECT created_at FROM follows WHERE follower_id = ? AND followee_id = ?", owner, tid); got != seeded {
			t.Errorf("FO6：付け済みの PUT で付けた日時が変わった：%s", got)
		}
	case "FO7":
		assertLimit(t, rec, "collection_limit", flMsgLimit, retryNone)
	case "FO8":
		flNoBody(t, rec)
		wantTotal = before + 1
		if got := w.queryString(t, "SELECT created_at FROM follows WHERE follower_id = ? AND followee_id = ?", owner, tid); got != formatTS(w.clock.Now()) {
			t.Errorf("FO8：付けた日時 = %s、期待 %s（いま）", got, formatTS(w.clock.Now()))
		}
	}
	if got := w.followsTotal(t); got != wantTotal {
		t.Errorf("%s：follows の行 %d、期待 %d（前 %d）", want.id, got, wantTotal, before)
	}
	// 呼ぶ人のフォローが 500 人を超えない（持てる数が 500 ちょうどのマスで 501 人目が入らない）
	if got := w.followsOf(t, owner); got > flMaxFollows {
		t.Errorf("%s：フォローが %d 人（500 人を超えた）", want.id, got)
	}
}

func flBoolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ---------------------------------------------------------------------------
// FX：途中の割り込み
// ---------------------------------------------------------------------------

const (
	fxTargetGone   = "相手が消える"
	fxCallerGone   = "呼ぶ人が消える"
	fxSameFirst    = "同じ操作が先に済む"
	fxReverseFirst = "逆の操作が先に済む"
	fxOtherFills   = "別の相手へのフォローが先に済んで 500 人に届く"
)

type fxCell struct {
	event, interrupt string
	ab               bool
}

func fxCells() []fxCell {
	var out []fxCell
	for _, ev := range []string{"PUT", "DELETE"} {
		for _, in := range []string{fxTargetGone, fxCallerGone, fxSameFirst, fxReverseFirst, fxOtherFills} {
			for _, ab := range []bool{false, true} {
				out = append(out, fxCell{ev, in, ab})
			}
		}
	}
	return out
}

func fxHookName(event string) string {
	if event == "PUT" {
		return flHookPut
	}
	return flHookDelete
}

// TestFollowMatrix_FX_SelfAndCallerGone：相手が自分自身で、札の確認のあと・保存の前に呼ぶ人（＝相手）が消えた（最初のレビューの S5・分かれ道 G16）。
// 判定の順（7 節）は「相手がいるか → 呼ぶ人がいるか」なので、相手がもういない 404 が先に返る（401 ではない）。行は残らない
func TestFollowMatrix_FX_SelfAndCallerGone(t *testing.T) {
	for _, method := range []string{"PUT", "DELETE"} {
		t.Run(method, func(t *testing.T) {
			e := newFlEnv(t)
			hook := flHookPut
			if method == "DELETE" {
				hook = flHookDelete
			}
			var fired atomic.Bool
			e.app.beforeTxHook = func(op string) {
				if op == hook && fired.CompareAndSwap(false, true) {
					e.dropUser(t, e.a.id)
				}
			}
			rec := e.follow(method, e.a.access, e.a.id)
			e.app.beforeTxHook = nil
			if !fired.Load() {
				t.Fatalf("%s が runBeforeTxHook(%q) を呼んでいない", method, hook)
			}
			assertErr(t, rec, 404, "not_found")
			if n := e.followsTotal(t); n != 0 {
				t.Errorf("follows が %d 行", n)
			}
		})
	}
}

// TestFollowMatrix_FX：札の確認のあい・保存のトランザクションの前（差しこみ口）に割り込みを入れて、あとの要求の結果と行を確かめる
func TestFollowMatrix_FX(t *testing.T) {
	w := newFoWorld(t)
	cells := 0
	for _, c := range fxCells() {
		cells++
		t.Run(fmt.Sprintf("%s/%s/AB%v", c.event, c.interrupt, c.ab), func(t *testing.T) {
			w.runFX(t, c)
		})
	}
	if cells != 20 {
		t.Errorf("FX のマス = %d、期待 20（出来事 2 × 割り込み 5 × A→B の行 2）", cells)
	}
}

func (w *foWorld) runFX(t *testing.T, c fxCell) {
	w.reset(t)
	const seeded = "2026-11-01T00:00:00Z"
	if c.ab {
		w.seedFollow(t, w.a.id, w.b.id, seeded)
	}
	if c.interrupt == fxOtherFills { // 499 人（A→B があればそれも数えて）。割り込みの 1 人で 500 人
		n := flMaxFollows - 1
		if c.ab {
			n--
		}
		seedRange(t, w.testEnv, w.a.id, w.fillers[:n], seeded)
	}
	opposite := map[string]string{"PUT": "DELETE", "DELETE": "PUT"}[c.event]
	var fired atomic.Bool
	var inner *httptest.ResponseRecorder
	w.app.beforeTxHook = func(op string) {
		if op != fxHookName(c.event) || !fired.CompareAndSwap(false, true) {
			return
		}
		switch c.interrupt {
		case fxTargetGone:
			w.dropUser(t, w.b.id)
		case fxCallerGone:
			w.dropUser(t, w.a.id)
		case fxSameFirst:
			inner = w.follow(c.event, w.a.access, w.b.id)
		case fxReverseFirst:
			inner = w.follow(opposite, w.a.access, w.b.id)
		case fxOtherFills:
			inner = w.follow("PUT", w.a.access, w.c.id)
		}
	}
	rec := w.follow(c.event, w.a.access, w.b.id)
	w.app.beforeTxHook = nil
	if !fired.Load() {
		t.Fatalf("%s が runBeforeTxHook(%q) を呼んでいない", c.event, fxHookName(c.event))
	}
	if inner != nil && inner.Code != 204 {
		t.Errorf("割り込みの要求の状態 = %d、期待 204（%s）", inner.Code, inner.Body.String())
	}
	wantAB := flBoolInt(c.event == "PUT") // あとの要求の結果が残る
	switch c.interrupt {
	case fxTargetGone:
		assertErr(t, rec, 404, "not_found")
		wantAB = 0
	case fxCallerGone:
		assertErr(t, rec, 401, "unauthorized") // 外部キーの失敗を 500 にしない（F8）
		wantAB = 0
	case fxOtherFills:
		if c.event == "PUT" && !c.ab {
			assertLimit(t, rec, "collection_limit", flMsgLimit, retryNone)
			wantAB = 0
		} else {
			flNoBody(t, rec)
		}
		// A のフォローの合計：499 人 ＋ 割り込みの 1 人 ＝ 500。そのあと、DELETE で A→B があれば 1 人減る。PUT は、A→B があれば変わらず、なければ 429 で変わらない
		want := flMaxFollows
		if c.event == "DELETE" && c.ab {
			want--
		}
		if got := w.followsOf(t, w.a.id); got != want {
			t.Errorf("A のフォロー = %d、期待 %d", got, want)
		}
	default:
		flNoBody(t, rec)
	}
	if got := w.rowsBetween(t, w.a.id, w.b.id); got != wantAB {
		t.Errorf("A→B の行 = %d、期待 %d", got, wantAB)
	}
	if c.interrupt == fxCallerGone {
		if got := w.followsTotal(t); got != 0 {
			t.Errorf("A が消えたのに follows に行が %d 行残った", got)
		}
	}
}

// ---------------------------------------------------------------------------
// FU・FR：読む
// ---------------------------------------------------------------------------

type fuCell struct{ method, actor, target string }

var fuRules = []soRule[fuCell]{
	{"FU1", 404, "not_found", func(c fuCell) bool { return c.target == stUnreadable }},
	{"FU2", 405, "method_not_allowed", func(c fuCell) bool { return c.method != "GET" }},
	{"FU3", 401, "unauthorized", func(c fuCell) bool { return c.actor == soBad || c.actor == foActorGone }},
	{"FU4", 404, "not_found", func(c fuCell) bool { return c.target == foTMissing || c.target == foTGone }},
	{"FU5", 200, "-", func(c fuCell) bool { return true }},
}

const (
	beforeNoneFR  = "なし"
	beforeOKFR    = "正しい"
	beforeWrongFR = "形がまちがい"
	beforeUnparFR = "URL として読めない"
)

type frCell struct{ kind, method, actor, target, before string }

var frRules = []soRule[frCell]{
	{"FR1", 404, "not_found", func(c frCell) bool { return c.target == stUnreadable }},
	{"FR2", 405, "method_not_allowed", func(c frCell) bool { return c.method != "GET" }},
	{"FR3", 401, "unauthorized", func(c frCell) bool { return c.actor == soBad || c.actor == foActorGone }},
	{"FR4", 400, "invalid", func(c frCell) bool { return c.before == beforeUnparFR }},
	{"FR5", 400, "invalid", func(c frCell) bool { return c.before == beforeWrongFR }},
	{"FR6", 404, "not_found", func(c frCell) bool { return c.target == foTMissing || c.target == foTGone }},
	{"FR7", 200, "-", func(c frCell) bool { return true }},
}

var frMethods = []string{"GET", "POST", "PUT", "DELETE", "PATCH"}
var frActors = []string{soNone, soBad, foActorGone, foActorSelf}
var frTargets = []string{foTOther, foTSelf, foTMissing, foTGone, stUnreadable}

// newReadWorld は、読む表の環境。A→B・C→B・B→A・B→C・A→C の 5 行。G（札を持ったまま消えた人）と X（消えた対象）は、最初から消してある
func newReadWorld(t *testing.T) *foWorld {
	t.Helper()
	w := newFoWorld(t)
	w.exec(t, "DELETE FROM follows")
	for i, p := range [][2]int64{{w.a.id, w.b.id}, {w.c.id, w.b.id}, {w.b.id, w.a.id}, {w.b.id, w.c.id}, {w.a.id, w.c.id}} {
		w.seedFollow(t, p[0], p[1], fmt.Sprintf("2026-11-0%dT00:00:00Z", i+1))
	}
	w.dropUser(t, w.g.id)
	w.dropUser(t, w.x.id)
	return w
}

// readWho は、呼ぶ人の札と、その人の番号（ログインなし・正しくない札は A の番号。消えた人は G）
func (w *foWorld) readWho(actor string) (token string, owner int64) {
	switch actor {
	case soNone:
		return "", w.a.id
	case soBad:
		return "bad-token", w.a.id
	case foActorGone:
		return w.g.access, w.g.id
	}
	return w.a.access, w.a.id
}

func (w *foWorld) readTarget(target string, owner int64) (id int64, path string) {
	switch target {
	case foTOther:
		id = w.b.id
	case foTSelf:
		id = owner
	case foTMissing:
		id = 999999
	case foTGone:
		id = w.x.id
	default:
		return 0, "abc"
	}
	return id, fmt.Sprint(id)
}

func TestFollowMatrix_FU(t *testing.T) {
	w := newReadWorld(t)
	used := map[string]int{}
	cells := 0
	for _, method := range frMethods {
		for _, actor := range frActors {
			for _, target := range frTargets {
				c := fuCell{method, actor, target}
				cells++
				t.Run(fmt.Sprintf("%s/%s/%s", method, actor, target), func(t *testing.T) {
					want := soFirst(t, fuRules, c, used)
					token, owner := w.readWho(actor)
					id, path := w.readTarget(target, owner)
					rec := w.call(method, "/api/users/"+path, nil, token)
					soCheck(t, rec, want.id, want.status, want.code)
					switch want.id {
					case "FU2":
						if got := rec.Header().Get("Allow"); got != "GET" {
							t.Errorf("Allow = %q、期待 GET", got)
						}
					case "FU5":
						m := okMap(t, rec, 200)
						wantKeys := "displayName,followers,following,id"
						if actor == foActorSelf {
							wantKeys = "displayName,followedByMe,followers,following,id"
							if wantByMe := w.rowsBetween(t, owner, id) == 1; m["followedByMe"] != wantByMe {
								t.Errorf("followedByMe = %v、期待 %v", m["followedByMe"], wantByMe)
							}
						}
						if got := keysOf(m); got != wantKeys {
							t.Errorf("欄 = %s、期待 %s", got, wantKeys)
						}
						if asInt(m["id"]) != id ||
							asInt(m["followers"]) != int64(w.count(t, "SELECT COUNT(*) FROM follows WHERE followee_id = ?", id)) ||
							asInt(m["following"]) != int64(w.followsOf(t, id)) {
							t.Errorf("id・followers・following = %v・%v・%v、期待 %d と SQL で数えた数", m["id"], m["followers"], m["following"], id)
						}
						for _, secret := range []string{w.b.email, w.b.username, w.a.email, w.a.username} {
							if strings.Contains(rec.Body.String(), secret) {
								t.Errorf("返事にメール・ユーザー名「%s」が含まれる", secret)
							}
						}
					}
				})
			}
		}
	}
	soAllUsed(t, fuRules, used)
	if cells != 100 {
		t.Errorf("FU のマス = %d、期待 100（メソッド 5 × 呼ぶ人 4 × 対象 5）", cells)
	}
}

func TestFollowMatrix_FR(t *testing.T) {
	w := newReadWorld(t)
	used := map[string]int{}
	cells := 0
	queries := map[string]string{beforeNoneFR: "", beforeOKFR: "before=9999999999-9999999999", beforeWrongFR: "before=abc", beforeUnparFR: "before=%zz"}
	for _, kind := range []string{"followers", "following"} {
		for _, method := range frMethods {
			for _, actor := range frActors {
				for _, target := range frTargets {
					for _, before := range []string{beforeNoneFR, beforeOKFR, beforeWrongFR, beforeUnparFR} {
						c := frCell{kind, method, actor, target, before}
						cells++
						t.Run(fmt.Sprintf("%s/%s/%s/%s/%s", kind, method, actor, target, before), func(t *testing.T) {
							want := soFirst(t, frRules, c, used)
							token, owner := w.readWho(actor)
							id, path := w.readTarget(target, owner)
							rec := w.callRaw(method, "/api/users/"+path+"/"+kind, queries[before], token)
							soCheck(t, rec, want.id, want.status, want.code)
							switch want.id {
							case "FR2":
								if got := rec.Header().Get("Allow"); got != "GET" {
									t.Errorf("Allow = %q、期待 GET", got)
								}
							case "FR4":
								if f := assertErr(t, rec, 400, "invalid"); len(f) != 0 {
									t.Errorf("URL として読めないのに fields がある：%v", f)
								}
							case "FR5":
								assertFieldErr(t, rec, "before", "")
							case "FR7":
								items, next := tipListOf(t, rec)
								q := "SELECT follower_id FROM follows WHERE followee_id = ? ORDER BY created_at DESC, follower_id DESC"
								if kind == "following" {
									q = "SELECT followee_id FROM follows WHERE follower_id = ? ORDER BY created_at DESC, followee_id DESC"
								}
								wantIDs := w.int64Rows(t, q, id)
								if !idsEqual(flIDs(items), wantIDs) || next != nil {
									t.Errorf("一覧 = %v・next %v、期待 %v・null", flIDs(items), next, wantIDs)
								}
								for _, it := range items {
									assertPersonShape(t, it)
								}
							}
						})
					}
				}
			}
		}
	}
	soAllUsed(t, frRules, used)
	if cells != 800 {
		t.Errorf("FR のマス = %d、期待 800（一覧 2 × メソッド 5 × 呼ぶ人 4 × 対象 5 × before 4）", cells)
	}
}

func (w *foWorld) int64Rows(t *testing.T, q string, args ...any) []int64 {
	t.Helper()
	rows, err := w.store.DB().Query(q, args...)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var v int64
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		out = append(out, v)
	}
	return out
}
