package main

// 家系図 API：GET /api/recipes/{id}/family（第 2 段階 2-3。docs/api-design-arrange.md 6 節）。
// どの枝のレシピ（focus）から呼んでも、同じ家族（いちばん元が同じレシピ）を返す。
// 1 つの読み取りのトランザクションで、決まった回数の問い合わせだけを流す（家族の件数で回数を増やさない。FM11）

import (
	"database/sql"
	"errors"
	"net/http"
	"sort"
	"strings"
)

// 家系図の上限（6 節）：実在のレシピを、世代の小さい順（同じなら番号の小さい順）にこの件数まで入れる
const familyNodeLimit = 100

// changes に入れる数の上限（6 節）。残りは moreChanges
const familyChangeLimit = 3

// ---------------------------------------------------------------------------
// 返す形
// ---------------------------------------------------------------------------

type familyAuthorJSON struct {
	ID          int64  `json:"id"`
	DisplayName string `json:"displayName"`
}

// familyChangeJSON は「何を変えたか」の 1 つ。ない側は null（added は from、removed は to）
type familyChangeJSON struct {
	Kind string          `json:"kind"` // added・removed・changed・replaced
	From *ingredientJSON `json:"from"`
	To   *ingredientJSON `json:"to"`
}

type familyNodeJSON struct {
	ID          int64              `json:"id"`
	ParentID    *int64             `json:"parentId"`
	Deleted     bool               `json:"deleted"` // 真なら、削除されたレシピの場所取り
	Title       *string            `json:"title"`
	Author      *familyAuthorJSON  `json:"author"`
	CreatedAt   *string            `json:"createdAt"`
	Generation  int64              `json:"generation"`
	ChildCount  int64              `json:"childCount"`
	Changes     []familyChangeJSON `json:"changes"`
	MoreChanges int                `json:"moreChanges"`
	StepChanges int                `json:"stepChanges"`
	Kind        *string            `json:"kind"` // "arrange"・"revenge"・null（元・場所取り。3-2 の PR ②。詳細の arrange.kind と同じ arrangeKind で決める）
}

type familyJSON struct {
	RootID      int64            `json:"rootId"`
	RootDeleted bool             `json:"rootDeleted"`
	FocusID     int64            `json:"focusId"`
	Total       int              `json:"total"`
	Truncated   bool             `json:"truncated"`
	Nodes       []familyNodeJSON `json:"nodes"`
}

// familyMember は、家族の実在のレシピ 1 件（家族全体を 1 回の問い合わせで読む。写し・材料はあとで、入れる節の分だけ読む）
type familyMember struct {
	row         arrangeRow
	title       string
	createdAt   string
	authorID    int64
	displayName string
	revenge     bool // revenge_links に行があるか（枝の kind）
}

// ---------------------------------------------------------------------------
// 道
// ---------------------------------------------------------------------------

func (a *App) getRecipeFamily(w http.ResponseWriter, id int64) {
	var logs heldLogs
	defer logs.flush(w) // 途中で panic しても、ためた行を出す（ふつうは、すぐ後ろの flush で出し終えている）
	f, found, err := a.loadFamily(id, &logs)
	logs.flush(w) // loadFamily を抜けたので、接続は返っている（途中で失敗しても、ためた行は出す）
	if err != nil {
		serverError(w, "家系図の作成に失敗", err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"family": f})
}

