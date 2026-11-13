package main

// 構造化ログの 2 回目のレビューで見つかった抜け（X4〜X9・closeHook）の「落ちるテスト」。
// 決まりは docs/scenarios-logging.md の 2.6 節（X4〜X9）と 2.8 節（契約と補足）、
// docs/api-design-minimum.md の 1 節（書き出し始めたあとの想定外）と「止めるとき」。
// logging_test.go・logging_review_test.go の道具（lgCapture・lgxWaitFor など）を再利用する。
//
// 契約にある識別子だけを使う：
//   - withAccessLog(logger *slog.Logger, next http.HandlerFunc) http.Handler
//   - newServer(handler http.Handler) *http.Server
//   - runServer(ctx, srv, ln, store, clock, grace) error（既存のテストと同じ呼び方）
//   - Store.closeHook func() error
//
// 守っていること：
//   - ログの文（msg）は比べない。JSON のフィールド名と値だけ比べる。
//   - slog.SetDefault は lgCapture が t.Cleanup で戻す。t.Parallel() は使わない。
//   - 待ちは「条件が成り立つまで短い間隔で確かめる（上限つき）」か「合図（チャネル）」。
//     「起きないこと」を確かめる場面も、固定の sleep ではなく時刻の比較か終了の合図で確かめる。

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

// lgx2Recorder は、Write の回数と中身をそのまま残す ResponseWriter。
// 「書き出し後に追加の Write が来ない」を、Write の回数で確かめるために使う。
type lgx2Recorder struct {
	mu     sync.Mutex
	h      http.Header
	status int      // 最初の WriteHeader（または Write）で決まった状態番号。0 は未送信
	writes []string // Write 1 回ごとの中身
}

func (r *lgx2Recorder) Header() http.Header {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.h == nil {
		r.h = http.Header{}
	}
	return r.h
}

func (r *lgx2Recorder) WriteHeader(code int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.status == 0 {
		r.status = code
	}
}

func (r *lgx2Recorder) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.status == 0 {
		r.status = 200
	}
	r.writes = append(r.writes, string(p))
	return len(p), nil
}

func (r *lgx2Recorder) snapshot() (status int, writes []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.status, append([]string(nil), r.writes...)
}

// lgx2NextWriteThenPanic は、本文を書き出したあとに panic する next（書き出し後の panic）。
func lgx2NextWriteThenPanic(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(200)
	_, _ = w.Write([]byte(`{"items":[`))
	// 本物のサーバーでは、ここで送り出しておかないと「何も届かない」になり、切れ方の確認ができない
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	panic(lgPanicVal)
}

// lgx2NextPanicOnly は、何も書き出す前に panic する next。
func lgx2NextPanicOnly(w http.ResponseWriter, r *http.Request) {
	panic(lgPanicVal)
}

// lgx2Real は、本物の HTTP サーバー（ErrorLog に受け皿つき）。
type lgx2Real struct {
	srv    *httptest.Server
	errLog *lgBuf        // net/http 自身の ErrorLog の受け皿（panic serving の行など）
	closed chan struct{} // 接続が閉じられた合図（最初の 1 回）
}

func lgx2StartReal(t *testing.T, h http.Handler) *lgx2Real {
	t.Helper()
	s := &lgx2Real{errLog: &lgBuf{}, closed: make(chan struct{})}
	s.srv = httptest.NewUnstartedServer(h)
	s.srv.Config.ErrorLog = log.New(s.errLog, "", 0)
	var once sync.Once
	s.srv.Config.ConnState = func(_ net.Conn, st http.ConnState) {
		if st == http.StateClosed {
			once.Do(func() { close(s.closed) })
		}
	}
	s.srv.Start()
	t.Cleanup(s.srv.Close)
	return s
}

// fetch は、1 回つないで GET する（接続は使い回さない）。
// doErr は返事の頭が読めなかったとき、readErr は本文を最後まで読めなかったとき。
func (s *lgx2Real) fetch() (status int, body string, doErr, readErr error) {
	c := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 10 * time.Second}
	defer c.CloseIdleConnections()
	resp, err := c.Get(s.srv.URL + "/x")
	if err != nil {
		return 0, "", err, nil
	}
	defer resp.Body.Close()
	b, rerr := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b), nil, rerr
}

