package main

// 差分 API：GET /api/recipes/{id}/diff（第 2 段階 2-2。docs/api-design-arrange.md 5 節）。
// 子の写し（base_snapshot＝アレンジした時点の親の材料・手順）と、子の「いまの」材料・手順を比べる。いまの親とは比べない（D2）。
// 画面は差分を自分で計算せず、この返事を出すだけにする（ブラウザと Go の Unicode の版のずれを出さないため。5.4 節）

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// ---------------------------------------------------------------------------
// 返す形
// ---------------------------------------------------------------------------

type diffParentJSON struct {
	ID      int64   `json:"id"`
	Title   *string `json:"title"` // いまの親のタイトル。削除済みなら null（削除した人のタイトルを残さない）
	Deleted bool    `json:"deleted"`
}

// diffRowJSON は材料の 1 行。ない側は null（added は parent、removed は child）
type diffRowJSON struct {
	Kind   string          `json:"kind"` // same・added・removed・changed
	Parent *ingredientJSON `json:"parent"`
	Child  *ingredientJSON `json:"child"`
}

type diffCountsJSON struct {
	Added   int `json:"added"`
	Removed int `json:"removed"`
	Changed int `json:"changed"`
}

type diffStepJSON struct {
	Number int    `json:"number"` // 子の中での番号（1 から）
	Body   string `json:"body"`
}

type diffStepsJSON struct {
	Added        []diffStepJSON `json:"added"`
	RemovedCount int            `json:"removedCount"`
	Reordered    bool           `json:"reordered"`
}

type diffJSON struct {
	Parent diffParentJSON `json:"parent"`
	Rows   []diffRowJSON  `json:"rows"`
	Counts diffCountsJSON `json:"counts"`
	Steps  diffStepsJSON  `json:"steps"`
	Same   bool           `json:"same"`
}

// ---------------------------------------------------------------------------
// 道
// ---------------------------------------------------------------------------

func (a *App) getRecipeDiff(w http.ResponseWriter, id int64) {
	var logs heldLogs
	defer logs.flush(w) // 途中で panic しても、ためた行を出す（ふつうは、すぐ後ろの flush で出し終えている）
	d, found, err := a.loadDiff(id, &logs)
	logs.flush(w) // loadDiff を抜けたので、接続は返っている
	if errors.Is(err, errBrokenSnapshot) {
		// ERROR の行は loadDiff が（レシピの番号つきで）1 行出した。serverError でもう 1 行出さない（2.5 節：1 回の呼び出しで 1 行）
		writeError(w, http.StatusInternalServerError, "server_error", textServer, nil)
		return
	}
	if err != nil {
		serverError(w, "差分の作成に失敗", err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"diff": d})
}

// errBrokenSnapshot は、写し（base_snapshot）が読めない壊れた行（2.5 節）。500 にする
var errBrokenSnapshot = errors.New("アレンジの写し（base_snapshot）が読めない")

// loadDiff は、子の行・写し・いまの材料と手順・親のタイトルを、1 つの読み取りのトランザクションで読んで、差分を作る。
// 読む途中で別の要求が子を消したり直したりしても、ちぐはぐな組み合わせにならないように、まとめて読む
// （接続が 1 本なので、中では tx だけを使う）。
// 親のない子（元のレシピ・親が自分の壊れた行）・ない番号は found=false（404）
func (a *App) loadDiff(id int64, logs *heldLogs) (diffJSON, bool, error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return diffJSON{}, false, err
	}
	defer tx.Rollback() // 読むだけなので、いつも Rollback で終える

	var row arrangeRow
	var snap sql.NullString
	err = tx.QueryRow("SELECT id, parent_recipe_id, root_recipe_id, generation, base_snapshot FROM recipes WHERE id = ?", id).
		Scan(&row.id, &row.parent, &row.root, &row.generation, &snap)
	if errors.Is(err, sql.ErrNoRows) {
		return diffJSON{}, false, nil
	}
	if err != nil {
		return diffJSON{}, false, err
	}
	if row.selfParent() {
		// 親が自分の壊れた行は、元のレシピとして扱う（親なしと同じ 404）。ERROR を 1 行
		logs.add("壊れたアレンジの行（親の番号が自分の番号）。元のレシピとして扱う", "recipe_id", id)
		return diffJSON{}, false, nil
	}
	parentID, hasParent := row.effectiveParent()
	if !hasParent {
		return diffJSON{}, false, nil
	}
	base, ok := parseSnapshot(snap)
	if !ok {
		// 親の番号があるのに写しが NULL・読めない。詳細・家系図は 200 のまま、差分だけ 500（2.5 節）
		logs.add("壊れたアレンジの行（写しが読めない）", "recipe_id", id)
		return diffJSON{}, false, errBrokenSnapshot
	}
	ings, steps, err := readChildren(tx, id)
	if err != nil {
		return diffJSON{}, false, err
	}
	parent := diffParentJSON{ID: parentID}
	var title string
	err = tx.QueryRow("SELECT title FROM recipes WHERE id = ?", parentID).Scan(&title)
	switch {
	case err == nil:
		parent.Title = &title
	case errors.Is(err, sql.ErrNoRows):
		parent.Deleted = true
	default:
		return diffJSON{}, false, err
	}
	d := buildDiff(base, snapshotJSON{Ingredients: ings, Steps: steps})
	d.Parent = parent
	return d, true, nil
}

