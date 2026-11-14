package main

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// 戻し・バックアップの script（scripts/restore.sh・backup.sh）が持つ表の一覧が、
// このサーバーが実際に作る表（OpenStore のあとの sqlite_master）と食いちがわないことを確かめる
// （docs/scenarios-restore.md の 8 節 C-2・docs/infrastructure.md の 4.5）。
//
// script の一覧は 2 つ：
//   - REQUIRED_TABLES：戻す・上げる DB に必ずある表（なければ止まる）
//   - ADDED_LATER_TABLES：あとから足した表（足す前に取った古いバックアップにはないので、必須にしない。サーバーが起動のときに作る）
//
// サーバーの表は、この 2 つの「ちょうどどちらか 1 つ」に入っていなければならない。
// 表を足したのに script に書き忘れると、このテストが落ちる（必須に足すと古いバックアップを戻せなくなるので、
// 足すのは ADDED_LATER_TABLES）。
func TestScriptTableListsMatchStore(t *testing.T) {
	s, err := OpenStore(fileDSN(filepath.Join(t.TempDir(), "tables.db")))
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	rows, err := s.DB().Query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
	if err != nil {
		t.Fatal(err)
	}
	var store []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatal(err)
		}
		store = append(store, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	_ = rows.Close()
	if len(store) == 0 {
		t.Fatal("（準備の失敗）サーバーが作った表が 1 つもない")
	}

	var first string
	for _, script := range []string{"restore.sh", "backup.sh"} {
		path := filepath.Join("..", "scripts", script)
		body, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%s を読めない: %v", path, err)
		}
		required, ok := shellArray(string(body), "REQUIRED_TABLES")
		if !ok {
			t.Fatalf("%s に REQUIRED_TABLES=(...) がない", script)
		}
		later, ok := shellArray(string(body), "ADDED_LATER_TABLES")
		if !ok {
			t.Fatalf("%s に ADDED_LATER_TABLES=(...) がない", script)
		}
		if len(required) == 0 {
			t.Errorf("%s の REQUIRED_TABLES が空（空の DB を見分けられない）", script)
		}
		seen := map[string]bool{}
		var both []string
		for _, name := range append(append([]string{}, required...), later...) {
			if seen[name] {
				t.Errorf("%s: 表 %s が 2 回書かれている（必須とあとから足した表の両方など）", script, name)
			}
			seen[name] = true
			both = append(both, name)
		}
		sort.Strings(both)
		if strings.Join(both, " ") != strings.Join(store, " ") {
			t.Errorf("%s の REQUIRED_TABLES＋ADDED_LATER_TABLES が、サーバーの表とちがう\n script: %v\n server: %v\n（表を足したら ADDED_LATER_TABLES に足す。docs/infrastructure.md の 4.5）",
				script, both, store)
		}
		got := strings.Join(required, " ") + "|" + strings.Join(later, " ")
		if first == "" {
			first = got
		} else if got != first {
			t.Errorf("restore.sh と backup.sh で表の一覧がちがう\n restore.sh: %s\n backup.sh:  %s", first, got)
		}
	}
}

// シェルの「名前=(a b c)」の 1 行から、中身を取り出す（なければ ok=false）
func shellArray(body, name string) ([]string, bool) {
	re := regexp.MustCompile(`(?m)^` + regexp.QuoteMeta(name) + `=\(([^)]*)\)`)
	m := re.FindStringSubmatch(body)
	if m == nil {
		return nil, false
	}
	return strings.Fields(m[1]), true
}