// waitClosed は、サーバー側でその接続が閉じられるのを待つ（上限 3 秒）。
// net/http の panic serving の行は、接続を閉じる前に出るので、この合図のあとに見れば取りこぼさない。
func (s *lgx2Real) waitClosed(t *testing.T) {
	t.Helper()
	select {
	case <-s.closed:
	case <-time.After(3 * time.Second):
		t.Fatal("サーバー側で接続が閉じられない")
	}
}

// lgx2Access は、アクセスログがちょうど 1 行出ているのを確かめて返す（上限つきで待つ）。
func lgx2Access(t *testing.T, buf *lgBuf) (lines []map[string]any, acc map[string]any) {
	t.Helper()
	if !lgxWaitFor(3*time.Second, func() bool { return len(lgAccess(lgLines(t, buf))) >= 1 }) {
		t.Fatalf("アクセスログが出ない。出力: %s", buf.String())
	}
	lines = lgLines(t, buf)
	a := lgAccess(lines)
	if len(a) != 1 {
		t.Fatalf("アクセスログが %d 行（期待 1 行）。出力: %s", len(a), buf.String())
	}
	return lines, a[0]
}

// ---------------------------------------------------------------------------
// X4：書き出し始めたあとの panic では、追加の Write をせず、接続ごと切る
// ---------------------------------------------------------------------------

func TestLog2_X4_NoExtraWriteAfterWriteStarted(t *testing.T) {
	t.Run("X4/1 本文を書いたあとの panic：追加の Write が来ない・漏れる値は ErrAbortHandler", func(t *testing.T) {
		buf := lgCapture(t)
		h := withAccessLog(slog.Default(), lgx2NextWriteThenPanic)
		rec := &lgx2Recorder{}
		leaked := lgxServe(h, rec, httptest.NewRequest("GET", "/x", nil))

		// 漏れた値は http.ErrAbortHandler そのもの（元の panic の値でも、別のエラーでもない）
		if leaked != http.ErrAbortHandler {
			t.Errorf("漏れた値 = %v（%T）、期待 http.ErrAbortHandler そのもの", leaked, leaked)
		}
		// 書き出しは next の 1 回だけ。server_error の JSON などを後ろに足さない
		status, writes := rec.snapshot()
		if len(writes) != 1 {
			t.Errorf("Write が %d 回（期待 next の 1 回だけ）。中身: %q", len(writes), writes)
		}
		if strings.Contains(strings.Join(writes, ""), "server_error") {
			t.Errorf("200 の本文のあとにエラーの JSON が足された: %q", writes)
		}
		if status != 200 {
			t.Errorf("返事の状態番号 = %d、期待 200（書き出し済みのまま）", status)
		}

		lines, acc := lgx2Access(t, buf)
		if acc["level"] != "ERROR" || acc["panic"] != true {
			t.Errorf("level = %v・panic = %v、期待 ERROR・true", acc["level"], acc["panic"])
		}
		if !lgxErrorLineWithID(lines, acc["request_id"]) {
			t.Errorf("同じ request_id のエラーの行（ERROR）がない。出力: %s", buf.String())
		}
		lgNoLeak(t, buf, lgPanicVal)
	})

	t.Run("X4/2 状態番号だけ送ったあとの panic：本文の Write が 1 回も来ない", func(t *testing.T) {
		// WriteHeader のあとは状態番号が決まっているので、500 の JSON を足すと「200 の返事にエラーの本文」になる
		buf := lgCapture(t)
		h := withAccessLog(slog.Default(), func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(200)
			panic(lgPanicVal)
		})
		rec := &lgx2Recorder{}
		leaked := lgxServe(h, rec, httptest.NewRequest("GET", "/x", nil))
		if leaked != http.ErrAbortHandler {
			t.Errorf("漏れた値 = %v（%T）、期待 http.ErrAbortHandler そのもの", leaked, leaked)
		}
		if status, writes := rec.snapshot(); len(writes) != 0 || status != 200 {
			t.Errorf("状態番号 = %d・Write %d 回、期待 200・0 回。中身: %q", status, len(writes), writes)
		}
		_, acc := lgx2Access(t, buf)
		if acc["level"] != "ERROR" || acc["panic"] != true {
			t.Errorf("level = %v・panic = %v、期待 ERROR・true", acc["level"], acc["panic"])
		}
	})

	t.Run("X4/3 本物のサーバー：クライアントが完全な 200 として読めない", func(t *testing.T) {
		buf := lgCapture(t)
		s := lgx2StartReal(t, withAccessLog(slog.Default(), lgx2NextWriteThenPanic))
		status, body, doErr, readErr := s.fetch()
		s.waitClosed(t)

		// 返事の頭すら読めない（接続が切れた）か、本文の読みで失敗する。成功として読み終えられたら不合格
		if doErr == nil && readErr == nil {
			t.Errorf("完全な %d として読めてしまった。本文: %q", status, body)
		}
		if strings.Contains(body, "server_error") {
			t.Errorf("200 の本文のあとにエラーの JSON が足された: %q", body)
		}
		_, acc := lgx2Access(t, buf)
		if acc["level"] != "ERROR" || acc["panic"] != true {
			t.Errorf("level = %v・panic = %v、期待 ERROR・true", acc["level"], acc["panic"])
		}
	})
}