// loadFamily は、家系図を 1 つの読み取りのトランザクションで作る（書いている途中の別の要求と混ざった、ちぐはぐな状態を返さない。FM13）。
// 中では tx だけを使う（接続が 1 本なので、db を使うと止まる）。focus がない番号は found=false（404）
func (a *App) loadFamily(focusID int64, logs *heldLogs) (familyJSON, bool, error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return familyJSON{}, false, err
	}
	defer tx.Rollback() // 読むだけなので、いつも Rollback で終える

	// 壊れた行は、1 回の呼び出しで、同じ行について ERROR を 1 行だけ出す（2.5 節）
	broken := map[int64]bool{}
	report := func(id int64, what string) {
		if !broken[id] {
			broken[id] = true
			logs.add("壊れたアレンジの行（"+what+"）", "recipe_id", id)
		}
	}

	// ① focus の行（いちばん元の番号を決めるため）
	var focus arrangeRow
	err = tx.QueryRow("SELECT id, parent_recipe_id, root_recipe_id, generation FROM recipes WHERE id = ?", focusID).
		Scan(&focus.id, &focus.parent, &focus.root, &focus.generation)
	if errors.Is(err, sql.ErrNoRows) {
		return familyJSON{}, false, nil
	}
	if err != nil {
		return familyJSON{}, false, err
	}
	rootID := focus.effectiveRoot() // 親が自分の行は自分、元の番号が NULL の子は親を元として扱う（2.5 節）

	// ② 家族の実在のレシピを全部（元自身・元の番号が元のもの・元の番号が NULL で親が元のもの）
	members, err := readFamilyMembers(tx, rootID)
	if err != nil {
		return familyJSON{}, false, err
	}
	byID := map[int64]*familyMember{}
	for i := range members {
		m := &members[i]
		byID[m.row.id] = m
		if m.row.selfParent() {
			report(m.row.id, "親の番号が自分の番号")
		}
	}
	rootMember, rootExists := byID[rootID]
	// 元として扱うレシピに親があり、その親を家族の中でたどると元に戻る＝輪（2.5 節）。元として扱い、ERROR を残す。
	// 元の番号が NULL の壊れた行から呼んだとき（親を元として扱う。2.5 節）は、元に親があっても輪ではないので出さない
	// （たどる先が家族の外に出る。詳細も同じ行で ERROR を出さない。PR 前レビューの指摘 5）
	if rootExists {
		seen := map[int64]bool{rootID: true}
		for p, ok := rootMember.row.effectiveParent(); ok; {
			if p == rootID {
				report(rootID, "親をたどると元に戻る（輪）")
				break
			}
			m := byID[p]
			if m == nil || seen[p] {
				break // 家族の外・元を通らない輪（それは下の先祖のたどりと木の組み立てで見つける）
			}
			seen[p] = true
			p, ok = m.row.effectiveParent()
		}
	}

	// ③ 入れる節を選ぶ：元を先頭に、世代の小さい順（同じなら番号の小さい順）で最大 100 件。
	// そこに focus と、focus から元への道の先祖を足す（すでに入っていれば足さない）
	sort.SliceStable(members, func(i, j int) bool {
		a, b := members[i].row, members[j].row
		if (a.id == rootID) != (b.id == rootID) {
			return a.id == rootID // 元は世代によらず先頭（壊れた行で世代がずれていても）
		}
		if a.generation != b.generation {
			return a.generation < b.generation
		}
		return a.id < b.id
	})
	for i := range members { // 並べかえで場所が変わったので、指し先を作り直す
		byID[members[i].row.id] = &members[i]
	}
	included := map[int64]bool{}
	for i := 0; i < len(members) && i < familyNodeLimit; i++ {
		included[members[i].row.id] = true
	}
	// 先祖をたどる：親の行がない（削除済み）ところ・家族の外で止める。輪は、訪れた番号の集合で止める
	visited := map[int64]bool{}
	for cur := focusID; ; {
		m, ok := byID[cur]
		if !ok {
			break
		}
		if visited[cur] {
			report(cur, "親をたどると輪になる")
			break
		}
		visited[cur] = true
		included[cur] = true
		if cur == rootID {
			break
		}
		p, ok := m.row.effectiveParent()
		if !ok {
			break
		}
		cur = p
	}

	// 入れる実在の節（家族の並びのまま）
	var picked []*familyMember
	for i := range members {
		if included[members[i].row.id] {
			picked = append(picked, &members[i])
		}
	}
	ids := make([]int64, 0, len(picked))
	for _, m := range picked {
		ids = append(ids, m.row.id)
	}

	// ④ 節ごとの木の上の親（parentId）と、場所取りを決める。
	// 親が家族の地図にない節は、ふつうは親が削除済み。ただし壊れた行では、親が家族の外に実在することがあるので、
	// その番号だけを 1 回の問い合わせで確かめる（実在する親を「削除されたレシピ」と見せないため）
	var missing []int64
	for _, m := range picked {
		if p, ok := m.row.effectiveParent(); ok && m.row.id != rootID && byID[p] == nil {
			missing = append(missing, p)
		}
	}
	outside, err := existingIDs(tx, missing)
	if err != nil {
		return familyJSON{}, false, err
	}
	parentOf := map[int64]*int64{}
	placeholders := map[int64]bool{}
	for _, m := range picked {
		if m.row.id == rootID {
			parentOf[m.row.id] = nil // 元は null
			continue
		}
		p, ok := m.row.effectiveParent()
		switch {
		case !ok:
			// 元でないのに親がない（親が自分の壊れた行）：元の下に付ける
			parentOf[m.row.id] = ptrInt64(rootID)
		case byID[p] != nil && included[p]:
			parentOf[m.row.id] = ptrInt64(p)
		case byID[p] == nil && !outside[p]:
			// 親の行がない＝削除済み：その番号の場所取りの下に付く（場所取り自身の親は、いちばん元）
			parentOf[m.row.id] = ptrInt64(p)
			if p != rootID {
				placeholders[p] = true
			}
		default:
			// 親は実在するが、家族の外（壊れた行）か、入っていない：元の下に付けて、木を途切れさせない
			parentOf[m.row.id] = ptrInt64(rootID)
		}
	}
	// 親をたどった木の上で輪になっていれば（壊れた行）、その節を元の下に付けなおす（画面が木を組むときに固まらないように）
	for _, m := range picked {
		seen := map[int64]bool{m.row.id: true}
		for cur := parentOf[m.row.id]; cur != nil; {
			if seen[*cur] {
				report(m.row.id, "親をたどると輪になる")
				parentOf[m.row.id] = ptrInt64(rootID)
				break
			}
			seen[*cur] = true
			next, ok := parentOf[*cur]
			if !ok {
				break // 場所取り・元の場所取りは、元の下（または先頭）なので、ここで終わる
			}
			cur = next
		}
	}

	// ⑤ 子の数・写し・いまの材料と手順を、入れる節の分だけ、まとめて読む（1 件ずつ引き直さない）
	countIDs := append([]int64{}, ids...)
	for p := range placeholders {
		countIDs = append(countIDs, p)
	}
	if !rootExists {
		countIDs = append(countIDs, rootID)
	}
	childCounts, err := countChildren(tx, countIDs)
	if err != nil {
		return familyJSON{}, false, err
	}
	snaps, ings, steps, err := readFamilyContents(tx, ids)
	if err != nil {
		return familyJSON{}, false, err
	}

	// ⑥ 節を組み立てる
	realNodes := make([]familyNodeJSON, 0, len(picked))
	minChildGen := map[int64]int64{} // 場所取りの世代の目安（その下に付く節の世代 - 1）
	for _, m := range picked {
		n := familyNodeJSON{
			ID:         m.row.id,
			ParentID:   parentOf[m.row.id],
			Title:      ptrString(m.title),
			Author:     &familyAuthorJSON{ID: m.authorID, DisplayName: m.displayName},
			CreatedAt:  ptrString(m.createdAt),
			Generation: m.row.generation,
			ChildCount: childCounts[m.row.id],
			Changes:    []familyChangeJSON{},
		}
		// 枝の kind：詳細の arrange.kind と同じ決め方（親があるか〔親が自分の壊れた行は親なし〕と、revenge_links の行）
		_, hasParent := m.row.effectiveParent()
		n.Kind = arrangeKind(hasParent, m.revenge)
		if p := n.ParentID; p != nil && placeholders[*p] {
			if g, ok := minChildGen[*p]; !ok || m.row.generation < g {
				minChildGen[*p] = m.row.generation
			}
		}
		// 元のレシピ（親なし）は changes が空。子は、その子と、その子の写しを比べる（いまの親とは比べない）
		if _, hasParent := m.row.effectiveParent(); hasParent && m.row.id != rootID {
			base, ok := parseSnapshot(snaps[m.row.id])
			if !ok {
				report(m.row.id, "写しが読めない") // 家系図は 200 のまま。changes は空にする
			} else {
				d := buildDiff(base, snapshotJSON{Ingredients: ingsOrEmpty(ings[m.row.id]), Steps: stepsOrEmpty(steps[m.row.id])})
				n.Changes, n.MoreChanges = summarizeChanges(d.Rows)
				n.StepChanges = len(d.Steps.Added) + d.Steps.RemovedCount
			}
		}
		realNodes = append(realNodes, n)
	}

	// 並び：元（実在か場所取り）が先頭。場所取りは、その下に付く最初の節のすぐ前（親が先、子があと）
	nodes := make([]familyNodeJSON, 0, len(realNodes)+len(placeholders)+1)
	if !rootExists {
		nodes = append(nodes, placeholderNode(rootID, nil, 0, childCounts[rootID]))
	}
	placed := map[int64]bool{}
	for _, n := range realNodes {
		if p := n.ParentID; p != nil && placeholders[*p] && !placed[*p] {
			placed[*p] = true
			gen := minChildGen[*p] - 1
			if gen < 0 {
				gen = 0
			}
			nodes = append(nodes, placeholderNode(*p, ptrInt64(rootID), gen, childCounts[*p]))
		}
		nodes = append(nodes, n)
	}

	return familyJSON{
		RootID:      rootID,
		RootDeleted: !rootExists,
		FocusID:     focusID,
		Total:       len(byID),
		Truncated:   len(byID) > len(realNodes),
		Nodes:       nodes,
	}, true, nil
}

