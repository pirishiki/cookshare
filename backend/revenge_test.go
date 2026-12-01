package main

// 第 3 段階 3-2 の PR ②：リベンジ版（POST /api/recipes の revengeOf・詳細と家系図の kind）の「落ちるテスト」。
// 場面は docs/scenarios-stage3.md の 3 節 RV1〜RV4・RV8〜RV18（RV5〜RV7 は revenge_stories_test.go）。決まりの本体は docs/api-design-stage3.md の 3 節
// 「`revengeOf` の入力の決まり」「`arrange.kind`（詳細）と枝の `kind`（家系図）」「リベンジ版」の各箇条（文言・順・欄の名前はそこのとおり。ここに書き写さない）。
// 本番のコードは使わず、HTTP 越し（NewHandler）と SQL だけで確かめる（新しい Go の名前は使わない）。
// 実装が作るもの：表 revenge_links（recipe_id が主キー・cook_id。外部キーなし）、詳細 recipe.arrange.kind・家系図 nodes[].kind。
// 「ない」を確かめる所には「ある」の対（RV1 の 201、各場面の直したあとの 201）を付けている。

import (
	"fmt"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// 設計書「`revengeOf` の入力の決まり」の fields.revengeOf の文言（設計書の箇条のとおり。本体は設計書）
const (
	rvMsgBadShape    = "失敗の記録の指定が正しくありません"
	rvMsgNoParent    = "リベンジ版は、元のレシピを指定して作ります"
	rvMsgNotFound    = "失敗の記録が見つかりませんでした"
	rvMsgWrongRecipe = "その失敗の記録は、このレシピのものではありません"
)

// rvEnv は、O（レシピ R の作者）・A（失敗してリベンジする人）・B（別の人）がいる環境。速さの上限は外してある。
type rvEnv struct {
	*ckEnv
	a, b session
}

func newRvEnv(t *testing.T) *rvEnv {
	t.Helper()
	e := newCkEnv(t)
	noRates(t)
	return &rvEnv{ckEnv: e, a: e.signup(t, 2), b: e.signup(t, 3)}
}

// failCook は、token の人が recipe に fail を記録して、記録の番号を返す（over で欄を差しかえ）
func (e *rvEnv) failCook(t *testing.T, token string, recipe int64, over ...map[string]any) int64 {
	t.Helper()
	body := map[string]any{"result": "fail", "reasons": []string{"taste"}}
	for _, o := range over {
		body = withOver(body, o)
	}
	return asInt(dig(okMap(t, e.cook(token, recipe, body, nextKey()), 201), "cook", "id"))
}

// goodCook は、token の人が recipe に good を記録して、記録の番号を返す
func (e *rvEnv) goodCook(t *testing.T, token string, recipe int64) int64 {
	t.Helper()
	return asInt(dig(okMap(t, e.cook(token, recipe, map[string]any{"result": "good"}, nextKey()), 201), "cook", "id"))
}

// revengeBody は、画面と同じ形のアレンジの投稿に revengeOf を足したもの（親の詳細を読み直して作る）
func (e *rvEnv) revengeBody(t *testing.T, parentID int64, cookID any, over map[string]any) map[string]any {
	t.Helper()
	return arrangeBody(e.getRecipe(t, parentID), withOver(map[string]any{"revengeOf": cookID}, over))
}

// mustRevenge は、リベンジ版を 1 本作って（201 でなければテストを止める）、そのレシピの番号を返す
func (e *rvEnv) mustRevenge(t *testing.T, token string, parentID, cookID int64) int64 {
	t.Helper()
	m := okMap(t, e.postRecipe(token, e.revengeBody(t, parentID, cookID, nil), nextKey()), 201)
	return asInt(recipeOf(t, m)["id"])
}

func (e *rvEnv) links(t *testing.T) int { return e.count(t, "SELECT COUNT(*) FROM revenge_links") }

// linkCookOf は、revenge_links の recipe_id の行の cook_id（行がなければ 0）
func (e *rvEnv) linkCookOf(t *testing.T, recipe int64) int {
	t.Helper()
	if e.count(t, "SELECT COUNT(*) FROM revenge_links WHERE recipe_id = ?", recipe) == 0 {
		return 0
	}
	return e.count(t, "SELECT cook_id FROM revenge_links WHERE recipe_id = ?", recipe)
}

// kindOf は、arrange（または家系図の 1 つの枝）の kind を返す。キーがなければ（null でなく欠けていれば）失敗にする
func kindOf(t *testing.T, o map[string]any) any {
	t.Helper()
	v, has := o["kind"]
	if !has {
		t.Errorf("kind のキーがない（null のときも kind: null と書く）: %v", o)
	}
	return v
}

func (e *rvEnv) detailKind(t *testing.T, id int64) any {
	t.Helper()
	return kindOf(t, arrOf(t, e.getRecipe(t, id)))
}

// nodeKind は、レシピ via の家系図から、id の枝の kind を返す
func (e *rvEnv) nodeKind(t *testing.T, via, id int64) any {
	t.Helper()
	n := nodeByID(famNodes(t, e.mustFamily(t, via)), id)
	if n == nil {
		t.Fatalf("家系図（%d から）に %d の枝がない", via, id)
	}
	return kindOf(t, n)
}

// RV1：A が R に fail → revengeOf つきで投稿 → 201。revenge_links に 1 行・arrange.kind が revenge（返事・詳細・家系図）・
// アレンジの数（子の数）は普通のアレンジと同じに数える
func TestRevenge_RV1_PostCreatesLinkAndKind(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	m := okMap(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, c1, nil), nextKey()), 201)
	r := recipeOf(t, m)
	v := asInt(r["id"])
	if got := kindOf(t, arrOf(t, r)); got != "revenge" {
		t.Errorf("201 の返事の recipe.arrange.kind = %v、期待 revenge", got)
	}
	if got := e.detailKind(t, v); got != "revenge" {
		t.Errorf("詳細の arrange.kind = %v、期待 revenge", got)
	}
	if e.links(t) != 1 || e.linkCookOf(t, v) != int(c1) {
		t.Errorf("revenge_links = %d 行・V の cook_id = %d、期待 1 行・%d", e.links(t), e.linkCookOf(t, v), c1)
	}
	if got := e.nodeKind(t, v, v); got != "revenge" {
		t.Errorf("家系図の V の枝の kind = %v、期待 revenge", got)
	}
	if got := e.nodeKind(t, v, e.r); got != nil {
		t.Errorf("家系図の元（R）の枝の kind = %v、期待 null（アレンジでない）", got)
	}
	if got := asInt(arrOf(t, e.getRecipe(t, e.r))["childCount"]); got != 1 {
		t.Errorf("R の childCount = %d、期待 1（リベンジ版も子 1 件に数える）", got)
	}
}

