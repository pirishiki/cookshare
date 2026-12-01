package main

// 写真の全マスの表（photos_matrix_test.go）の外にした「呼ぶ人が途中で消えた」の全マス（4-1 全体の見直しのサーバーの F7）。
// 決まりの本体は docs/api-design-stage3.md の 7 節の F8 と分かれ道 G7（どの書く道も 401）。場面の説明は
// docs/photo-design.md の 7 節「呼ぶ人が途中で消えたとき（別の小さな表）」。本の表（5,376 マス）の「誰が」に足すと全部のマスが増えるので、別にした。
//
// 軸：道 4 × 誰が 2（作者・他人）× 消える時点 3 × 送るもの 3 × 番号札 3 ＝ 216 マス。除くマスはない：
// 消える時点まで進まない要求（他人の PUT・検査で断られる入力・札なし・済んだ札の送り直し・その道にない時点）も流し、
// 「差しこみ口が呼ばれず、人は消えず、ふつうの結果になる」ことを確かめる（その時点より前に返る、という前提そのものを機械で見る）。
// 判定の順（photos.go の handlePhotoRoute・putPhoto・deletePhoto）：札 401 → 前確認の差しこみ口 → 持ち主（ない 404・他人 403。消えた呼ぶ人は 401）→
// PUT：番号札の形 400 → 済み 200 → 本文の検査 400 → 上限 → 置き場 → 保存の前の差しこみ口 → 行／DELETE：消すトランザクションの前の差しこみ口 → 行

import (
	"fmt"
	"sync/atomic"
	"testing"
)

const (
	pgPre = "前確認の前"        // photo-precheck（どの道も通る）
	pgPut = "置いたあと・保存の前"   // photo（PUT だけ）
	pgDel = "消すトランザクションの前" // photo-delete（DELETE だけ）

	pgValid = "正しい JPEG"
	pgEmpty = "空のファイル"
	pgNone  = "なし"

	pgKeyNone = "札なし"
	pgKeyNew  = "新しい札"
	pgKeyDone = "済みの札（前に成功した同じ札）"
)

var pgHooks = map[string]string{pgPre: "photo-precheck", pgPut: "photo", pgDel: "photo-delete"}

type pgCell struct{ road, who, at, input, key string }

func pgCells() []pgCell {
	var out []pgCell
	for _, road := range []string{rPutNew, rPutRep, rDelHas, rDelNone} {
		for _, who := range []string{wAuthor, wOther} {
			for _, at := range []string{pgPre, pgPut, pgDel} {
				for _, in := range []string{pgValid, pgEmpty, pgNone} {
					for _, key := range []string{pgKeyNone, pgKeyNew, pgKeyDone} {
						out = append(out, pgCell{road, who, at, in, key})
					}
				}
			}
		}
	}
	return out
}

// pgWant は、表の本体：差しこみ口まで進むか（reached）と、そのときの結果。進まなければ、ふつうの結果
func pgWant(c pgCell) (status int, code string, reached bool) {
	put := c.road == rPutNew || c.road == rPutRep
	author := c.who == wAuthor
	switch c.at {
	case pgPre:
		reached = true // 札の確認のすぐあと（持ち主の確認より前）。作者が消えるとレシピも消えて「ない」に見えるので、checkCaller で 401
	case pgPut:
		reached = put && author && c.key == pgKeyNew && c.input == pgValid
	case pgDel:
		reached = !put && author
	}
	if reached {
		return 401, "unauthorized", true
	}
	switch {
	case !author:
		return 403, "forbidden", false
	case !put:
		return 204, "", false // DELETE は本文も番号札も読まない
	case c.key == pgKeyNone:
		return 400, "invalid", false // 写真の道は番号札が要る（D2）
	case c.key == pgKeyDone:
		return 200, "", false // 本文を見ずに最初の返事（D2）
	case c.input != pgValid:
		return 400, "invalid", false
	case c.road == rPutNew:
		return 201, "", false
	}
	return 200, "", false
}

func TestPhotosMatrix_CallerGone(t *testing.T) {
	e := newPhEnv(t)
	cells, reachedN := 0, 0
	used := map[int]bool{}
	for _, c := range pgCells() {
		cells++
		status, _, reached := pgWant(c)
		used[status] = true
		if reached {
			reachedN++
		}
		t.Run(fmt.Sprintf("%s／%s／%s／%s／%s", c.road, c.who, c.at, c.input, c.key), func(t *testing.T) {
			e.runGone(t, c)
		})
	}
	// 道 4 × 誰が 2 × 時点 3 × 送るもの 3 × 番号札 3。進むのは、前確認の前の全部（72）＋ PUT・作者・正しい JPEG・新しい札の 2 ＋ DELETE・作者の 18
	if cells != 216 || reachedN != 92 {
		t.Errorf("流したマス %d（期待 216）・差しこみ口まで進むマス %d（期待 92）", cells, reachedN)
	}
	for _, s := range []int{401, 403, 204, 400, 200, 201} {
		if !used[s] {
			t.Errorf("結果 %d のマスがない（軸の値が足りない）", s)
		}
	}
}

