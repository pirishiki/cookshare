package main

// 構造化ログ（log/slog）のレビューで足した場面 X1〜X8 の「落ちるテスト」。
// 決まりは docs/scenarios-logging.md の 2.6 節・2.7 節・1 節・2.8 節（契約）。
// 実装は入っている。このテストは設計書の決まりから別に書いたもので、決まりが変わらない限り通り続ける。
// logging_test.go の道具（lgCapture など）を再利用する。X4〜X9 の抜けの分は logging_review2_test.go。
//
// 守っていること：
//   - ログの文（msg）は比べない。JSON のフィールド名と値だけ比べる。
//   - slog.SetDefault は lgCapture が t.Cleanup で戻す。t.Parallel() は使わない。
//   - 待ちは固定の sleep ではなく、条件が成立するまで短い間隔で確かめる（上限つき）。

import (
	"bufio"
	"context"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

// lgxWaitFor は、条件が成り立つまで 10ms 間隔で確かめる（上限 limit）。成り立てば true。
func lgxWaitFor(limit time.Duration, cond func() bool) bool {
	deadline := time.Now().Add(limit)
	for {
		if cond() {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// lgxPanicWriter は、本文の書き出し（Write）で panic する ResponseWriter。
// handler が WriteHeader／Write を始めたあとに panic する道（X4・X5）を、実装を変えずに作る。
type lgxPanicWriter struct {
	h     http.Header
	wrote bool // Write まで届いたか（前提の確認用）
}

func (w *lgxPanicWriter) Header() http.Header {
	if w.h == nil {
		w.h = http.Header{}
	}
	return w.h
}
func (w *lgxPanicWriter) WriteHeader(int) {}
func (w *lgxPanicWriter) Write([]byte) (int, error) {
	w.wrote = true
	panic(lgPanicVal)
}

// lgxPanicRW は、本物の ResponseWriter を包んで Write だけ panic させる（本物のサーバー用）。
type lgxPanicRW struct{ http.ResponseWriter }

func (w lgxPanicRW) Write([]byte) (int, error) { panic(lgPanicVal) }

// lgxServe は、ServeHTTP を呼び、外まで漏れた panic の値を返す（漏れなければ nil）。
func lgxServe(h http.Handler, w http.ResponseWriter, r *http.Request) (leaked any) {
	defer func() { leaked = recover() }()
	h.ServeHTTP(w, r)
	return nil
}

// lgxErrorLineWithID は、アクセスログ以外の ERROR の行で request_id が同じものがあるか。
func lgxErrorLineWithID(lines []map[string]any, id any) bool {
	for _, o := range lgOthers(lines) {
		if o["level"] == "ERROR" && o["request_id"] == id {
			return true
		}
	}
	return false
}

// ---------------------------------------------------------------------------
// X1：おかしく長いメソッド
// ---------------------------------------------------------------------------

func TestLogX1_HugeMethodIsCutToOTHER(t *testing.T) {
	t.Run("X1/300000文字のメソッド（生の TCP）", func(t *testing.T) {
		e, buf := lgEnv(t)
		srv := httptest.NewServer(e.h)
		defer srv.Close()

		conn, err := net.Dial("tcp", srv.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
		buf.Reset()
		// トークンに使える字だけの 300,000 文字のメソッド
		req := strings.Repeat("A", 300000) + " /api/recipes HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"
		if _, err := io.WriteString(conn, req); err != nil {
			t.Fatalf("送信に失敗: %v", err)
		}
		resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
		if err != nil {
			t.Fatalf("返事が読めない: %v", err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != 405 {
			t.Errorf("返事の status = %d、期待 405", resp.StatusCode)
		}

		// アクセスログが出るのを待つ（上限 3 秒）
		if !lgxWaitFor(3*time.Second, func() bool { return len(lgAccess(lgLines(t, buf))) >= 1 }) {
			t.Fatalf("アクセスログが出ない。出力の長さ %d", len(buf.String()))
		}
		raw := buf.String()
		if strings.Count(raw, "\n") != 1 {
			t.Errorf("ログが 1 行になっていない（改行 %d 個）", strings.Count(raw, "\n"))
		}
		if len(raw) > 4096 {
			t.Errorf("ログ 1 行が長すぎる（%d バイト）。メソッドをそのまま出している疑い", len(raw))
		}
		acc := lgAccess(lgParse(t, raw))
		if len(acc) != 1 {
			t.Fatalf("アクセスログが %d 行（期待 1 行）", len(acc))
		}
		m, _ := acc[0]["method"].(string)
		if len(m) > 16 {
			t.Errorf("method が %d 文字（16 文字まで）", len(m))
		}
		if m != "OTHER" {
			t.Errorf("method = %q、期待 \"OTHER\"", m)
		}
		if st, _ := acc[0]["status"].(float64); int(st) != 405 {
			t.Errorf("status = %v、期待 405", acc[0]["status"])
		}
	})

	t.Run("X1/決まったメソッド以外は OTHER", func(t *testing.T) {
		e, buf := lgEnv(t)
		for _, m := range []string{"PROPFIND", "TRACE", "CONNECT", "BREW"} {
			_, line := lgDo(t, e, buf, m, "/api/recipes", nil, "")
			if line["method"] != "OTHER" {
				t.Errorf("%s の method = %v、期待 \"OTHER\"", m, line["method"])
			}
		}
	})

	t.Run("X1/決まったメソッドはそのまま", func(t *testing.T) {
		e, buf := lgEnv(t)
		for _, m := range []string{"GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS", "PATCH"} {
			_, line := lgDo(t, e, buf, m, "/api/recipes", nil, "")
			if line["method"] != m {
				t.Errorf("method = %v、期待 %q", line["method"], m)
			}
		}
	})
}

// ---------------------------------------------------------------------------
// X2：起動の前の行に DB の場所（db）
// ---------------------------------------------------------------------------

func TestLogX2_DBPathLoggedAfterOpenStore(t *testing.T) {
	buf := &lgBuf{}
	oldOut, oldDef := logOutput, slog.Default()
	logOutput = buf
	t.Cleanup(func() { logOutput = oldOut; slog.SetDefault(oldDef) })

	dbPath := filepath.Join(t.TempDir(), "x2.db")
	t.Setenv("COOKSHARE_DB", dbPath)
	t.Setenv("JWT_SECRET", testJWTSecret)
	// 待ち受けの場所を先にふさいでおき、realMain が OpenStore のあとで止まって戻るようにする
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	t.Setenv("COOKSHARE_ADDR", ln.Addr().String())

	done := make(chan int, 1)
	go func() { done <- realMain() }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("realMain が戻らない")
	}

	lines := lgParse(t, buf.String())
	found := false
	for _, m := range lines {
		db, ok := m["db"].(string)
		if !ok {
			continue
		}
		found = true
		if m["level"] != "INFO" {
			t.Errorf("db の行の level = %v、期待 INFO", m["level"])
		}
		if m["msg"] == "request" {
			t.Errorf("db の行の msg が \"request\"")
		}
		if !strings.Contains(db, dbPath) {
			t.Errorf("db = %q、期待 %q をふくむ", db, dbPath)
		}
	}
	if !found {
		t.Errorf("DB の場所（フィールド db）の行がない。出力: %s", buf.String())
	}
	lgNoLeak(t, buf, testJWTSecret) // 鍵の値は出さない
}

// ---------------------------------------------------------------------------
// X3：64KB を超える本文では、接続を閉じる印が付く
// ---------------------------------------------------------------------------

func TestLogX3_OversizedBodyClosesConnection(t *testing.T) {
	e, buf := lgEnv(t)
	srv := httptest.NewServer(e.h)
	defer srv.Close()

	cases := []struct{ name, path, body string }{
		{"X3/register", "/api/auth/register", `{"email":"x3@example.com","pad":"` + strings.Repeat("x", 200*1024) + `"}`},
		{"X3/login", "/api/auth/login", `{"email":"x3@example.com","pad":"` + strings.Repeat("x", 200*1024) + `"}`},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			client := &http.Client{Transport: &http.Transport{}, Timeout: 10 * time.Second}
			defer client.CloseIdleConnections()
			buf.Reset()
			req, _ := http.NewRequest("POST", srv.URL+c.path, strings.NewReader(c.body))
			req.Header.Set("Content-Type", "application/json")
			resp, err := client.Do(req)
			if err != nil {
				t.Fatalf("送信に失敗: %v", err)
			}
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
			if resp.StatusCode != 400 {
				t.Errorf("status = %d、期待 400", resp.StatusCode)
			}
			// 接続を閉じる印：クライアント側で resp.Close が真（返事の Connection: close）
			if !resp.Close {
				t.Errorf("resp.Close が偽（Connection: close の印がない）。Connection ヘッダー = %q", resp.Header.Get("Connection"))
			}
			if !lgxWaitFor(3*time.Second, func() bool { return len(lgAccess(lgLines(t, buf))) >= 1 }) {
				t.Fatalf("アクセスログが出ない")
			}
			acc := lgAccess(lgLines(t, buf))
			if len(acc) != 1 {
				t.Fatalf("アクセスログが %d 行（期待 1 行）", len(acc))
			}
			if st, _ := acc[0]["status"].(float64); int(st) != 400 {
				t.Errorf("ログの status = %v、期待 400", acc[0]["status"])
			}
		})
	}
}

// ---------------------------------------------------------------------------
// X4：書き出し始めたあとの panic は ERROR・panic: true
// ---------------------------------------------------------------------------

func TestLogX4_PanicAfterWriteStartedIsErrorWithPanicTrue(t *testing.T) {
	t.Run("X4/書き出し後の panic", func(t *testing.T) {
		e, buf := lgEnv(t)
		pw := &lgxPanicWriter{}
		buf.Reset()
		// 外へ漏れた panic の値は X5 で確かめる。ここでは漏れても落とさない
		_ = lgxServe(e.h, pw, httptest.NewRequest("GET", "/api/recipes", nil))
		if !pw.wrote {
			t.Fatalf("前提がくずれた：handler が Write まで届いていない")
		}
		lines := lgLines(t, buf)
		acc := lgAccess(lines)
		if len(acc) != 1 {
			t.Fatalf("アクセスログが %d 行（期待 1 行）。出力: %s", len(acc), buf.String())
		}
		if acc[0]["level"] != "ERROR" {
			t.Errorf("level = %v、期待 ERROR", acc[0]["level"])
		}
		if acc[0]["panic"] != true {
			t.Errorf("panic = %v、期待 true", acc[0]["panic"])
		}
		// status は書き出し済みの状態番号のままでよい。整数であることだけ見る
		if st, ok := acc[0]["status"].(float64); !ok || st != float64(int(st)) || st < 100 {
			t.Errorf("status = %v、整数の状態番号のはず", acc[0]["status"])
		}
		if id, _ := acc[0]["request_id"].(string); !lgReqID.MatchString(id) {
			t.Errorf("request_id = %v", acc[0]["request_id"])
		}
		if !lgxErrorLineWithID(lines, acc[0]["request_id"]) {
			t.Errorf("同じ request_id のエラーの行（ERROR）がない。出力: %s", buf.String())
		}
		lgNoLeak(t, buf, lgPanicVal) // panic の値そのものは出さない
	})

	t.Run("X4/書き出し前の panic（L3 と同じ）にも panic: true", func(t *testing.T) {
		e, pc, buf := lgPanicEnv(t)
		s := e.signup(t, 1)
		buf.Reset()
		pc.armed.Store(true)
		rec := lgSafe(t, func() *httptest.ResponseRecorder { return e.me(s.access) })
		assertStatus(t, rec, 500)
		acc := lgAccess(lgLines(t, buf))
		if len(acc) != 1 {
			t.Fatalf("アクセスログが %d 行（期待 1 行）", len(acc))
		}
		if acc[0]["panic"] != true {
			t.Errorf("panic = %v、期待 true", acc[0]["panic"])
		}
		if acc[0]["level"] != "ERROR" {
			t.Errorf("level = %v、期待 ERROR", acc[0]["level"])
		}
	})

	t.Run("X4/panic でないリクエストには panic: true が付かない", func(t *testing.T) {
		e, buf := lgEnv(t)
		_, line := lgDo(t, e, buf, "GET", "/api/recipes", nil, "")
		if line["panic"] == true {
			t.Errorf("panic でないのに panic: true が付いた")
		}
	})
}

// ---------------------------------------------------------------------------
// X5：外まで漏れる panic は http.ErrAbortHandler にして、net/http に行を出させない
// ---------------------------------------------------------------------------

func TestLogX5_LeakedPanicIsErrAbortHandlerAndNetHTTPStaysQuiet(t *testing.T) {
	t.Run("X5/漏れる値は ErrAbortHandler だけ", func(t *testing.T) {
		e, buf := lgEnv(t)
		pw := &lgxPanicWriter{}
		buf.Reset()
		leaked := lgxServe(e.h, pw, httptest.NewRequest("GET", "/api/recipes", nil))
		if !pw.wrote {
			t.Fatalf("前提がくずれた：handler が Write まで届いていない")
		}
		// 漏れないか、漏れるなら ErrAbortHandler（元の panic の値をそのまま漏らさない）
		if leaked != nil && leaked != http.ErrAbortHandler {
			t.Errorf("外へ漏れた panic の値 = %v、期待 http.ErrAbortHandler（または漏れない）", leaked)
		}
		// 行を出したあとに投げ直す（先に行が出ている）
		if n := len(lgAccess(lgLines(t, buf))); n != 1 {
			t.Errorf("アクセスログが %d 行（期待 1 行）", n)
		}
	})

	t.Run("X5/本物のサーバーで net/http が panic serving を出さない", func(t *testing.T) {
		e, buf := lgEnv(t)
		var netBuf lgBuf
		inner := e.h
		// 書き出しで panic する包みを handler の下に入れる（ログのミドルウェアはその外側にある）
		outer := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			inner.ServeHTTP(lgxPanicRW{w}, r)
		})
		srv := httptest.NewUnstartedServer(outer)
		srv.Config.ErrorLog = log.New(&netBuf, "", 0)
		srv.Start()
		defer srv.Close()

		client := &http.Client{Transport: &http.Transport{}, Timeout: 10 * time.Second}
		defer client.CloseIdleConnections()
		buf.Reset()
		resp, err := client.Get(srv.URL + "/api/recipes")
		if err == nil {
			// 接続が閉じられて本文が途中で切れるか、正常に終わるか。どちらでもよい。読み終わるまで待つ
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
		}
		if !lgxWaitFor(3*time.Second, func() bool { return len(lgAccess(lgLines(t, buf))) >= 1 }) {
			t.Fatalf("アクセスログが出ない")
		}
		acc := lgAccess(lgLines(t, buf))
		if len(acc) != 1 {
			t.Fatalf("アクセスログが %d 行（期待 1 行）", len(acc))
		}
		if acc[0]["panic"] != true || acc[0]["level"] != "ERROR" {
			t.Errorf("panic = %v・level = %v、期待 true・ERROR", acc[0]["panic"], acc[0]["level"])
		}
		// net/http は ErrAbortHandler の行を出さない。ErrAbortHandler 以外を漏らすと出る
		if s := netBuf.String(); strings.Contains(s, "panic serving") {
			t.Errorf("net/http が panic serving の行を出した: %q", s)
		}
	})
}

// ---------------------------------------------------------------------------
// X6・X7：止まるときの行
// ---------------------------------------------------------------------------

// lgxForcedStop は、止まらない handler にリクエストを n 本つなげたまま強制停止を起こし、出た行を返す。
func lgxForcedStop(t *testing.T, n int) []map[string]any {
	t.Helper()
	buf := lgCapture(t)
	store := lgOpenStore(t, "forced.db")
	started := make(chan struct{}, n)
	release := make(chan struct{})
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started <- struct{}{}
		<-release // 終わらない処理
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- runServer(ctx, &http.Server{Handler: handler}, ln, store, newFakeClock(), 100*time.Millisecond)
	}()
	var wg sync.WaitGroup
	defer wg.Wait()
	defer close(release) // 先に release を閉じてから wg を待つ（defer は逆順）
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			c := &http.Client{Transport: &http.Transport{}, Timeout: 10 * time.Second}
			resp, err := c.Get("http://" + ln.Addr().String() + "/")
			if err == nil {
				_ = resp.Body.Close()
			}
		}()
	}
	// n 本が handler の中に入るまで待つ
	for i := 0; i < n; i++ {
		select {
		case <-started:
		case <-time.After(5 * time.Second):
			t.Fatalf("リクエストが %d 本そろわない", n)
		}
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("runServer が終わらない")
	}
	return lgLines(t, buf)
}