// RV2：他人の記録・good の記録・存在しない記録・消えた記録 → 404 not_found（fields.revengeOf）。何も作らず、番号札も使い切らない。
// 「ある」の対：同じ番号札で、自分の fail の記録にすると 201
func TestRevenge_RV2_NotMyFailIs404(t *testing.T) {
	e := newRvEnv(t)
	own := e.failCook(t, e.a.access, e.r)
	cB := e.failCook(t, e.b.access, e.r)
	cGood := e.goodCook(t, e.a.access, e.r)
	gone := e.failCook(t, e.a.access, e.r)
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", gone), nil, e.a.access), 204)
	before := e.counts(t)
	for name, id := range map[string]int64{"他人の記録": cB, "good の記録": cGood, "存在しない記録": 999999, "消えた記録": gone} {
		fields := assertErr(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, id, nil), "rv2-same"), 404, "not_found")
		if fields["revengeOf"] != rvMsgNotFound {
			t.Errorf("%s：fields.revengeOf = %q、期待 %q", name, fields["revengeOf"], rvMsgNotFound)
		}
		if got := e.counts(t); got != before {
			t.Errorf("%s：404 なのに DB が変わった（アレンジも番号札も残さない）\n  %s\n  %s", name, before, got)
		}
		if e.links(t) != 0 {
			t.Errorf("%s：revenge_links が %d 行（0 のはず）", name, e.links(t))
		}
	}
	m := okMap(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, own, nil), "rv2-same"), 201)
	if kindOf(t, arrOf(t, recipeOf(t, m))) != "revenge" || e.links(t) != 1 {
		t.Errorf("直したあとの 201 が revenge でない・revenge_links が 1 行でない")
	}
}

// RV3：親が記録のレシピと違う → 400 fields.revengeOf。「ある」の対：同じ記録で、親を R にすれば 201
func TestRevenge_RV3_ParentMustBeCooksRecipe(t *testing.T) {
	e := newRvEnv(t)
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	c1 := e.failCook(t, e.a.access, e.r)
	before := e.counts(t)
	fields := assertErr(t, e.postRecipe(e.a.access, e.revengeBody(t, r2, c1, nil), "rv3"), 400, "invalid")
	if fields["revengeOf"] != rvMsgWrongRecipe {
		t.Errorf("fields.revengeOf = %q、期待 %q", fields["revengeOf"], rvMsgWrongRecipe)
	}
	if got := e.counts(t); got != before || e.links(t) != 0 {
		t.Errorf("400 なのに DB が変わった（%s → %s・revenge_links %d 行）", before, got, e.links(t))
	}
	okMap(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, c1, nil), "rv3"), 201)
}

// RV4：R が削除されたあと、parentCopy つきで revengeOf → 201。家系図の元は削除されたレシピ。kind は revenge
func TestRevenge_RV4_ParentDeletedStillWorks(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	body := e.revengeBody(t, e.r, c1, nil) // 削除の前に、画面が持つ親の写しつきで作っておく
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	if e.cooks(t) != 1 {
		t.Fatalf("前提：レシピを消しても記録は残る（cooks = %d）", e.cooks(t))
	}
	r := recipeOf(t, okMap(t, e.postRecipe(e.a.access, body, nextKey()), 201))
	v := asInt(r["id"])
	if got := kindOf(t, arrOf(t, r)); got != "revenge" {
		t.Errorf("kind = %v、期待 revenge", got)
	}
	if arrOf(t, r)["parentDeleted"] != true || e.linkCookOf(t, v) != int(c1) {
		t.Errorf("parentDeleted = %v・cook_id = %d、期待 true・%d", arrOf(t, r)["parentDeleted"], e.linkCookOf(t, v), c1)
	}
	if f := e.mustFamily(t, v); f["rootDeleted"] != true {
		t.Errorf("家系図の rootDeleted = %v、期待 true", f["rootDeleted"])
	}
}