func (e *phEnv) runGone(t *testing.T, c pgCell) {
	author := e.signup(t, e.nextUser())
	caller := author
	if c.who == wOther {
		caller = e.signup(t, e.nextUser())
	}
	recipe := e.newRecipe(t, author)
	if c.road == rPutRep || c.road == rDelHas {
		e.putOK(t, author.access, recipe, phJPEG(40, 30))
	}
	key := ""
	switch c.key {
	case pgKeyNew:
		key = nextKey()
	case pgKeyDone:
		key = nextKey()
		target := recipe
		if c.road == rDelHas || c.road == rDelNone {
			target = e.newRecipe(t, author) // DELETE の道の写真のある・なしを変えないよう、別のレシピで済ませる
		}
		if rec := e.putImg(author.access, target, key, phJPEG(40, 30)); rec.Code != 201 && rec.Code != 200 {
			t.Fatalf("（準備）済みの札を作れない：%d %s", rec.Code, rec.Body.String())
		}
	}
	var rq phReq
	switch c.input {
	case pgValid:
		rq = phReqOf(phAuto(phJPEG(40, 30)))
	case pgEmpty:
		rq = phReqOf(phAuto([]byte{}))
	}
	method := "PUT"
	if c.road == rDelHas || c.road == rDelNone {
		method = "DELETE"
	}
	beforeObjs := e.objectKeys(t)
	beforeAuthorPhotos := e.count(t, "SELECT COUNT(*) FROM photos WHERE user_id = ?", author.id)
	status, code, reached := pgWant(c)

	var fired atomic.Bool
	e.app.beforeTxHook = func(op string) {
		if op == pgHooks[c.at] && fired.CompareAndSwap(false, true) {
			e.exec(t, "DELETE FROM users WHERE id = ?", caller.id)
		}
	}
	rec := e.raw(method, recipe, caller.access, key, rq)
	e.app.beforeTxHook = nil

	if fired.Load() != reached {
		t.Errorf("差しこみ口 %q が呼ばれた = %v、期待 %v（判定の順が表とちがう）", pgHooks[c.at], fired.Load(), reached)
	}
	if rec.Code != status {
		t.Fatalf("状態番号 %d、期待 %d。本文: %.200s", rec.Code, status, rec.Body.String())
	}
	if code != "" {
		assertErr(t, rec, status, code)
	}
	afterObjs := e.objectKeys(t)
	if !reached {
		// 人は消えていない。断った要求は、写真の行も置き場も変えない（成功の道の中身は、本の表が確かめる）
		if e.count(t, "SELECT COUNT(*) FROM users WHERE id = ?", caller.id) != 1 {
			t.Errorf("差しこみ口まで進まないのに、呼ぶ人が消えた")
		}
		if status >= 400 && (fmt.Sprint(afterObjs) != fmt.Sprint(beforeObjs) || e.count(t, "SELECT COUNT(*) FROM photos WHERE user_id = ?", author.id) != beforeAuthorPhotos) {
			t.Errorf("断ったのに置き場か写真の行が変わった：%v → %v", beforeObjs, afterObjs)
		}
		return
	}
	// 消えた人の行は CASCADE で残らない（写真・番号札・レシピ）
	for _, table := range []string{"photos", "photo_keys", "recipes"} {
		if n := e.count(t, "SELECT COUNT(*) FROM "+table+" WHERE user_id = ?", caller.id); n != 0 {
			t.Errorf("消えた人の %s が %d 行残った", table, n)
		}
	}
	// この要求で置いた物を残さない（前からあった物は、行が消えて孤児になり、掃除が消す）
	if extra := phMinus(afterObjs, beforeObjs); len(extra) != 0 {
		t.Errorf("この要求で置いた物が残った：%v", extra)
	}
	if c.who == wOther {
		// 他人が消えただけ：作者のレシピ・写真・置き場は変わらない
		if e.count(t, "SELECT COUNT(*) FROM recipes WHERE id = ?", recipe) != 1 || e.count(t, "SELECT COUNT(*) FROM photos WHERE user_id = ?", author.id) != beforeAuthorPhotos || fmt.Sprint(afterObjs) != fmt.Sprint(beforeObjs) {
			t.Errorf("他人が消えただけなのに、作者のレシピ・写真が変わった")
		}
	}
}
