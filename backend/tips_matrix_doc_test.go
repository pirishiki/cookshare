package main

// 全マスの表の文書（docs/scenarios-stage3.md の 2.2 節）と、機械の表（tips_matrix_test.go の tmWant・tmImpossible・軸）を、1 マスずつ突き合わせる。
// 2026-11-22（再レビューの推奨 1）：前は「軸の値の文字が節のどこかにあるか」の部分一致だけで、短い値（「ある」「他人」）はどこにでも出るので、
// 表の中身をどう書きかえても通った。いまは 2.2 節の表を読み、(出来事, 呼ぶ人, 対象) ごとの「状態番号・効果」を tmWant と比べる。
//   - 軸の表の 1 行ずつ（出来事・呼ぶ人・対象）が、コードの軸の値とちょうど同じ（多くも少なくもない）
//   - 「ログインなし・ない・読めない」「ある」「消えた」の 3 つの表が、全部のマスをちょうど 1 回ずつ決めている（抜け・重なりがあれば落ちる）
//   - ありえない組み合わせの表が、tmImpossible と同じ（呼ぶ人と理由）
//   - マスの数の文（積・ありえない組・ありえないマス・残り）が、軸と tmImpossible から作った数と同じ

import (
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// tmCountsResult は、軸と tmImpossible から作る数（数を直書きしない）
type tmCountsResult struct {
	all              int // 出来事 × 呼ぶ人 × 状態 × 対象
	impossiblePairs  int // ありえない（状態 × 呼ぶ人）の組
	impossibleGroups int // ありえない（出来事 × 状態 × 呼ぶ人）の組
	impossibleCells  int // ありえないマス（上 × 対象）
	cells            int // 流すマス
}

func tmCounts() tmCountsResult {
	var c tmCountsResult
	c.all = len(tmEvents) * len(tmActors) * len(tmStates) * len(tmTargets)
	for _, a := range tmActors {
		for _, s := range tmStates {
			if _, imp := tmImpossible(a, s); imp {
				c.impossiblePairs++
			}
		}
	}
	c.impossibleGroups = c.impossiblePairs * len(tmEvents)
	c.impossibleCells = c.impossibleGroups * len(tmTargets)
	c.cells = c.all - c.impossibleCells
	return c
}

// tmDocSection は、2.2 節の本文（CR を取りのぞく）
func tmDocSection(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../docs/scenarios-stage3.md")
	if err != nil {
		t.Fatalf("場面の一覧を読めません：%v", err)
	}
	doc := strings.ReplaceAll(string(b), "\r", "")
	start := strings.Index(doc, "\n### 2.2 ")
	if start < 0 {
		t.Fatalf("docs/scenarios-stage3.md に「### 2.2 」の節（全マスの表）がありません")
	}
	section := doc[start+1:]
	if end := strings.Index(section, "\n### "); end > 0 {
		section = section[:end]
	}
	return section
}

// tmDocTable は、太字の題（**題**）のすぐあとの表を、見出しの行と中身の行に分けて返す（区切りの行 | --- | は除く）
func tmDocTable(t *testing.T, section, caption string) (header []string, rows [][]string) {
	t.Helper()
	i := strings.Index(section, "**"+caption+"**")
	if i < 0 {
		t.Fatalf("2.2 節に「**%s**」の表がありません", caption)
	}
	lines := strings.Split(section[i:], "\n")
	inTable := false
	for _, ln := range lines[1:] {
		ln = strings.TrimSpace(ln)
		if !strings.HasPrefix(ln, "|") {
			if inTable {
				break
			}
			continue
		}
		inTable = true
		cells := strings.Split(strings.Trim(ln, "|"), "|")
		for k := range cells {
			cells[k] = strings.TrimSpace(cells[k])
		}
		if strings.HasPrefix(cells[0], "---") {
			continue
		}
		if header == nil {
			header = cells
			continue
		}
		rows = append(rows, cells)
	}
	if header == nil || len(rows) == 0 {
		t.Fatalf("「**%s**」の表が読めません", caption)
	}
	return header, rows
}

// splitTop は、全角のかっこ（）の外にある sep でだけ分ける（「PUT コツ（置きかえ）」の中を分けない）
func splitTop(s, sep string) []string {
	var out []string
	depth, last := 0, 0
	for i, r := range s {
		switch {
		case r == '（':
			depth++
		case r == '）':
			depth--
		case depth == 0 && strings.HasPrefix(s[i:], sep):
			out = append(out, strings.TrimSpace(s[last:i]))
			last = i + len(sep)
		}
	}
	return append(out, strings.TrimSpace(s[last:]))
}

var tmTrailingNote = regexp.MustCompile(`（[^（）]*）$`)

// matchAxis は、文書の値を軸の値に当てる。そのままで合わなければ、末尾の説明のかっこを 1 つずつ外して当て直す
// （「コツの作者（A）」→「コツの作者」、「PUT コツ（置きかえ）（記録のレシピが消えた＝TP11）」→「PUT コツ（置きかえ）」）
func matchAxis[T ~string](values []T, s string) (T, bool) {
	for {
		for _, v := range values {
			if string(v) == s {
				return v, true
			}
		}
		next := tmTrailingNote.ReplaceAllString(s, "")
		if next == s {
			var zero T
			return zero, false
		}
		s = strings.TrimSpace(next)
	}
}

// 効果の言葉 → tmWant の effect。消す言葉は、出来事と「コツが残っているか（対象がある）」も決まっている
var tmEffectWords = map[string]struct {
	effect  string
	event   tmEvent // 空なら、どの出来事でもよい
	tipLive int     // 1＝対象がある（コツが残っている）ときだけ・2＝消えたときだけ・0＝どちらでも
}{
	"変化なし":      {"none", "", 0},
	"足す":        {"add", evPut, 1},
	"外す":        {"remove", evUnthank, 1},
	"本文だけ変わる":   {"replace", evReplaceTip, 1},
	"新しいコツ":     {"newTip", evReplaceTip, 2},
	"コツを消す":     {"dropTip", evDelTip, 1},
	"コツと記録を消す":  {"dropTip", evDelCook, 1},
	"コツとレシピを消す": {"dropTip", evDelRecipe, 1},
	"記録を消す":     {"dropTip", evDelCook, 2},
	"レシピを消す":    {"dropTip", evDelRecipe, 2},
}

// parseTmCell は、「204・足す」「401（説明）・変化なし」のマスを、状態番号と効果にする（説明のかっこは外す）
func parseTmCell(cell string) (status int, word string, ok bool) {
	plain := regexp.MustCompile(`（[^（）]*）`).ReplaceAllString(cell, "")
	parts := strings.Split(plain, "・")
	if len(parts) != 2 {
		return 0, "", false
	}
	n, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil {
		return 0, "", false
	}
	return n, strings.TrimSpace(parts[1]), true
}

type tmKey struct {
	ev    tmEvent
	actor tmActor
	tg    tmTarget
}

type tmDocCell struct {
	status int
	word   string
	from   string // どの表の何行目か（落ちたときの手がかり）
}

// tmReadDoc は、2.2 節の 3 つの結果の表を読み、マスごとの決まりを返す。読めない行・知らない値・重なりは t.Errorf にする
func tmReadDoc(t *testing.T, section string) map[tmKey]tmDocCell {
	t.Helper()
	got := map[tmKey]tmDocCell{}
	put := func(k tmKey, cell, from string) {
		t.Helper()
		st, word, ok := parseTmCell(cell)
		if !ok {
			t.Errorf("%s：マス「%s」が「状態番号・効果」の形でない", from, cell)
			return
		}
		if prev, dup := got[k]; dup {
			t.Errorf("%s：マス %v が 2 回決まっている（前は %s）", from, k, prev.from)
			return
		}
		got[k] = tmDocCell{st, word, from}
	}
	loggedIn := []tmActor{}
	for _, a := range tmActors {
		if a != actNone {
			loggedIn = append(loggedIn, a)
		}
	}
	actorCols := func(header []string, skip int, caption string) []tmActor {
		t.Helper()
		var cols []tmActor
		for _, h := range header[skip:] {
			a, ok := matchAxis(tmActors, h)
			if !ok {
				t.Errorf("「%s」の見出し「%s」が呼ぶ人の軸にない", caption, h)
			}
			cols = append(cols, a)
		}
		if strings.Join(tmStrs(cols), ",") != strings.Join(tmStrs(loggedIn), ",") {
			t.Errorf("「%s」の列 = %v、期待 %v（ログインありの呼ぶ人を軸の順に全部）", caption, cols, loggedIn)
		}
		return cols
	}

	// 1：ログインなし・ない・読めない（行＝対象の並び、列＝ログインなし・ログインあり）
	const cap1 = "ログインなし・ない・読めない"
	h1, rows1 := tmDocTable(t, section, cap1)
	if strings.Join(h1, ",") != "対象,ログインなし,ログインあり" {
		t.Errorf("「%s」の見出し = %v", cap1, h1)
	}
	for i, r := range rows1 {
		from := fmt.Sprintf("「%s」の %d 行目", cap1, i+1)
		if len(r) != 3 {
			t.Errorf("%s：列が %d 個", from, len(r))
			continue
		}
		for _, name := range splitTop(r[0], "・") {
			tg, ok := matchAxis(tmTargets, name)
			if !ok {
				t.Errorf("%s：対象「%s」が軸にない", from, name)
				continue
			}
			for _, ev := range tmEvents {
				put(tmKey{ev, actNone, tg}, r[1], from)
				if _, _, ok := parseTmCell(r[2]); ok { // 「（下の 2 つの表）」は、この表では決めない
					for _, a := range loggedIn {
						put(tmKey{ev, a, tg}, r[2], from)
					}
				}
			}
		}
	}

	// 2：対象が「ある」（行＝出来事、列＝ログインありの呼ぶ人）
	const cap2 = "対象が「ある」のときの結果"
	h2, rows2 := tmDocTable(t, section, cap2)
	if h2[0] != "出来事" {
		t.Errorf("「%s」の 1 列目 = %q", cap2, h2[0])
	}
	cols2 := actorCols(h2, 1, cap2)
	for i, r := range rows2 {
		from := fmt.Sprintf("「%s」の %d 行目", cap2, i+1)
		ev, ok := matchAxis(tmEvents, r[0])
		if !ok || len(r) != len(h2) {
			t.Errorf("%s：出来事「%s」が軸にない・列の数がちがう", from, r[0])
			continue
		}
		for j, a := range cols2 {
			put(tmKey{ev, a, tgExists}, r[j+1], from)
		}
	}

	// 3：対象が消えた（行＝対象 × 出来事の並び、列＝ログインありの呼ぶ人）
	const cap3 = "対象が消えたときの結果"
	h3, rows3 := tmDocTable(t, section, cap3)
	if h3[0] != "対象" || h3[1] != "出来事" {
		t.Errorf("「%s」の 1・2 列目 = %v", cap3, h3[:2])
	}
	cols3 := actorCols(h3, 2, cap3)
	for i, r := range rows3 {
		from := fmt.Sprintf("「%s」の %d 行目", cap3, i+1)
		tg, ok := matchAxis(tmTargets, r[0])
		if !ok || len(r) != len(h3) {
			t.Errorf("%s：対象「%s」が軸にない・列の数がちがう", from, r[0])
			continue
		}
		for _, name := range splitTop(r[1], "・") {
			ev, ok := matchAxis(tmEvents, name)
			if !ok {
				t.Errorf("%s：出来事「%s」が軸にない", from, name)
				continue
			}
			for j, a := range cols3 {
				put(tmKey{ev, a, tg}, r[j+2], from)
			}
		}
	}
	return got
}

func tmStrs[T ~string](in []T) []string {
	var out []string
	for _, v := range in {
		out = append(out, string(v))
	}
	return out
}

// 文書の表とコードの表を 1 マスずつ比べる
func TestTipsMatrix_DocMatchesTable(t *testing.T) {
	section := tmDocSection(t)

	// 軸の表：1 行ずつ、値がコードの軸とちょうど同じ
	_, axisRows := tmDocTable(t, section, "軸")
	axisWant := map[string][]string{"出来事": tmStrs(tmEvents), "呼ぶ人": tmStrs(tmActors), "対象": tmStrs(tmTargets)}
	seen := map[string]bool{}
	for _, r := range axisRows {
		want, ok := axisWant[r[0]]
		if !ok {
			continue // 「今の状態」は付けていない・付けているの 2 つ（tmStates）。言葉なので比べない
		}
		seen[r[0]] = true
		var got []string
		for _, v := range splitTop(r[1], "／") {
			var m string
			var ok bool
			switch r[0] {
			case "出来事":
				var x tmEvent
				x, ok = matchAxis(tmEvents, v)
				m = string(x)
			case "呼ぶ人":
				var x tmActor
				x, ok = matchAxis(tmActors, v)
				m = string(x)
			default:
				var x tmTarget
				x, ok = matchAxis(tmTargets, v)
				m = string(x)
			}
			if !ok {
				t.Errorf("軸の表「%s」の値「%s」がコードの軸にない", r[0], v)
			}
			got = append(got, m)
		}
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Errorf("軸の表「%s」= %v、コードの軸 %v（並びも同じに）", r[0], got, want)
		}
	}
	for name := range axisWant {
		if !seen[name] {
			t.Errorf("軸の表に「%s」の行がない", name)
		}
	}

	// 3 つの結果の表 → マスごとの決まり。全部のマスがちょうど 1 回ずつ決まり、tmWant と同じ
	doc := tmReadDoc(t, section)
	checked := 0
	for _, ev := range tmEvents {
		for _, a := range tmActors {
			for _, tg := range tmTargets {
				k := tmKey{ev, a, tg}
				d, ok := doc[k]
				if !ok {
					t.Errorf("文書の表にマス %v がない", k)
					continue
				}
				w, ok := tmWant(ev, a, tg)
				if !ok {
					t.Errorf("tmWant がマス %v に答えられない", k)
					continue
				}
				ew, known := tmEffectWords[d.word]
				switch {
				case !known:
					t.Errorf("%s：効果の言葉「%s」を知らない（効果の言葉の段落にある言葉にする）", d.from, d.word)
				case ew.event != "" && ew.event != ev:
					t.Errorf("%s：効果「%s」は %s の効果で、%s には使えない", d.from, d.word, ew.event, ev)
				case ew.tipLive == 1 && tg != tgExists, ew.tipLive == 2 && tg == tgExists:
					t.Errorf("%s：効果「%s」は、対象「%s」には使えない（コツが残っているかと合わない）", d.from, d.word, tg)
				case d.status != w.status || ew.effect != w.effect:
					t.Errorf("%s：マス %v の文書は %d・%s（%s）、tmWant は %d・%s", d.from, k, d.status, d.word, ew.effect, w.status, w.effect)
				}
				checked++
			}
		}
	}
	if len(doc) != checked {
		t.Errorf("文書が決めたマス %d、軸のマス（状態を除く）%d", len(doc), checked)
	}

	// 「効果の言葉」の段落：テストが使う言葉が、どれも段落に書いてある（段落の言葉を消す・変えると落ちる）
	if wi := strings.Index(section, "**効果の言葉**"); wi < 0 {
		t.Errorf("2.2 節に「効果の言葉」の段落がない")
	} else {
		para, _, _ := strings.Cut(section[wi:], "\n\n")
		for w := range tmEffectWords {
			if !strings.Contains(para, w) {
				t.Errorf("「効果の言葉」の段落に、テストが使う言葉「%s」がない", w)
			}
		}
	}

	// ありえない組み合わせの表：呼ぶ人と理由が tmImpossible と同じ（多くも少なくもない）
	_, impRows := tmDocTable(t, section, "ありえない組み合わせ")
	docImp := map[tmActor]string{}
	for _, r := range impRows {
		name := strings.TrimSpace(strings.TrimPrefix(r[0], "「付けている」×"))
		a, ok := matchAxis(tmActors, name)
		if !ok || !strings.HasPrefix(r[0], "「付けている」×") {
			t.Errorf("ありえない組み合わせの行「%s」が「「付けている」× 呼ぶ人」の形でない", r[0])
			continue
		}
		if _, dup := docImp[a]; dup {
			t.Errorf("ありえない組み合わせの行「%s」が 2 回書いてある", r[0])
		}
		docImp[a] = r[1]
	}
	for _, a := range tmActors {
		reason, imp := tmImpossible(a, true)
		if _, alsoFalse := tmImpossible(a, false); alsoFalse {
			t.Errorf("「付けていない」× %s がありえない、になっている（文書の表は「付けている」だけを書く）", a)
		}
		if docImp[a] != reason || (!imp && docImp[a] != "") {
			t.Errorf("ありえない組み合わせ「付けている」× %s：文書の理由「%s」、tmImpossible「%s」（あり=%v）", a, docImp[a], reason, imp)
		}
	}

	// マスの数の文：文書の数を読み、軸と tmImpossible から作った数と比べる（足し算・かけ算も文書の中で合っているか）
	re := regexp.MustCompile(`マスの数：出来事 (\d+) × 呼ぶ人 (\d+) × 状態 (\d+) × 対象 (\d+) ＝ (\d+) から、ありえない組み合わせ（出来事 (\d+) × (\d+) ＝ (\d+) 組 × 対象 (\d+) ＝ (\d+)）を引いた (\d+)。`)
	m := re.FindStringSubmatch(section)
	if m == nil {
		t.Fatalf("2.2 節に、マスの数の文（「マスの数：出来事 N × 呼ぶ人 N × …を引いた N。」）がない")
	}
	n := make([]int, len(m))
	for i := 1; i < len(m); i++ {
		n[i], _ = strconv.Atoi(m[i])
	}
	c := tmCounts()
	checks := []struct {
		what      string
		got, want int
	}{
		{"出来事の数", n[1], len(tmEvents)}, {"呼ぶ人の数", n[2], len(tmActors)}, {"状態の数", n[3], len(tmStates)}, {"対象の数", n[4], len(tmTargets)},
		{"積", n[5], c.all}, {"ありえない組の出来事の数", n[6], len(tmEvents)}, {"ありえない（状態 × 呼ぶ人）の組", n[7], c.impossiblePairs},
		{"ありえない組", n[8], c.impossibleGroups}, {"ありえない組の対象の数", n[9], len(tmTargets)}, {"ありえないマス", n[10], c.impossibleCells},
		{"流すマス", n[11], c.cells},
		// 文書の中の計算
		{"文書の積", n[1] * n[2] * n[3] * n[4], n[5]}, {"文書のありえない組", n[6] * n[7], n[8]}, {"文書のありえないマス", n[8] * n[9], n[10]}, {"文書の残り", n[5] - n[10], n[11]},
	}
	for _, ck := range checks {
		if ck.got != ck.want {
			t.Errorf("マスの数の文の「%s」= %d、期待 %d", ck.what, ck.got, ck.want)
		}
	}
	if len(docImp) != c.impossiblePairs {
		t.Errorf("ありえない組み合わせの表の行 %d、tmImpossible %d", len(docImp), c.impossiblePairs)
	}
}