// RV8：revengeOf の形のまちがい（設計書の箇条の全部の行）→ 400 fields.revengeOf。何も作らない。
// 「ある」の対：正しい整数（記録の番号）は 201（最後の行）
func TestRevenge_RV8_BadShapes(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	before := e.counts(t)
	bad := []struct{ name, raw string }{
		{"文字 \"7\"", `"7"`},
		{"文字の数 \"1\"", fmt.Sprintf(`"%d"`, c1)},
		{"小数 1.5", `1.5`},
		{"7.0", `7.0`},
		{"記録の番号.0", fmt.Sprintf("%d.0", c1)},
		{"true", `true`},
		{"false", `false`},
		{"空の配列", `[]`},
		{"配列", fmt.Sprintf("[%d]", c1)},
		{"空のオブジェクト", `{}`},
		{"オブジェクト", `{"id":1}`},
		{"1e3", `1e3`},
		{"0", `0`},
		{"負", `-1`},
		{"桁あふれ", `99999999999999999999`},
		{"空の文字", `""`},
	}
	for i, c := range bad {
		body := e.revengeBody(t, e.r, c1, map[string]any{"revengeOf": omit{}})
		rec := e.postRecipe(e.a.access, rawWith(t, body, "revengeOf", c.raw), fmt.Sprintf("rv8-%d", i))
		fields := assertFieldErr(t, rec, "revengeOf", rvMsgBadShape)
		if len(fields) != 1 {
			t.Errorf("%s：fields = %v、期待 revengeOf だけ（親の欄は正しい）", c.name, fields)
		}
		if got := e.counts(t); got != before || e.links(t) != 0 {
			t.Errorf("%s：400 なのに DB が変わった", c.name)
		}
	}
	// 形のまちがいは、アレンジの欄の形のまちがいと同じ回にまとめて fields に出る（親の番号も壊れていれば両方）
	body := e.revengeBody(t, e.r, c1, map[string]any{"parentRecipeId": "abc", "revengeOf": omit{}})
	fields := assertFieldErr(t, e.postRecipe(e.a.access, rawWith(t, body, "revengeOf", `"7"`), "rv8-both"), "revengeOf", rvMsgBadShape)
	if fields["parentRecipeId"] != msgParentBadID {
		t.Errorf("fields.parentRecipeId = %q、期待 %q（両方入る）", fields["parentRecipeId"], msgParentBadID)
	}
	// ある の対
	okMap(t, e.postRecipe(e.a.access, rawWith(t, e.revengeBody(t, e.r, c1, map[string]any{"revengeOf": omit{}}), "revengeOf", strconv.FormatInt(c1, 10)), "rv8-ok"), 201)
	if e.links(t) != 1 {
		t.Errorf("正しい整数のあとの revenge_links = %d 行、期待 1", e.links(t))
	}
}

// RV9：revengeOf が null・書かない → 「ない」。今までの投稿として 201・revenge_links は 0 行。
// kind は、親があれば arrange・なければ null（キーはある）。「ある」の対：RV1 の revenge
func TestRevenge_RV9_NullAndAbsentMeanNone(t *testing.T) {
	e := newRvEnv(t)
	for name, raw := range map[string]string{"null": "null", "書かない": ""} {
		// 親なし（元のレシピ）
		root := validRecipe()
		if raw != "" {
			okMap(t, e.postRecipe(e.a.access, rawWith(t, root, "revengeOf", raw), "rv9-root-"+name), 201)
		} else {
			okMap(t, e.postRecipe(e.a.access, root, "rv9-root-"+name), 201)
		}
		// 親あり（普通のアレンジ）
		body := e.revengeBody(t, e.r, 1, map[string]any{"revengeOf": omit{}})
		var payload any = body
		if raw != "" {
			payload = rawWith(t, body, "revengeOf", raw)
		}
		r := recipeOf(t, okMap(t, e.postRecipe(e.a.access, payload, "rv9-arr-"+name), 201))
		if got := kindOf(t, arrOf(t, r)); got != "arrange" {
			t.Errorf("%s：普通のアレンジの kind = %v、期待 arrange", name, got)
		}
	}
	if e.links(t) != 0 {
		t.Errorf("revenge_links が %d 行（0 のはず）", e.links(t))
	}
	rootID := asInt(e.mustRecipe(t, e.a.access, validRecipe())["id"])
	if got := e.detailKind(t, rootID); got != nil {
		t.Errorf("元のレシピの kind = %v、期待 null（キーはある）", got)
	}
}

