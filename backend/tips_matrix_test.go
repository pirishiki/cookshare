package main

// 全マスの表（docs/scenarios-stage3.md の 2.2 節 TM）を機械にしたテスト。
// 「出来事 × 今の状態 × 対象 × 呼ぶ人」の全部の組み合わせを、1 マスずつ別の部品（レシピ・記録・コツ）で流し、
// 返事の状態番号と、そのあとの DB の中身（なるほど・コツ・記録・レシピ・write_log・関係のないコツ）を、表（tmWant）と突き合わせる。
// 表にないマス（軸に足した値で tmWant が答えられない）は、その場で落ちる。ありえない組み合わせは tmImpossible に理由つきで書く（黙って除かない）。
//
// 出来事のうち、PUT／DELETE なるほど・DELETE コツは 3-2 の PR ① で足した道（tips.go。実装の前は 404・405 で落ちるのを見た）。
// 記録の削除・レシピの削除・コツの置きかえは前からある道で、表が今の動きと合っていることの確かめを兼ねる。

import (
	"fmt"
	"net/http/httptest"
	"os"
	"sort"
	"strings"
	"testing"
)

type tmEvent string
type tmActor string
type tmTarget string

const (
	evPut        tmEvent = "PUT なるほど"
	evUnthank    tmEvent = "DELETE なるほど"
	evDelTip     tmEvent = "DELETE コツ"
	evReplaceTip tmEvent = "PUT コツ（置きかえ）"
	evDelCook    tmEvent = "DELETE 記録"
	evDelRecipe  tmEvent = "DELETE レシピ"

	actNone   tmActor = "ログインなし"
	actAuthor tmActor = "コツの作者"
	actOther  tmActor = "他人"
	actOwner  tmActor = "レシピの作者"

	tgExists     tmTarget = "ある"
	tgMissing    tmTarget = "ない（作られたことがない番号）"
	tgGone       tmTarget = "消えた（あったが、消した）"
	tgUnreadable tmTarget = "番号として読めない"
)

var (
	tmEvents  = []tmEvent{evPut, evUnthank, evDelTip, evReplaceTip, evDelCook, evDelRecipe}
	tmActors  = []tmActor{actNone, actAuthor, actOther, actOwner}
	tmTargets = []tmTarget{tgExists, tgMissing, tgGone, tgUnreadable}
	tmStates  = []bool{false, true} // 呼ぶ人が、そのコツに「なるほど」を付けているか
)

// tmImpossible は、ありえない組み合わせ（状態 × 呼ぶ人）と、その理由。ここに書いたものだけを除く
func tmImpossible(actor tmActor, thanked bool) (string, bool) {
	if !thanked {
		return "", false
	}
	switch actor {
	case actNone:
		return "ログインしていない人は「付けている」人になれない（人がいない）", true
	case actAuthor:
		return "コツの作者は自分のコツに付けられない（PUT は 403。行はできない）", true
	}
	return "", false
}

// tmResult は、1 マスの期待
type tmResult struct {
	statuses []int // 許す状態番号（どのマスも 1 つ）
	code     string
	effect   string // none｜add（actor の行が足される）｜remove（actor の行が外れる）｜dropTip（コツ・なるほどが消える）｜replace（本文だけ変わる）
	tipGone  bool   // コツが消える（cook・recipe は effect で決まる）
}

