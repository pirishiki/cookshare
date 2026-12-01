package main

// コツの全マスの表（tips_matrix_test.go）の外にした「呼ぶ人が途中で消えた」の全マス（4-1 全体の見直しのサーバーの F7）。
// 決まりの本体は docs/api-design-stage3.md の 7 節の F8 と分かれ道 G7（どの書く道も 401）。場面の説明は
// docs/scenarios-stage3.md の 2.2 節の「呼ぶ人が途中で消えたとき（別の小さな表）」。
// 本の表に呼ぶ人の値として足すと、3 つの結果の表に「401」だけの列が 3 つずつ増えるので、別の表にした。
//
// 軸：出来事 6（本の表と同じ）× 消える人 3（他人・コツの作者・レシピの作者）× 今の状態 2（消える人がなるほどを付けているか）× 対象 6（本の表と同じ）。
// 消える人は、そのマス専用の人（G1〜G3）。差しこみ口（札の確認のあと・保存のトランザクションの前）で消し、マスの終わりに同じ番号・同じ札で戻す
// （使い回しの人〔A・O〕を消すと、関係のない 1 組まで CASCADE で消えて、巻き込みの確かめができないため）。

import (
	"fmt"
	"reflect"
	"sync/atomic"
	"testing"
)

type tgRole tmActor

const (
	goneOther  tgRole = "他人・途中で消えた"
	goneAuthor tgRole = "コツの作者・途中で消えた"
	goneOwner  tgRole = "レシピの作者・途中で消えた"
)

var tgRoles = []tgRole{goneOther, goneAuthor, goneOwner}

// tgHooks は、出来事ごとの差しこみ口の名前（caller_gone_test.go の cgSpots と同じ）
var tgHooks = map[tmEvent]string{
	evPut: "thanks", evUnthank: "thanks-delete", evDelTip: "tip-delete",
	evReplaceTip: "tip", evDelCook: "cook-delete", evDelRecipe: "delete",
}

// tgImpossible は、ありえない組み合わせと、その理由（ここに書いたものだけを除く）
func tgImpossible(role tgRole, thanked bool) (string, bool) {
	if thanked && role == goneAuthor {
		return "製品にない道：コツの作者は自分のコツに付けられない（PUT は 403。行はできない）", true
	}
	return "", false
}

// tgWant は、表の本体。番号として読めない対象は、差しこみ口の前（道の入口）で 404。
// それ以外は、どの出来事も差しこみ口のあと最初に呼ぶ人を確かめるので 401（ない・消えた対象の 404・他人の 403 より先）
func tgWant(tg tmTarget) (status int, code string, reached bool) {
	if tg == tgUnreadable {
		return 404, "not_found", false
	}
	return 401, "unauthorized", true
}

func TestTipsMatrix_CallerGone(t *testing.T) {
	w := newTmWorld(t)
	e := w.e
	who := map[tgRole]session{goneOther: e.signup(t, 6), goneAuthor: e.signup(t, 7), goneOwner: e.signup(t, 8)}
	saved := map[tgRole]flUserRow{}
	for r, s := range who {
		saved[r] = e.userRow(t, s.id)
		w.act[tmActor(r)] = s.access
	}
	cells, skipped := 0, 0
	for _, ev := range tmEvents {
		for _, role := range tgRoles {
			for _, thanked := range tmStates {
				if _, imp := tgImpossible(role, thanked); imp {
					skipped++
					continue
				}
				for _, tg := range tmTargets {
					cells++
					name := fmt.Sprintf("%s／%s／%s／%s", ev, role, map[bool]string{false: "付けていない", true: "付けている"}[thanked], tg)
					t.Run(name, func(t *testing.T) {
						w.runGone(t, ev, role, thanked, tg, who[role], saved[role])
					})
				}
			}
		}
	}
	// 出来事 6 × （消える人 3 × 状態 2 − ありえない 1）× 対象 6 ＝ 180
	if cells != 180 || skipped != len(tmEvents) {
		t.Errorf("流したマス %d（期待 180）・ありえない組 %d（期待 %d）", cells, skipped, len(tmEvents))
	}
}

