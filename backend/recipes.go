package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// 入力の上限（要件は docs/scenarios-minimum.md 2.2）
const (
	maxTitleRunes       = 100
	maxDescriptionRunes = 1000
	maxIngredients      = 30
	maxIngredientName   = 50
	maxIngredientAmount = 30
	maxSteps            = 20
	maxStepRunes        = 500
	minCookingMinutes   = 1
	maxCookingMinutes   = 1440
	minServings         = 1
	maxServings         = 100
	maxIdempotencyKey   = 255
	pageSize            = 20 // 一覧は 1 回に 20 件まで
)

// ---------------------------------------------------------------------------
// 送られてくる形・返す形
// ---------------------------------------------------------------------------

// recipeInput は、投稿で送られてくる JSON。
// 数の欄は RawMessage で受け、整数かどうかを自分で確かめる（"30" や 1.5 を通さないため）
type recipeInput struct {
	Title          *string           `json:"title"`
	Description    *string           `json:"description"`
	Ingredients    []ingredientInput `json:"ingredients"`
	Steps          []*string         `json:"steps"`
	CookingMinutes json.RawMessage   `json:"cookingMinutes"`
	Servings       json.RawMessage   `json:"servings"`
}

type ingredientInput struct {
	Name   *string `json:"name"`
	Amount *string `json:"amount"`
}

type ingredientJSON struct {
	Name   string `json:"name"`
	Amount string `json:"amount"`
}

type authorJSON struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
}

type recipeJSON struct {
	ID             int64            `json:"id"`
	Title          string           `json:"title"`
	Description    string           `json:"description"`
	Ingredients    []ingredientJSON `json:"ingredients"`
	Steps          []string         `json:"steps"`
	CookingMinutes *int             `json:"cookingMinutes"`
	Servings       *int             `json:"servings"`
	Author         authorJSON       `json:"author"`
	CreatedAt      string           `json:"createdAt"`
	UpdatedAt      string           `json:"updatedAt"`
	Version        int64            `json:"version"`
	Arrange        arrangeJSON      `json:"arrange"` // アレンジの情報（docs/api-design-arrange.md 4 節）。一覧の 1 件には入れない
	// 写真（3-5。docs/photo-design.md の 3 節）。なければ null。詳細・作成・編集の返事で同じ形（D12）
	Photo *photoJSON `json:"photo"`

	// 壊れた行（親の番号が自分の番号）を読んだ印。返事の JSON には出さない（小文字で始まる欄は JSON に入らない）。
	// 詳細などの道が、ERROR のログを 1 行出すために使う（api-design-arrange.md 2.5 節）
	brokenSelfParent bool
}

type recipeListItem struct {
	ID                int64  `json:"id"`
	Title             string `json:"title"`
	AuthorDisplayName string `json:"authorDisplayName"`
	IngredientCount   int    `json:"ingredientCount"`
	CreatedAt         string `json:"createdAt"`
	UpdatedAt         string `json:"updatedAt"`
	// 直接の子の数（そのつど数える。自分を親にした輪の行は数えない）と、アレンジ版か。
	// どの並びでも入れる（docs/api-design-arrange.md 9 節）
	ChildCount    int64 `json:"childCount"`
	IsArrangement bool  `json:"isArrangement"`
	// 詳細の arrange.kind と同じ決まりの kind（"arrange"・"revenge"・null。arrangeKind が決める）。
	// 一覧の 1 件にも入れる（2026-11-22 にユーザーが決定。docs/api-design-stage3.md の 3 節「`arrange.kind`（詳細）と枝の `kind`（家系図）」）
	Kind *string `json:"kind"`
	// お気に入りの数（3-4。そのつど数える）。見ている人がお気に入りにしたかは、一覧には付けない（6 節）
	Favorites int64 `json:"favorites"`
	// 写真（3-5）。一覧のカードにも出す。なければ null
	Photo *photoJSON `json:"photo"`
}

// listRevengeCol は、一覧の 1 件が revenge_links に行を持つか（0/1）。行ごとに主キー（recipe_id）で 1 行だけ見るので、
// revenge_links を全部は読まない（TestRevenge_ListKindPlanUsesPrimaryKey が計画を確かめる。別名 rl はそのテストが見分けに使う）
const listRevengeCol = `EXISTS (SELECT 1 FROM revenge_links rl WHERE rl.recipe_id = r.id)`

// listFavoritesCol は、一覧の 1 件のお気に入りの数（3-4）。行ごとに索引 favorites_recipe_id だけで数える。
// recipeCardColumns と、アレンジが多い順（arrangedListQuery。列を別に書いている）の両方で使う
const listFavoritesCol = `(SELECT COUNT(*) FROM favorites f WHERE f.recipe_id = r.id)`

// recipeCardColumns は、一覧の 1 件（recipeListItem）の列。レシピの一覧（listRecipes）と、定番・作りたいの一覧（mine.go）が同じ列を使う
// （別々に書くと、欄が食いちがう。MR18 が「カードと同じ欄＋addedAt」を確かめる）。FROM は `recipes r JOIN users u ON u.id = r.user_id` が前提。
// 子の数：自分を親にした行（輪。2.5 節で元のレシピ扱い）は数えない（k.id <> r.id）。索引 recipes_parent_id を使う。
// アレンジ版か：親の番号があり、かつ自分の番号でない（輪は偽。IS NOT NULL だけにしない）。
// 親が NULL のとき「偽 AND NULL」は偽になるので、値は 0 か 1 で NULL にならない
const recipeCardColumns = `r.id, r.title, u.display_name,
		                     (SELECT COUNT(*) FROM recipe_ingredients i WHERE i.recipe_id = r.id), r.created_at, r.updated_at,
		                     (SELECT COUNT(*) FROM recipes k WHERE k.parent_recipe_id = r.id AND k.id <> r.id),
		                     (r.parent_recipe_id IS NOT NULL AND r.parent_recipe_id <> r.id),
		                     ` + listRevengeCol + `,
		                     ` + listFavoritesCol + `,
		                     ` + listPhotoCols

// listPhotoCols は、一覧の 1 件の写真（キー・幅・高さ。なければ NULL）。行ごとに photos の recipe_id の一意の索引で 1 行だけ引く
const listPhotoCols = `(SELECT p.key FROM photos p WHERE p.recipe_id = r.id),
		                     (SELECT p.width FROM photos p WHERE p.recipe_id = r.id),
		                     (SELECT p.height FROM photos p WHERE p.recipe_id = r.id)`

// listPhoto は、一覧の 1 件・詳細の写真の列を、返事の photo にする（キーがなければ nil＝null）
type listPhoto struct {
	key  sql.NullString
	w, h sql.NullInt64
}

func (p listPhoto) json() *photoJSON {
	if !p.key.Valid {
		return nil
	}
	return photoOf(p.key.String, int(p.w.Int64), int(p.h.Int64))
}

// queryer は、問い合わせができるもの（*sql.DB と *sql.Tx の両方が当てはまる）。
// トランザクションの中では tx を渡す（接続が 1 本なので、中で db を使うと止まる）
type queryer interface {
	QueryRow(query string, args ...any) *sql.Row
	Query(query string, args ...any) (*sql.Rows, error)
}

