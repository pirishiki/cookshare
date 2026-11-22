package main

// アレンジ（フォーク）の投稿・詳細の arrange 欄・削除の記録（第 2 段階 2-1）。
// 決まりは docs/api-design-arrange.md（2〜4 節・8 節）と docs/scenarios-arrange.md。
// SQL は、このファイルと store.go・recipes.go にまとめる。トランザクションの中では tx だけを使う（接続が 1 本なので、db を使うと止まる）

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
)

// 世代の上限（api-design-arrange.md 2.4 節）。親の generation がこれ以上なら、子は作れない
const maxGeneration = 10

// アレンジの欄の、まちがいの文言（api-design-arrange.md 3.2 節）
const (
	textParentBadID      = "元のレシピの指定が正しくありません"
	textParentBadVersion = "元のレシピの版が分かりません。画面を読み込み直してください"
	textParentNoID       = "元のレシピが指定されていません"
	textParentBadCopy    = "元のレシピの写しが正しくありません。画面を読み込み直してください"
	textParentNotFound   = "元のレシピが見つかりませんでした"
	textParentTooDeep    = "これ以上アレンジを重ねられません（10 世代までです）"
	textParentConflict   = "元のレシピが先に更新されました。元のレシピを読み込み直してください"
)

// リベンジ版の欄（revengeOf）の、まちがいの文言（docs/api-design-stage3.md の 3 節「`revengeOf` の入力の決まり」の箇条のとおり）
const (
	textRevengeBadShape    = "失敗の記録の指定が正しくありません"
	textRevengeNoParent    = "リベンジ版は、元のレシピを指定して作ります"
	textRevengeNotFound    = "失敗の記録が見つかりませんでした"
	textRevengeWrongRecipe = "その失敗の記録は、このレシピのものではありません"
)

// 詳細の arrange.kind・家系図の nodes[].kind の値（docs/api-design-stage3.md の 3 節「`arrange.kind`（詳細）と枝の `kind`（家系図）」）。
// アレンジでないレシピ（元のレシピ・削除された場所取りの枝）は null
var (
	kindArrange = "arrange"
	kindRevenge = "revenge"
)

// arrangeKind は、kind の値を決める：revenge_links に行があれば revenge、なければ親があるとき arrange、どちらでもなければ null（nil）
func arrangeKind(hasParent, hasRevengeLink bool) *string {
	switch {
	case hasRevengeLink:
		return &kindRevenge
	case hasParent:
		return &kindArrange
	}
	return nil
}

// ---------------------------------------------------------------------------
// 送られてくる形・返す形
// ---------------------------------------------------------------------------

// snapshotJSON は、親の材料・手順の写し（base_snapshot と parentCopy の形）。
// 親のタイトル・説明・調理時間・人数分は入れない（差分に出さないため。親の削除後にタイトルを残さないため）
type snapshotJSON struct {
	Ingredients []ingredientJSON `json:"ingredients"`
	Steps       []string         `json:"steps"`
}

// arrangeRequest は、投稿の本文の parentRecipeId・parentVersion・parentCopy を確かめたあとの値
type arrangeRequest struct {
	parentID   int64
	version    int64
	parentCopy *parentCopyInput // nil は「ない」。親の行がもう無いときだけ使う（A10）
	revengeOf  int64            // リベンジ版の、自分の fail の記録の番号（0 は「ない」。readRevengeOf が読む）
}

// arrangeJSON は、詳細の返事の recipe に足す arrange 欄（api-design-arrange.md 4 節）
type arrangeJSON struct {
	ParentRecipeID    *int64  `json:"parentRecipeId"`
	ParentDeleted     bool    `json:"parentDeleted"`
	ParentTitle       *string `json:"parentTitle"`
	RootRecipeID      int64   `json:"rootRecipeId"`
	RootDeleted       bool    `json:"rootDeleted"`
	Generation        int64   `json:"generation"`
	ChildCount        int64   `json:"childCount"`
	FamilySize        *int64  `json:"familySize"`
	FamilyAuthorCount *int64  `json:"familyAuthorCount"`
	Kind              *string `json:"kind"` // "arrange"・"revenge"・null（3-2 の PR ②。arrangeKind が決める）
}