func (w *tmWorld) runGone(t *testing.T, ev tmEvent, role tgRole, thanked bool, tg tmTarget, g session, saved flUserRow) {
	e := w.e
	author, ownerToken := w.a, e.o.access
	var recipe int64
	switch role {
	case goneAuthor:
		author = g
	case goneOwner:
		recipe = asInt(e.mustRecipe(t, g.access, validRecipe())["id"])
		ownerToken = g.access
	}
	fx, by := w.seed(t, recipe, author), w.seed(t, w.byRecipe, w.a)
	defer e.exec(t, "DELETE FROM recipes WHERE id = ?", fx.recipe)
	defer func() { // 失敗で抜けても、次のマスのために戻す（同じ番号の行があれば何もしない）
		w.app.beforeTxHook = nil
		e.reviveUser(t, saved)
	}()
	if thanked {
		e.exec(t, "INSERT INTO tip_thanks (tip_id, user_id) VALUES (?, ?)", fx.tip, g.id)
	}
	switch tg { // 対象を消す（消すのは、その物の持ち主）
	case tgCookGone:
		assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", fx.cook), nil, fx.author), 204)
	case tgTipGone:
		assertStatus(t, e.delTip(fx.author, fx.cook), 204)
	case tgRecipeGone:
		assertStatus(t, e.deleteRecipe(ownerToken, fx.recipe), 204)
	}
	before := w.snap(t, fx, by)
	status, code, reached := tgWant(tg)
	var fired atomic.Bool
	w.app.beforeTxHook = func(op string) {
		if op == tgHooks[ev] && fired.CompareAndSwap(false, true) {
			e.dropUser(t, g.id)
		}
	}
	rec := w.call(t, ev, tmActor(role), tg, fx)
	w.app.beforeTxHook = nil
	after := w.snap(t, fx, by)

	if fired.Load() != reached {
		t.Errorf("差しこみ口 %q が呼ばれた = %v、期待 %v（判定の順が表とちがう）", tgHooks[ev], fired.Load(), reached)
	}
	if rec.Code != status {
		t.Fatalf("状態番号 %d、期待 %d。本文: %.200s", rec.Code, status, rec.Body.String())
	}
	assertErr(t, rec, status, code)
	if !reached {
		// 差しこみ口の前で断った：何も変わらない
		if !reflect.DeepEqual(before, after) {
			t.Errorf("断ったのに DB が変わった: %+v → %+v", before, after)
		}
		return
	}
	// 消えた人の行は CASCADE で残らない（なるほど・記録とコツ・レシピ）。この要求では何も書かない（write_log は外部キーがなく、増えない）
	for _, table := range []string{"tip_thanks", "cooks", "recipes"} {
		if n := e.count(t, "SELECT COUNT(*) FROM "+table+" WHERE user_id = ?", g.id); n != 0 {
			t.Errorf("消えた人の %s が %d 行残った", table, n)
		}
	}
	if after.logRows != before.logRows {
		t.Errorf("write_log = %d 行、期待 %d（断った要求で書いた）", after.logRows, before.logRows)
	}
	// 関係のない 1 組（A のコツ・D のなるほど）は変わらない
	if after.bystanderThanks != before.bystanderThanks || after.bystanderTipExists != before.bystanderTipExists || after.bystanderTipBody != before.bystanderTipBody {
		t.Errorf("関係のないコツ・なるほどが変わった: %+v → %+v", before, after)
	}
	// 消えたのが他人なら、対象のコツ・記録・レシピ（A と O の物）は変わらない（他人のなるほどの行だけが CASCADE で消える）
	if role == goneOther {
		wantThanks := []string{}
		for _, u := range before.thanks {
			if u != fmt.Sprint(g.id) {
				wantThanks = append(wantThanks, u)
			}
		}
		gotThanks := append([]string{}, after.thanks...)
		if !reflect.DeepEqual(gotThanks, wantThanks) || after.tipExists != before.tipExists || after.tipBody != before.tipBody ||
			after.cookExists != before.cookExists || after.recipeExists != before.recipeExists {
			t.Errorf("他人が消えただけなのに、対象が変わった: %+v → %+v", before, after)
		}
	}
	e.assertNoThanksOrphans(t)
}