// RV10：revengeOf があるのに parentRecipeId がない（null も）→ 400 fields.revengeOf。
// parentVersion だけ・parentCopy だけも付くと、fields に両方入る。「ある」の対：親を付ければ 201
func TestRevenge_RV10_NeedsParent(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	full := e.revengeBody(t, e.r, c1, nil)
	before := e.counts(t)
	cases := []struct {
		name  string
		over  map[string]any
		extra string // 同じ回に fields に入るはずの欄（なければ空）
	}{
		{"親の欄が全部ない", map[string]any{"parentRecipeId": omit{}, "parentVersion": omit{}, "parentCopy": omit{}}, ""},
		{"parentRecipeId が null", map[string]any{"parentRecipeId": nil, "parentVersion": omit{}, "parentCopy": omit{}}, ""},
		{"parentVersion だけ", map[string]any{"parentRecipeId": omit{}, "parentCopy": omit{}}, "parentVersion"},
		{"parentCopy だけ", map[string]any{"parentRecipeId": omit{}, "parentVersion": omit{}}, "parentCopy"},
	}
	for i, c := range cases {
		rec := e.postRecipe(e.a.access, withOver(full, c.over), fmt.Sprintf("rv10-%d", i))
		fields := assertFieldErr(t, rec, "revengeOf", rvMsgNoParent)
		if c.extra != "" && fields[c.extra] != msgParentNoID {
			t.Errorf("%s：fields.%s = %q、期待 %q（両方入る）", c.name, c.extra, fields[c.extra], msgParentNoID)
		}
		if c.extra == "" && len(fields) != 1 {
			t.Errorf("%s：fields = %v、期待 revengeOf だけ", c.name, fields)
		}
		if got := e.counts(t); got != before || e.links(t) != 0 {
			t.Errorf("%s：400 なのに DB が変わった", c.name)
		}
	}
	okMap(t, e.postRecipe(e.a.access, full, "rv10-ok"), 201)
}

// RV11：判定の順（札 → 形 → アレンジの確認 → 記録 → 親と記録が同じか）
func TestRevenge_RV11_OrderOfChecks(t *testing.T) {
	e := newRvEnv(t)
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	cA := e.failCook(t, e.a.access, e.r)
	cB := e.failCook(t, e.b.access, e.r)
	t.Run("札なし＋壊れた revengeOf は 401", func(t *testing.T) {
		body := e.revengeBody(t, e.r, cA, map[string]any{"revengeOf": omit{}})
		assertErr(t, e.postRecipe("", rawWith(t, body, "revengeOf", `"7"`), "rv11-a"), 401, "unauthorized")
		assertErr(t, e.postRecipe("garbage", rawWith(t, body, "revengeOf", `"7"`), "rv11-a2"), 401, "unauthorized")
	})
	t.Run("他人の記録＋親がちがう（RV2 と RV3 の両方）は 404（400 にしない）", func(t *testing.T) {
		fields := assertErr(t, e.postRecipe(e.a.access, e.revengeBody(t, r2, cB, nil), "rv11-b"), 404, "not_found")
		if fields["revengeOf"] != rvMsgNotFound {
			t.Errorf("fields.revengeOf = %q、期待 %q", fields["revengeOf"], rvMsgNotFound)
		}
		for _, v := range fields {
			if v == rvMsgWrongRecipe {
				t.Errorf("レシピの手がかり（%q）を返した", v)
			}
		}
	})
	t.Run("親が存在しない（アレンジの 404）は記録の確認より先", func(t *testing.T) {
		body := e.revengeBody(t, e.r, cB, map[string]any{"parentRecipeId": 999999})
		fields := assertErr(t, e.postRecipe(e.a.access, body, "rv11-c"), 404, "not_found")
		if fields["parentRecipeId"] != msgParentNotFound {
			t.Errorf("fields.parentRecipeId = %q、期待 %q", fields["parentRecipeId"], msgParentNotFound)
		}
		if _, has := fields["revengeOf"]; has {
			t.Errorf("fields に revengeOf が入った（記録の確認より先に親で止まるはず）: %v", fields)
		}
	})
	t.Run("形のまちがいは、親がなくても 400（親の確認より先）", func(t *testing.T) {
		body := e.revengeBody(t, e.r, cA, map[string]any{"parentRecipeId": 999999, "revengeOf": omit{}})
		assertFieldErr(t, e.postRecipe(e.a.access, rawWith(t, body, "revengeOf", `"7"`), "rv11-d"), "revengeOf", rvMsgBadShape)
	})
	// 「ある」の対：自分の記録・正しい親は 201
	okMap(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, cA, nil), "rv11-ok"), 201)
}

