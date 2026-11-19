package main

// 戻すときに番号を 10 億進める表（scripts/restore.sh の SEQ_TABLES）の「足し忘れ」を止める検査。
// 番号（AUTOINCREMENT）が外に出る表を足したのに SEQ_TABLES に足さないと、戻したあとに番号が使い回される
// （画面の預かりが、別の人の記録を指す）。決まりの本体は docs/infrastructure.md の 4.2・4.5 節。
// 足さない表は、下の seqNotJumped に理由を書く（どちらにもない表があれば、このテストが落ちる）。

import (
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// 番号を進めない AUTOINCREMENT の表と、その理由
var seqNotJumped = map[string]string{
	"refresh_tokens":     "戻すと全部無効にし、番号は画面に残らない（札の本体はハッシュで引く）",
	"write_log":          "速さの数えるための行（1 時間で消える）。番号を外に出さない",
	"recipe_ingredients": "レシピの子の行（材料）。番号は画面に出ず、レシピの番号で引く",
	"recipe_steps":       "レシピの子の行（手順）。番号は画面に出ず、レシピの番号で引く",
}

func TestSeqTables_CoverAutoincrementTables(t *testing.T) {
	e := newTestEnv(t)
	rows, err := e.store.DB().Query(`SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%AUTOINCREMENT%' ORDER BY name`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var auto []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		auto = append(auto, n)
	}
	if len(auto) == 0 {
		t.Fatal("AUTOINCREMENT の表が 1 つも見つかりません（検査が空振りしている）")
	}
	b, err := os.ReadFile("../scripts/restore.sh")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`(?m)^SEQ_TABLES=\(([^)]*)\)`).FindStringSubmatch(strings.ReplaceAll(string(b), "\r", ""))
	if m == nil {
		t.Fatal("restore.sh に SEQ_TABLES=(...) がありません")
	}
	jumped := map[string]bool{}
	for _, n := range strings.Fields(m[1]) {
		jumped[n] = true
	}
	for _, n := range auto {
		_, exempt := seqNotJumped[n]
		switch {
		case jumped[n] && exempt:
			t.Errorf("表 %s は SEQ_TABLES にも「進めない表」にもある（どちらか 1 つに）", n)
		case !jumped[n] && !exempt:
			t.Errorf("AUTOINCREMENT の表 %s が、restore.sh の SEQ_TABLES にも、seqNotJumped（進めない理由）にもありません。戻したあとに番号が使い回されます（infrastructure.md 4.5）", n)
		}
	}
	// SEQ_TABLES の表は、実際に AUTOINCREMENT の表であること（名前のまちがいを見つける）
	isAuto := map[string]bool{}
	for _, n := range auto {
		isAuto[n] = true
	}
	var bad []string
	for n := range jumped {
		if !isAuto[n] {
			bad = append(bad, n)
		}
	}
	sort.Strings(bad)
	if len(bad) > 0 {
		t.Errorf("SEQ_TABLES にあるのに AUTOINCREMENT の表でないもの: %v", bad)
	}
}