// ---------------------------------------------------------------------------
// X5：契約の withAccessLog を直接呼ぶ。panic の値は外へ出さない
// ---------------------------------------------------------------------------

func TestLog2_X5_WithAccessLogPanicHandling(t *testing.T) {
	t.Run("X5/1 書き出し前の panic：500 の JSON・panic: true・ERROR・値が出ない", func(t *testing.T) {
		buf := lgCapture(t)
		h := withAccessLog(slog.Default(), lgx2NextPanicOnly)
		rec := &lgx2Recorder{}
		leaked := lgxServe(h, rec, httptest.NewRequest("GET", "/x", nil))
		if leaked != nil {
			t.Errorf("書き出し前の panic が外へ漏れた: %v", leaked)
		}
		status, writes := rec.snapshot()
		if status != 500 {
			t.Errorf("状態番号 = %d、期待 500", status)
		}
		body := strings.Join(writes, "")
		var m map[string]any
		if err := json.Unmarshal([]byte(body), &m); err != nil {
			t.Fatalf("返事の本文が JSON として読めない: %v。本文: %q", err, body)
		}
		if m["code"] != "server_error" {
			t.Errorf("code = %v、期待 server_error", m["code"])
		}
		if strings.Contains(body, lgPanicVal) {
			t.Errorf("返事に panic の値が出た: %q", body)
		}

		lines, acc := lgx2Access(t, buf)
		lgCheckAccess(t, acc, "GET", 500)
		if acc["panic"] != true {
			t.Errorf("panic = %v、期待 true", acc["panic"])
		}
		if !lgxErrorLineWithID(lines, acc["request_id"]) {
			t.Errorf("同じ request_id のエラーの行（ERROR）がない。出力: %s", buf.String())
		}
		lgNoLeak(t, buf, lgPanicVal)
	})

	t.Run("X5/2 書き出し後の panic：行を出してから ErrAbortHandler を投げ直す", func(t *testing.T) {
		buf := lgCapture(t)
		h := withAccessLog(slog.Default(), lgx2NextWriteThenPanic)
		leaked := lgxServe(h, &lgx2Recorder{}, httptest.NewRequest("GET", "/x", nil))
		if leaked != http.ErrAbortHandler {
			t.Errorf("漏れた値 = %v（%T）、期待 http.ErrAbortHandler", leaked, leaked)
		}
		// 投げ直したあとで見ても、行は出ている（投げ直す前に出す）
		_, acc := lgx2Access(t, buf)
		if acc["level"] != "ERROR" || acc["panic"] != true {
			t.Errorf("level = %v・panic = %v、期待 ERROR・true", acc["level"], acc["panic"])
		}
		lgNoLeak(t, buf, lgPanicVal)
	})

	t.Run("X5/3 本物のサーバー・書き出し前：panic serving の行が出ず、値も出ない", func(t *testing.T) {
		buf := lgCapture(t)
		s := lgx2StartReal(t, withAccessLog(slog.Default(), lgx2NextPanicOnly))
		status, _, doErr, _ := s.fetch()
		if doErr != nil || status != 500 {
			t.Errorf("状態番号 = %d・エラー = %v、期待 500・エラーなし", status, doErr)
		}
		s.waitClosed(t)
		_, acc := lgx2Access(t, buf)
		if acc["panic"] != true || acc["level"] != "ERROR" {
			t.Errorf("panic = %v・level = %v、期待 true・ERROR", acc["panic"], acc["level"])
		}
		if out := s.errLog.String(); strings.Contains(out, "panic serving") || strings.Contains(out, lgPanicVal) {
			t.Errorf("net/http の ErrorLog に panic の行が出た: %q", out)
		}
		lgNoLeak(t, buf, lgPanicVal)
	})

	t.Run("X5/4 本物のサーバー・書き出し後：panic serving の行が出ず、値も出ない", func(t *testing.T) {
		buf := lgCapture(t)
		s := lgx2StartReal(t, withAccessLog(slog.Default(), lgx2NextWriteThenPanic))
		_, _, _, _ = s.fetch()
		s.waitClosed(t)
		_, acc := lgx2Access(t, buf)
		if acc["panic"] != true || acc["level"] != "ERROR" {
			t.Errorf("panic = %v・level = %v、期待 true・ERROR", acc["panic"], acc["level"])
		}
		// 元の値（文字列）をそのまま漏らすと、net/http が「http: panic serving 相手の IP: 値」を出す
		if out := s.errLog.String(); strings.Contains(out, "panic serving") || strings.Contains(out, lgPanicVal) {
			t.Errorf("net/http の ErrorLog に panic の行が出た: %q", out)
		}
		lgNoLeak(t, buf, lgPanicVal)
	})
}

