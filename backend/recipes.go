package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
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
}

type recipeListItem struct {
	ID                int64  `json:"id"`
	Title             string `json:"title"`
	AuthorDisplayName string `json:"authorDisplayName"`
	IngredientCount   int    `json:"ingredientCount"`
	CreatedAt         string `json:"createdAt"`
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

	// 材料：空の行を取りのぞき、そのあとの行数・文字数を確かめる
	c.Ingredients = []ingredientJSON{}
	ingMsg := ""
	for _, raw := range in.Ingredients {
		name, amount := cleanText(strOrEmpty(raw.Name)), cleanText(strOrEmpty(raw.Amount))
		if name == "" && amount == "" {
			continue
		}
		switch {
		case name == "":
			ingMsg = firstNonEmpty(ingMsg, "材料の名前を入れてください")
		case hasBadText(name) || hasBadText(amount):
			ingMsg = firstNonEmpty(ingMsg, textBadChars)
		case utf8.RuneCountInString(name) > maxIngredientName:
			ingMsg = firstNonEmpty(ingMsg, "材料の名前は50文字以内で入力してください")
		case utf8.RuneCountInString(amount) > maxIngredientAmount:
			ingMsg = firstNonEmpty(ingMsg, "材料の量は30文字以内で入力してください")
		}
		c.Ingredients = append(c.Ingredients, ingredientJSON{Name: name, Amount: amount})
	}
	switch {
	case ingMsg != "":
		fields["ingredients"] = ingMsg
	case len(c.Ingredients) == 0:
		fields["ingredients"] = "材料を1行以上入れてください"
	case len(c.Ingredients) > maxIngredients:
		fields["ingredients"] = "材料は30行までです"
	}

	// 手順：空の文字を取りのぞく
	c.Steps = []string{}
	stepMsg := ""
	for _, raw := range in.Steps {
		body := cleanText(strOrEmpty(raw))
		if body == "" {
			continue
		}
		switch {
		case hasBadText(body):
			stepMsg = firstNonEmpty(stepMsg, textBadChars)
		case utf8.RuneCountInString(body) > maxStepRunes:
			stepMsg = firstNonEmpty(stepMsg, "手順は1つ500文字以内で入力してください")
		}
		c.Steps = append(c.Steps, body)
	}
	switch {
	case stepMsg != "":
		fields["steps"] = stepMsg
	case len(c.Steps) == 0:
		fields["steps"] = "手順を1つ以上入れてください"
	case len(c.Steps) > maxSteps:
		fields["steps"] = "手順は20個までです"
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
	body, bodyErr := readBodyPending(w, r)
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
	// 本体は、JSON のオブジェクトでなければならない（配列・文字・null は読み取れない扱い）
	var obj map[string]json.RawMessage
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 || trimmed[0] != '{' || !decodeStrict(body, &obj) {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	// 欄ごとに読む。型がちがう欄（タイトルが数、材料が文字、など）は、その欄の理由にする
	in, typeFields := readRecipeFields(obj)

	clean, fields := cleanAndValidate(in)
	for k, v := range typeFields { // 型のまちがいは、中身の確認より先に出す
		fields[k] = v
	}
	if len(fields) > 0 {
		// 400 になった投稿は、キーを記録しない（直して、同じキーで送れる）
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, fields)
		return
	}

	id, existing, err := a.insertRecipe(user.ID, key, clean)
	if err != nil {
		serverError(w, "レシピの保存に失敗", err)
		return
	}
	if existing {
		// 同時に同じキーで送られ、もう 1 つの方が先に保存した
		a.respondExisting(w, id)
		return
	}
	recipe, found, err := a.loadRecipe(id)
	if err != nil || !found {
		serverError(w, "保存したレシピの読み出しに失敗", err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"recipe": recipe})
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

// respondExisting は、すでにあるレシピを 200 で返す
func (a *App) respondExisting(w http.ResponseWriter, id int64) {
	recipe, found, err := a.loadRecipe(id)
	if err != nil || !found {
		serverError(w, "レシピの読み出しに失敗", err)
		return
	}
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

// insertRecipe は、レシピ・材料・手順（・番号札）を、1 つのまとまり（トランザクション）で保存する。
// 途中で失敗したら、どれも残さない。同じキーがすでにあれば、そのレシピの番号を existing=true で返す
func (a *App) insertRecipe(userID int64, key string, c cleanRecipe) (id int64, existing bool, err error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback() // コミットしたあとは何も起きない。途中で失敗したら、全部なかったことになる

	// トランザクションの中で、もう一度キーを確かめる（接続が 1 本なので、同時の送信はここで順番になる）。
	// 中では tx だけを使う（db を使うと、接続の順番待ちで止まる）
	if key != "" {
		var prev int64
		err := tx.QueryRow("SELECT recipe_id FROM idempotency_keys WHERE user_id = ? AND key = ?", userID, key).Scan(&prev)
		if err == nil {
			return prev, true, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, false, err
		}
	}

	now := formatTS(a.clock.Now())
	res, err := tx.Exec(
		`INSERT INTO recipes (user_id, title, description, cooking_minutes, servings, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		userID, c.Title, c.Description, c.CookingMinutes, c.Servings, now)
	if err != nil {
		return 0, false, err
	}
	id, err = res.LastInsertId()
	if err != nil {
		return 0, false, err
	}
	// position は 0 から。入れた順を覚えておく（あとで差分を出すため）
	for i, ing := range c.Ingredients {
		if _, err := tx.Exec(
			"INSERT INTO recipe_ingredients (recipe_id, position, name, amount) VALUES (?, ?, ?, ?)",
			id, i, ing.Name, ing.Amount); err != nil {
			return 0, false, err
		}
	}
	for i, body := range c.Steps {
		if _, err := tx.Exec(
			"INSERT INTO recipe_steps (recipe_id, position, body) VALUES (?, ?, ?)", id, i, body); err != nil {
			return 0, false, err
		}
	}
	if key != "" {
		if _, err := tx.Exec(
			"INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (?, ?, ?, ?)",
			userID, key, id, now); err != nil {
			return 0, false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, false, err
	}
	return id, false, nil
}

// ---------------------------------------------------------------------------
// 一覧
// ---------------------------------------------------------------------------

func (a *App) listRecipes(w http.ResponseWriter, r *http.Request) {
	var before int64
	val, found, ok := queryValue(r.URL.RawQuery, "before")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	if found {
		n, err := strconv.ParseInt(val, 10, 64)
		if err != nil || n <= 0 {
			writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"before": "続きの位置が正しくありません"})
			return
		}
		before = n
	}

	// 21 件読む。21 件目があれば、続きがある（ちょうど 20 件で終わるときは、続きなし）。
	// 材料の数も同じ 1 回の問い合わせで数える（1 件ずつ引き直さない）
	rows, err := a.store.db.Query(
		`SELECT r.id, r.title, u.display_name,
		        (SELECT COUNT(*) FROM recipe_ingredients i WHERE i.recipe_id = r.id), r.created_at
		   FROM recipes r JOIN users u ON u.id = r.user_id
		  WHERE (? = 0 OR r.id < ?)
		  ORDER BY r.id DESC
		  LIMIT ?`, before, before, pageSize+1)
	if err != nil {
		serverError(w, "一覧の読み出しに失敗", err)
		return
	}
	defer rows.Close()

	items := []recipeListItem{} // nil ではなく空の配列にして、JSON で null でなく [] にする
	for rows.Next() {
		var it recipeListItem
		if err := rows.Scan(&it.ID, &it.Title, &it.AuthorDisplayName, &it.IngredientCount, &it.CreatedAt); err != nil {
			serverError(w, "一覧の行の読み出しに失敗", err)
			return
		}
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		serverError(w, "一覧の途中でエラー", err)
		return
	}

	var next any // null か、その回の最後の id
	if len(items) > pageSize {
		items = items[:pageSize]
		next = items[len(items)-1].ID
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": next})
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
	recipe, found, err := a.loadRecipe(id)
	if err != nil {
		serverError(w, "レシピの読み出しに失敗", err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"recipe": recipe})
}

// loadRecipe は、レシピ 1 件を、材料・手順（入れた順）といっしょに読む。問い合わせは 3 回で、件数に関係しない
func (a *App) loadRecipe(id int64) (recipeJSON, bool, error) {
	var rc recipeJSON
	var minutes, servings sql.NullInt64
	err := a.store.db.QueryRow(
		`SELECT r.id, r.title, r.description, r.cooking_minutes, r.servings, r.created_at,
		        u.id, u.username, u.display_name
		   FROM recipes r JOIN users u ON u.id = r.user_id
		  WHERE r.id = ?`, id).
		Scan(&rc.ID, &rc.Title, &rc.Description, &minutes, &servings, &rc.CreatedAt,
			&rc.Author.ID, &rc.Author.Username, &rc.Author.DisplayName)
	if errors.Is(err, sql.ErrNoRows) {
		return recipeJSON{}, false, nil
	}
	if err != nil {
		return recipeJSON{}, false, err
	}
	if minutes.Valid {
		v := int(minutes.Int64)
		rc.CookingMinutes = &v
	}
	if servings.Valid {
		v := int(servings.Int64)
		rc.Servings = &v
	}

	rc.Ingredients = []ingredientJSON{}
	rows, err := a.store.db.Query(
		"SELECT name, amount FROM recipe_ingredients WHERE recipe_id = ? ORDER BY position", id)
	if err != nil {
		return recipeJSON{}, false, err
	}
	for rows.Next() {
		var ing ingredientJSON
		if err := rows.Scan(&ing.Name, &ing.Amount); err != nil {
			rows.Close()
			return recipeJSON{}, false, err
		}
		rc.Ingredients = append(rc.Ingredients, ing)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return recipeJSON{}, false, err
	}
	rows.Close() // 次の問い合わせの前に必ず閉じる（接続が 1 本なので、閉じないと止まる）

	rc.Steps = []string{}
	rows, err = a.store.db.Query("SELECT body FROM recipe_steps WHERE recipe_id = ? ORDER BY position", id)
	if err != nil {
		return recipeJSON{}, false, err
	}
	defer rows.Close()
	for rows.Next() {
		var body string
		if err := rows.Scan(&body); err != nil {
			return recipeJSON{}, false, err
		}
		rc.Steps = append(rc.Steps, body)
	}
	if err := rows.Err(); err != nil {
		return recipeJSON{}, false, err
	}
	return rc, true, nil
}