// tmWant は、表の本体（docs/scenarios-stage3.md の 2.2 節の表と 1 対 1）。答えられないマスは ok=false（落ちる）
func tmWant(ev tmEvent, actor tmActor, tg tmTarget) (res tmResult, ok bool) {
	if !tmIn(tmEvents, ev) || !tmIn(tmActors, actor) || !tmIn(tmTargets, tg) {
		return res, false // 軸にない値
	}
	switch tg {
	case tgUnreadable:
		// 番号として読めないものは、メソッドと札のあるなしによらず 404（札の確認より先。ほかの道と同じ）
		return tmResult{statuses: []int{404}, code: "not_found", effect: "none"}, true
	case tgExists, tgMissing, tgGone:
	default:
		return res, false
	}
	if actor == actNone {
		return tmResult{statuses: []int{401}, code: "unauthorized", effect: "none"}, true // 札の確認が、ないことの確認より先
	}
	if tg != tgExists {
		return tmResult{statuses: []int{404}, code: "not_found", effect: "none"}, true
	}
	switch ev {
	case evPut:
		if actor == actAuthor {
			return tmResult{statuses: []int{403}, code: "forbidden", effect: "none"}, true
		}
		return tmResult{statuses: []int{204}, effect: "add"}, true
	case evUnthank:
		if actor == actAuthor {
			// 204 で何も起きない（行はもともとない。2026-11-21 にユーザーが A で決定。api-design-stage3.md の 4 節「なるほど」）
			return tmResult{statuses: []int{204}, effect: "none"}, true
		}
		return tmResult{statuses: []int{204}, effect: "remove"}, true
	case evDelTip, evReplaceTip, evDelCook:
		if actor != actAuthor {
			return tmResult{statuses: []int{404}, code: "not_found", effect: "none"}, true // 他人の記録があるかを教えない
		}
		switch ev {
		case evDelTip:
			return tmResult{statuses: []int{204}, effect: "dropTip"}, true
		case evReplaceTip:
			return tmResult{statuses: []int{204}, effect: "replace"}, true
		default:
			return tmResult{statuses: []int{204}, effect: "dropTip"}, true
		}
	case evDelRecipe:
		if actor != actOwner {
			return tmResult{statuses: []int{403}, code: "forbidden", effect: "none"}, true
		}
		return tmResult{statuses: []int{204}, effect: "dropTip"}, true
	}
	return res, false
}

// tmFix は、1 マスぶんの部品（レシピ・記録・コツ）。作った人は O（レシピ）・A（記録とコツ）
type tmFix struct{ recipe, cook, tip int64 }

type tmWorld struct {
	e          *ckEnv
	a, b, c, d session // A＝コツの作者、B＝他人、C＝他人（予備）、D＝いつも 1 行付けている人
	act        map[tmActor]string
	actID      map[tmActor]int64
	cell       int
	byRecipe   int64 // 関係のない 1 組（巻き込まれないことを見る）のレシピ。1 人が持てるレシピの上限（200 件）に当たらないよう、全マスで 1 つを使い回す
}

func newTmWorld(t *testing.T) *tmWorld {
	t.Helper()
	e := newCkEnv(t)
	noRates(t)
	w := &tmWorld{e: e}
	w.byRecipe = asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	w.a, w.b, w.c, w.d = e.signup(t, 2), e.signup(t, 3), e.signup(t, 4), e.signup(t, 5)
	w.act = map[tmActor]string{actNone: "", actAuthor: w.a.access, actOther: w.b.access, actOwner: e.o.access}
	w.actID = map[tmActor]int64{actAuthor: w.a.id, actOther: w.b.id, actOwner: e.o.id}
	return w
}

// seed は、レシピ・A の good 記録・コツを 1 組作り、D のなるほどを 1 行入れる（どのマスにも、ほかの人の行がある）
func (w *tmWorld) seed(t *testing.T, r int64) tmFix {
	t.Helper()
	e := w.e
	w.cell++
	if r == 0 {
		r = asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	}
	cook, tip := e.newTipIn(t, w.a.access, r, fmt.Sprintf("マス %d のコツ", w.cell))
	e.exec(t, "INSERT INTO tip_thanks (tip_id, user_id) VALUES (?, ?)", tip, w.d.id)
	return tmFix{r, cook, tip}
}

type tmSnapshot struct {
	thanks             []string // 対象のコツの tip_thanks（ユーザー番号の昇順）
	tipExists          bool
	tipBody            string
	cookExists         bool
	recipeExists       bool
	logRows            int
	bystanderThanks    int
	bystanderTipBody   string
	bystanderTipExists bool
}