// ---------------------------------------------------------------------------
// 止まるときの道具
// ---------------------------------------------------------------------------

// lgx2Stop は、runServer を動かし、起動の行が出るのを待ってから afterStart を呼び、止める合図を送って、
// 終わるのを待つ。出た行と runServer の戻り値を返す。
func lgx2Stop(t *testing.T, buf *lgBuf, store *Store, ln net.Listener, handler http.Handler, grace time.Duration, afterStart func()) ([]map[string]any, error) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- runServer(ctx, &http.Server{Handler: handler}, ln, store, newFakeClock(), grace)
	}()
	// 起動の行（最初の 1 行）が出るまで待つ。止める合図が起動より前に届く偶然をなくす
	if !lgxWaitFor(3*time.Second, func() bool { return strings.Contains(buf.String(), "\n") }) {
		t.Fatal("起動の行が出ない")
	}
	if afterStart != nil {
		afterStart()
	}
	cancel()
	select {
	case err := <-done:
		return lgLines(t, buf), err
	case <-time.After(5 * time.Second):
		t.Fatal("runServer が止まらない")
	}
	return nil, nil
}

// lgx2Infos は、アクセスログ以外の INFO の行の数。
func lgx2Infos(lines []map[string]any) int {
	n := 0
	for _, m := range lines {
		if m["level"] == "INFO" && m["msg"] != "request" {
			n++
		}
	}
	return n
}

// lgx2InFlightLine は、in_flight を持つ行を探す（なければ nil）。
func lgx2InFlightLine(t *testing.T, lines []map[string]any) map[string]any {
	t.Helper()
	var found []map[string]any
	for _, m := range lines {
		if _, has := m["in_flight"]; has {
			found = append(found, m)
		}
	}
	if len(found) != 1 {
		t.Fatalf("in_flight を持つ行が %d 行（期待 1 行）。行: %v", len(found), lines)
	}
	return found[0]
}

func lgx2Listen(t *testing.T) net.Listener {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	return ln
}

// ---------------------------------------------------------------------------
// X7：失敗で終わるときは「止まりました」の INFO を出さない
// ---------------------------------------------------------------------------

// lgx2StoppedMsg は、正しく止まった最後に出す INFO の msg（設計書 X7 の「止まりました」）。
// 実装の文に合わせて、ここだけ変えればよい。
const lgx2StoppedMsg = "止まりました"

// lgx2CountMsg は、msg が指定の文の行の数。
func lgx2CountMsg(lines []map[string]any, msg string) int {
	n := 0
	for _, m := range lines {
		if m["msg"] == msg {
			n++
		}
	}
	return n
}