// parseSnapshot は、DB の base_snapshot を読む。NULL・読めない JSON・オブジェクトでない・
// ingredients か steps がない／配列でない（null も）は ok=false
func parseSnapshot(raw sql.NullString) (snapshotJSON, bool) {
	if !raw.Valid {
		return snapshotJSON{}, false
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal([]byte(raw.String), &obj); err != nil || obj == nil {
		return snapshotJSON{}, false
	}
	isArray := func(key string) bool {
		v := bytes.TrimSpace(obj[key])
		return len(v) > 0 && v[0] == '['
	}
	if !isArray("ingredients") || !isArray("steps") {
		return snapshotJSON{}, false
	}
	var s snapshotJSON
	if json.Unmarshal(obj["ingredients"], &s.Ingredients) != nil || json.Unmarshal(obj["steps"], &s.Steps) != nil {
		return snapshotJSON{}, false
	}
	return s, true
}

// ---------------------------------------------------------------------------
// 比べるためのキー（5.1・5.3 節）
// ---------------------------------------------------------------------------

// collapseSpaces は、Unicode の空白の連続を半角空白 1 つにして、前後を取る
func collapseSpaces(s string) string {
	return strings.Join(strings.FieldsFunc(s, unicode.IsSpace), " ")
}

// nameKey は、材料の名前のキー：①NFKC ②カタカナ→ひらがな ③小文字 ④空白をそろえる ⑤末尾の 1 組の (…) を外す
func nameKey(name string) string {
	s := norm.NFKC.String(name) // ① 全角・半角をそろえる（半角カナは全角カナに、全角の括弧は半角に）
	// ② カタカナ（U+30A1〜U+30F6）をひらがなにする（コードポイントを 0x60 引く）。長音「ー」（U+30FC）は範囲の外なので変わらない
	s = strings.Map(func(r rune) rune {
		if r >= 0x30A1 && r <= 0x30F6 {
			return r - 0x60
		}
		return r
	}, s)
	s = strings.ToLower(s) // ③
	s = collapseSpaces(s)  // ④
	// ⑤ 末尾が ")" なら、それと対になる "(" を後ろから探して、その組を外す（中に括弧が入れ子でもよい）。
	// 外すと空になる（名前が括弧だけ）なら外さない（空のキーで、ちがう材料どうしが結ばれないように）
	if strings.HasSuffix(s, ")") {
		depth := 0
		for i := len(s) - 1; i >= 0; i-- {
			switch s[i] { // 括弧は 1 バイトの字なので、バイトで見てよい（UTF-8 の多バイト字の途中に ( ) のバイトは出ない）
			case ')':
				depth++
			case '(':
				depth--
			}
			if depth == 0 {
				if stripped := strings.TrimSpace(s[:i]); stripped != "" {
					s = stripped
				}
				break
			}
		}
	}
	return s
}

// amountKey は、量のキー：NFKC のあと、空白を途中も含めて全部取る。小文字にはしない・数としては読まない
func amountKey(amount string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1 // 取りのぞく
		}
		return r
	}, norm.NFKC.String(amount))
}

// nameText は、changed かどうかを比べるときの名前の字：前後の空白を取り、NFC にそろえる
func nameText(name string) string { return norm.NFC.String(strings.TrimSpace(name)) }

// stepKey は、手順のキー：NFKC → 空白の連続を 1 つにして前後を取る（ひらがな・カタカナはそのまま）
func stepKey(body string) string { return collapseSpaces(norm.NFKC.String(body)) }

// matchInOrder は、キーが同じものどうしを、上から順に 1 対 1 で結ぶ。
// 戻り値は、子の各行に結ばれた親の位置（結ばれなければ -1）と、親の各行が結ばれたか
func matchInOrder(parentKeys, childKeys []string) (childToParent []int, parentMatched []bool) {
	queue := map[string][]int{} // キーごとの、まだ結ばれていない親の位置（上から順）
	for i, k := range parentKeys {
		queue[k] = append(queue[k], i)
	}
	childToParent = make([]int, len(childKeys))
	parentMatched = make([]bool, len(parentKeys))
	for j, k := range childKeys {
		childToParent[j] = -1
		if q := queue[k]; len(q) > 0 {
			childToParent[j] = q[0]
			parentMatched[q[0]] = true
			queue[k] = q[1:]
		}
	}
	return childToParent, parentMatched
}