// RV11 の続き（判定の順の上限。2026-11-22 にユーザーが「設計書をコードに合わせる」と決定）：上限（L1〜L3）は、親・記録の確認より先。
// 上限に当たっている人には、他人の記録（本来 404）でも、自分の記録でも 429。何も作らない。「ある」の対：上限を戻すと 404・201
func TestRevenge_RV11_LimitBeforeCookCheck(t *testing.T) {
	e := newRvEnv(t)
	cA := e.failCook(t, e.a.access, e.r)
	cB := e.failCook(t, e.b.access, e.r)
	e.mustRecipe(t, e.a.access, validRecipe()) // A のレシピ 1 件（L2 の上限を 1 にすると、次の投稿は断られる）
	old := maxRecipesPerUser
	maxRecipesPerUser = 1
	t.Cleanup(func() { maxRecipesPerUser = old })
	before := e.counts(t)
	assertErr(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, cB, nil), "rv11-lim-b"), 429, limitRecipe)
	assertErr(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, cA, nil), "rv11-lim-a"), 429, limitRecipe)
	if got := e.counts(t); got != before || e.links(t) != 0 {
		t.Errorf("429 なのに DB が変わった（%s → %s・revenge_links %d 行）", before, got, e.links(t))
	}
	maxRecipesPerUser = old
	assertErr(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, cB, nil), "rv11-lim-b"), 404, "not_found")
	okMap(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, cA, nil), "rv11-lim-a"), 201)
}

// RV12：アレンジの確認で落ちる（409・世代 10 以上・材料の形の 400）→ revenge_links も番号札も作らない。再送で直せば 201
func TestRevenge_RV12_ArrangeChecksLeaveNothing(t *testing.T) {
	t.Run("親の版がちがう 409", func(t *testing.T) {
		e := newRvEnv(t)
		c1 := e.failCook(t, e.a.access, e.r)
		stale := e.revengeBody(t, e.r, c1, nil)
		e.mustPut(t, e.o.access, e.r, editBody(1, map[string]any{"title": "新しい題"}))
		before := e.counts(t)
		// 409 の返事は code・detail・parent（親のいまの詳細）の形（arrange_post_test.go の 409 の確かめと同じ。assertErr は parent を許さない）
		rec409 := e.postRecipe(e.a.access, stale, "rv12-409")
		assertStatus(t, rec409, 409)
		if m := decodeMap(t, rec409); m["code"] != "conflict" {
			t.Errorf("409 の code = %v、期待 conflict", m["code"])
		}
		if got := e.counts(t); got != before || e.links(t) != 0 {
			t.Errorf("409 なのに DB が変わった（%s → %s・revenge_links %d 行）", before, got, e.links(t))
		}
		okMap(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, c1, nil), "rv12-409"), 201) // 同じ番号札で直して再送
		if e.links(t) != 1 {
			t.Errorf("再送のあとの revenge_links = %d 行、期待 1", e.links(t))
		}
	})
	t.Run("世代が 10 以上 400", func(t *testing.T) {
		e := newRvEnv(t)
		ids := e.chain(t, e.a.access, 10)
		last := ids[10]
		c := e.failCook(t, e.a.access, last)
		before := e.counts(t)
		assertFieldErr(t, e.postRecipe(e.a.access, e.revengeBody(t, last, c, nil), "rv12-gen"), "parentRecipeId", msgParentTooDeep)
		if got := e.counts(t); got != before || e.links(t) != 0 {
			t.Errorf("400 なのに DB が変わった")
		}
		// 世代 9 の親なら 201（ある の対）
		c9 := e.failCook(t, e.a.access, ids[9])
		okMap(t, e.postRecipe(e.a.access, e.revengeBody(t, ids[9], c9, nil), "rv12-gen9"), 201)
	})
	t.Run("材料の形 400", func(t *testing.T) {
		e := newRvEnv(t)
		c1 := e.failCook(t, e.a.access, e.r)
		before := e.counts(t)
		assertErr(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, c1, map[string]any{"ingredients": "x"}), "rv12-ing"), 400, "invalid")
		if got := e.counts(t); got != before || e.links(t) != 0 {
			t.Errorf("400 なのに DB が変わった")
		}
		okMap(t, e.postRecipe(e.a.access, e.revengeBody(t, e.r, c1, nil), "rv12-ing"), 201)
	})
}

// RV13：同じ番号札で 2 回 → 2 回目は 200 で最初の返事。revenge_links は 1 行・レシピも 1 件
func TestRevenge_RV13_SameKeyReplays(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	body := e.revengeBody(t, e.r, c1, nil)
	recipesBefore := e.count(t, "SELECT COUNT(*) FROM recipes")
	m1 := okMap(t, e.postRecipe(e.a.access, body, "rv13"), 201)
	m2 := okMap(t, e.postRecipe(e.a.access, body, "rv13"), 200)
	id1, id2 := asInt(recipeOf(t, m1)["id"]), asInt(recipeOf(t, m2)["id"])
	if id1 != id2 {
		t.Errorf("2 回目のレシピ = %d、期待 最初の %d", id2, id1)
	}
	if got := kindOf(t, arrOf(t, recipeOf(t, m2))); got != "revenge" {
		t.Errorf("2 回目の返事の kind = %v、期待 revenge", got)
	}
	if e.links(t) != 1 || e.count(t, "SELECT COUNT(*) FROM recipes") != recipesBefore+1 {
		t.Errorf("revenge_links = %d 行・レシピ %d 件（期待 1 行・%d 件）", e.links(t), e.count(t, "SELECT COUNT(*) FROM recipes"), recipesBefore+1)
	}
}