func TestLog2_X7_NoStoppedInfoWhenStopFails(t *testing.T) {
	// 基準：正しく止まったときの INFO の行数（起動・止める合図・止まりました）。
	// msg は比べないので、失敗した止まり方は「基準より 1 行少ない」ことで確かめる
	baseline := 0
	t.Run("X7/1 基準：正しく止まる（戻り値は nil）", func(t *testing.T) {
		buf := lgCapture(t)
		store := lgOpenStore(t, "x7base.db")
		lines, err := lgx2Stop(t, buf, store, lgx2Listen(t), http.NotFoundHandler(), 2*time.Second, nil)
		if err != nil {
			t.Errorf("正しく止まったのに runServer が %v を返した", err)
		}
		if lgHasLevel(lines, "WARN", "ERROR") {
			t.Errorf("正しく止まったのに WARN／ERROR の行がある。出力: %s", buf.String())
		}
		// 正しく止まった場面では「止まりました」の行がちょうど 1 行
		if got := lgx2CountMsg(lines, lgx2StoppedMsg); got != 1 {
			t.Errorf("msg が %q の行が %d 行（期待 ちょうど 1 行）。行: %v", lgx2StoppedMsg, got, lines)
		}
		baseline = lgx2Infos(lines)
		if baseline < 3 {
			t.Errorf("基準の INFO が %d 行（起動・止める合図・止まりました で 3 行以上のはず）", baseline)
		}
	})

	t.Run("X7/2 待ちきれない強制停止：INFO が基準より 1 行少ない・戻り値が nil でない", func(t *testing.T) {
		if baseline == 0 {
			t.Skip("基準が取れていない（X7/1 が失敗）")
		}
		buf := lgCapture(t)
		store := lgOpenStore(t, "x7forced.db")
		started := make(chan struct{}, 1)
		release := make(chan struct{})
		handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case started <- struct{}{}:
			default:
			}
			<-release // 終わらない処理
		})
		ln := lgx2Listen(t)
		var wg sync.WaitGroup
		defer wg.Wait()
		defer close(release) // 先に release を閉じてから wg を待つ（defer は逆順）
		lines, err := lgx2Stop(t, buf, store, ln, handler, 100*time.Millisecond, func() {
			wg.Add(1)
			go func() {
				defer wg.Done()
				c := &http.Client{Transport: &http.Transport{}, Timeout: 10 * time.Second}
				if resp, err := c.Get("http://" + ln.Addr().String() + "/"); err == nil {
					_ = resp.Body.Close()
				}
			}()
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("リクエストが handler に届かない")
			}
		})
		if err == nil {
			t.Errorf("強制停止なのに runServer が nil を返した")
		}
		if got := lgx2CountMsg(lines, lgx2StoppedMsg); got != 0 {
			t.Errorf("強制停止なのに msg が %q の行が %d 行（期待 0 行）。行: %v", lgx2StoppedMsg, got, lines)
		}
		if got := lgx2Infos(lines); got != baseline-1 {
			t.Errorf("INFO の行が %d 行（基準 %d より 1 行少ないはず。「止まりました」を出している疑い）。行: %v", got, baseline, lines)
		}
	})

	t.Run("X7/3 DB を閉じられない：INFO が基準より 1 行少ない", func(t *testing.T) {
		if baseline == 0 {
			t.Skip("基準が取れていない（X7/1 が失敗）")
		}
		buf := lgCapture(t)
		store := lgOpenStore(t, "x7closefail.db")
		store.closeHook = func() error { return errors.New("close failed (test)") }
		lines, err := lgx2Stop(t, buf, store, lgx2Listen(t), http.NotFoundHandler(), 2*time.Second, nil)
		if err == nil {
			t.Errorf("DB を閉じられないのに runServer が nil を返した")
		}
		if got := lgx2CountMsg(lines, lgx2StoppedMsg); got != 0 {
			t.Errorf("DB を閉じられないのに msg が %q の行が %d 行（期待 0 行）。行: %v", lgx2StoppedMsg, got, lines)
		}
		if got := lgx2Infos(lines); got != baseline-1 {
			t.Errorf("INFO の行が %d 行（基準 %d より 1 行少ないはず。「止まりました」を出している疑い）。行: %v", got, baseline, lines)
		}
	})
}

// ---------------------------------------------------------------------------
// X8：契約の newServer
// ---------------------------------------------------------------------------