// cleanRecipe は、確かめて整えたあとの入力
type cleanRecipe struct {
	Title          string
	Description    string
	Ingredients    []ingredientJSON
	Steps          []string
	CookingMinutes *int
	Servings       *int
}

// ---------------------------------------------------------------------------
// 入力の確認
// ---------------------------------------------------------------------------

func strOrEmpty(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// parseIntField は、整数の欄（RawMessage）を読む。書いていない・null は nil（正しい）。
// 範囲の外・整数でない（1.5・"30"・true）は ok=false
func parseIntField(raw json.RawMessage, min, max int) (v *int, ok bool) {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return nil, true
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n < int64(min) || n > int64(max) {
		return nil, false
	}
	i := int(n)
	return &i, true
}

// readRecipeFields は、JSON のオブジェクトから投稿の欄を読む。
// 欄の型がちがうとき（タイトルが数・材料が文字・手順に数が混ざる、など）は、その欄の理由を返す
func readRecipeFields(obj map[string]json.RawMessage) (recipeInput, map[string]string) {
	var in recipeInput
	typeFields := map[string]string{}
	// get は、欄が書いてあって null でないときだけ dst に読む。型がちがえば msg を記録する
	get := func(key string, dst any, msg string) {
		raw, present := obj[key]
		if !present || string(bytes.TrimSpace(raw)) == "null" {
			return
		}
		if err := json.Unmarshal(raw, dst); err != nil {
			typeFields[key] = msg
		}
	}
	get("title", &in.Title, "タイトルは文字で入力してください")
	get("description", &in.Description, "説明は文字で入力してください")
	get("ingredients", &in.Ingredients, "材料の形が正しくありません（名前と量を文字で入れてください）")
	get("steps", &in.Steps, "手順は文字で入力してください")
	in.CookingMinutes = obj["cookingMinutes"]
	in.Servings = obj["servings"]
	return in, typeFields
}

// cleanAndValidate は、投稿の入力を整えて、まちがっている欄の理由をまとめて返す。
// 空の行は取りのぞく（手順は空の文字、材料は名前も量も空の行）。名前が空で量だけある材料は 400
func cleanAndValidate(in recipeInput) (cleanRecipe, map[string]string) {
	fields := map[string]string{}
	var c cleanRecipe

	c.Title = cleanText(strOrEmpty(in.Title))
	switch {
	case c.Title == "":
		fields["title"] = "タイトルを入れてください"
	case hasBadText(c.Title):
		fields["title"] = textBadChars
	case utf8.RuneCountInString(c.Title) > maxTitleRunes:
		fields["title"] = "タイトルは100文字以内で入力してください"
	}

	c.Description = cleanText(strOrEmpty(in.Description))
	switch {
	case hasBadText(c.Description):
		fields["description"] = textBadChars
	case utf8.RuneCountInString(c.Description) > maxDescriptionRunes:
		fields["description"] = "説明は1000文字以内で入力してください"
	}

	var msg string
	if c.Ingredients, msg = cleanIngredients(in.Ingredients); msg != "" {
		fields["ingredients"] = msg
	}
	if c.Steps, msg = cleanSteps(in.Steps); msg != "" {
		fields["steps"] = msg
	}

	var ok bool
	if c.CookingMinutes, ok = parseIntField(in.CookingMinutes, minCookingMinutes, maxCookingMinutes); !ok {
		fields["cookingMinutes"] = "調理時間は1〜1440分の整数で入力してください"
	}
	if c.Servings, ok = parseIntField(in.Servings, minServings, maxServings); !ok {
		fields["servings"] = "何人分かは1〜100の整数で入力してください"
	}
	return c, fields
}

// cleanIngredients は、材料の行を整える：空の行（名前も量も空）を取りのぞき、そのあとの行数・文字数を確かめる。
// まちがいがあれば、その理由を msg に返す（空なら正しい）。
// 投稿・編集の材料と、アレンジの親の写し（parentCopy）の材料が、同じ決まりを通るように 1 か所にまとめる
func cleanIngredients(in []ingredientInput) (out []ingredientJSON, msg string) {
	out = []ingredientJSON{} // nil にしない（JSON で null でなく [] にする）
	for _, raw := range in {
		name, amount := cleanText(strOrEmpty(raw.Name)), cleanText(strOrEmpty(raw.Amount))
		if name == "" && amount == "" {
			continue
		}
		switch {
		case name == "":
			msg = firstNonEmpty(msg, "材料の名前を入れてください")
		case hasBadText(name) || hasBadText(amount):
			msg = firstNonEmpty(msg, textBadChars)
		case utf8.RuneCountInString(name) > maxIngredientName:
			msg = firstNonEmpty(msg, "材料の名前は50文字以内で入力してください")
		case utf8.RuneCountInString(amount) > maxIngredientAmount:
			msg = firstNonEmpty(msg, "材料の量は30文字以内で入力してください")
		}
		out = append(out, ingredientJSON{Name: name, Amount: amount})
	}
	switch {
	case msg != "":
	case len(out) == 0:
		msg = "材料を1行以上入れてください"
	case len(out) > maxIngredients:
		msg = "材料は30行までです"
	}
	return out, msg
}

// cleanSteps は、手順を整える：空の文字を取りのぞき、そのあとの個数・文字数を確かめる（cleanIngredients と同じ考え方）
func cleanSteps(in []*string) (out []string, msg string) {
	out = []string{}
	for _, raw := range in {
		body := cleanText(strOrEmpty(raw))
		if body == "" {
			continue
		}
		switch {
		case hasBadText(body):
			msg = firstNonEmpty(msg, textBadChars)
		case utf8.RuneCountInString(body) > maxStepRunes:
			msg = firstNonEmpty(msg, "手順は1つ500文字以内で入力してください")
		}
		out = append(out, body)
	}
	switch {
	case msg != "":
	case len(out) == 0:
		msg = "手順を1つ以上入れてください"
	case len(out) > maxSteps:
		msg = "手順は20個までです"
	}
	return out, msg
}

// decodeRecipeBody は、本文を JSON のオブジェクトとして読み、投稿と同じ確かめ（前後の字の取りのぞき・
// 空の行の取りのぞき・欄ごとの確認）をする。投稿と編集が、同じ決まりを通るように 1 か所にまとめる。
// 本体が読めない（壊れた JSON・オブジェクトでない）ときは、400 を返して ok=false。
// 欄ごとのまちがいは fields で返す（返事は、呼ぶ側が自分の欄を足してから書く）。obj は、呼ぶ側が自分の欄（version など）を読むため
func decodeRecipeBody(w http.ResponseWriter, body []byte) (clean cleanRecipe, obj map[string]json.RawMessage, fields map[string]string, ok bool) {
	// 本体は、JSON のオブジェクトでなければならない（配列・文字・null は読み取れない扱い）
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 || trimmed[0] != '{' || !decodeStrict(body, &obj) {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return cleanRecipe{}, nil, nil, false
	}
	// 欄ごとに読む。型がちがう欄（タイトルが数、材料が文字、など）は、その欄の理由にする
	in, typeFields := readRecipeFields(obj)
	clean, fields = cleanAndValidate(in)
	for k, v := range typeFields { // 型のまちがいは、中身の確認より先に出す
		fields[k] = v
	}
	return clean, obj, fields, true
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

// ---------------------------------------------------------------------------
// 投稿
// ---------------------------------------------------------------------------

func (a *App) createRecipe(w http.ResponseWriter, r *http.Request) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}

	// 2 回押しの番号札。同じ人・同じキーなら、内容が別でも、最初のレシピをそのまま返す。
	// 順番は次のとおり（鍵を持つ時間を、DB の処理だけの短い間にするため）：
	//  1. 鍵なしで確かめる。済んでいれば、本文を見ずに 200（本文が壊れていても、大きすぎても）
	//  2. 本文を読む。まちがいは、まだ返さずに覚えておく（読むのが遅い相手に、鍵を持たせたままにしない）
	//  3. 鍵を取る（同じ人・同じキーは 1 本ずつ順番）。最初の投稿が処理中なら待つ。
	//     本文を読み終えたあとなので、待っている間に相手が切断したら気づいてやめられる
	//  4. 鍵の中でもう一度確かめる。済んでいれば 200。済んでいなければ、覚えておいたまちがいを返す
	key, keyMsg := readIdempotencyKey(r)
	if keyMsg != "" {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"idempotencyKey": keyMsg})
		return
	}
	if key != "" {
		if !a.replayIfDone(w, user.ID, key) {
			return
		}
	}
	// 投稿の道だけ、本文の上限は 128KB（アレンジの親の写しが付くため。handler.go の maxCreateBodyBytes）
	body, bodyErr := readBodyPendingMax(w, r, maxCreateBodyBytes)
	if key != "" {
		slot := a.idemSlot(user.ID, key)
		if !a.acquireSlot(r, slot) {
			return // 待っている間に相手が切断した。何も保存しない
		}
		defer func() { <-slot }()
		if !a.replayIfDone(w, user.ID, key) {
			return
		}
	}
	if bodyErr != nil {
		writeError(w, bodyErr.status, bodyErr.code, bodyErr.detail, nil)
		return
	}
	clean, obj, fields, ok := decodeRecipeBody(w, body)
	if !ok {
		return
	}
	// アレンジの欄（parentRecipeId・parentVersion・parentCopy）の形も、親を調べる前にここで確かめる（api-design-arrange.md 3.1 節の 3）
	arr := readArrangeRequest(obj, fields)
	// リベンジ版の欄（revengeOf）の形も、同じ回に確かめる（docs/api-design-stage3.md の 3 節「`revengeOf` の入力の決まり」）
	readRevengeOf(obj, fields, arr)
	if len(fields) > 0 {
		// 400 になった投稿は、キーを記録しない（直して、同じキーで送れる）
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, fields)
		return
	}

	res, err := a.insertRecipe(user.ID, key, clean, arr)
	if err != nil {
		serverError(w, "レシピの保存に失敗", err)
		return
	}
	if res.limit != nil {
		// 上限で断った（何も保存していない。番号札も記録していないので、直したあと同じ番号札で送り直せる）
		writeLimit(w, "POST /api/recipes", user.ID, res.limit)
		return
	}
	switch res.outcome {
	case parentNotFound:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, map[string]string{"parentRecipeId": textParentNotFound})
		return
	case parentTooDeep:
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"parentRecipeId": textParentTooDeep})
		return
	case parentBadCopy:
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"parentCopy": textParentBadCopy})
		return
	case parentConflict:
		logBrokenArrange(w, res.parent) // 返す親が壊れた行（親が自分）なら ERROR を 1 行（2.5 節）
		writeJSON(w, http.StatusConflict, parentConflictBody{Code: "conflict", Detail: textParentConflict, Parent: res.parent})
		return
	case revengeNotFound:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, map[string]string{"revengeOf": textRevengeNotFound})
		return
	case revengeWrongRecipe:
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"revengeOf": textRevengeWrongRecipe})
		return
	}
	if res.existing {
		// 同時に同じキーで送られ、もう 1 つの方が先に保存した
		a.respondExisting(w, res.id)
		return
	}
	if res.fromCopy {
		// 親が削除済みだったので、画面が送った写し（parentCopy）で保存した（A10）。あとで追えるように 1 行残す
		reqLogger(w).Info("元のレシピが削除済みのため、画面の写しでアレンジを保存",
			"parent_recipe_id", arr.parentID, "recipe_id", res.id, "deleted_record", res.hadRecord)
	}
	// recipe は、保存したのと同じトランザクションの中で読んだもの（保存直後に別のタブで消されても 500 にならない）
	writeJSON(w, http.StatusCreated, map[string]any{"recipe": res.recipe})
}