func TestLogX6_ForcedStopReportsInFlight(t *testing.T) {
	for _, n := range []int{1, 2} {
		t.Run("X6/途中のリクエスト"+string(rune('0'+n))+"本", func(t *testing.T) {
			lines := lgxForcedStop(t, n)
			var forced []map[string]any
			for _, m := range lines {
				if _, has := m["in_flight"]; has {
					forced = append(forced, m)
				}
			}
			if len(forced) != 1 {
				t.Fatalf("in_flight を持つ行が %d 行（期待 1 行）。行: %v", len(forced), lines)
			}
			v, ok := forced[0]["in_flight"].(float64)
			if !ok || v != float64(int(v)) {
				t.Fatalf("in_flight = %v（%T）、整数のはず", forced[0]["in_flight"], forced[0]["in_flight"])
			}
			if int(v) != n {
				t.Errorf("in_flight = %d、期待 %d", int(v), n)
			}
			if forced[0]["level"] != "ERROR" {
				t.Errorf("強制停止の行の level = %v、期待 ERROR", forced[0]["level"])
			}
		})
	}
}

func TestLogX7_StopLines(t *testing.T) {
	t.Run("X7/正しく止まると最後に INFO を 1 行", func(t *testing.T) {
		buf := lgCapture(t)
		store := lgOpenStore(t, "x7.db")
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		lgRunAndStop(t, store, http.NotFoundHandler(), ln)
		lines := lgLines(t, buf)
		lgCheckEveryLine(t, lines)
		if lgHasLevel(lines, "WARN", "ERROR") {
			t.Errorf("正しく止まったのに WARN／ERROR の行がある。出力: %s", buf.String())
		}
		// 起動・止める合図・止まりました の 3 行以上が INFO で出る
		infos := 0
		for _, m := range lines {
			if m["level"] == "INFO" && m["msg"] != "request" {
				infos++
			}
		}
		if infos < 3 {
			t.Errorf("INFO の行が %d 行（起動・止める合図・止まりました で 3 行以上のはず）。出力: %s", infos, buf.String())
		}
		if len(lines) > 0 && lines[len(lines)-1]["level"] != "INFO" {
			t.Errorf("最後の行の level = %v、期待 INFO", lines[len(lines)-1]["level"])
		}
	})

	t.Run("X7/待ちきれない停止は ERROR を 1 行だけ", func(t *testing.T) {
		lines := lgxForcedStop(t, 1)
		n := 0
		for _, m := range lines {
			if m["level"] == "WARN" || m["level"] == "ERROR" {
				n++
				if m["level"] != "ERROR" {
					t.Errorf("待ちきれない停止の level = %v、期待 ERROR", m["level"])
				}
			}
		}
		if n != 1 {
			t.Errorf("WARN／ERROR の行が %d 行（1 つの出来事につき 1 行のはず）。行: %v", n, lines)
		}
	})

	t.Run("X7/DB を閉じられない", func(t *testing.T) {
		// Store のテスト用の足場（closeHook）で Close を失敗させる（M1 と同じ道具）
		buf := lgCapture(t)
		lines := lgCloseFailStop(t, buf)
		n := 0
		for _, m := range lines {
			if m["level"] == "WARN" || m["level"] == "ERROR" {
				n++
				if m["level"] != "ERROR" {
					t.Errorf("DB を閉じられない行の level = %v、期待 ERROR", m["level"])
				}
			}
		}
		if n != 1 {
			t.Errorf("WARN／ERROR の行が %d 行（1 つの出来事につき 1 行のはず）。行: %v", n, lines)
		}
	})
}

// X8（http.Server の ErrorLog は slog に向く）は、契約の newServer を直接呼ぶ
// logging_review2_test.go の TestLog2_X8_* に移した。