func TestLog2_X8_NewServerErrorLogAndTimeouts(t *testing.T) {
	t.Run("X8/1 ErrorLog が JSON の slog（WARN 1 行）に向き、標準エラーに出ない", func(t *testing.T) {
		buf := lgCapture(t)
		readStderr := lgSwapStderr(t)
		// 標準の log パッケージの出力先も、念のため標準エラーへの直書きを見張る（log.Default は os.Stderr に書く）
		srv := newServer(http.NotFoundHandler())
		if srv == nil || srv.ErrorLog == nil {
			t.Fatalf("newServer の ErrorLog が nil")
		}
		srv.ErrorLog.Print("x")

		lines := lgLines(t, buf)
		if len(lines) != 1 {
			t.Fatalf("ログが %d 行（期待 WARN の 1 行）。出力: %s", len(lines), buf.String())
		}
		if lines[0]["level"] != "WARN" {
			t.Errorf("level = %v、期待 WARN", lines[0]["level"])
		}
		if s, _ := lines[0]["msg"].(string); s == "" || s == "request" {
			t.Errorf("msg = %v（空や \"request\" ではないはず）", lines[0]["msg"])
		}
		if s := readStderr(); s != "" {
			t.Errorf("標準エラーに出ている: %q", s)
		}
	})

	t.Run("X8/2 タイムアウトが 0（無制限）ではない", func(t *testing.T) {
		lgCapture(t)
		h := http.NotFoundHandler()
		srv := newServer(h)
		if srv == nil {
			t.Fatal("newServer が nil")
		}
		if srv.ReadHeaderTimeout <= 0 {
			t.Errorf("ReadHeaderTimeout = %v、0 より大きいはず（遅いヘッダー送りで接続を占領される）", srv.ReadHeaderTimeout)
		}
		if srv.Handler == nil {
			t.Errorf("Handler が渡した handler になっていない（nil）")
		}
	})
}

// ---------------------------------------------------------------------------
// X9：待ち受けのほうが先に止まっても、同じ待ち時間（grace）を取ってから DB を閉じる
// ---------------------------------------------------------------------------

func TestLog2_X9_ListenerFailureStillWaitsGraceBeforeClosingDB(t *testing.T) {
	buf := lgCapture(t)
	store := lgOpenStore(t, "x9.db")
	ln := lgx2Listen(t)
	const grace = 400 * time.Millisecond
	const tolerance = 30 * time.Millisecond // 時計の細かいずれの余裕

	started := make(chan struct{}, 1)
	release := make(chan struct{})
	var firstDBErrAt atomic.Int64 // handler が DB の使用に初めて失敗した時刻（UnixNano）。0 は失敗なし
	// 止まらない handler：release されるまで、短い間隔で DB を使い続ける。
	// DB が閉じられたら、その時刻を残す（grace より前なら、早すぎる）
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case started <- struct{}{}:
		default:
		}
		for {
			select {
			case <-release:
				return
			default:
			}
			var one int
			if err := store.DB().QueryRow("SELECT 1").Scan(&one); err != nil {
				firstDBErrAt.CompareAndSwap(0, time.Now().UnixNano())
			}
			time.Sleep(5 * time.Millisecond)
		}
	})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel() // 止める合図は送らない（待ち受けのほうが先に止まる場面）
	done := make(chan error, 1)
	go func() {
		done <- runServer(ctx, &http.Server{Handler: handler}, ln, store, newFakeClock(), grace)
	}()
	var wg sync.WaitGroup
	defer wg.Wait()
	defer close(release)

	if !lgxWaitFor(3*time.Second, func() bool { return strings.Contains(buf.String(), "\n") }) {
		t.Fatal("起動の行が出ない")
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		c := &http.Client{Transport: &http.Transport{}, Timeout: 10 * time.Second}
		if resp, err := c.Get("http://" + ln.Addr().String() + "/"); err == nil {
			_ = resp.Body.Close()
		}
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("リクエストが handler に届かない")
	}

	// 外から待ち受けを閉じて、Serve を失敗させる（Accept の失敗）
	closeAt := time.Now()
	_ = ln.Close()

	var err error
	select {
	case err = <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("runServer が終わらない")
	}
	elapsed := time.Since(closeAt)

	if err == nil {
		t.Errorf("待ち受けの失敗＋強制停止なのに runServer が nil を返した")
	}
	// grace の間は待つ（すぐ終わらない）
	if elapsed < grace-tolerance {
		t.Errorf("待ち受けが止まってから %v で終わった。grace %v を待っていない", elapsed, grace)
	}
	// DB は grace より前に閉じない
	if at := firstDBErrAt.Load(); at != 0 {
		if d := time.Unix(0, at).Sub(closeAt); d < grace-tolerance {
			t.Errorf("待ち受けが止まってから %v で handler の DB が使えなくなった（grace %v より前に DB を閉じた疑い）", d, grace)
		}
	}
	// 待ちきれなかったので、X6 と同じ強制停止の行（ERROR・in_flight が 1）が出る
	line := lgx2InFlightLine(t, lgLines(t, buf))
	if line["level"] != "ERROR" {
		t.Errorf("強制停止の行の level = %v、期待 ERROR", line["level"])
	}
	if v, ok := line["in_flight"].(float64); !ok || int(v) != 1 {
		t.Errorf("in_flight = %v、期待 1", line["in_flight"])
	}
}