// readIdempotencyKey は、Idempotency-Key ヘッダーを読む。前後の空白は取る。
// 空（ヘッダーなし・空白だけ）は「番号札なし」。長さは 255 バイトまで。
// UTF-8 として読めない字・制御文字・向きを変える字が入っていたら、まちがいの理由を返す
func readIdempotencyKey(r *http.Request) (key, msg string) {
	key = strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	switch {
	case len(key) > maxIdempotencyKey:
		return "", "番号札が長すぎます"
	case hasBadText(key):
		return "", "番号札に使えない文字がふくまれています"
	}
	return key, ""
}

// parseRecipeID は、/api/recipes/ のあとの文字を、レシピの番号として読む。
// 数字でない・桁あふれ・0 以下・符号つきは ok=false
func parseRecipeID(raw string) (int64, bool) {
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 || strings.ContainsAny(raw, "+-") {
		return 0, false
	}
	return id, true
}

// replayIfDone は、その番号札の投稿がすでに済んでいれば、最初のレシピを 200 で返す（返したときも、
// 確認や読み出しに失敗して 500 を返したときも、返事は書いたので false。まだ済んでいなければ true）
func (a *App) replayIfDone(w http.ResponseWriter, userID int64, key string) (notDone bool) {
	id, found, err := a.findIdempotent(userID, key)
	if err != nil {
		serverError(w, "番号札の確認に失敗", err)
		return false
	}
	if found {
		a.respondExisting(w, id)
		return false
	}
	return true
}