// parentConflictBody は、アレンジの投稿の 409 の返事。親のいまの詳細を parent に入れる
// （編集の 409 の recipe とは別の名前にして、画面が取りちがえないようにする）
type parentConflictBody struct {
	Code   string     `json:"code"`
	Detail string     `json:"detail"`
	Parent recipeJSON `json:"parent"`
}

// ---------------------------------------------------------------------------
// 本文の確認（親のあるなしを調べる前。api-design-arrange.md 3.1 節の 3）
// ---------------------------------------------------------------------------

// readArrangeRequest は、本文のオブジェクトから、アレンジの 3 つの欄を読む。
// まちがいは fields に足す（呼ぶ側が、ほかの欄のまちがいとまとめて 400 にする）。
// parentRecipeId がない（書かない・null）ときは nil（今までどおりの新しいレシピ）
func readArrangeRequest(obj map[string]json.RawMessage, fields map[string]string) *arrangeRequest {
	// present は、欄が書いてあって null でないか（null は「ない」と同じ扱い）
	present := func(key string) (json.RawMessage, bool) {
		raw, ok := obj[key]
		if !ok || string(bytes.TrimSpace(raw)) == "null" {
			return nil, false
		}
		return raw, true
	}
	idRaw, hasID := present("parentRecipeId")
	verRaw, hasVer := present("parentVersion")
	copyRaw, hasCopy := present("parentCopy")

	if !hasID {
		// 親の指定がないのに、版や写しだけがある。両方あれば両方の欄に出す（3.2 節）
		if hasVer {
			fields["parentVersion"] = textParentNoID
		}
		if hasCopy {
			fields["parentCopy"] = textParentNoID
		}
		return nil
	}

	req := &arrangeRequest{}
	var ok bool
	if req.parentID, ok = parsePositiveInt(idRaw); !ok {
		fields["parentRecipeId"] = textParentBadID
	}
	// 版は、親の指定があるときは必須（書かない・null もまちがい）
	if !hasVer {
		fields["parentVersion"] = textParentBadVersion
	} else if req.version, ok = parsePositiveInt(verRaw); !ok {
		fields["parentVersion"] = textParentBadVersion
	}
	// 写しの形（オブジェクト・配列・行の型）は、親がいても先に確かめる（親がいるときは、中身は読まずに捨てる）
	if hasCopy {
		snap, ok := parseParentCopy(copyRaw)
		if !ok {
			fields["parentCopy"] = textParentBadCopy
		} else {
			req.parentCopy = &snap
		}
	}
	return req
}

// readRevengeOf は、本文の revengeOf（リベンジ版の、自分の fail の記録の番号）を読む（docs/api-design-stage3.md の 3 節
// 「`revengeOf` の入力の決まり」の箇条のとおり）。arr は readArrangeRequest の結果（nil＝parentRecipeId がない）。
// まちがいは fields に足す（アレンジの欄の形のまちがいと同じ回にまとめて 400 にする。親のあるなしを調べる前）：
//   - 書かない・null は「ない」（今までの投稿）
//   - 形（正の整数でない）が先。形がまちがっていれば、親がないことは言わない（1 つの欄に 1 つの理由）
//   - 形は正しいのに parentRecipeId がない（arr が nil）は、リベンジ版はアレンジの 1 種類なので 400。
//     parentVersion・parentCopy だけがあるときの 400（readArrangeRequest が足す）とは別の欄なので、両方入る
//
// 正しければ arr.revengeOf に入れる（記録が自分の fail か・親と同じレシピかは、保存のトランザクションの中で確かめる）
func readRevengeOf(obj map[string]json.RawMessage, fields map[string]string, arr *arrangeRequest) {
	raw, has := obj["revengeOf"]
	if !has || string(bytes.TrimSpace(raw)) == "null" {
		return
	}
	n, ok := parsePositiveInt(raw) // 読み方は parentRecipeId と同じ（文字・小数・7.0・1e3・真偽・配列・オブジェクト・0 以下・桁あふれは不可）
	if !ok {
		fields["revengeOf"] = textRevengeBadShape
		return
	}
	if arr == nil {
		fields["revengeOf"] = textRevengeNoParent
		return
	}
	arr.revengeOf = n
}