// ---------------------------------------------------------------------------
// X6：in_flight は「Shutdown が待っている処理中の接続」の数
// ---------------------------------------------------------------------------

// lgx2GateListener は、受けた接続の Write を gate が開くまで止める Listener。
// 「handler は戻ったが、返事の書き出しが終わっていない接続」を、実際の通信の速さに頼らず作るための細工。
type lgx2GateListener struct {
	net.Listener
	gate    chan struct{} // 閉じると Write が通る
	blocked chan struct{} // 最初の Write が止められた合図
	once    sync.Once
}

func (l *lgx2GateListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return &lgx2GateConn{Conn: c, l: l, closed: make(chan struct{})}, nil
}

type lgx2GateConn struct {
	net.Conn
	l         *lgx2GateListener
	closed    chan struct{}
	closeOnce sync.Once
}

func (c *lgx2GateConn) Write(p []byte) (int, error) {
	c.l.once.Do(func() { close(c.l.blocked) })
	select {
	case <-c.l.gate:
		return c.Conn.Write(p)
	case <-c.closed:
		return 0, net.ErrClosed
	}
}

func (c *lgx2GateConn) Close() error {
	c.closeOnce.Do(func() { close(c.closed) })
	return c.Conn.Close()
}

func TestLog2_X6_InFlightCountsConnectionStillWritingResponse(t *testing.T) {
	buf := lgCapture(t)
	store := lgOpenStore(t, "x6write.db")
	gl := &lgx2GateListener{Listener: lgx2Listen(t), gate: make(chan struct{}), blocked: make(chan struct{})}
	defer func() {
		select {
		case <-gl.gate:
		default:
			close(gl.gate)
		}
	}()

	returned := make(chan struct{})
	var retOnce sync.Once
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 小さい返事を書いて、すぐ戻る（返事の実際の送り出しは、戻ったあとに起きる）
		defer retOnce.Do(func() { close(returned) })
		_, _ = w.Write([]byte("ok"))
	})

	var wg sync.WaitGroup
	defer wg.Wait()
	lines, _ := lgx2Stop(t, buf, store, gl, handler, 100*time.Millisecond, func() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c := &http.Client{Transport: &http.Transport{}, Timeout: 10 * time.Second}
			if resp, err := c.Get("http://" + gl.Addr().String() + "/"); err == nil {
				_ = resp.Body.Close()
			}
		}()
		// 返事の送り出しが止められるまで待つ
		select {
		case <-gl.blocked:
		case <-time.After(5 * time.Second):
			t.Fatal("返事の書き出しが始まらない")
		}
		// 前提：handler はもう戻っている（処理中なのは、返事を書き出している接続だけ）
		select {
		case <-returned:
		default:
			t.Fatal("前提がくずれた：handler が戻る前に書き出しが始まった")
		}
	})

	line := lgx2InFlightLine(t, lines)
	if line["level"] != "ERROR" {
		t.Errorf("強制停止の行の level = %v、期待 ERROR", line["level"])
	}
	v, ok := line["in_flight"].(float64)
	if !ok || v != float64(int(v)) {
		t.Fatalf("in_flight = %v（%T）、整数のはず", line["in_flight"], line["in_flight"])
	}
	if int(v) != 1 {
		t.Errorf("in_flight = %d、期待 1（handler は戻ったが、返事を書き出している接続を数えていない疑い）", int(v))
	}
}

// closeHook の確認（本物の db.Close() の失敗を hook が消さない）は、
// 偽のドライバーで本当に失敗させる logging_review3_test.go の X12 に置きかえた。
