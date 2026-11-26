package main

// 戻せない写真の片づけ（infrastructure.md の 4.7.1）の命令を、手順書から取り出して、本物の表に当てる。
// 手順書の SQL を打ちまちがえる・表の列の名前を変えると、ここが落ちる（手順書は人が本番の DB に打つので、ほかに確かめる所がない）。

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// phDocDeleteLine は、手順書の「行を消す」命令の行。利用者はサーバーと同じ cookshare（root で書くと -wal・-shm の持ち主が変わる）
var phDocDeleteLine = regexp.MustCompile("`sudo -u cookshare sqlite3 -cmd '\\.timeout 5000' /var/lib/cookshare/cookshare\\.db \"([^\"]+)\"`")

func phRunbookDeleteSQL(t *testing.T) (del, count string) {
	t.Helper()
	raw, err := os.ReadFile("../docs/infrastructure.md")
	if err != nil {
		t.Fatalf("手順書を読めない: %v", err)
	}
	found := phDocDeleteLine.FindAllStringSubmatch(string(raw), -1)
	if len(found) != 1 {
		t.Fatalf("手順書の「行を消す」命令が %d 個（期待 1）", len(found))
	}
	parts := strings.SplitN(found[0][1], ";", 2)
	if len(parts) != 2 {
		t.Fatalf("消す文と、消した数を見る文の 2 つではない: %q", found[0][1])
	}
	return strings.TrimSpace(parts[0]), strings.TrimSuffix(strings.TrimSpace(parts[1]), ";")
}

func TestPhotos_Runbook_DeleteUnrecoverableRow(t *testing.T) {
	del, count := phRunbookDeleteSQL(t)
	if count != "SELECT changes()" {
		t.Errorf("消した数を見る文が %q", count)
	}
	e := newPhEnv(t)
	local := phLocalStore(e)
	key := phOnePhoto(t, e)
	phRemoveObject(t, e, key)
	phAssertMissing(t, phSweepLogs(t, e, local), 1)

	run := func(k string) int64 {
		t.Helper()
		res, err := e.store.db.Exec(strings.ReplaceAll(del, "<キー>", k))
		if err != nil {
			t.Fatalf("手順書の文が実行できない: %v", err)
		}
		n, err := res.RowsAffected()
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	// ちがうキーでは 1 行も消えない（WHERE がない・条件がゆるいと、ここで消える）
	if n := run("photos/00000000000000000000000000000000.jpg"); n != 0 || e.photoRows(t) != 1 {
		t.Fatalf("ちがうキーで %d 行消えた（残り %d 行）", n, e.photoRows(t))
	}
	if n := run(key); n != 1 || e.photoRows(t) != 0 {
		t.Fatalf("消えたのは %d 行（残り %d 行）、期待 1 行・残り 0", n, e.photoRows(t))
	}
	// 次の掃除は知らせを出さない（アラームが OK に戻れる）
	phAssertMissing(t, phSweepLogs(t, e, local), 0)
	// 作者は写真を付け直せて、次に消えたらまた知らせが出る
	again := phOnePhoto(t, e)
	phRemoveObject(t, e, again)
	phAssertMissing(t, phSweepLogs(t, e, local), 1)
}