// existingIDs は、ids のうち recipes に行がある番号を、1 回の問い合わせで返す（ids が空でも 1 回流す。回数を件数で変えない）
func existingIDs(tx *sql.Tx, ids []int64) (map[int64]bool, error) {
	in, args := inList(ids)
	rows, err := tx.Query("SELECT id FROM recipes WHERE id IN "+in, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]bool{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// recipeSubPath は、/api/recipes/<番号>/diff・/family の道か調べる（道の振り分けと、ログの route で同じ決まりを使う）。
// どちらの形でもなければ ok=false。形は合うが <番号> が番号として読めないときは id=0（404 にする）
func recipeSubPath(path string) (id int64, sub string, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/recipes/")
	if !found {
		return 0, "", false
	}
	for _, s := range []string{"diff", "family"} {
		if idPart, hit := strings.CutSuffix(rest, "/"+s); hit {
			n, valid := parseRecipeID(idPart)
			if !valid {
				return 0, s, true
			}
			return n, s, true
		}
	}
	return 0, "", false
}

// placeholderNode は、削除されたレシピの場所取り（title・author・createdAt は null、changes は空）
func placeholderNode(id int64, parent *int64, gen, childCount int64) familyNodeJSON {
	return familyNodeJSON{ID: id, ParentID: parent, Deleted: true, Generation: gen, ChildCount: childCount, Changes: []familyChangeJSON{}}
}

// summarizeChanges は、差分の rows から、same 以外を並びのまま取り出し、
// 「removed のすぐ後ろに added」が続くところを 1 つの replaced にまとめて（上から順に 1 対 1）、最大 3 つを返す。残りの数も返す
func summarizeChanges(rows []diffRowJSON) ([]familyChangeJSON, int) {
	var all []familyChangeJSON
	for i := 0; i < len(rows); i++ {
		r := rows[i]
		switch r.Kind {
		case "same":
			continue
		case "removed":
			if i+1 < len(rows) && rows[i+1].Kind == "added" {
				all = append(all, familyChangeJSON{Kind: "replaced", From: r.Parent, To: rows[i+1].Child})
				i++ // まとめた added は飛ばす（まとめたものは 1 つと数える）
				continue
			}
		}
		all = append(all, familyChangeJSON{Kind: r.Kind, From: r.Parent, To: r.Child})
	}
	if len(all) <= familyChangeLimit {
		if all == nil {
			all = []familyChangeJSON{}
		}
		return all, 0
	}
	return all[:familyChangeLimit], len(all) - familyChangeLimit
}

// ---------------------------------------------------------------------------
// 読む（どれも 1 回の問い合わせ。件数で回数が増えない）
// ---------------------------------------------------------------------------

// familyMembersSQL は、readFamilyMembers の問い合わせ。
// 速さと限界は docs/requirements.md の 6 節「全部を読む問い合わせ」。計画（表を全部なめない）は big_queries_test.go が確かめる
const familyMembersSQL = `SELECT r.id, r.parent_recipe_id, r.root_recipe_id, r.generation, r.title, r.created_at, u.id, u.display_name,
		       EXISTS (SELECT 1 FROM revenge_links l WHERE l.recipe_id = r.id)
		  FROM recipes r JOIN users u ON u.id = r.user_id
		 WHERE r.id = ?1 OR r.root_recipe_id = ?1 OR (r.root_recipe_id IS NULL AND r.parent_recipe_id = ?1)`

// readFamilyMembers は、元 rootID の家族の実在のレシピを全部読む（作者の表示名・revenge_links の行があるかつき）。
// revenge_links は同じ問い合わせの中で主キーで引く（問い合わせの回数を家族の件数で増やさない。FM11）
func readFamilyMembers(tx *sql.Tx, rootID int64) ([]familyMember, error) {
	rows, err := tx.Query(familyMembersSQL, rootID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []familyMember
	for rows.Next() {
		var m familyMember
		if err := rows.Scan(&m.row.id, &m.row.parent, &m.row.root, &m.row.generation, &m.title, &m.createdAt, &m.authorID, &m.displayName, &m.revenge); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// inList は、ids の数だけ「?」を並べた「(?,?,…)」と、その引数を返す（ids が空なら、何にも当たらない「(NULL)」）
func inList(ids []int64) (string, []any) {
	if len(ids) == 0 {
		return "(NULL)", nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	return "(" + strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",") + ")", args
}

// countChildren は、節ごとの直接の子（実在のレシピ）の数を、1 回の問い合わせで数える（自分を親にした壊れた行は数えない）
func countChildren(tx *sql.Tx, ids []int64) (map[int64]int64, error) {
	in, args := inList(ids)
	rows, err := tx.Query("SELECT parent_recipe_id, COUNT(*) FROM recipes WHERE parent_recipe_id IN "+in+
		" AND id <> parent_recipe_id GROUP BY parent_recipe_id", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]int64{}
	for rows.Next() {
		var id, n int64
		if err := rows.Scan(&id, &n); err != nil {
			return nil, err
		}
		out[id] = n
	}
	return out, rows.Err()
}

// readFamilyContents は、入れる節の写し・いまの材料・手順を、表ごとに 1 回ずつ読む（入れた順）
func readFamilyContents(tx *sql.Tx, ids []int64) (map[int64]sql.NullString, map[int64][]ingredientJSON, map[int64][]string, error) {
	in, args := inList(ids)
	snaps := map[int64]sql.NullString{}
	rows, err := tx.Query("SELECT id, base_snapshot FROM recipes WHERE id IN "+in, args...)
	if err != nil {
		return nil, nil, nil, err
	}
	for rows.Next() {
		var id int64
		var s sql.NullString
		if err := rows.Scan(&id, &s); err != nil {
			rows.Close()
			return nil, nil, nil, err
		}
		snaps[id] = s
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, nil, nil, err
	}
	rows.Close() // 次の問い合わせの前に必ず閉じる（接続が 1 本）

	ings := map[int64][]ingredientJSON{}
	rows, err = tx.Query("SELECT recipe_id, name, amount FROM recipe_ingredients WHERE recipe_id IN "+in+" ORDER BY recipe_id, position", args...)
	if err != nil {
		return nil, nil, nil, err
	}
	for rows.Next() {
		var id int64
		var ing ingredientJSON
		if err := rows.Scan(&id, &ing.Name, &ing.Amount); err != nil {
			rows.Close()
			return nil, nil, nil, err
		}
		ings[id] = append(ings[id], ing)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, nil, nil, err
	}
	rows.Close()

	steps := map[int64][]string{}
	rows, err = tx.Query("SELECT recipe_id, body FROM recipe_steps WHERE recipe_id IN "+in+" ORDER BY recipe_id, position", args...)
	if err != nil {
		return nil, nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var body string
		if err := rows.Scan(&id, &body); err != nil {
			return nil, nil, nil, err
		}
		steps[id] = append(steps[id], body)
	}
	return snaps, ings, steps, rows.Err()
}

func ptrInt64(v int64) *int64    { return &v }
func ptrString(v string) *string { return &v }

func ingsOrEmpty(v []ingredientJSON) []ingredientJSON {
	if v == nil {
		return []ingredientJSON{}
	}
	return v
}

func stepsOrEmpty(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}
