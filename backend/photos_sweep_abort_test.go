package main

// 写真の掃除を途中でやめた回の知らせ（docs/photo-design.md の 4 節の掃除。2026-11-27 にユーザーが決定）。
// 一覧や DB が読めないのが続くと、孤児が残るうえに「写真が置き場にない」も数えられず、黙ったままになる。1 回でアラームが鳴る。

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// この 2 つの文のうち、上は infra/app/monitor.tf のフィルターが数える
const (
	phAbortedMsg     = "写真の掃除をやめた"
	phInterruptedMsg = "写真の掃除を中断した（サーバーを止める）"
)

// phSweepLines は、掃除を 1 回動かして、「写真の掃除」で始まる行を全部返す
func phSweepLines(t *testing.T, ctx context.Context, e *phEnv, st PhotoStore) []map[string]any {
	t.Helper()
	buf := &lgBuf{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(buf, nil)))
	defer slog.SetDefault(old)
	sweepPhotos(ctx, e.store, st, e.clock)
	var out []map[string]any
	for _, m := range lgParse(t, buf.String()) {
		if msg, _ := m["msg"].(string); strings.HasPrefix(msg, "写真の掃除") {
			out = append(out, m)
		}
	}
	return out
}

func phExec(t *testing.T, e *phEnv, q string) {
	t.Helper()
	if _, err := e.store.DB().Exec(q); err != nil {
		t.Fatalf("前提：%s: %v", q, err)
	}
}

// やめる道の全部（DB のキーを読む 2 回・置き場の一覧・戻しの印）。どれも、同じ文の WARN を 1 行だけ出し、理由は欄に書く
func TestPhotos_SweepAborted_EveryPathWarnsOnce(t *testing.T) {
	cases := []struct {
		name   string
		reason string
		break_ func(t *testing.T, e *phEnv, st *phHookStore)
	}{
		{"一覧の前の DB の読み取り", "DB の写真のキーを読めない", func(t *testing.T, e *phEnv, _ *phHookStore) {
			phExec(t, e, "ALTER TABLE photos RENAME TO photos_away")
		}},
		{"置き場の一覧", "置き場の一覧を読めない", func(_ *testing.T, _ *phEnv, st *phHookStore) {
			st.listErr = errors.New("一覧の失敗")
		}},
		{"一覧の後の DB の読み取り", "DB の写真のキーを読めない", func(t *testing.T, e *phEnv, st *phHookStore) {
			st.afterList = func() { phExec(t, e, "ALTER TABLE photos RENAME TO photos_away") }
		}},
		{"戻しの印", "戻しの印を読めない", func(t *testing.T, _ *phEnv, _ *phHookStore) {
			old := statMarker
			statMarker = func(string) (os.FileInfo, error) { return nil, errors.New("読めない") }
			t.Cleanup(func() { statMarker = old })
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			st := &phHookStore{PhotoStore: phLocalStore(e)}
			c.break_(t, e, st)
			lines := phSweepLines(t, context.Background(), e, st)
			if len(lines) != 1 {
				t.Fatalf("掃除の行が %d 行（期待 1）: %v", len(lines), lines)
			}
			if lines[0]["msg"] != phAbortedMsg || lines[0]["level"] != "WARN" || lines[0]["reason"] != c.reason {
				t.Errorf("msg=%v level=%v reason=%v、期待 %q・WARN・%q", lines[0]["msg"], lines[0]["level"], lines[0]["reason"], phAbortedMsg, c.reason)
			}
		})
	}
}

// サーバーを止める合図で通信が打ち切られた回は、アラームが数える文を出さない（新しい版を出すたびに鳴らさない）。
// 置き場の時間切れ（掃除の中の期限）は、上の「置き場の一覧」と同じく知らせる
func TestPhotos_SweepAborted_NotWhenServerStops(t *testing.T) {
	e := newPhEnv(t)
	ctx, cancel := context.WithCancel(context.Background())
	st := &phHookStore{PhotoStore: phLocalStore(e), listErr: context.Canceled, beforeList: nil}
	cancel()
	lines := phSweepLines(t, ctx, e, st)
	if len(lines) != 1 || lines[0]["msg"] != phInterruptedMsg || lines[0]["level"] != "INFO" {
		t.Errorf("行 = %v、期待 %q の INFO が 1 行", lines, phInterruptedMsg)
	}
}

func TestPhotos_SweepAborted_ListTimeoutIsReported(t *testing.T) {
	e := newPhEnv(t)
	st := &phHookStore{PhotoStore: phLocalStore(e), listErr: context.DeadlineExceeded}
	lines := phSweepLines(t, context.Background(), e, st)
	if len(lines) != 1 || lines[0]["msg"] != phAbortedMsg {
		t.Errorf("行 = %v、期待 %q が 1 行", lines, phAbortedMsg)
	}
}

// 止める合図が出ていても、原因が打ち切りでない失敗（印が読めない）は知らせる（本物の故障を、止める回にまぎれさせない）
func TestPhotos_SweepAborted_RealFailureWhileStoppingIsReported(t *testing.T) {
	e := newPhEnv(t)
	old := statMarker
	statMarker = func(string) (os.FileInfo, error) { return nil, errors.New("読めない") }
	t.Cleanup(func() { statMarker = old })
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	lines := phSweepLines(t, ctx, e, phLocalStore(e))
	if len(lines) != 1 || lines[0]["msg"] != phAbortedMsg {
		t.Errorf("行 = %v、期待 %q が 1 行", lines, phAbortedMsg)
	}
}

// 本番の S3 の部品でも、通信の途中の打ち切りが「中断」と分かる（SDK がエラーを包む形に頼るので、本物の部品を偽の S3 に向けて確かめる）
func TestPhotos_SweepAborted_RealS3ClientCancelIsInterrupted(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		cancel() // 一覧の要求が届いたあとで、サーバーを止める合図を出す
		<-r.Context().Done()
	}))
	defer srv.Close()
	st := &s3PhotoStore{bucket: "b", client: s3.New(s3.Options{
		Region: "ap-southeast-2", BaseEndpoint: aws.String(srv.URL), UsePathStyle: true, Credentials: aws.AnonymousCredentials{},
	})}
	e := newPhEnv(t)
	lines := phSweepLines(t, ctx, e, st)
	if len(lines) != 1 || lines[0]["msg"] != phInterruptedMsg {
		t.Errorf("行 = %v、期待 %q が 1 行", lines, phInterruptedMsg)
	}
}

// 最後まで動いた回は出さない
func TestPhotos_SweepAborted_NotOnSuccess(t *testing.T) {
	e := newPhEnv(t)
	lines := phSweepLines(t, context.Background(), e, phLocalStore(e))
	if len(lines) != 1 || lines[0]["msg"] != "写真の掃除" {
		t.Errorf("行 = %v、期待 「写真の掃除」が 1 行", lines)
	}
}

func TestPhotos_SweepAborted_AlarmFilterMatchesMessage(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "infra", "app", "monitor.tf"))
	if err != nil {
		t.Fatalf("monitor.tf を読めない: %v", err)
	}
	want := `{ $.msg = \"` + phAbortedMsg + `\" }`
	if !strings.Contains(string(b), want) {
		t.Errorf("monitor.tf に、フィルター %s がない", want)
	}
}