func (w *tmWorld) snap(t *testing.T, fx, by tmFix) tmSnapshot {
	t.Helper()
	e := w.e
	var s tmSnapshot
	rows, err := e.store.DB().Query("SELECT user_id FROM tip_thanks WHERE tip_id = ? ORDER BY user_id", fx.tip)
	if err != nil {
		t.Fatalf("tip_thanks を読めない: %v", err)
	}
	for rows.Next() {
		var u int64
		if err := rows.Scan(&u); err != nil {
			t.Fatal(err)
		}
		s.thanks = append(s.thanks, fmt.Sprint(u))
	}
	rows.Close()
	s.tipExists = e.count(t, "SELECT COUNT(*) FROM tips WHERE id = ?", fx.tip) == 1
	if s.tipExists {
		s.tipBody = e.queryString(t, "SELECT body FROM tips WHERE id = ?", fx.tip)
	}
	s.cookExists = e.count(t, "SELECT COUNT(*) FROM cooks WHERE id = ?", fx.cook) == 1
	s.recipeExists = e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", fx.recipe) == 1
	s.logRows = e.writeLogN(t)
	s.bystanderThanks = e.thanksOf(t, by.tip)
	s.bystanderTipExists = e.count(t, "SELECT COUNT(*) FROM tips WHERE id = ?", by.tip) == 1
	if s.bystanderTipExists {
		s.bystanderTipBody = e.queryString(t, "SELECT body FROM tips WHERE id = ?", by.tip)
	}
	return s
}

// prepare は、対象が「消えた」マスのとき、出来事の前に対象を消す（コツ・記録は記録の削除、レシピはレシピの削除。消す前後の差は before に入れない）
func (w *tmWorld) prepare(t *testing.T, ev tmEvent, tg tmTarget, fx tmFix) {
	t.Helper()
	if tg != tgGone {
		return
	}
	if ev == evDelRecipe {
		assertStatus(t, w.e.deleteRecipe(w.e.o.access, fx.recipe), 204)
		return
	}
	assertStatus(t, w.e.call("DELETE", fmt.Sprintf("/api/cooks/%d", fx.cook), nil, w.a.access), 204)
}

// call は、出来事を 1 回流す。対象の番号：ある・消えた＝fx、ない＝作られたことのない番号、読めない＝"abc"
func (w *tmWorld) call(t *testing.T, ev tmEvent, actor tmActor, tg tmTarget, fx tmFix) *httptest.ResponseRecorder {
	t.Helper()
	e := w.e
	token := w.act[actor]
	ids := fx
	switch tg {
	case tgMissing:
		ids = tmFix{recipe: 900000, cook: 900000, tip: 900000}
	}
	bad := tg == tgUnreadable
	switch ev {
	case evPut:
		if bad {
			return e.call("PUT", "/api/tips/abc/thanks", nil, token)
		}
		return e.thank(token, ids.tip)
	case evUnthank:
		if bad {
			return e.call("DELETE", "/api/tips/abc/thanks", nil, token)
		}
		return e.unthank(token, ids.tip)
	case evDelTip:
		if bad {
			return e.call("DELETE", "/api/cooks/abc/tip", nil, token)
		}
		return e.delTip(token, ids.cook)
	case evReplaceTip:
		if bad {
			return e.call("PUT", "/api/cooks/abc/tip", map[string]any{"body": "置きかえ後"}, token)
		}
		return e.putTip(token, ids.cook, map[string]any{"body": "置きかえ後"})
	case evDelCook:
		if bad {
			return e.call("DELETE", "/api/cooks/abc", nil, token)
		}
		return e.call("DELETE", fmt.Sprintf("/api/cooks/%d", ids.cook), nil, token)
	default: // evDelRecipe
		if bad {
			return e.call("DELETE", "/api/recipes/abc", nil, token)
		}
		return e.deleteRecipe(token, ids.recipe)
	}
}

func tmIn[T comparable](list []T, v T) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

func tmHas(list []int, v int) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}