// checkRevengeCook は、リベンジ版の記録（arr.revengeOf）を、投稿のトランザクションの中で確かめる（アレンジの確認のあと。3 節の「判定の順」）：
//   - 自分（userID）の fail の記録でない（他人の記録・good・ない・消えた）→ revengeNotFound（404。他人の記録があるかを教えない）
//   - 記録のレシピが親（arr.parentID）と同じでない → revengeWrongRecipe（400）
//
// 404 を 400 より先にするのは、他人の記録の番号に、レシピの手がかりを返さないため（条件に user_id と result を入れて 1 回で引く）。
// 同じトランザクションの中で確かめるので、確かめてから revenge_links を書くまでの間に、記録が消されることはない（接続 1 本。RV15）
func checkRevengeCook(tx *sql.Tx, userID int64, arr *arrangeRequest) (parentOutcome, error) {
	var recipeID int64
	err := tx.QueryRow("SELECT recipe_id FROM cooks WHERE id = ? AND user_id = ? AND result = 'fail'", arr.revengeOf, userID).Scan(&recipeID)
	if errors.Is(err, sql.ErrNoRows) {
		return revengeNotFound, nil
	}
	if err != nil {
		return parentOK, err
	}
	if recipeID != arr.parentID {
		return revengeWrongRecipe, nil
	}
	return parentOK, nil
}

// parsePositiveInt は、JSON の整数で 1 以上だけを通す。
// 文字（"7"）・小数（1.5・7.0）・指数（1e3）・true・配列・オブジェクト・int64 の桁あふれは ok=false
// （strconv.ParseInt は、数字と先頭の符号しか読まないので、これらは全部失敗になる）
func parsePositiveInt(raw json.RawMessage) (int64, bool) {
	n, err := strconv.ParseInt(strings.TrimSpace(string(raw)), 10, 64)
	if err != nil || n < 1 {
		return 0, false
	}
	return n, true
}

// parentCopyInput は、形を確かめたあとの parentCopy（中身はまだ整えていない）
type parentCopyInput struct {
	ingredients []ingredientInput
	steps       []*string
}

// parseParentCopy は、parentCopy（{"ingredients": […], "steps": […]}）の「形」だけを確かめる：
// オブジェクトである・ingredients と steps が配列である（null も配列でない）・行の型（材料は名前と量が文字のオブジェクト、手順は文字）。
// 形がちがえば ok=false。知らない欄は無視する。
// 中身の決まり（行数・字数・使えない字・空の行）は、ここでは見ない。親がいるときは写しを読まずに捨てるので、
// 古い行が親（今の決まりに合わない字・手順 0 個）でも、画面がいつも送る写しのせいで正しい操作が 400 にならないようにする
// （PR 前レビューの指摘 3）。中身は、写しを使うとき（親が削除済み）だけ clean で確かめる
func parseParentCopy(raw json.RawMessage) (parentCopyInput, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return parentCopyInput{}, false
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return parentCopyInput{}, false
	}
	// isArray は、欄があり、JSON の配列であるか（null・文字・オブジェクトは配列でない）
	isArray := func(key string) bool {
		v := bytes.TrimSpace(obj[key])
		return len(v) > 0 && v[0] == '['
	}
	if !isArray("ingredients") || !isArray("steps") {
		return parentCopyInput{}, false
	}
	var in parentCopyInput
	if json.Unmarshal(obj["ingredients"], &in.ingredients) != nil || json.Unmarshal(obj["steps"], &in.steps) != nil {
		return parentCopyInput{}, false // 行が数・配列、名前が数、手順が数、など
	}
	return in, true
}

// clean は、写しの中身を、投稿の材料・手順と同じ決まり（前後の字の取りのぞき・空の行の取りのぞき・行数・字数・使えない字）で整える。
// 決まりに合わなければ ok=false
func (in parentCopyInput) clean() (snapshotJSON, bool) {
	ings, ingMsg := cleanIngredients(in.ingredients)
	steps, stepMsg := cleanSteps(in.steps)
	if ingMsg != "" || stepMsg != "" {
		return snapshotJSON{}, false
	}
	return snapshotJSON{Ingredients: ings, Steps: steps}, true
}

// ---------------------------------------------------------------------------
// recipes の行の「親・元・世代」
// ---------------------------------------------------------------------------

