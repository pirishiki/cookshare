package main

// 第 3 段階 3-2 の PR ②：物語を読む GET /api/me/stories（リベンジ版の投稿 revengeOf・kind は recipes.go・arrange.go・arrange_family.go）。
// 決まりの本体は docs/api-design-stage3.md の 3 節「物語を読む」の箇条（欄・並び・成立しない場合・before の形はそこのとおり。ここに書き写さない）。
// 物語は保存せず、読むたびに revenge_links と cooks から組み立てる。何も書かない。

import (
	"database/sql"
	"math"
	"net/http"
)

// storyRecipeJSON は、物語の「失敗したレシピ R」（消えていれば記録の写しの題と deleted: true）
type storyRecipeJSON struct {
	ID      int64  `json:"id"`
	Title   string `json:"title"`
	Deleted bool   `json:"deleted"`
}

// storyFailJSON は、自分の fail の記録。note は付けていないときキーを出さない（cooks/mine と同じ）。reasons は保存した順
type storyFailJSON struct {
	ID        int64    `json:"id"`
	Reasons   []string `json:"reasons"`
	Note      string   `json:"note,omitempty"`
	CreatedAt string   `json:"createdAt"`
}

// storyGoodJSON は、リベンジ版 V に自分が付けた最初の good の記録（recipeId は V の番号。V が消えていても返す）
type storyGoodJSON struct {
	ID        int64  `json:"id"`
	RecipeID  int64  `json:"recipeId"`
	CreatedAt string `json:"createdAt"`
}

// storyJSON は、物語 1 件。diffRecipeId は V の番号（V が消えていれば null）
type storyJSON struct {
	Recipe       storyRecipeJSON `json:"recipe"`
	FailCook     storyFailJSON   `json:"failCook"`
	GoodCook     storyGoodJSON   `json:"goodCook"`
	DiffRecipeID *int64          `json:"diffRecipeId"`
}

// storiesQuery は、自分（?1）の物語の候補を、goodCook の番号が ?2 より小さいものから、大きい順に ?3 件読む。
// 組み立て（V ごとに 1 件）：
//   - f＝自分の fail の記録（索引 cooks_user_recipe で user_id から引く）
//   - l＝その記録へのリベンジ版（revenge_links を索引 revenge_links_cook_id で cook_id から引く。1 つの記録に何本でも）
//   - g＝V（l.recipe_id）に自分が付けた good のうち、番号が最小のもの（＝最初の good。消せば次の good が代わる）。
//     最小の番号は、cooks の recipe_id・result から始まる索引の中だけで引く（統計なしの計画では cooks_recipe_result が選ばれた。2026-11-22）
//   - r＝R（f.recipe_id）・v＝V。どちらも消えていれば NULL（LEFT JOIN）。v の作者は、呼ぶ側が自分かを確かめる（壊れた行を飛ばして ERROR）
//
// 結合の順は CROSS JOIN で f → l → g に固定する（統計なしでは、ふつうの JOIN でも同じ順が選ばれた〔2026-11-22〕が、
// 統計をとったときなどに revenge_links を全部読む順〔l が外側〕へ変わらないための念のため。
// テストの TestRevenge_RV34_StoriesPlanHasNoFullScan が統計なしの計画を確かめる。測った数は docs/api-design-stage3.md の 4 節の「速さ（測った数）」）。
// 並びは g.id の大きい順（時計が戻っても入れかわらない）
const storiesQuery = `SELECT f.id, f.recipe_id, f.recipe_title, f.reasons, f.note, f.created_at,
       l.recipe_id, g.id, g.created_at, r.title, v.id, v.user_id
  FROM cooks f
  CROSS JOIN revenge_links l ON l.cook_id = f.id
  CROSS JOIN cooks g ON g.id = (SELECT MIN(k.id) FROM cooks k
                                 WHERE k.recipe_id = l.recipe_id AND k.result = 'good' AND k.user_id = ?1)
  LEFT JOIN recipes r ON r.id = f.recipe_id
  LEFT JOIN recipes v ON v.id = l.recipe_id
 WHERE f.user_id = ?1 AND f.result = 'fail' AND g.id < ?2
 ORDER BY g.id DESC
 LIMIT ?3`

// storyFormedExists は、外側の失敗の記録 c（c.id）について、「物語が成立している」かを答える条件（?1＝自分）。
// リベンジ待ち（mine.go の waitingWalkQuery・waitingFullQuery）が使う。成立の決まりは storiesQuery と同じ（本体は api-design-stage3.md の 3 節「物語を読む」）：
//   - その記録を cook_id に持つリベンジ版 V（revenge_links）に、自分の good が付いている（同じレシピの普通の good は成立にしない）
//   - V が実在するなら、V の作者が自分であること（storiesQuery の呼ぶ側の確認：作者が自分でない壊れた行は、物語に出さない＝成立していない）。
//     V が消えていれば、物語は残る（V が消えても成立のまま。9 節）
//
// 結合の順は CROSS JOIN で sl（revenge_links を索引 revenge_links_cook_id で cook_id から引く）→ sg に固定する。固定しないと、計画が
// 自分の記録を全部なめて（sg が先）から sl を引く順になり、自分の記録の数に比例して 1 件ごとに遅くなる（MR22 の計画の確かめで見つけた）
//
// 物語の成立の判定を変えるときは、storiesQuery・readStoryRows とここを一緒に直す（テストの MR9・RV の全マスが両方を見る）
const storyFormedExists = `EXISTS (SELECT 1 FROM revenge_links sl
	  CROSS JOIN cooks sg ON sg.recipe_id = sl.recipe_id AND sg.result = 'good' AND sg.user_id = ?1
	  LEFT JOIN recipes sv ON sv.id = sl.recipe_id
	 WHERE sl.cook_id = c.id AND (sv.id IS NULL OR sv.user_id = ?1))`