// 全マス：出来事 × 呼ぶ人 × 今の状態 × 対象。1 マスごとに別のレシピ・記録・コツ（と、関係のない 1 組）を作る
func TestTipsMatrix_AllCells(t *testing.T) {
	w := newTmWorld(t)
	e := w.e
	cells, skipped := 0, 0
	for _, ev := range tmEvents {
		for _, actor := range tmActors {
			for _, thanked := range tmStates {
				if _, imp := tmImpossible(actor, thanked); imp {
					skipped++
					continue
				}
				for _, tg := range tmTargets {
					cells++
					name := fmt.Sprintf("%s／%s／%s／%s", ev, actor, map[bool]string{false: "付けていない", true: "付けている"}[thanked], tg)
					t.Run(name, func(t *testing.T) {
						want, ok := tmWant(ev, actor, tg)
						if !ok {
							t.Fatalf("表にないマス（tmWant が答えられない）。docs/scenarios-stage3.md の 2.2 節の表と tmWant に足すこと")
						}
						fx, by := w.seed(t, 0), w.seed(t, w.byRecipe) // by は関係のない 1 組（巻き込まれないことを見る）
						// 1 人が持てるレシピの上限に当たらないよう、マスの終わりに片づける（記録は残る）
						defer e.exec(t, "DELETE FROM recipes WHERE id = ?", fx.recipe)
						if thanked {
							e.exec(t, "INSERT INTO tip_thanks (tip_id, user_id) VALUES (?, ?)", fx.tip, w.actID[actor])
						}
						w.prepare(t, ev, tg, fx)
						before := w.snap(t, fx, by)
						rec := w.call(t, ev, actor, tg, fx)
						after := w.snap(t, fx, by)

						// 1 返事：状態番号（と code）
						if rec.Code >= 500 {
							t.Fatalf("%d になった（5xx は不変条件に反する）: %s", rec.Code, rec.Body.String())
						}
						if !tmHas(want.statuses, rec.Code) {
							t.Fatalf("状態番号 %d、期待 %v。本文: %.200s", rec.Code, want.statuses, rec.Body.String())
						}
						if rec.Code >= 400 {
							assertErr(t, rec, rec.Code, codeFor(rec.Code, want))
						} else if rec.Body.Len() != 0 {
							t.Errorf("204 なのに本文がある: %q", rec.Body.String())
						}

						// 2 断ったときは何も変わらない／通ったときは表の効果だけ
						effect := want.effect
						if rec.Code >= 400 {
							effect = "none"
						}
						w.checkEffect(t, ev, effect, actor, before, after)

						// 3 関係のない 1 組は、いつも変わらない（巻き込み）
						if after.bystanderThanks != before.bystanderThanks || after.bystanderTipExists != before.bystanderTipExists || after.bystanderTipBody != before.bystanderTipBody {
							t.Errorf("関係のないコツ・なるほどが変わった: %+v → %+v", before, after)
						}
						// 4 どのマスでも守られる不変条件
						e.assertNoThanksOrphans(t)
						// 5 一覧は、そのつどの数と一致する（レシピがあるとき）
						if after.recipeExists && after.tipExists {
							w.checkListMatchesRows(t, fx, after)
						}
					})
				}
			}
		}
	}
	// 数えたマスの数（軸を足したのに回っていない・空の繰り返しで「通った」と見えるのを防ぐ）
	wantCells := len(tmEvents)*len(tmActors)*len(tmStates)*len(tmTargets) - skipped*len(tmTargets)
	if cells != wantCells || cells == 0 {
		t.Errorf("流したマス %d、期待 %d", cells, wantCells)
	}
	if skipped != 2*len(tmEvents) {
		t.Errorf("ありえない組み合わせの数 %d、期待 %d（状態「付けている」×（ログインなし・コツの作者）× 出来事）", skipped, 2*len(tmEvents))
	}
	t.Logf("流したマス：%d・ありえない組み合わせ：%d（出来事 %d × 呼ぶ人 %d × 状態 2 × 対象 %d）", cells, skipped, len(tmEvents), len(tmActors), len(tmTargets))
}

func codeFor(status int, want tmResult) string {
	return want.code
}