// respondExisting は、すでにあるレシピを 200 で返す。
// 番号札のレシピが消されていたら、作り直さずに 404（消したものを黙って生き返らせない）
func (a *App) respondExisting(w http.ResponseWriter, id int64) {
	recipe, found, err := a.loadRecipe(id)
	if err != nil {
		serverError(w, "レシピの読み出しに失敗", err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	logBrokenArrange(w, recipe)
	writeJSON(w, http.StatusOK, map[string]any{"recipe": recipe})
}

func (a *App) findIdempotent(userID int64, key string) (int64, bool, error) {
	var id int64
	err := a.store.db.QueryRow(
		"SELECT recipe_id FROM idempotency_keys WHERE user_id = ? AND key = ?", userID, key).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return id, true, nil
}

// insertResult は、投稿の保存（insertRecipe）の結果
type insertResult struct {
	id       int64
	recipe   recipeJSON // 保存したレシピ（outcome が parentOK で existing でないとき）
	existing bool       // 同じ番号札の投稿が先に済んでいた（id はそのレシピ）
	limit    *limitHit  // 上限（L1〜L3）で断った（nil でなければ、何も保存していない）
	outcome  parentOutcome
	parent   recipeJSON // outcome が parentConflict のとき、親のいまの詳細

	fromCopy  bool // 親が削除済みで、写しを画面の parentCopy から作った（A10）
	hadRecord bool // fromCopy のとき、削除の記録があったか
}

// insertRecipe は、レシピ・材料・手順（・番号札）を、1 つのまとまり（トランザクション）で保存する。
// 途中で失敗したら、どれも残さない。同じキーがすでにあれば、そのレシピの番号を existing=true で返す。
// arr があればアレンジ：同じトランザクションの中で親を読み、世代・版を確かめ、写し（base_snapshot）を作って保存する
// （親を読んでから書くまでの間に、親が変わったり消えたりしないように）。親のせいで保存しないときは outcome で返す
func (a *App) insertRecipe(userID int64, key string, c cleanRecipe, arr *arrangeRequest) (insertResult, error) {
	a.runBeforeTxHook("create")
	tx, err := a.store.db.Begin()
	if err != nil {
		return insertResult{}, err
	}
	defer tx.Rollback()                             // コミットしたあとは何も起きない。途中で失敗したら、全部なかったことになる
	if err := checkCaller(tx, userID); err != nil { // 札の確認のあとに消えた人は 401（F8・G7。番号札より先）
		return insertResult{}, err
	}

	// トランザクションの中で、もう一度キーを確かめる（接続が 1 本なので、同時の送信はここで順番になる）。
	// 中では tx だけを使う（db を使うと、接続の順番待ちで止まる）。
	// 番号札が済んでいれば、親は見ない（親が削除されていても・版が進んでいても 200。api-design-arrange.md 3 節）
	if key != "" {
		var prev int64
		err := tx.QueryRow("SELECT recipe_id FROM idempotency_keys WHERE user_id = ? AND key = ?", userID, key).Scan(&prev)
		if err == nil {
			return insertResult{id: prev, existing: true}, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return insertResult{}, err
		}
	}

	// 時刻は 1 回だけ読み、上限の確認・作成日時・post_log の記録に同じ値を使う（途中で時計が動いても食いちがわない）
	nowT := a.clock.Now()

	// 上限（docs/api-design-limits.md の「順番（本体）」）：番号札の確認のあと・親の確認の前に、L1 → L2 → L3。
	// 同じトランザクションの中で数えてから入れるので、同時の投稿が 2 本とも「あと 1 件」を見て 2 件入ることはない（接続 1 本で順番になる）。
	// 断るときは何も書いていないので、このまま Rollback で終わる（番号札の行も post_log も作らない）
	if hit, err := checkPostLimits(tx, userID, nowT); err != nil {
		return insertResult{}, err
	} else if hit != nil {
		return insertResult{limit: hit}, nil
	}

	// アレンジなら、親を読んで、子の 親・元・世代・写し を決める（親がなければ NULL のまま＝元のレシピ）
	var link childLink
	var result insertResult
	if arr != nil {
		pr, err := resolveParent(tx, arr)
		if err != nil {
			return insertResult{}, err
		}
		if pr.outcome != parentOK {
			// 何も書いていないので、このまま Rollback で終わる（番号札の行も作らない）
			return insertResult{outcome: pr.outcome, parent: pr.current}, nil
		}
		link = pr.link
		result.fromCopy, result.hadRecord = pr.fromCopy, pr.hadRecord
		// リベンジ版なら、アレンジの確認（親の 404・409・世代・写し）のあとに、失敗の記録を確かめる（3 節の「判定の順」）。
		// 断るときは何も書いていないので、このまま Rollback で終わる（レシピも revenge_links も番号札の行も作らない）
		if arr.revengeOf != 0 {
			outcome, err := checkRevengeCook(tx, userID, arr)
			if err != nil {
				return insertResult{}, err
			}
			if outcome != parentOK {
				return insertResult{outcome: outcome}, nil
			}
		}
	}

	// 作ったときは、更新日時＝作成日時、version＝1
	now := formatTS(nowT)
	res, err := tx.Exec(
		`INSERT INTO recipes (user_id, title, description, cooking_minutes, servings, created_at, updated_at, version,
		                      parent_recipe_id, root_recipe_id, generation, base_snapshot)
		 VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
		userID, c.Title, c.Description, c.CookingMinutes, c.Servings, now, now,
		link.parentID, link.rootID, link.generation, link.snapshot)
	if err != nil {
		return insertResult{}, err
	}
	id, err := res.LastInsertId()
	if err != nil {
		return insertResult{}, err
	}
	if err := insertChildren(tx, id, c); err != nil {
		return insertResult{}, err
	}
	// リベンジ版の 1 行（recipe_id＝新しいレシピ・cook_id＝失敗の記録）。レシピと同じトランザクションなので、
	// 「リベンジ版のレシピだけがあって revenge_links が無い」形にはならない（RV15）。返事の kind が revenge になるよう、読み出しの前に書く
	if arr != nil && arr.revengeOf != 0 {
		if _, err := tx.Exec("INSERT INTO revenge_links (recipe_id, cook_id) VALUES (?, ?)", id, arr.revengeOf); err != nil {
			return insertResult{}, err
		}
	}
	if key != "" {
		if _, err := tx.Exec(
			"INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (?, ?, ?, ?)",
			userID, key, id, now); err != nil {
			return insertResult{}, err
		}
	}
	// L3 の記録。保存したときだけ、同じトランザクションの中で 1 行（コミットに失敗すれば、レシピといっしょに消える）
	if err := recordPost(tx, userID, nowT); err != nil {
		return insertResult{}, err
	}
	// 返す内容は、コミットの前に、同じトランザクションの中で読む（saveEdit と同じ）。
	// コミットのあとに外で読み直すと、その間に別のタブで消されたとき !found で 500 になる
	recipe, found, err := loadRecipeFrom(tx, id)
	if err != nil {
		return insertResult{}, err
	}
	if !found { // 入れたばかりなので起きないはずだが、起きたら保存せずに 500 にする
		return insertResult{}, errors.New("入れたレシピが読めない")
	}
	if err := tx.Commit(); err != nil {
		return insertResult{}, err
	}
	result.id, result.recipe = id, recipe
	return result, nil
}

// insertChildren は、レシピの材料と手順を、入れた順に入れる（投稿と編集で同じものを使う）。
// position は 0 から。入れた順を覚えておく（あとで差分を出すため）
func insertChildren(tx *sql.Tx, id int64, c cleanRecipe) error {
	for i, ing := range c.Ingredients {
		if _, err := tx.Exec(
			"INSERT INTO recipe_ingredients (recipe_id, position, name, amount) VALUES (?, ?, ?, ?)",
			id, i, ing.Name, ing.Amount); err != nil {
			return err
		}
	}
	for i, body := range c.Steps {
		if _, err := tx.Exec(
			"INSERT INTO recipe_steps (recipe_id, position, body) VALUES (?, ?, ?)", id, i, body); err != nil {
			return err
		}
	}
	return nil
}

// deleteChildren は、レシピの材料と手順の行を全部消す（編集の置きかえと、削除で使う）
func deleteChildren(tx *sql.Tx, id int64) error {
	if _, err := tx.Exec("DELETE FROM recipe_ingredients WHERE recipe_id = ?", id); err != nil {
		return err
	}
	_, err := tx.Exec("DELETE FROM recipe_steps WHERE recipe_id = ?", id)
	return err
}

// recipeOwner は、レシピの持ち主の id を返す。レシピがなければ found=false
func recipeOwner(q queryer, id int64) (owner int64, found bool, err error) {
	err = q.QueryRow("SELECT user_id FROM recipes WHERE id = ?", id).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	return owner, true, nil
}

// ---------------------------------------------------------------------------
// 編集
// ---------------------------------------------------------------------------

const textConflict = "ほかの画面で先に変更されました。開き直してください"

// conflictBody は、編集の 409 の返事。いまの詳細（recipe）を入れて、画面が自分の入力と比べられるようにする
type conflictBody struct {
	Code   string     `json:"code"`
	Detail string     `json:"detail"`
	Recipe recipeJSON `json:"recipe"`
}

// parseVersion は、編集で送られた version（読んだときの版の番号）を読む。
// 必須。JSON の整数で 1 以上だけを通す（"1"・1.0・1.5・true・null・桁あふれは、まちがいの理由を返す）
func parseVersion(raw json.RawMessage) (int64, string) {
	const msg = "version（読んだときの版の番号）は1以上の整数で送ってください"
	n, err := strconv.ParseInt(strings.TrimSpace(string(raw)), 10, 64)
	if err != nil || n < 1 {
		return 0, msg
	}
	return n, ""
}

func (a *App) updateRecipe(w http.ResponseWriter, r *http.Request) {
	// 確認の順番（docs/api-design-minimum.md 3.1 節）：
	//  ① id が番号として読めない → 404（札より先）② 札 → 401 ③ レシピがない → 404 ④ 他人 → 403
	//  ⑤ 本文の形・入力 → 415／400 ⑥ トランザクションの中で version を比べる → 409
	// ④までは本文を読まない（他人には、本文のまちがいより先に 403 を返す）
	id, ok := parseRecipeID(strings.TrimPrefix(r.URL.Path, "/api/recipes/"))
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	// 持ち主の確認は、本文を読む前に、トランザクションの外で行う（読むのが遅い相手に、接続を持たせたままにしない）。
	// このあと消されても、トランザクションの中でもう一度確かめるので、まちがって書くことはない
	a.runBeforeTxHook("edit-precheck") // テスト用の差しこみ口（本番では何もしない）
	owner, found, err := recipeOwner(a.store.db, id)
	if err == nil && (!found || owner != user.ID) {
		err = checkCaller(a.store.db, user.ID) // 呼ぶ人が消えた（自分のレシピも消えた）なら、404・403 でなく 401（F4・G7）
	}
	if err != nil {
		serverError(w, "レシピの持ち主の確認に失敗", err) // errCallerGone なら serverError が 401 にする
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	if owner != user.ID {
		writeError(w, http.StatusForbidden, "forbidden", textForbidden, nil)
		return
	}

	// Idempotency-Key は編集では使わない（あっても見ない）
	body, ok := readBody(w, r)
	if !ok {
		return
	}
	clean, obj, fields, ok := decodeRecipeBody(w, body)
	if !ok {
		return
	}
	version, vmsg := parseVersion(obj["version"])
	if vmsg != "" {
		fields["version"] = vmsg
	}
	if len(fields) > 0 {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, fields)
		return
	}

	result, recipe, err := a.saveEdit(id, user.ID, version, clean)
	if err != nil {
		serverError(w, "レシピの編集に失敗", err)
		return
	}
	logBrokenArrange(w, recipe) // 200・409 の recipe（404・403 のときは空なので何もしない）
	switch result {
	case changeNotFound:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
	case changeForbidden:
		writeError(w, http.StatusForbidden, "forbidden", textForbidden, nil)
	case changeConflict:
		writeJSON(w, http.StatusConflict, conflictBody{Code: "conflict", Detail: textConflict, Recipe: recipe})
	default:
		writeJSON(w, http.StatusOK, map[string]any{"recipe": recipe})
	}
}

// changeResult は、編集・削除をトランザクションの中で確かめた結果
type changeResult int

const (
	changeDone      changeResult = iota // 変えた（消した）
	changeNotFound                      // レシピがない（先に消された）
	changeForbidden                     // 他人のレシピ
	changeConflict                      // version がいまとちがう（編集だけ）
)

// saveEdit は、レシピの編集を 1 つのトランザクションで行う：
// version の比較・本体の書きかえ・材料と手順の置きかえ・version +1・updated_at の更新。途中で失敗したら、全部元のまま。
//
// version の比較は「読んでから書く」ではなく、UPDATE の WHERE に version を入れて、変わった行の数で決める。
// こうすると、同じ version の編集が 2 本重なっても、書けるのは必ず 1 本だけになる（2 本目は 0 行で 409）。
// 0 行のときは、同じトランザクションの中で、レシピがあるか（404）・持ち主か（403）・version ちがい（409）を分ける。
// 返す recipe は、同じトランザクションの中で読んだもの（200 なら書いたあと、409 ならいまの内容）
func (a *App) saveEdit(id, userID, version int64, c cleanRecipe) (changeResult, recipeJSON, error) {
	a.runBeforeTxHook("edit")
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, recipeJSON{}, err
	}
	defer tx.Rollback()                             // コミットしたあとは何も起きない。途中で失敗したら、全部なかったことになる
	if err := checkCaller(tx, userID); err != nil { // 消えた人のレシピは一緒に消えて 404 に見えるので、先に 401 にする（F8・G7）
		return 0, recipeJSON{}, err
	}

	// 中では tx だけを使う（接続が 1 本なので、db を使うと、自分の終わりを待って止まる）
	res, err := tx.Exec(
		`UPDATE recipes
		    SET title = ?, description = ?, cooking_minutes = ?, servings = ?,
		        updated_at = max(?, updated_at, created_at), version = version + 1
		  WHERE id = ? AND user_id = ? AND version = ?`,
		// OS の時計が戻っても、更新日時が前の値・作成日時より前にならないようにする（同じ形の文字なので、文字の大小で比べられる）
		c.Title, c.Description, c.CookingMinutes, c.Servings, formatTS(a.clock.Now()), id, userID, version)
	if err != nil {
		return 0, recipeJSON{}, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, recipeJSON{}, err
	}
	if n == 0 {
		// 書けなかった理由を分ける（何も変えていないので、このまま Rollback で終わる）
		owner, found, err := recipeOwner(tx, id)
		switch {
		case err != nil:
			return 0, recipeJSON{}, err
		case !found:
			return changeNotFound, recipeJSON{}, nil
		case owner != userID:
			return changeForbidden, recipeJSON{}, nil
		}
		current, found, err := loadRecipeFrom(tx, id)
		if err != nil {
			return 0, recipeJSON{}, err
		}
		if !found {
			return changeNotFound, recipeJSON{}, nil
		}
		return changeConflict, current, nil
	}

	// 材料・手順は、古い行を消してから、新しい行を入れる
	if err := deleteChildren(tx, id); err != nil {
		return 0, recipeJSON{}, err
	}
	if err := insertChildren(tx, id, c); err != nil {
		return 0, recipeJSON{}, err
	}
	saved, found, err := loadRecipeFrom(tx, id)
	if err != nil {
		return 0, recipeJSON{}, err
	}
	if !found { // 書いたばかりなので起きないはずだが、起きたら保存せずに 500 にする
		return 0, recipeJSON{}, errors.New("書いたレシピが読めない")
	}
	if err := tx.Commit(); err != nil {
		return 0, recipeJSON{}, err
	}
	return changeDone, saved, nil
}

// ---------------------------------------------------------------------------
// 削除
// ---------------------------------------------------------------------------

func (a *App) deleteRecipe(w http.ResponseWriter, r *http.Request) {
	// 確認の順番：id が番号として読めない → 404（札より先）→ 札 401 → レシピがない 404 → 他人 403
	id, ok := parseRecipeID(strings.TrimPrefix(r.URL.Path, "/api/recipes/"))
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	result, err := a.removeRecipe(id, user.ID)
	if err != nil {
		serverError(w, "レシピの削除に失敗", err)
		return
	}
	switch result {
	case changeNotFound:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
	case changeForbidden:
		writeError(w, http.StatusForbidden, "forbidden", textForbidden, nil)
	default:
		w.WriteHeader(http.StatusNoContent) // 204 は中身なし
	}
}

// removeRecipe は、レシピと、その材料・手順を 1 つのトランザクションで消す（削除の記録はトリガーが同じ文で 1 行書く）。途中で失敗したら、全部残る。
// あるか・持ち主かの確認も同じトランザクションの中で行う（接続が 1 本なので、同時の削除はここで順番になり、
// 2 本目は「もうない」を見て 404 になる）。番号札（idempotency_keys）の行は消さない
func (a *App) removeRecipe(id, userID int64) (changeResult, error) {
	a.runBeforeTxHook("delete")
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 消えた人は 401（F8・G7）
		return 0, err
	}

	owner, found, err := recipeOwner(tx, id)
	switch {
	case err != nil:
		return 0, err
	case !found:
		return changeNotFound, nil
	case owner != userID:
		return changeForbidden, nil
	}
	// 削除の記録（docs/api-design-arrange.md 2.6 節）は、下の DELETE FROM recipes のときに、DB のトリガー（store.go の
	// recipes_record_deletion）が同じ文の中で書く。ここでは書かない（二重にしない。どの道で消しても同じ記録になる）。
	// 材料・手順を先に消し、最後にレシピ本体を消す（DB のつながりの設定に頼らず、自分で消す）
	if err := deleteChildren(tx, id); err != nil {
		return 0, err
	}
	res, err := tx.Exec("DELETE FROM recipes WHERE id = ? AND user_id = ?", id, userID)
	if err != nil {
		return 0, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return 0, err
	} else if n != 1 { // 同じトランザクションの中で確かめたばかりなので起きないはず。起きたら消さずに 500
		return 0, fmt.Errorf("消したレシピの行の数が %d", n)
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return changeDone, nil
}

// ---------------------------------------------------------------------------
// 一覧
// ---------------------------------------------------------------------------

// maxCursorSec は、更新日時の文字（2006-01-02T15:04:05Z の形）で表せる最後の秒（9999-12-31T23:59:59Z）。
// これより先の秒は、年が 5 けたになり、文字のままでは正しく比べられない
const maxCursorSec = 253402300799

// parseDashCursor は、続きの目印「<数>-<id>」の形だけを読む（更新順とアレンジが多い順で共通）。
// 数字（0〜9）だけの 2 つを「-」1 つでつないだ形だけを通す（符号・空・空白・3 つ目・桁あふれ・id 0 は ok=false）。
// 前の数は 0 でもよい。前の数の上限は、呼ぶ側の並びごとに決める（ここでは見ない）
func parseDashCursor(s string) (num, id int64, ok bool) {
	numPart, idPart, found := strings.Cut(s, "-")
	// 「3-4-5」は idPart が「4-5」になり、数字だけでないので落ちる
	if !found || !allDigits(numPart) || !allDigits(idPart) {
		return 0, 0, false
	}
	num, err1 := strconv.ParseInt(numPart, 10, 64)
	id, err2 := strconv.ParseInt(idPart, 10, 64)
	if err1 != nil || err2 != nil || id <= 0 {
		return 0, 0, false
	}
	return num, id, true
}

// parseUpdatedCursor は、更新順の続きの目印「<更新時刻の秒>-<id>」を読む。
// 形は parseDashCursor と同じ。表せる最後の秒（maxCursorSec）より先も、桁あふれと同じく形がまちがい（ok=false）
func parseUpdatedCursor(s string) (sec, id int64, ok bool) {
	sec, id, ok = parseDashCursor(s)
	if !ok || sec > maxCursorSec {
		return 0, 0, false
	}
	return sec, id, true
}

// parseArrangedCursor は、アレンジが多い順の続きの目印「<子の数>-<id>」を読む。
// 子の数には上限がないので、更新順の maxCursorSec の比べは付けない（64 ビットまで通す。api-design-arrange.md 9 節）
func parseArrangedCursor(s string) (count, id int64, ok bool) {
	return parseDashCursor(s)
}

// allDigits は、空でなく、半角の数字だけでできているか
func allDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// arrangedListQuery は、アレンジが多い順（子の数の多い順・同数は id の大きい順）の 1 ページ（21 件）を読む。
// 全レシピを数えて並べると件数に比例して遅くなる（10 万件で 0.1 秒超。SQLite は接続 1 本なので、その間ほかが待つ）ので、
// 2 つの枝に分けて、それぞれ必要な 21 件だけを取り、UNION ALL で合わせて並べ直す（api-design-arrange.md 9・9.1 節の C）。
// 全体で 1 つの SELECT 文なので、読む途中で別の人が書いても、この 1 回の中では食いちがわない。
//
//	①子がいるレシピの枝：parent_recipe_id ごとに 1 回だけ集計し（自分を親にした輪の行は除く）、
//	  親の行が実在するものだけを（子の数, id）の多い順に 21 件。目印があれば（子の数, id）が目印より前のものだけ。
//	  （親が削除された子の parent_recipe_id も集計に出るが、親の行との JOIN で落とす。LIMIT の前に落とすので 21 件が減らない）
//	②子が 0 件のレシピの枝：子がいない（NOT EXISTS。輪の行自身は子に数えない）レシピを id の大きい順に 21 件。
//	  目印の子の数が 1 以上なら、子 0 件はすべて目印より後ろなので絞らない。目印の子の数が 0 なら id が目印より小さいものだけ。
//	③2 つの枝は重ならない（子がいる行は①だけ・いない行は②だけ）。合わせて、もう一度（子の数, id）の多い順に 21 件。
//
// 枝の中でも作者（users）と結ぶのは、外側の JOIN で行が落ちて、LIMIT で数えた 21 件が黙って減らないようにするため
// （外部キーがあるので、ふつうは落ちない。今までの並びも作者と結んだ行だけを出している）。
//
// SQLite では、ORDER BY … LIMIT のついた枝は SELECT * FROM (…) で包まないと UNION ALL の中に置けない。
// 引数は番号つき（?1 目印あり〈0/1〉・?2 目印の子の数・?3 目印の id・?4 読む件数）。2 つの枝と全体で同じ値を使う。
// 番号なしの ? にすると、文の中の出てくる順（①の LIMIT が②の WHERE より前）で値が入り、取りちがえやすいため
const arrangedListQuery = `SELECT r.id, r.title, u.display_name,
       (SELECT COUNT(*) FROM recipe_ingredients i WHERE i.recipe_id = r.id), r.created_at, r.updated_at,
       s.cnt,
       (r.parent_recipe_id IS NOT NULL AND r.parent_recipe_id <> r.id),
       ` + listRevengeCol + `,
       ` + listFavoritesCol + `,
       ` + listPhotoCols + `
  FROM (
    SELECT * FROM (
      SELECT p.id AS id, c.cnt AS cnt
        FROM (SELECT k.parent_recipe_id AS pid, COUNT(*) AS cnt
                FROM recipes k
               WHERE k.parent_recipe_id IS NOT NULL AND k.parent_recipe_id <> k.id
               GROUP BY k.parent_recipe_id) c
        JOIN recipes p ON p.id = c.pid
        JOIN users pu ON pu.id = p.user_id
       WHERE (?1 = 0 OR (c.cnt, p.id) < (?2, ?3))
       ORDER BY c.cnt DESC, p.id DESC
       LIMIT ?4
    )
    UNION ALL
    SELECT * FROM (
      SELECT z.id AS id, 0 AS cnt
        FROM recipes z
        JOIN users zu ON zu.id = z.user_id
       WHERE NOT EXISTS (SELECT 1 FROM recipes k WHERE k.parent_recipe_id = z.id AND k.id <> z.id)
         AND (?1 = 0 OR ?2 > 0 OR z.id < ?3)
       ORDER BY z.id DESC
       LIMIT ?4
    )
  ) s
  JOIN recipes r ON r.id = s.id
  JOIN users u ON u.id = r.user_id
 ORDER BY s.cnt DESC, s.id DESC
 LIMIT ?4`

func (a *App) listRecipes(w http.ResponseWriter, r *http.Request) {
	// 並び：created（新しい順・既定）・updated（更新順）・arranged（アレンジが多い順）。ほかの値・空・大文字は 400。
	// sort が 2 つ付いたときは、最初の値だけを見る（queryValue の決まり）
	sortVal, sortFound, ok := queryValue(r.URL.RawQuery, "sort")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	byUpdated, byArranged := false, false
	if sortFound {
		switch sortVal {
		case "created":
		case "updated":
			byUpdated = true
		case "arranged":
			byArranged = true
		default:
			writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"sort": "並び順の指定が正しくありません"})
			return
		}
	}

	val, found, ok := queryValue(r.URL.RawQuery, "before")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	badBefore := func() {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"before": "続きの位置が正しくありません"})
	}

	// 21 件読む。21 件目があれば、続きがある（ちょうど 20 件で終わるときは、続きなし）。
	// 材料の数・直接の子の数・アレンジ版かも同じ 1 回の問い合わせで出す（1 件ずつ引き直さない）。
	// 子の数：自分を親にした行（輪。2.5 節で元のレシピ扱い）は数えない（k.id <> r.id）。索引 recipes_parent_id を使う。
	// アレンジ版か：親の番号があり、かつ自分の番号でない（輪は偽。IS NOT NULL だけにしない）。
	// 親が NULL のとき「偽 AND NULL」は偽になるので、値は 0 か 1 で NULL にならない
	const cols = `SELECT ` + recipeCardColumns + `
	                FROM recipes r JOIN users u ON u.id = r.user_id`
	var query string
	var args []any
	switch {
	case byArranged:
		// アレンジが多い順の目印は「子の数-id」。数字だけの目印（作成順の形）は、形が合わないので 400
		hasBefore, beforeCount, beforeID := 0, int64(0), int64(0)
		if found {
			c, id, ok := parseArrangedCursor(val)
			if !ok {
				badBefore()
				return
			}
			hasBefore, beforeCount, beforeID = 1, c, id
		}
		// ?1〜?4（arrangedListQuery の説明）。①は（子の数, id）が目印より前、②は目印の子の数が 0 のときだけ id で絞る
		query, args = arrangedListQuery, []any{hasBefore, beforeCount, beforeID, pageSize + 1}
	case byUpdated:
		// 更新順の目印は「秒-id」。数字だけの目印（作成順の形）・表せる最後の秒より先は、形が合わないので 400
		hasBefore, beforeTS, beforeID := 0, "", int64(0)
		if found {
			sec, id, ok := parseUpdatedCursor(val)
			if !ok {
				badBefore()
				return
			}
			hasBefore, beforeTS, beforeID = 1, formatTS(time.Unix(sec, 0)), id
		}
		// (updated_at, id) の組で「目印より前」を選ぶ。同じ秒が何件あっても、id で続きが決まるので、
		// 飛ばし・重複が出ない。updated_at は決まった形の文字（UTC・秒まで）なので、文字の大小が時刻の大小と同じ
		query, args = cols+`
		  WHERE (? = 0 OR (r.updated_at, r.id) < (?, ?))
		  ORDER BY r.updated_at DESC, r.id DESC
		  LIMIT ?`, []any{hasBefore, beforeTS, beforeID, pageSize + 1}
	default:
		var before int64
		if found {
			// 作成順の目印はレシピの番号と同じ形（parseRecipeID：半角数字だけ・1 以上。符号「+5」・空白・小数・桁あふれは 400）。
			// strconv.ParseInt だけだと「+5」を 5 と読んで通していた（2026-12-01、4-1 のサーバーの小さい F10）
			n, valid := parseRecipeID(val)
			if !valid {
				badBefore()
				return
			}
			before = n
		}
		query, args = cols+`
		  WHERE (? = 0 OR r.id < ?)
		  ORDER BY r.id DESC
		  LIMIT ?`, []any{before, before, pageSize + 1}
	}
	items, err := a.readRecipeList(query, args...)
	if err != nil {
		serverError(w, "一覧の読み出しに失敗", err)
		return
	}

	// null か、その回の最後の件の目印（作成順は id の数、更新順は「秒-id」、アレンジが多い順は「子の数-id」の文字）
	var next any
	if len(items) > pageSize {
		items = items[:pageSize]
		last := items[len(items)-1]
		next = last.ID
		if byArranged {
			// 子の数は、並べたのと同じ 1 回の問い合わせで数えた値（並びと目印が食いちがわない）
			next = fmt.Sprintf("%d-%d", last.ChildCount, last.ID)
		} else if byUpdated {
			t, err := parseTS(last.UpdatedAt)
			if err != nil {
				serverError(w, "更新日時の読み取りに失敗", err)
				return
			}
			next = fmt.Sprintf("%d-%d", t.Unix(), last.ID)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
}

// readRecipeList は、一覧を問い合わせて全部読む。この関数を抜けた時点で接続は返っている（接続を持ったまま返事を書かない）
func (a *App) readRecipeList(query string, args ...any) ([]recipeListItem, error) {
	rows, err := a.store.db.Query(query, args...)
	if err != nil {
		return nil, stageErr("一覧の問い合わせ", err)
	}
	defer rows.Close()
	items := []recipeListItem{} // nil ではなく空の配列にして、JSON で null でなく [] にする
	for rows.Next() {
		var it recipeListItem
		var revenge bool
		var ph listPhoto
		if err := rows.Scan(&it.ID, &it.Title, &it.AuthorDisplayName, &it.IngredientCount, &it.CreatedAt, &it.UpdatedAt,
			&it.ChildCount, &it.IsArrangement, &revenge, &it.Favorites, &ph.key, &ph.w, &ph.h); err != nil {
			return nil, stageErr("行の読み出し", err)
		}
		it.Photo = ph.json()
		// アレンジ版か（isArrangement。親が自分の壊れた行は偽）は、詳細の「親があるか」と同じ決め方なので、そのまま使う
		it.Kind = arrangeKind(it.IsArrangement, revenge)
		items = append(items, it)
	}
	return items, stageErr("途中でエラー", rows.Err())
}

// ---------------------------------------------------------------------------
// 詳細
// ---------------------------------------------------------------------------

func (a *App) getRecipe(w http.ResponseWriter, r *http.Request) {
	// 数字でない・桁あふれ・0 以下は、「ない」ものとして 404（500 にしない）。
	// 道を振り分けるとき（handler.go）に確かめ済みだが、ここでも確かめる
	id, ok := parseRecipeID(strings.TrimPrefix(r.URL.Path, "/api/recipes/"))
	if !ok {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	// 見ている人（作ってみたの欄に使う）は、読み取りのトランザクションの前に確かめる（札の確認も DB を読むので、
	// 接続 1 本の tx の中では呼べない）。返事はまだ書かず、返事の順番（ない＝404 が札のまちがいより先）は今までどおり
	viewer, vok, verr := a.viewerOf(r)
	d, err := a.loadDetail(id, viewer, vok && verr == nil)
	if err != nil {
		if d.extrasFailed {
			serverError(w, "作ってみたの読み出しに失敗", err)
		} else {
			serverError(w, "レシピの読み出しに失敗", err)
		}
		return
	}
	if !d.found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	logBrokenArrange(w, d.recipe)
	if verr != nil {
		serverError(w, "札の確認に失敗", verr)
		return
	}
	if !vok {
		writeError(w, http.StatusUnauthorized, "unauthorized", textRelogin, nil)
		return
	}
	d.extras["recipe"] = d.recipe
	writeJSON(w, http.StatusOK, d.extras)
}

// recipeDetail は、詳細の返事の中身（loadDetail が 1 つの読み取りで読んだもの）
type recipeDetail struct {
	recipe       recipeJSON
	extras       map[string]any // 作ってみた・お気に入りなどの欄（withExtras が false なら nil）
	found        bool
	extrasFailed bool // err が欄の読み出しの失敗か（ログの文を分ける）
}

// loadDetail は、レシピ 1 件と、詳細の欄（cookDetailExtras）を、1 つの読み取りのトランザクションで読む。
// 別々に読むと、間の編集・削除で、版の混ざった中身（題は古く材料は新しい・材料 0 件の 200）を返す
// （4-1 の見直しのサーバーの F2。家系図・差分の loadDiff・loadFamily と同じ形）。
// 返事もログも書かない（接続を持つ関数。抜けてから呼び出し元が書く）
func (a *App) loadDetail(id, viewer int64, withExtras bool) (recipeDetail, error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return recipeDetail{}, err
	}
	defer tx.Rollback() // 読むだけなので、いつも Rollback で終える
	recipe, found, err := loadRecipeFrom(tx, id)
	if err != nil || !found {
		return recipeDetail{found: found}, err
	}
	d := recipeDetail{recipe: recipe, found: true}
	if withExtras {
		if d.extras, err = cookDetailExtras(tx, recipe, viewer); err != nil {
			return recipeDetail{found: true, extrasFailed: true}, err
		}
	}
	return d, nil
}

// loadRecipe は、レシピ 1 件を、1 つの読み取りのトランザクションで読む（トランザクションの外で使う。
// 本体・材料・手順・arrange を別々に読むと、間の編集・削除で中身が混ざる。4-1 の見直しの F2）
func (a *App) loadRecipe(id int64) (recipeJSON, bool, error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return recipeJSON{}, false, err
	}
	defer tx.Rollback() // 読むだけなので、いつも Rollback で終える
	return loadRecipeFrom(tx, id)
}

// recipeReadHook は、テスト用の差しこみ口（本番では nil）。loadRecipeFrom が本体の行を読んだ直後に呼ぶ
var recipeReadHook func()

// loadRecipeFrom は、レシピ 1 件を、材料・手順（入れた順）・アレンジの情報（arrange）といっしょに q から読む。
// 問い合わせは 4 回で、件数に関係しない（子の数・家族の数は、1 回の問い合わせの中で数える）。
// トランザクションの中では q に tx を渡す
func loadRecipeFrom(q queryer, id int64) (recipeJSON, bool, error) {
	var rc recipeJSON
	var minutes, servings sql.NullInt64
	row := arrangeRow{}
	var ph listPhoto
	// 写真（3-5）は同じ 1 回の問い合わせで読む（LEFT JOIN。recipe_id は一意なので行は増えない）
	err := q.QueryRow(
		`SELECT r.id, r.title, r.description, r.cooking_minutes, r.servings, r.created_at, r.updated_at, r.version,
		        u.id, u.username, u.display_name, r.parent_recipe_id, r.root_recipe_id, r.generation,
		        p.key, p.width, p.height
		   FROM recipes r JOIN users u ON u.id = r.user_id
		   LEFT JOIN photos p ON p.recipe_id = r.id
		  WHERE r.id = ?`, id).
		Scan(&rc.ID, &rc.Title, &rc.Description, &minutes, &servings, &rc.CreatedAt, &rc.UpdatedAt, &rc.Version,
			&rc.Author.ID, &rc.Author.Username, &rc.Author.DisplayName, &row.parent, &row.root, &row.generation,
			&ph.key, &ph.w, &ph.h)
	if errors.Is(err, sql.ErrNoRows) {
		return recipeJSON{}, false, nil
	}
	if err != nil {
		return recipeJSON{}, false, err
	}
	row.id = rc.ID
	if recipeReadHook != nil {
		recipeReadHook() // テスト用：本体を読んだ直後（間に別の要求を入れる。detail_snapshot_test.go）
	}
	rc.Photo = ph.json()
	if minutes.Valid {
		v := int(minutes.Int64)
		rc.CookingMinutes = &v
	}
	if servings.Valid {
		v := int(servings.Int64)
		rc.Servings = &v
	}

	if rc.Ingredients, rc.Steps, err = readChildren(q, id); err != nil {
		return recipeJSON{}, false, err
	}
	if rc.Arrange, err = loadArrange(q, row, rc.Author.ID); err != nil {
		return recipeJSON{}, false, err
	}
	rc.brokenSelfParent = row.selfParent()
	return rc, true, nil
}

// readChildren は、レシピの材料・手順を、入れた順に読む（詳細と、アレンジの写しを親から作るときに使う）。
// 行がなくても nil ではなく空の配列を返す（JSON で null でなく [] にする）
func readChildren(q queryer, id int64) ([]ingredientJSON, []string, error) {
	ings := []ingredientJSON{}
	rows, err := q.Query(
		"SELECT name, amount FROM recipe_ingredients WHERE recipe_id = ? ORDER BY position", id)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var ing ingredientJSON
		if err := rows.Scan(&ing.Name, &ing.Amount); err != nil {
			rows.Close()
			return nil, nil, err
		}
		ings = append(ings, ing)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, nil, err
	}
	rows.Close() // 次の問い合わせの前に必ず閉じる（接続が 1 本なので、閉じないと止まる）

	steps := []string{}
	rows, err = q.Query("SELECT body FROM recipe_steps WHERE recipe_id = ? ORDER BY position", id)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var body string
		if err := rows.Scan(&body); err != nil {
			return nil, nil, err
		}
		steps = append(steps, body)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	return ings, steps, nil
}