// listStories は、自分の物語（新しい順＝goodCook.id の大きい順・20 件ずつ）。判定の順：札（401）→ ? の値が URL として読めない（400。fields なし）→
// before の形（400 fields.before。半角数字だけで 1 以上。2 つ付いたら最初の値）→ 読む
func (a *App) listStories(w http.ResponseWriter, r *http.Request) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	val, found, ok := queryValue(r.URL.RawQuery, "before")
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return
	}
	before := int64(math.MaxInt64) // 目印がなければ、いちばん新しい物語から
	if found {
		// 目印の形は、レシピの道の番号と同じ（parseRecipeID：半角数字だけ・1 以上・符号・空白・小数・桁あふれは不可。空も不可）
		id, valid := parseRecipeID(val)
		if !valid {
			writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"before": "続きの位置が正しくありません"})
			return
		}
		before = id
	}
	items, next, err := a.readStories(w, user.ID, before)
	if err != nil {
		serverError(w, "物語の読み出しに失敗", err)
		return
	}
	var nextBefore any // 続きがなければ null。あれば数（そのページの最後の goodCook.id）
	if next != 0 {
		nextBefore = next
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "nextBefore": nextBefore})
}

// readStories は、1 ページ（pageSize 件）の物語と、続きがあるときの目印（なければ 0）を返す。
// 壊れた行（V が実在するのに作者が自分でない）は飛ばし、飛ばした行ごとに ERROR を 1 行残す（500 にしない・黙って出さない）。
// 飛ばした分だけページが短くならないように、足りなければ、読んだ最後の good の番号から続きを読み直す。
// 何回かに分けて読んでも、ちぐはぐにならないよう、1 つの読むトランザクションの中で読む（中では tx だけを使う。接続は 1 本）
func (a *App) readStories(w http.ResponseWriter, userID, before int64) ([]storyJSON, int64, error) {
	// defer は後に書いたものから動くので、ログの defer を先に書くと、tx の Rollback（接続を返す）のあとに出る。途中で失敗しても出る
	var broken []brokenStory
	defer func() {
		for _, b := range broken {
			reqLogger(w).Error("壊れたリベンジ版の行（リベンジ版の作者が、失敗の記録の本人でない）。物語に出さない",
				"recipe_id", b.recipeID, "cook_id", b.cookID)
		}
	}()
	tx, err := a.store.db.Begin()
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback() // 読むだけなので、いつも Rollback で終える

	items := []storyJSON{} // 空でも null にせず []
	cursor := before
	// ページの件数＋1 件（21 件目があれば続きがある）がそろうまで読む。
	//   - 頼んだ数より少ない行しか返らなければ、候補を全部読み終えた
	//   - 頼んだ数だけ返ったのに足りない＝壊れた行を飛ばした。読んだ最後の good の番号より前から、足りない分を読み直す
	//     （番号は大きい順に読むので、同じ行を 2 回読まない。壊れた行は数に上限がある〔リベンジ版はレシピの投稿の上限の中〕ので、いつか終わる）
	for len(items) <= pageSize {
		want := pageSize + 1 - len(items)
		read, last, err := readStoryRows(tx, userID, cursor, want, &items, &broken)
		if err != nil {
			return nil, 0, err
		}
		if read < want {
			break
		}
		cursor = last
	}
	var next int64
	if len(items) > pageSize {
		items = items[:pageSize]
		next = items[len(items)-1].GoodCook.ID
	}
	return items, next, nil
}

// brokenStory は、飛ばした壊れた行（ERROR の行は、接続を返したあとで出す）
type brokenStory struct{ recipeID, cookID int64 }

// readStoryRows は、storiesQuery を 1 回流し、成り立つ物語を items に足す。返すのは、読んだ行の数（飛ばした行も数える）と、
// 最後に読んだ行の good の番号（次に読み直すときの目印）
func readStoryRows(tx *sql.Tx, userID, before int64, limit int, items *[]storyJSON, broken *[]brokenStory) (read int, last int64, err error) {
	rows, err := tx.Query(storiesQuery, userID, before, limit)
	if err != nil {
		return 0, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var s storyJSON
		var reasons string
		var revengeID int64
		var title sql.NullString
		var vID, vAuthor sql.NullInt64
		if err := rows.Scan(&s.FailCook.ID, &s.Recipe.ID, &s.Recipe.Title, &reasons, &s.FailCook.Note, &s.FailCook.CreatedAt,
			&revengeID, &s.GoodCook.ID, &s.GoodCook.CreatedAt, &title, &vID, &vAuthor); err != nil {
			return 0, 0, err
		}
		read++
		last = s.GoodCook.ID
		// V が実在するのに作者が自分でない＝手で書き換えた行（リベンジ版は作者本人の記録）。成り立たないので飛ばし、行ごとに ERROR を残す
		if vID.Valid && vAuthor.Int64 != userID {
			*broken = append(*broken, brokenStory{recipeID: revengeID, cookID: s.FailCook.ID})
			continue
		}
		s.FailCook.Reasons = splitReasons(reasons) // 保存した順のまま
		// R が残っていれば今の題、消えていれば記録の写し（scan で入れた recipe_title）のまま deleted: true
		if title.Valid {
			s.Recipe.Title = title.String
		} else {
			s.Recipe.Deleted = true
		}
		s.GoodCook.RecipeID = revengeID // V の番号のまま（消えていても返す）
		if vID.Valid {
			s.DiffRecipeID = &revengeID // 差分は GET /api/recipes/{id}/diff で見る。V が消えていれば null
		}
		*items = append(*items, s)
	}
	return read, last, rows.Err()
}
