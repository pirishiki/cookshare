package main

// 全部の行を読む問い合わせ 3 つ（4-1 全体の見直しのサーバーの F8）：計画（EXPLAIN QUERY PLAN）と、行が多い DB での時間。
// 決まりと測った数の本体は docs/requirements.md の 6 節「全部を読む問い合わせ」。
// 時間では合否を決めない（機械の速さでゆらぐ）。合否は計画で決め、時間は t.Logf に出す（測った数を文書に写すため）。
//   failReasonsSQL（作者への失敗の理由のまとめ）：1 つのレシピの失敗の記録を全部読む。索引 cooks_recipe_result で引く
//   familyMembersSQL（家系図）：家族のレシピを全部読む。3 つの条件を、それぞれの索引で引く（表を全部なめない）
//   photoTotalSQL（写真の合計の上限）：写真の表を全部足す。表を全部読むのは決まり（保存した数を足し引きしない）で、行の数で時間が増える

import (
	"strconv"
	"strings"
	"testing"
	"time"
)

// bqPlan は、問い合わせの計画の行（detail の列）を返す
func bqPlan(t *testing.T, e *testEnv, q string, args ...any) []string {
	t.Helper()
	rows, err := e.store.DB().Query("EXPLAIN QUERY PLAN "+q, args...)
	if err != nil {
		t.Fatalf("計画を読めない: %v", err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatal(err)
		}
		out = append(out, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// bqScanProblems は、計画に、表 table を全部なめる行（「SCAN 表」で、索引を使わないもの）があるか・want の索引を使っていないかの問題を返す（純粋な関数）
func bqScanProblems(plan []string, table string, want ...string) []string {
	var out []string
	for _, p := range plan {
		if (p == "SCAN "+table || strings.HasPrefix(p, "SCAN "+table+" ")) && !strings.Contains(p, "INDEX") {
			out = append(out, "表 "+table+" を全部なめる（"+p+"）")
		}
	}
	all := strings.Join(plan, "｜")
	for _, w := range want {
		if !strings.Contains(all, w) {
			out = append(out, "計画に "+w+" がない")
		}
	}
	return out
}

func bqNoScan(t *testing.T, what string, plan []string, table string, want ...string) {
	t.Helper()
	for _, p := range bqScanProblems(plan, table, want...) {
		t.Errorf("%s：%s。計画：%s", what, p, strings.Join(plan, "｜"))
	}
}

// 計画を見る部品が、悪い計画で止まる（実物にだけ当てると、部品が壊れても緑になる）
func TestBigQueries_ScanProblemsCatchesBadPlans(t *testing.T) {
	cases := []struct {
		plan  []string
		want  []string
		probs int
	}{
		{[]string{"SEARCH cooks USING INDEX cooks_recipe_result (recipe_id=? AND result=?)"}, []string{"cooks_recipe_result"}, 0},
		{[]string{"SCAN cooks"}, []string{"cooks_recipe_result"}, 2},                                                  // 全部なめる・索引がない
		{[]string{"SCAN cooks USING COVERING INDEX cooks_recipe_result"}, []string{"cooks_recipe_result"}, 0},         // 索引の中だけを読む
		{[]string{"SCAN cooksx", "SEARCH cooks USING INDEX cooks_recipe_result"}, []string{"cooks_recipe_result"}, 0}, // 別の表の名前
		{[]string{"SEARCH cooks USING INDEX other"}, []string{"cooks_recipe_result"}, 1},
	}
	for i, c := range cases {
		if got := bqScanProblems(c.plan, "cooks", c.want...); len(got) != c.probs {
			t.Errorf("例 %d：問題 %v（%d 個）、期待 %d 個", i, got, len(got), c.probs)
		}
	}
}

// bqTx は、f を 1 つのトランザクションで流す（行をたくさん入れる準備を速くする）
func bqTx(t *testing.T, e *testEnv, f func(exec func(q string, args ...any))) {
	t.Helper()
	tx, err := e.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	f(func(q string, args ...any) {
		if _, err := tx.Exec(q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	})
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func bqUsers(t *testing.T, e *testEnv, n int) {
	t.Helper()
	bqTx(t, e, func(exec func(string, ...any)) {
		for i := 0; i < n; i++ {
			exec("INSERT INTO users (email, password_hash, username, username_lower, display_name, created_at) VALUES (?, 'x', ?, ?, ?, '2026-11-01T00:00:00Z')",
				"bq"+strconv.Itoa(i)+"@example.com", "bq"+strconv.Itoa(i), "bq"+strconv.Itoa(i), "人"+strconv.Itoa(i))
		}
	})
}

const (
	bqUsersN   = 2000  // 失敗の記録を付ける人
	bqFailsN   = 20000 // 1 つのレシピの失敗の記録（1 人 10 件）
	bqFamilyN  = 10000 // 1 つの家族のレシピ
	bqPhotosN  = 50000 // 写真の行（2 GiB ÷ 平均 40 KB くらい）
	bqOtherRec = 20000 // 家族の外のレシピ（家系図が、家族の外を読まないことを見る）
)

func TestBigQueries_PlansAndTimes(t *testing.T) {
	e := newTestEnv(t)
	bqUsers(t, e, bqUsersN)
	// レシピ 1 は、失敗の記録と家族の元。家族は 1 の子・孫（root_recipe_id = 1）。家族の外のレシピと、写真の行のレシピも足す
	bqTx(t, e, func(exec func(string, ...any)) {
		exec("INSERT INTO recipes (id, user_id, title, created_at) VALUES (1, 1, '元', '2026-11-01T00:00:00Z')")
		for i := 2; i <= bqFamilyN; i++ {
			exec("INSERT INTO recipes (id, user_id, title, created_at, parent_recipe_id, root_recipe_id, generation) VALUES (?, ?, 'アレンジ', '2026-11-01T00:00:00Z', ?, 1, 1)",
				i, 1+i%bqUsersN, 1)
		}
		for i := 0; i < bqOtherRec+bqPhotosN; i++ {
			exec("INSERT INTO recipes (user_id, title, created_at) VALUES (?, 'ほか', '2026-11-01T00:00:00Z')", 1+i%bqUsersN)
		}
	})
	bqTx(t, e, func(exec func(string, ...any)) {
		for i := 0; i < bqFailsN; i++ {
			exec("INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, created_at) VALUES (?, 1, '元', 'fail', 'taste,heat', '2026-11-01T00:00:00Z')", 1+i%bqUsersN)
		}
		// 写真の行は、家族の外のレシピの後ろの分に 1 枚ずつ
		first := bqFamilyN + bqOtherRec + 1
		for i := 0; i < bqPhotosN; i++ {
			exec("INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at) VALUES (?, ?, ?, 40000, 40, 30, 'image/jpeg', '2026-11-01T00:00:00Z')",
				1+i%bqUsersN, first+i, "photos/"+strconv.Itoa(i)+".jpg")
		}
	})
	if _, err := e.store.DB().Exec("ANALYZE"); err != nil { // 本番の DB と同じく、索引の統計を作る（計画が件数で変わらないことも見る）
		t.Fatal(err)
	}

	bqNoScan(t, "失敗の理由のまとめ", bqPlan(t, e, failReasonsSQL, 1), "cooks", "cooks_recipe_result")
	bqNoScan(t, "家系図", bqPlan(t, e, familyMembersSQL, 1), "r", "recipes_root_id", "recipes_parent_id")

	// 時間（合否にしない）。それぞれ 5 回流して、いちばん遅い回を出す
	measure := func(what string, f func() error) {
		var worst time.Duration
		for i := 0; i < 5; i++ {
			start := time.Now()
			if err := f(); err != nil {
				t.Fatalf("%s: %v", what, err)
			}
			if d := time.Since(start); d > worst {
				worst = d
			}
		}
		t.Logf("%s：いちばん遅い回 %v", what, worst)
	}
	measure("失敗の理由のまとめ（記録 2 万件・2,000 人）", func() error {
		m, err := failReasonCounts(e.store.DB(), 1)
		if err == nil && (m["taste"] != bqUsersN || m["heat"] != bqUsersN || m["moisture"] != 0) { // 人 × 理由で重ねて数えない
			t.Errorf("理由のまとめ = %v、期待 taste・heat が %d・moisture が 0", m, bqUsersN)
		}
		return err
	})
	measure("家系図（家族 1 万件・家族の外 7 万件）", func() error {
		tx, err := e.store.DB().Begin()
		if err != nil {
			return err
		}
		defer tx.Rollback()
		ms, err := readFamilyMembers(tx, 1)
		if err == nil && len(ms) != bqFamilyN {
			t.Errorf("家族 = %d 件、期待 %d", len(ms), bqFamilyN)
		}
		return err
	})
	measure("写真の合計（写真の行 5 万件）", func() error {
		var total int64
		err := e.store.DB().QueryRow(photoTotalSQL).Scan(&total)
		if err == nil && total != int64(bqPhotosN)*40000 {
			t.Errorf("合計 = %d、期待 %d", total, int64(bqPhotosN)*40000)
		}
		return err
	})
	t.Logf("写真の合計の計画：%s", strings.Join(bqPlan(t, e, photoTotalSQL), "｜"))
}