// RV14：同じ失敗の記録 c1 に、リベンジ版を 2 本（別の番号札）→ 両方 201・revenge_links は 2 行（別々のレシピ・同じ cook_id）
func TestRevenge_RV14_TwoRevengesOneCook(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	v1 := e.mustRevenge(t, e.a.access, e.r, c1)
	v2 := e.mustRevenge(t, e.a.access, e.r, c1)
	if v1 == v2 || e.links(t) != 2 {
		t.Fatalf("V1=%d V2=%d・revenge_links %d 行、期待 別々のレシピ・2 行", v1, v2, e.links(t))
	}
	if e.linkCookOf(t, v1) != int(c1) || e.linkCookOf(t, v2) != int(c1) {
		t.Errorf("cook_id = %d・%d、期待 どちらも %d", e.linkCookOf(t, v1), e.linkCookOf(t, v2), c1)
	}
}

// RV15：投稿の確認と保存の間に、失敗の記録が消される。
//   - 投稿のトランザクションの前に消える → 404 で何も作らない
//   - 投稿が先 → 201 で revenge_links が残り、物語は成立しない（RV25）
//   - 同時に何回重ねても、「リベンジ版のレシピだけがあって revenge_links が無い」形にならない
func TestRevenge_RV15_CookDeletedDuringPost(t *testing.T) {
	t.Run("トランザクションの前に消える", func(t *testing.T) {
		e, app := newCkHookEnv(t)
		noRates(t)
		a := e.signup(t, 2)
		re := &rvEnv{ckEnv: e, a: a}
		c1 := re.failCook(t, a.access, e.r)
		body := re.revengeBody(t, e.r, c1, nil)
		before := e.counts(t)
		var once sync.Once
		app.beforeTxHook = func(op string) {
			if op == "create" {
				once.Do(func() { assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c1), nil, a.access), 204) })
			}
		}
		fields := assertErr(t, e.postRecipe(a.access, body, "rv15-a"), 404, "not_found")
		if fields["revengeOf"] != rvMsgNotFound {
			t.Errorf("fields.revengeOf = %q、期待 %q", fields["revengeOf"], rvMsgNotFound)
		}
		if got := e.counts(t); got != before || re.links(t) != 0 {
			t.Errorf("404 なのにレシピ・revenge_links が残った（%s → %s・%d 行）", before, got, re.links(t))
		}
	})
	t.Run("投稿が先で、あとから消す", func(t *testing.T) {
		e := newRvEnv(t)
		c1 := e.failCook(t, e.a.access, e.r)
		v := e.mustRevenge(t, e.a.access, e.r, c1)
		e.goodCook(t, e.a.access, v)
		if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 1 {
			t.Fatalf("前提：消す前の物語 = %d 件、期待 1", len(got))
		}
		assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c1), nil, e.a.access), 204)
		if e.links(t) != 1 || e.linkCookOf(t, v) != int(c1) {
			t.Errorf("記録を消したあとの revenge_links = %d 行（V の cook_id %d）、期待 1 行（ぶら下がりで残る）", e.links(t), e.linkCookOf(t, v))
		}
		if got := storyItems(t, e.stories(e.a.access, "")); len(got) != 0 {
			t.Errorf("記録を消したあとの物語 = %d 件、期待 0", len(got))
		}
	})
	t.Run("同時に投稿と削除を重ねる", func(t *testing.T) {
		e := newRvEnv(t)
		created := 0
		for round := 0; round < 25; round++ {
			c := e.failCook(t, e.a.access, e.r)
			body := e.revengeBody(t, e.r, c, nil)
			key := fmt.Sprintf("rv15-race-%d", round)
			recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder {
				if i == 0 {
					return e.postRecipe(e.a.access, body, key)
				}
				return e.call("DELETE", fmt.Sprintf("/api/cooks/%d", c), nil, e.a.access)
			})
			if recs[1].Code != 204 {
				t.Fatalf("%d 回目：記録の削除 = %d、期待 204", round, recs[1].Code)
			}
			switch recs[0].Code {
			case 201:
				created++
			case 404:
			default:
				t.Fatalf("%d 回目：投稿 = %d、期待 201 か 404。本文: %s", round, recs[0].Code, recs[0].Body.String())
			}
		}
		kids := e.count(t, "SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?", e.r)
		orphans := e.count(t, "SELECT COUNT(*) FROM recipes r WHERE r.parent_recipe_id = ? AND NOT EXISTS (SELECT 1 FROM revenge_links l WHERE l.recipe_id = r.id)", e.r)
		if kids != created || e.links(t) != created || orphans != 0 {
			t.Errorf("子 %d 件・revenge_links %d 行・revenge_links のない子 %d 件、期待 201 の数 %d 件・%d 行・0 件", kids, e.links(t), orphans, created, created)
		}
	})
}