// arrangeRow は、recipes の 1 行の、アレンジのつながり（親・元・世代）
type arrangeRow struct {
	id         int64
	parent     sql.NullInt64
	root       sql.NullInt64
	generation int64
}

// selfParent は、親の番号が自分の番号になっている壊れた行か（手で DB を直した・古い版のバグ。2.5 節）
func (r arrangeRow) selfParent() bool { return r.parent.Valid && r.parent.Int64 == r.id }

// effectiveParent は、親の番号を返す。親がない・親が自分（輪）のときは ok=false（元のレシピとして扱う）
func (r arrangeRow) effectiveParent() (int64, bool) {
	if !r.parent.Valid || r.selfParent() {
		return 0, false
	}
	return r.parent.Int64, true
}

// effectiveRoot は、いちばん元のレシピの番号を返す（詳細の rootRecipeId・子の root_recipe_id・削除の記録で同じものを使う）。
//   - 元のレシピ（親なし・親が自分）は、自分の番号
//   - 子は root_recipe_id。壊れた行で NULL なら、親の番号で代用する（2.5 節）
func (r arrangeRow) effectiveRoot() int64 {
	parent, ok := r.effectiveParent()
	switch {
	case !ok:
		return r.id
	case r.root.Valid:
		return r.root.Int64
	default:
		return parent
	}
}

// ---------------------------------------------------------------------------
// 投稿：親を読んで、子のつながりと写しを決める（insertRecipe のトランザクションの中）
// ---------------------------------------------------------------------------

// parentOutcome は、親を確かめた結果
type parentOutcome int

const (
	parentOK           parentOutcome = iota // 子を作ってよい（親がいない＝元のレシピのときもこれ）
	parentNotFound                          // 404：番号が一度も使われていない、または削除済みで写しがない
	parentTooDeep                           // 400：親の世代が上限
	parentConflict                          // 409：親の版がちがう
	parentBadCopy                           // 400：親が削除済みで、使う写し（parentCopy）の中身が決まりに合わない
	revengeNotFound                         // 404：revengeOf が、自分の fail の記録でない（3-2 の PR ②。checkRevengeCook）
	revengeWrongRecipe                      // 400：revengeOf の記録のレシピが、親と同じでない
)

// childLink は、新しいレシピに書く 4 列。元のレシピは、全部 nil と世代 0（NULL のまま）
type childLink struct {
	parentID   *int64
	rootID     *int64
	generation int64
	snapshot   *string // base_snapshot の JSON
}

// parentResolution は、resolveParent の結果
type parentResolution struct {
	outcome   parentOutcome
	link      childLink
	current   recipeJSON // parentConflict のとき、親のいまの詳細
	fromCopy  bool       // 親が削除済みで、写しを parentCopy から作った
	hadRecord bool       // fromCopy のとき、削除の記録があったか
}