// ---------------------------------------------------------------------------
// 差分を作る
// ---------------------------------------------------------------------------

// buildDiff は、写し（base）と子のいま（child）の材料・手順の差を作る（parent 欄は呼ぶ側が入れる）
func buildDiff(base, child snapshotJSON) diffJSON {
	d := diffJSON{Rows: []diffRowJSON{}, Steps: diffStepsJSON{Added: []diffStepJSON{}}}

	// 材料
	pKeys := make([]string, len(base.Ingredients))
	for i, ing := range base.Ingredients {
		pKeys[i] = nameKey(ing.Name)
	}
	cKeys := make([]string, len(child.Ingredients))
	for j, ing := range child.Ingredients {
		cKeys[j] = nameKey(ing.Name)
	}
	childToParent, parentMatched := matchInOrder(pKeys, cKeys)
	parentToChild := make([]int, len(base.Ingredients))
	for i := range parentToChild {
		parentToChild[i] = -1
	}
	for j, i := range childToParent {
		if i >= 0 {
			parentToChild[i] = j
		}
	}
	// removed の行の置き場所（5.2 節）：親の中で、その行より前にあるいちばん近い「結ばれた行」の、子の行のすぐ後ろ。
	// そういう行がなければ、いちばん上（-1）。同じ場所に何行もあれば、親の順（親を上から見るので、そのまま親の順になる）
	removedAfter := map[int][]diffRowJSON{}
	anchor := -1
	for i, ing := range base.Ingredients {
		if parentMatched[i] {
			anchor = parentToChild[i]
			continue
		}
		p := ing
		removedAfter[anchor] = append(removedAfter[anchor], diffRowJSON{Kind: "removed", Parent: &p})
		d.Counts.Removed++
	}
	d.Rows = append(d.Rows, removedAfter[-1]...)
	for j, ing := range child.Ingredients {
		c := ing
		if i := childToParent[j]; i >= 0 {
			p := base.Ingredients[i]
			kind := "same"
			// 名前のキーが同じでも、元の文字（前後の空白を取り、NFC にそろえたもの）か量のキーがちがえば changed（「たまねぎ」→「タマネギ」など）。
			// NFC にそろえるのは、見た目が同じ字（分解した濁点「カ＋゛」と「ガ」）を、ちがう字として黄色に出さないため。
			// 半角カナは NFC では全角にならないので、「ﾀﾏﾈｷﾞ」→「タマネギ」は changed のまま（見た目がちがう）
			if nameText(p.Name) != nameText(c.Name) || amountKey(p.Amount) != amountKey(c.Amount) {
				kind = "changed"
				d.Counts.Changed++
			}
			d.Rows = append(d.Rows, diffRowJSON{Kind: kind, Parent: &p, Child: &c})
		} else {
			d.Rows = append(d.Rows, diffRowJSON{Kind: "added", Child: &c})
			d.Counts.Added++
		}
		d.Rows = append(d.Rows, removedAfter[j]...) // 結ばれた行のすぐ後ろ（このあとに added が続いても、removed が先）
	}

	// 手順
	psKeys := make([]string, len(base.Steps))
	for i, s := range base.Steps {
		psKeys[i] = stepKey(s)
	}
	csKeys := make([]string, len(child.Steps))
	for j, s := range child.Steps {
		csKeys[j] = stepKey(s)
	}
	stepToParent, stepMatched := matchInOrder(psKeys, csKeys)
	for j, i := range stepToParent {
		if i < 0 {
			d.Steps.Added = append(d.Steps.Added, diffStepJSON{Number: j + 1, Body: child.Steps[j]})
		}
	}
	for _, m := range stepMatched {
		if !m {
			d.Steps.RemovedCount++
		}
	}
	// 足し引きがないときだけ、順番を見る：子の順に並べた「親での位置」が増える順でなければ、入れかえた
	if len(d.Steps.Added) == 0 && d.Steps.RemovedCount == 0 {
		for j := 1; j < len(stepToParent); j++ {
			if stepToParent[j] < stepToParent[j-1] {
				d.Steps.Reordered = true
				break
			}
		}
	}

	d.Same = d.Counts.Added == 0 && d.Counts.Removed == 0 && d.Counts.Changed == 0 &&
		len(d.Steps.Added) == 0 && d.Steps.RemovedCount == 0 && !d.Steps.Reordered
	return d
}