// checkEffect は、効果ごとの DB の期待（なるほどの行・コツ・記録・レシピ・write_log）。
// 効果の意味：none＝何も変わらない／add＝呼ぶ人の行が足される／remove＝呼ぶ人の行が外れる／replace＝コツの本文だけ変わる（なるほどは残る・write_log に tip が 1 行）／
// dropTip＝コツとそのなるほどが消える（記録の削除は記録も、レシピの削除はレシピも消える。本人の記録はレシピを消しても残る＝9 節）
func (w *tmWorld) checkEffect(t *testing.T, ev tmEvent, effect string, actor tmActor, before, after tmSnapshot) {
	t.Helper()
	mine := fmt.Sprint(w.actID[actor])
	wantThanks := append([]string{}, before.thanks...)
	wantTip, wantBody, wantCook, wantRecipe, wantLog := before.tipExists, before.tipBody, before.cookExists, before.recipeExists, before.logRows
	switch effect {
	case "none":
	case "add":
		wantThanks = uniq(append(wantThanks, mine))
	case "remove":
		wantThanks = nil
		for _, u := range before.thanks {
			if u != mine {
				wantThanks = append(wantThanks, u)
			}
		}
	case "replace":
		wantBody = "置きかえ後"
		wantLog = before.logRows + 1
	case "dropTip":
		wantThanks, wantTip, wantBody = nil, false, ""
		if ev == evDelCook {
			wantCook = false
		}
		if ev == evDelRecipe {
			wantRecipe = false
		}
	default:
		t.Fatalf("知らない効果 %q（表にない）", effect)
	}
	sort.Strings(wantThanks)
	if got, want := strings.Join(after.thanks, ","), strings.Join(wantThanks, ","); got != want {
		t.Errorf("tip_thanks のユーザー = [%s]、期待 [%s]（D=%d・呼ぶ人=%s）", got, want, w.d.id, mine)
	}
	if after.tipExists != wantTip || after.tipBody != wantBody {
		t.Errorf("コツ = (%v, %q)、期待 (%v, %q)", after.tipExists, after.tipBody, wantTip, wantBody)
	}
	if after.cookExists != wantCook || after.recipeExists != wantRecipe {
		t.Errorf("記録 %v・レシピ %v、期待 %v・%v", after.cookExists, after.recipeExists, wantCook, wantRecipe)
	}
	if after.logRows != wantLog {
		t.Errorf("write_log = %d 行、期待 %d", after.logRows, wantLog)
	}
}

func uniq(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// 一覧の thanks・thankedByMe が、tip_thanks の行と一致する（そのつど数える）
func (w *tmWorld) checkListMatchesRows(t *testing.T, fx tmFix, after tmSnapshot) {
	t.Helper()
	e := w.e
	for name, s := range map[string]session{"B": w.b, "D": w.d} {
		items, _ := tipListOf(t, e.listTipsOf(s.access, fx.recipe, ""))
		var row map[string]any
		for _, r := range items {
			if asInt(r["id"]) == fx.tip {
				row = r
			}
		}
		if row == nil {
			t.Errorf("%s の一覧に、あるはずのコツ %d がない", name, fx.tip)
			continue
		}
		if int(asInt(row["thanks"])) != len(after.thanks) {
			t.Errorf("%s の一覧の thanks = %v、tip_thanks は %d 行", name, row["thanks"], len(after.thanks))
		}
		mine := false
		for _, u := range after.thanks {
			if u == fmt.Sprint(s.id) {
				mine = true
			}
		}
		if row["thankedByMe"] != mine {
			t.Errorf("%s の一覧の thankedByMe = %v、期待 %v", name, row["thankedByMe"], mine)
		}
	}
}

// 表（2.2 節）と軸が食いちがわない：文書の表に、軸の値が全部書いてある。軸に値を足したら、文書の表にも足す（足さないとここで落ちる）
func TestTipsMatrix_DocListsEveryAxisValue(t *testing.T) {
	b, err := os.ReadFile("../docs/scenarios-stage3.md")
	if err != nil {
		t.Fatalf("場面の一覧を読めません：%v", err)
	}
	doc := strings.ReplaceAll(string(b), "\r", "")
	start := strings.Index(doc, "### 2.2 ")
	if start < 0 {
		t.Fatalf("docs/scenarios-stage3.md に「### 2.2 」の節（全マスの表）がありません")
	}
	section := doc[start:]
	if end := strings.Index(section[4:], "\n## "); end > 0 {
		section = section[:end+4]
	}
	var values []string
	for _, v := range tmEvents {
		values = append(values, string(v))
	}
	for _, v := range tmActors {
		values = append(values, string(v))
	}
	for _, v := range tmTargets {
		values = append(values, string(v))
	}
	for _, v := range values {
		if !strings.Contains(section, v) {
			t.Errorf("2.2 節の表に、軸の値「%s」がありません（コードの軸と文書の表が食いちがっています）", v)
		}
	}
	// ありえない組み合わせの理由が、文書にも書いてある
	for _, actor := range tmActors {
		if reason, imp := tmImpossible(actor, true); imp && !strings.Contains(section, reason) {
			t.Errorf("2.2 節に、ありえない組み合わせの理由がありません：%s", reason)
		}
	}
}