// RV16：kind の全部の行（詳細の arrange.kind と家系図の nodes[].kind）。元＝null・アレンジ＝arrange・リベンジ＝revenge・
// 削除された場所取り＝null・リベンジ版の子＝arrange。一覧の 1 件にも kind を入れる（2026-11-22 にユーザーが決定。arrange の欄は入れない）。既存の欄は変えない
func TestRevenge_RV16_KindTable(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	plain := asInt(e.arrangeFrom(t, e.b.access, e.r, nil)["id"])         // 普通のアレンジ
	v := e.mustRevenge(t, e.a.access, e.r, c1)                           // リベンジ版
	child := asInt(e.arrangeFrom(t, e.b.access, v, nil)["id"])           // リベンジ版の子（普通のアレンジ）
	placeholder := asInt(e.arrangeFrom(t, e.b.access, e.r, nil)["id"])   // あとで消す（子を持たせて場所取りにする）
	grand := asInt(e.arrangeFrom(t, e.a.access, placeholder, nil)["id"]) // 場所取りの子
	assertStatus(t, e.deleteRecipe(e.b.access, placeholder), 204)
	_ = grand
	rows := []struct {
		name string
		id   int64
		want any
	}{
		{"元のレシピ", e.r, nil},
		{"普通のアレンジ", plain, "arrange"},
		{"リベンジ版", v, "revenge"},
		{"リベンジ版の子", child, "arrange"},
	}
	for _, c := range rows {
		if got := e.detailKind(t, c.id); got != c.want {
			t.Errorf("%s：詳細の kind = %v、期待 %v", c.name, got, c.want)
		}
		if got := e.nodeKind(t, v, c.id); got != c.want {
			t.Errorf("%s：家系図の kind = %v、期待 %v", c.name, got, c.want)
		}
	}
	// 削除された場所取りの枝は null（詳細は読めない）
	if got := e.nodeKind(t, v, placeholder); got != nil {
		t.Errorf("削除された場所取りの枝の kind = %v、期待 null", got)
	}
	// 既存の欄は変わらない：arrange のキーは今までの 9 つに kind を足しただけ
	keys := sortedKeys(arrOf(t, e.getRecipe(t, v)))
	if got, want := strings.Join(keys, ","), strings.Join(append(append([]string{}, arrangeKeys...), "kind"), ","); !sameKeySet(got, want) {
		t.Errorf("arrange のキー = %s、期待 %s（今の 9 つ + kind）", got, want)
	}
	n := nodeByID(famNodes(t, e.mustFamily(t, v)), v)
	wantNode := "author,changes,childCount,createdAt,deleted,generation,id,kind,moreChanges,parentId,stepChanges,title"
	if got := strings.Join(sortedKeys(n), ","); got != wantNode {
		t.Errorf("家系図の枝のキー = %s、期待 %s", got, wantNode)
	}
	// 一覧の 1 件にも kind を入れる（詳細と同じ決まり。2026-11-22 にユーザーが決定）。arrange の欄は入れない（今までどおり）
	items, _, _ := e.listItems(t, "")
	if len(items) == 0 {
		t.Fatal("一覧が空")
	}
	want := map[int64]any{e.r: nil, plain: "arrange", v: "revenge", child: "arrange", grand: "arrange"}
	seen := 0
	for _, it := range items {
		if _, has := it["arrange"]; has {
			t.Errorf("一覧の 1 件に arrange が入っている: %v", it)
		}
		w, known := want[asInt(it["id"])]
		if !known {
			continue
		}
		seen++
		if got := kindOf(t, it); got != w {
			t.Errorf("一覧の %d の kind = %v、期待 %v", asInt(it["id"]), got, w)
		}
	}
	if seen != len(want) {
		t.Errorf("一覧に出たレシピ = %d 件、期待 %d 件（場所取りは一覧に出ない）", seen, len(want))
	}
}

// RV16 の続き（一覧の kind。2026-11-22 にユーザーが決定）：並び 3 つ（新しい順・更新順・アレンジが多い順）の全部で、
// 読み進め（before）の 2 ページ目以降も、1 件ずつ kind が詳細と同じ決まりで付く。一覧の 1 回の問い合わせの数は、件数で増えない
func TestRevenge_RV16_ListKindEverySortAndPage(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	want := map[int64]any{e.r: nil}
	for i := 0; i < 12; i++ { // 普通のアレンジ・リベンジ版・元のレシピを、ページの境目（20 件）をまたぐ数だけ混ぜる
		want[asInt(e.arrangeFrom(t, e.b.access, e.r, nil)["id"])] = "arrange"
		want[e.mustRevenge(t, e.a.access, e.r, c1)] = "revenge"
		want[asInt(e.mustRecipe(t, e.b.access, validRecipe())["id"])] = nil
	}
	for _, sort := range []string{"", "sort=created", "sort=updated", "sort=arranged"} {
		got := map[int64]any{}
		query, pages := sort, 0
		for {
			items, next, _ := e.listItems(t, query)
			pages++
			for _, it := range items {
				got[asInt(it["id"])] = kindOf(t, it)
			}
			if next == nil || pages > 5 {
				break
			}
			query = strings.TrimPrefix(sort+"&before="+beforeParam(t, next), "&")
		}
		if pages < 2 {
			t.Errorf("%q：1 ページで終わった（読み進めの kind を確かめられていない）", sort)
		}
		if len(got) != len(want) {
			t.Errorf("%q：一覧に出たレシピ = %d 件、期待 %d 件", sort, len(got), len(want))
		}
		for id, w := range want {
			if g, ok := got[id]; !ok || g != w {
				t.Errorf("%q：%d の kind = %v（出た=%v）、期待 %v", sort, id, g, ok, w)
			}
		}
	}
}

