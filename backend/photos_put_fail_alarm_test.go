package main

// 写真を置き場に置けなかった回の知らせ（4-1 全体の見直しのインフラの R3。決まりの本体は docs/photo-design.md の 4 節「置けなかった回の知らせ」）。
// 置き場（S3）の失敗が続くと、利用者は写真を付けられないまま 502 を見続けるのに、ERROR のログが出るだけで誰にも届かなかった。
// 置けない 1 回ごとに、決まった文の ERROR を 1 行出し、infra/app/monitor.tf のフィルターがそれを数えて、1 回でアラームが鳴る

import (
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPhotos_PutFailed_LogsAlarmMessage(t *testing.T) {
	buf := &lgBuf{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(buf, nil))) // App はできたときの既定のログを持つので、先に差しかえる
	t.Cleanup(func() { slog.SetDefault(old) })
	e := newPhEnv(t)
	saved := e.breakDir(t)
	phAssertErr(t, e.putImg(e.o.access, e.r, nextKey(), phJPEG(12, 12)), 502, phCodeBadGateway)
	e.repairDir(t, saved)
	// 「ある」の対：置けたときは、この文を出さない
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phJPEG(12, 12)), 201)
	n := 0
	for _, m := range lgParse(t, buf.String()) {
		if m["msg"] == photoPutFailedMessage {
			n++
			if m["level"] != "ERROR" {
				t.Errorf("置けなかった行の level = %v、期待 ERROR", m["level"])
			}
		}
	}
	if n != 1 {
		t.Errorf("「%s」の行が %d 行（期待 1 行。置けなかった 1 回だけ）。ログ: %s", photoPutFailedMessage, n, buf.String())
	}
}

func TestPhotos_PutFailed_AlarmFilterMatchesMessage(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "infra", "app", "monitor.tf"))
	if err != nil {
		t.Fatalf("monitor.tf を読めない: %v", err)
	}
	want := `{ $.msg = \"` + photoPutFailedMessage + `\" }`
	if !strings.Contains(string(b), want) {
		t.Errorf("monitor.tf に、フィルター %s がない", want)
	}
}