// resolveParent は、トランザクションの中で親を読み、確認の順番（api-design-arrange.md 3.1 節の 5）どおりに確かめて、
// 子のつながり（親・元・世代）と写しを決める：
//   - 親の行がある：世代（400）→ 版（409）→ 写しは親の行から作る（parentCopy は読まずに捨てる。D2）
//   - 親の行がない：番号が一度も使われていない・parentCopy がない → 404。
//     使われたことがあり parentCopy がある → 世代・元の番号は削除の記録から（記録がなければ元のレシピだった扱い）→ 世代（400）→
//     写しは parentCopy から（版は比べない。比べる親がいない）
//
// 同じトランザクションの中で読むので、読んでから書くまでの間に、親が編集・削除されることはない（接続が 1 本）
func resolveParent(tx *sql.Tx, arr *arrangeRequest) (parentResolution, error) {
	var p arrangeRow
	var version int64
	err := tx.QueryRow("SELECT id, parent_recipe_id, root_recipe_id, generation, version FROM recipes WHERE id = ?", arr.parentID).
		Scan(&p.id, &p.parent, &p.root, &p.generation, &version)
	switch {
	case err == nil:
		return resolveLiveParent(tx, arr, p, version)
	case !errors.Is(err, sql.ErrNoRows):
		return parentResolution{}, err
	}

	// 親の行がない。写しがなければ、親から作れないので 404
	if arr.parentCopy == nil {
		return parentResolution{outcome: parentNotFound}, nil
	}
	// 番号が使われたことがあるか：AUTOINCREMENT の「これまでに付いた最大の番号」（sqlite_sequence）以下か。
	// 番号は使い回さないので、これ以下で行がない＝削除済み。より大きい番号は、一度も使われていない（打ちまちがい・戻しのあと）
	var seq int64
	err = tx.QueryRow("SELECT seq FROM sqlite_sequence WHERE name = 'recipes'").Scan(&seq)
	if err != nil && !errors.Is(err, sql.ErrNoRows) { // 行がない＝まだ 1 件も作られていない（seq＝0）
		return parentResolution{}, err
	}
	if arr.parentID > seq {
		return parentResolution{outcome: parentNotFound}, nil
	}
	// 世代・元の番号は、画面からは受け取らず、削除の記録から決める（他人の家族に偽の子を足させないため。2.6 節）。
	// 記録がない＝記録の表ができる前（アレンジがまだ無かった時期）の削除なので、元のレシピだった扱い
	root, gen, hadRecord := arr.parentID, int64(0), true
	err = tx.QueryRow("SELECT root_recipe_id, generation FROM deleted_recipes WHERE id = ?", arr.parentID).Scan(&root, &gen)
	if errors.Is(err, sql.ErrNoRows) {
		root, gen, hadRecord = arr.parentID, 0, false
	} else if err != nil {
		return parentResolution{}, err
	}
	if gen >= maxGeneration {
		return parentResolution{outcome: parentTooDeep}, nil
	}
	// 写しを parentCopy から作るときだけ、中身の決まり（行数・字数・使えない字・空の行）を、投稿の材料・手順と同じ部品で当てる
	copied, ok := arr.parentCopy.clean()
	if !ok {
		return parentResolution{outcome: parentBadCopy}, nil
	}
	snap, err := marshalSnapshot(copied)
	if err != nil {
		return parentResolution{}, err
	}
	pid := arr.parentID
	return parentResolution{
		outcome:   parentOK,
		link:      childLink{parentID: &pid, rootID: &root, generation: gen + 1, snapshot: &snap},
		fromCopy:  true,
		hadRecord: hadRecord,
	}, nil
}

// resolveLiveParent は、親の行があるときの確かめ（世代 → 版）と、親の行からの写しづくり
func resolveLiveParent(tx *sql.Tx, arr *arrangeRequest, p arrangeRow, version int64) (parentResolution, error) {
	// 世代の上限が先（3.1 節の順。版がちがっていても、上限なら 400）
	if p.generation >= maxGeneration {
		return parentResolution{outcome: parentTooDeep}, nil
	}
	// 版がちがう（進んでいる・手元のほうが大きい）なら 409。親のいまの詳細を、同じトランザクションの中で読んで返す
	if version != arr.version {
		current, found, err := loadRecipeFrom(tx, p.id)
		if err != nil {
			return parentResolution{}, err
		}
		if !found { // いま読んだばかりなので起きないはず。起きたら何も作らずに 500
			return parentResolution{}, errors.New("親のレシピが読めない")
		}
		return parentResolution{outcome: parentConflict, current: current}, nil
	}
	// 写しは、親の保存済みの材料・手順（入れた順のまま）から、サーバーが作る（D2）
	ings, steps, err := readChildren(tx, p.id)
	if err != nil {
		return parentResolution{}, err
	}
	snap, err := marshalSnapshot(snapshotJSON{Ingredients: ings, Steps: steps})
	if err != nil {
		return parentResolution{}, err
	}
	pid, root := p.id, p.effectiveRoot() // 子の元＝親の元（親が元のレシピなら、親の番号）
	return parentResolution{
		outcome: parentOK,
		link:    childLink{parentID: &pid, rootID: &root, generation: p.generation + 1, snapshot: &snap},
	}, nil
}

// marshalSnapshot は、写しを JSON の文字にする。空でも null ではなく [] にする（2.2 節）
func marshalSnapshot(s snapshotJSON) (string, error) {
	if s.Ingredients == nil {
		s.Ingredients = []ingredientJSON{}
	}
	if s.Steps == nil {
		s.Steps = []string{}
	}
	b, err := json.Marshal(s)
	return string(b), err
}