// 一覧の問い合わせの数は、件数（リベンジ版の数）で増えない（kind を行ごとの問い合わせで引かない）
func TestRevenge_RV16_ListKindQueryCountDoesNotGrow(t *testing.T) {
	noRates(t)
	measure := func(n int) map[string]int64 {
		e, cnt := newCountingEnv(t)
		o, a := e.signup(t, 1), e.signup(t, 2)
		root := asInt(e.mustRecipe(t, o.access, validRecipe())["id"])
		c := asInt(dig(okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", root), map[string]any{"result": "fail"}, a.access), 201), "cook", "id"))
		for i := 0; i < n; i++ {
			okMap(t, e.postRecipe(a.access, arrangeBody(e.getRecipe(t, root), map[string]any{"revengeOf": c}), nextKey()), 201)
		}
		out := map[string]int64{}
		for _, sort := range []string{"", "sort=updated", "sort=arranged"} {
			before := atomic.LoadInt64(cnt)
			items, _, _ := e.listItems(t, sort)
			out[sort] = atomic.LoadInt64(cnt) - before
			if len(items) != min(n+1, 20) {
				t.Fatalf("（準備の失敗）%q の一覧 = %d 件、期待 %d", sort, len(items), min(n+1, 20))
			}
		}
		return out
	}
	small, large := measure(2), measure(19)
	for sort, n := range small {
		if n == 0 || large[sort] != n {
			t.Errorf("%q：一覧の問い合わせの回数が 3 件で %d 回、20 件で %d 回（件数で増えてはいけない）", sort, n, large[sort])
		}
	}
}

// sameKeySet は、カンマ区切りのキーの並びが、順番によらず同じ集合か
func sameKeySet(a, b string) bool {
	x, y := strings.Split(a, ","), strings.Split(b, ",")
	if len(x) != len(y) {
		return false
	}
	seen := map[string]int{}
	for _, k := range x {
		seen[k]++
	}
	for _, k := range y {
		seen[k]--
	}
	for _, n := range seen {
		if n != 0 {
			return false
		}
	}
	return true
}

// RV17：親 R を削除したあとの V の詳細・家系図 → kind は revenge のまま。親は削除されたレシピ
func TestRevenge_RV17_KindSurvivesParentDelete(t *testing.T) {
	e := newRvEnv(t)
	c1 := e.failCook(t, e.a.access, e.r)
	v := e.mustRevenge(t, e.a.access, e.r, c1)
	if e.detailKind(t, v) != "revenge" {
		t.Fatal("前提：消す前の kind が revenge でない")
	}
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	if got := e.detailKind(t, v); got != "revenge" {
		t.Errorf("親を消したあとの詳細の kind = %v、期待 revenge", got)
	}
	if arrOf(t, e.getRecipe(t, v))["parentDeleted"] != true {
		t.Errorf("parentDeleted が true でない")
	}
	if got := e.nodeKind(t, v, v); got != "revenge" {
		t.Errorf("親を消したあとの家系図の kind = %v、期待 revenge", got)
	}
	if got := e.nodeKind(t, v, e.r); got != nil {
		t.Errorf("削除された親の枝の kind = %v、期待 null", got)
	}
}

// RV18：アレンジの数（子の数・家族の数・人数・「アレンジが多い順」）は、リベンジ版でも普通のアレンジと同じ。
// 同じ手順を 2 つの環境で行い（片方は revengeOf あり・片方はなし）、kind 以外が一致することで確かめる
func TestRevenge_RV18_CountsLikePlainArrange(t *testing.T) {
	run := func(revenge bool) (arrR, arrV string, order string) {
		e := newRvEnv(t)
		c1 := e.failCook(t, e.a.access, e.r)
		over := map[string]any{}
		if revenge {
			over["revengeOf"] = c1
		}
		body := arrangeBody(e.getRecipe(t, e.r), over)
		v := asInt(recipeOf(t, okMap(t, e.postRecipe(e.a.access, body, "rv18"), 201))["id"])
		e.arrangeFrom(t, e.b.access, e.r, nil)
		strip := func(id int64) string {
			a := arrOf(t, e.getRecipe(t, id))
			delete(a, "kind")
			return fmt.Sprint(a)
		}
		items, _, _ := e.listItems(t, "sort=arranged")
		return strip(e.r), strip(v), fmt.Sprint(itemIDs(items))
	}
	pr, pv, po := run(false)
	rr, rv, ro := run(true)
	if pr != rr || pv != rv || po != ro {
		t.Errorf("リベンジ版が普通のアレンジと同じに数えられていない\n普通 R: %s\nリベンジ R: %s\n普通 V: %s\nリベンジ V: %s\n普通 並び: %s\nリベンジ 並び: %s", pr, rr, pv, rv, po, ro)
	}
	if !strings.Contains(rr, "childCount:2") {
		t.Errorf("R の arrange = %s、期待 childCount:2（リベンジ版と普通のアレンジの 2 件）", rr)
	}
}