// ---------------------------------------------------------------------------
// 詳細の arrange 欄
// ---------------------------------------------------------------------------

// loadArrange は、詳細の arrange 欄を作る。数（子の数・家族の数・人数）は保存せず、読むたびに数える
// （保存した数は、2 回押し・2 つのタブ・削除でずれるため）。問い合わせは 1 回（中の小さな問い合わせで数える）。
// ownerID は、このレシピの作者（元のレシピのとき、家族の人数から外す）
func loadArrange(q queryer, row arrangeRow, ownerID int64) (arrangeJSON, error) {
	a := arrangeJSON{Generation: row.generation, RootRecipeID: row.effectiveRoot()}
	parent, hasParent := row.effectiveParent()
	var parentArg any // 親がなければ NULL を渡す（小さな問い合わせは NULL・0 を返す）
	if hasParent {
		a.ParentRecipeID = &parent
		parentArg = parent
	}
	isRoot := !hasParent

	// ?1＝親の番号、?2＝元の番号、?3＝自分の番号、?4＝元のレシピか（1/0）、?5＝自分の作者。
	// 家族＝元の番号が自分のレシピ（壊れた行で元の番号が NULL なら、親の番号が自分のもの。2.5 節の「親を元として扱う」）。
	// 自分自身（親が自分の壊れた行）は、子・家族に数えない
	// 最後の列は、revenge_links に自分の行があるか（kind を決める。主キーで引くので 1 行だけ見る）
	var parentTitle sql.NullString
	var parentExists, rootExists, children, familyOthers, familyAuthors, revengeLink int64
	isRootArg := 0
	if isRoot {
		isRootArg = 1
	}
	err := q.QueryRow(`SELECT
		(SELECT title FROM recipes WHERE id = ?1),
		(SELECT COUNT(*) FROM recipes WHERE id = ?1),
		(SELECT COUNT(*) FROM recipes WHERE id = ?2),
		(SELECT COUNT(*) FROM recipes WHERE parent_recipe_id = ?3 AND id <> ?3),
		CASE WHEN ?4 = 1 THEN (SELECT COUNT(*) FROM recipes
		  WHERE id <> ?3 AND (root_recipe_id = ?3 OR (root_recipe_id IS NULL AND parent_recipe_id = ?3))) ELSE 0 END,
		CASE WHEN ?4 = 1 THEN (SELECT COUNT(DISTINCT user_id) FROM recipes
		  WHERE id <> ?3 AND (root_recipe_id = ?3 OR (root_recipe_id IS NULL AND parent_recipe_id = ?3)) AND user_id <> ?5) ELSE 0 END,
		(SELECT COUNT(*) FROM revenge_links WHERE recipe_id = ?3)`,
		parentArg, a.RootRecipeID, row.id, isRootArg, ownerID).
		Scan(&parentTitle, &parentExists, &rootExists, &children, &familyOthers, &familyAuthors, &revengeLink)
	if err != nil {
		return arrangeJSON{}, err
	}
	a.ChildCount = children
	a.Kind = arrangeKind(hasParent, revengeLink > 0)
	if hasParent {
		a.ParentDeleted = parentExists == 0
		if parentTitle.Valid {
			t := parentTitle.String // いまの親のタイトル（親が編集されれば新しいタイトル）
			a.ParentTitle = &t
		}
	}
	if isRoot {
		size := familyOthers + 1 // 家族は、元自身と、元の番号が自分のレシピ（いま実在するものだけ）
		a.FamilySize = &size
		a.FamilyAuthorCount = &familyAuthors // 元の作者以外の作者の人数（同じ人は 1 人）
	} else {
		a.RootDeleted = rootExists == 0
	}
	return a, nil
}

// logBrokenArrange は、壊れた行（親の番号が自分の番号）を返すとき、ERROR を 1 行残す（2.5 節。返事は 200 のまま）
func logBrokenArrange(w http.ResponseWriter, rc recipeJSON) {
	if rc.brokenSelfParent {
		reqLogger(w).Error("壊れたアレンジの行（親の番号が自分の番号）。元のレシピとして扱う", "recipe_id", rc.ID)
	}
}
