package main

// 構造化ログ（log/slog）の「落ちるテスト」。決まりは docs/scenarios-logging.md（場面 L・R・S・P・M と 2.6 節の契約）。
// 実装（logging.go など）は入っている。このテストは設計書の決まりから別に書いたもので、決まりが変わらない限り通り続ける。
// 本番のコードは読まず、HTTP 越し（NewHandler）と
// 契約の識別子（logOutput・setupLogging・realMain・runServer）だけで確かめる。
//
// 守っていること：
//   - ログの文（msg の日本語など）は比べない。JSON のフィールド名と値だけ比べる。
//   - slog.SetDefault で出力先を差しかえ、t.Cleanup で元に戻す。t.Parallel() は使わない。
//   - NewHandler は「呼ばれた時点の slog.Default()」を取るので、差しかえてから環境を作る。

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

// ---------------------------------------------------------------------------
// 道具：ログの受け皿・読み取り
// ---------------------------------------------------------------------------

// lgBuf は、排他ロック付きの受け皿。100 本が同時に書いても壊れないようにする。
// writes には Write 1 回ごとの中身を残す（1 回の Write = 1 行になっているかを見るため）。
type lgBuf struct {
	mu     sync.Mutex
	b      bytes.Buffer
	writes []string
}

func (l *lgBuf) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.writes = append(l.writes, string(p))
	return l.b.Write(p)
}

func (l *lgBuf) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func (l *lgBuf) Reset() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.b.Reset()
	l.writes = nil
}

func (l *lgBuf) Writes() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.writes...)
}

// lgCapture は、slog の出力先を受け皿に差しかえ、テストの終わりに元へ戻す。
func lgCapture(t *testing.T) *lgBuf {
	t.Helper()
	buf := &lgBuf{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(buf, nil)))
	t.Cleanup(func() { slog.SetDefault(old) })
	return buf
}

// lgEnv は、ログを差しかえてから環境を作る（NewHandler が差しかえ後の Default を取るため、この順番）。
func lgEnv(t *testing.T) (*testEnv, *lgBuf) {
	t.Helper()
	buf := lgCapture(t)
	return newTestEnv(t), buf
}

// lgParse は、出力全体を 1 行 = 1 件の JSON として読む。空行・JSON でない行・末尾の改行なしは失敗。
func lgParse(t *testing.T, raw string) []map[string]any {
	t.Helper()
	if raw == "" {
		return nil
	}
	if !strings.HasSuffix(raw, "\n") {
		t.Errorf("ログの最後が改行で終わっていない: %q", raw)
	}
	var out []map[string]any
	for i, ln := range strings.Split(strings.TrimSuffix(raw, "\n"), "\n") {
		var m map[string]any
		if err := json.Unmarshal([]byte(ln), &m); err != nil {
			t.Errorf("%d 行目が 1 件の JSON として読めない: %v。行: %q", i+1, err, ln)
			continue
		}
		out = append(out, m)
	}
	return out
}

func lgLines(t *testing.T, buf *lgBuf) []map[string]any {
	t.Helper()
	return lgParse(t, buf.String())
}

// lgAccess は、アクセスログの行（msg が "request"）だけを選ぶ。
func lgAccess(lines []map[string]any) []map[string]any {
	var out []map[string]any
	for _, m := range lines {
		if m["msg"] == "request" {
			out = append(out, m)
		}
	}
	return out
}

// lgOthers は、アクセスログ以外の行。
func lgOthers(lines []map[string]any) []map[string]any {
	var out []map[string]any
	for _, m := range lines {
		if m["msg"] != "request" {
			out = append(out, m)
		}
	}
	return out
}

var lgReqID = regexp.MustCompile(`^[0-9a-f]{16}$`)

// lgCheckAccess は、アクセスログの 1 行に共通する決まりを確かめる（status は返事と同じ、重さは status で決まる）。
func lgCheckAccess(t *testing.T, line map[string]any, method string, wantStatus int) {
	t.Helper()
	if line["msg"] != "request" {
		t.Errorf("msg = %v、期待 \"request\"", line["msg"])
	}
	if s, ok := line["time"].(string); !ok || s == "" {
		t.Errorf("time が文字で入っていない: %v", line["time"])
	}
	id, _ := line["request_id"].(string)
	if !lgReqID.MatchString(id) {
		t.Errorf("request_id = %v、16 進 16 文字ではない", line["request_id"])
	}
	if method != "" && line["method"] != method {
		t.Errorf("method = %v、期待 %q", line["method"], method)
	}
	if p, ok := line["path"].(string); !ok || p == "" {
		t.Errorf("path が文字で入っていない: %v", line["path"])
	}
	if r, ok := line["route"].(string); !ok || r == "" {
		t.Errorf("route が文字で入っていない: %v", line["route"])
	}
	st, ok := line["status"].(float64)
	if !ok || int(st) != wantStatus || st != float64(int(st)) {
		t.Errorf("status = %v、期待 %d", line["status"], wantStatus)
	}
	d, ok := line["duration_ms"].(float64)
	if !ok || d < 0 || d != float64(int64(d)) {
		t.Errorf("duration_ms = %v、0 以上の整数のはず", line["duration_ms"])
	}
	wantLevel := "INFO"
	if wantStatus >= 500 {
		wantLevel = "ERROR"
	}
	if line["level"] != wantLevel {
		t.Errorf("level = %v、期待 %s（status %d）", line["level"], wantLevel, wantStatus)
	}
}

// lgDo は、1 回送って、アクセスログがちょうど 1 行出ることを確かめ、その行を返す。
// 送る前に受け皿を空にするので、準備（登録など）のログは混ざらない。
func lgDo(t *testing.T, e *testEnv, buf *lgBuf, method, target string, body any, token string, hdr ...string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	buf.Reset()
	rec := e.call(method, target, body, token, hdr...)
	acc := lgAccess(lgLines(t, buf))
	if len(acc) != 1 {
		t.Fatalf("%s %s のアクセスログが %d 行（期待 1 行）。出力: %s", method, target, len(acc), buf.String())
	}
	return rec, acc[0]
}

// lgSafe は、panic するかもしれない呼び出しを、テストごと落とさずに実行する。
func lgSafe(t *testing.T, f func() *httptest.ResponseRecorder) *httptest.ResponseRecorder {
	t.Helper()
	var rec *httptest.ResponseRecorder
	func() {
		defer func() {
			if r := recover(); r != nil {
				t.Errorf("panic が呼び出し元まで漏れた（アプリの中で受け止めて 500 にするはず）: %v", r)
			}
		}()
		rec = f()
	}()
	if rec == nil {
		t.FailNow()
	}
	return rec
}

// lgNoLeak は、出力全体に目印の文字が 1 つも含まれないことを確かめる。
func lgNoLeak(t *testing.T, buf *lgBuf, marks ...string) {
	t.Helper()
	all := buf.String()
	for _, m := range marks {
		if m != "" && strings.Contains(all, m) {
			t.Errorf("ログに出てはいけない文字 %q が含まれている。出力: %s", m, all)
		}
	}
}

// lgTokenParts は、札を丸ごと・各部分（ヘッダー・中身・署名）に分けた文字の並びにする。
// 一部だけ漏れる場合も見つけるため。
func lgTokenParts(tok string) []string {
	out := []string{tok}
	for _, p := range strings.Split(tok, ".") {
		if len(p) >= 12 {
			out = append(out, p)
		}
	}
	return out
}

const (
	lgMarkPw    = "Pw-S3cret-xyz"
	lgMarkEmail = "mark-leak@example.com"
	lgMarkQuery = "Q-LEAK"
	lgMarkBody  = "BODY-BYTES-LEAK-9f3"
	lgMarkHdr   = "HEADER-LEAK-77"
	lgPanicVal  = "PANIC-VALUE-LEAK-5d2"
)

// ---------------------------------------------------------------------------
// panic を起こさせる細工：armed にすると Now() が panic する時計
// ---------------------------------------------------------------------------

type lgPanicClock struct {
	inner *fakeClock
	armed atomic.Bool
}

func (c *lgPanicClock) Now() time.Time {
	if c.armed.Load() {
		panic(lgPanicVal)
	}
	return c.inner.Now()
}

func lgPanicEnv(t *testing.T) (*testEnv, *lgPanicClock, *lgBuf) {
	t.Helper()
	buf := lgCapture(t)
	path := filepath.Join(t.TempDir(), "panic.db")
	store, err := OpenStore(fileDSN(path))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = store.DB().Close() })
	pc := &lgPanicClock{inner: newFakeClock()}
	return &testEnv{store: store, clock: pc.inner, h: NewHandler(store, pc, testJWTSecret)}, pc, buf
}

// ---------------------------------------------------------------------------
// 2.1 アクセスログ（L）
// ---------------------------------------------------------------------------

func TestLog_L1_SuccessOneLine(t *testing.T) {
	e, buf := lgEnv(t)
	s := e.signup(t, 1)
	recipe := e.mustRecipe(t, s.access, validRecipe())
	id := asInt(recipe["id"])

	cases := []struct {
		name, method, target string
		body                 any
		token                string
		status               int
		path, route          string
	}{
		{"L1/登録", "POST", "/api/auth/register", defaultReg(2), "", 201, "/api/auth/register", "/api/auth/register"},
		{"L1/ログイン", "POST", "/api/auth/login", map[string]any{"email": s.email, "password": s.password}, "", 200, "/api/auth/login", "/api/auth/login"},
		{"L1/一覧", "GET", "/api/recipes", nil, "", 200, "/api/recipes", "/api/recipes"},
		{"L1/詳細", "GET", rid(id), nil, "", 200, rid(id), "/api/recipes/{id}"},
		{"L1/投稿", "POST", "/api/recipes", validRecipe(), s.access, 201, "/api/recipes", "/api/recipes"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			buf.Reset()
			rec := e.call(c.method, c.target, c.body, c.token)
			assertStatus(t, rec, c.status)
			lines := lgLines(t, buf)
			// 成功のリクエストは、ちょうど 1 行（アクセスログだけ）
			if len(lines) != 1 {
				t.Fatalf("ログが %d 行（期待 ちょうど 1 行）。出力: %s", len(lines), buf.String())
			}
			lgCheckAccess(t, lines[0], c.method, c.status)
			if lines[0]["path"] != c.path {
				t.Errorf("path = %v、期待 %q", lines[0]["path"], c.path)
			}
			if lines[0]["route"] != c.route {
				t.Errorf("route = %v、期待 %q", lines[0]["route"], c.route)
			}
		})
	}
}

func TestLog_L2_ClientErrorsAreInfo(t *testing.T) {
	e, buf := lgEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	rid1 := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])

	cases := []struct {
		name, method, target string
		body                 any
		token                string
		hdr                  []string
		status               int
	}{
		{"L2/400", "POST", "/api/auth/register", "{壊れた", "", nil, 400},
		{"L2/401", "GET", "/api/auth/me", nil, "", nil, 401},
		{"L2/403", "PUT", rid(rid1), editBody(1, nil), b.access, nil, 403},
		{"L2/404", "GET", rid(99999), nil, "", nil, 404},
		{"L2/405", "GET", "/api/auth/login", nil, "", nil, 405},
		{"L2/409", "POST", "/api/auth/register", defaultReg(1), "", nil, 409},
		{"L2/415", "POST", "/api/auth/register", `{"a":1}`, "", []string{"Content-Type", "text/plain"}, 415},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec, line := lgDo(t, e, buf, c.method, c.target, c.body, c.token, c.hdr...)
			assertStatus(t, rec, c.status) // 返事が想定どおりの場面になっていること
			lgCheckAccess(t, line, c.method, c.status)
			if line["level"] != "INFO" {
				t.Errorf("4xx の level = %v、期待 INFO", line["level"])
			}
		})
	}
}

func TestLog_L3_PanicLogsAccessAndErrorWithSameRequestID(t *testing.T) {
	e, pc, buf := lgPanicEnv(t)
	s := e.signup(t, 1)
	buf.Reset()
	pc.armed.Store(true) // ここから、時計を使う処理は panic する

	// 札の期限の確認で時計を使うので、札つきの /api/auth/me で panic する
	rec := lgSafe(t, func() *httptest.ResponseRecorder { return e.me(s.access) })
	assertStatus(t, rec, 500)

	lines := lgLines(t, buf)
	acc := lgAccess(lines)
	if len(acc) != 1 {
		t.Fatalf("アクセスログが %d 行（期待 1 行）。出力: %s", len(acc), buf.String())
	}
	lgCheckAccess(t, acc[0], "GET", 500)
	if acc[0]["level"] != "ERROR" {
		t.Errorf("panic のアクセスログの level = %v、期待 ERROR", acc[0]["level"])
	}
	// エラーの行（アクセスログ以外の ERROR）が、同じ request_id で出る
	found := false
	for _, o := range lgOthers(lines) {
		if o["level"] == "ERROR" && o["request_id"] == acc[0]["request_id"] {
			found = true
		}
	}
	if !found {
		t.Errorf("同じ request_id のエラーの行（ERROR）がない。出力: %s", buf.String())
	}
}

func TestLog_L4_ServerErrorIsErrorLevelWithSameRequestID(t *testing.T) {
	e, buf := lgEnv(t)
	e.signup(t, 1)
	// DB を閉じて、DB の不調を作る
	_ = e.store.DB().Close()

	rec, line := lgDo(t, e, buf, "GET", "/api/recipes", nil, "")
	assertStatus(t, rec, 500)
	lgCheckAccess(t, line, "GET", 500)
	if line["level"] != "ERROR" {
		t.Errorf("5xx の level = %v、期待 ERROR", line["level"])
	}
	found := false
	for _, o := range lgOthers(lgLines(t, buf)) {
		if o["request_id"] == line["request_id"] {
			found = true
		}
	}
	if !found {
		t.Errorf("同じ request_id のエラーの行がない。出力: %s", buf.String())
	}
}

// 途中で切れた失敗用：読むと途中でエラーになる本文
type lgBrokenBody struct{ sent bool }

func (b *lgBrokenBody) Read(p []byte) (int, error) {
	if !b.sent {
		b.sent = true
		return copy(p, `{"email":"a@`), nil
	}
	return 0, io.ErrUnexpectedEOF
}

func TestLog_L5_DisconnectStillLogsOneLine(t *testing.T) {
	t.Run("L5/要求の取り消し（context）", func(t *testing.T) {
		e, buf := lgEnv(t)
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		req := httptest.NewRequest("GET", "/api/recipes", nil).WithContext(ctx)
		buf.Reset()
		e.h.ServeHTTP(httptest.NewRecorder(), req)
		acc := lgAccess(lgLines(t, buf))
		if len(acc) != 1 {
			t.Fatalf("アクセスログが %d 行（期待 1 行）。出力: %s", len(acc), buf.String())
		}
		if id, _ := acc[0]["request_id"].(string); !lgReqID.MatchString(id) {
			t.Errorf("request_id = %v", acc[0]["request_id"])
		}
	})

	t.Run("L5/本文の途中で読めなくなる", func(t *testing.T) {
		e, buf := lgEnv(t)
		req := httptest.NewRequest("POST", "/api/auth/register", &lgBrokenBody{})
		req.Header.Set("Content-Type", "application/json")
		buf.Reset()
		e.h.ServeHTTP(httptest.NewRecorder(), req)
		acc := lgAccess(lgLines(t, buf))
		if len(acc) != 1 {
			t.Fatalf("アクセスログが %d 行（期待 1 行）。出力: %s", len(acc), buf.String())
		}
		if acc[0]["method"] != "POST" || acc[0]["path"] != "/api/auth/register" {
			t.Errorf("method/path = %v %v", acc[0]["method"], acc[0]["path"])
		}
	})

	t.Run("L5/本物の接続を途中で切る", func(t *testing.T) {
		e, buf := lgEnv(t)
		srv := httptest.NewUnstartedServer(e.h)
		// サーバー側で接続が閉じられた合図。handler は接続と同じ goroutine で動き、閉じるのは handler が
		// 戻ったあとなので、この合図のあとにこのリクエストの行がさらに出ることはない（固定の時間で待たない）
		closed := make(chan struct{})
		var closeOnce sync.Once
		srv.Config.ConnState = func(_ net.Conn, s http.ConnState) {
			if s == http.StateClosed {
				closeOnce.Do(func() { close(closed) })
			}
		}
		srv.Start()
		defer srv.Close()
		conn, err := net.Dial("tcp", srv.Listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		buf.Reset()
		// 本文を 100 バイトと約束して、少しだけ送って切る
		_, _ = conn.Write([]byte("POST /api/auth/register HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{\"email\""))
		_ = conn.Close()

		// サーバーが切断に気づいて接続を閉じるのを待つ（最長 3 秒）
		select {
		case <-closed:
		case <-time.After(3 * time.Second):
			t.Fatal("サーバーが接続を閉じない")
		}
		if n := len(lgAccess(lgLines(t, buf))); n != 1 {
			t.Errorf("切断されたリクエストのアクセスログが %d 行（期待 1 行）。出力: %s", n, buf.String())
		}
	})
}

func TestLog_L6_Concurrent100(t *testing.T) {
	e, buf := lgEnv(t)
	e.signup(t, 1)
	buf.Reset()
	const n = 100
	recs := runConcurrent(n, func(i int) *httptest.ResponseRecorder {
		return e.call("GET", "/api/recipes", nil, "")
	})
	for _, r := range recs {
		assertStatus(t, r, 200)
	}

	// Write 1 回 = ちょうど 1 行（途中で混ざらない）
	for i, w := range buf.Writes() {
		if strings.Count(w, "\n") != 1 || !strings.HasSuffix(w, "\n") {
			t.Fatalf("%d 回目の書き込みが 1 行になっていない: %q", i, w)
		}
	}
	acc := lgAccess(lgLines(t, buf))
	if len(acc) != n {
		t.Fatalf("アクセスログが %d 行（期待 %d 行）", len(acc), n)
	}
	seen := map[string]bool{}
	for _, l := range acc {
		id, _ := l["request_id"].(string)
		if !lgReqID.MatchString(id) {
			t.Errorf("request_id = %v", l["request_id"])
		}
		if seen[id] {
			t.Errorf("request_id %q が重なった", id)
		}
		seen[id] = true
	}
}

func TestLog_L7_UserIDOnlyWhenLoggedIn(t *testing.T) {
	e, buf := lgEnv(t)
	s := e.signup(t, 1)

	t.Run("L7/札つきの me", func(t *testing.T) {
		_, line := lgDo(t, e, buf, "GET", "/api/auth/me", nil, s.access)
		if got, ok := line["user_id"].(float64); !ok || int64(got) != s.id {
			t.Errorf("user_id = %v（%T）、期待 数字の %d", line["user_id"], line["user_id"], s.id)
		}
	})
	t.Run("L7/札つきの投稿", func(t *testing.T) {
		rec, line := lgDo(t, e, buf, "POST", "/api/recipes", validRecipe(), s.access)
		assertStatus(t, rec, 201)
		if got, ok := line["user_id"].(float64); !ok || int64(got) != s.id {
			t.Errorf("user_id = %v、期待 %d", line["user_id"], s.id)
		}
	})
	t.Run("L7/札なし", func(t *testing.T) {
		_, line := lgDo(t, e, buf, "GET", "/api/auth/me", nil, "")
		if _, has := line["user_id"]; has {
			t.Errorf("札なしの行に user_id がある: %v", line["user_id"])
		}
	})
	t.Run("L7/札の読みちがい", func(t *testing.T) {
		_, line := lgDo(t, e, buf, "GET", "/api/auth/me", nil, s.access+"x")
		if _, has := line["user_id"]; has {
			t.Errorf("札が通らない行に user_id がある: %v", line["user_id"])
		}
	})
	t.Run("L7/ログイン失敗", func(t *testing.T) {
		_, line := lgDo(t, e, buf, "POST", "/api/auth/login", map[string]any{"email": s.email, "password": "wrong-pass1"}, "")
		if _, has := line["user_id"]; has {
			t.Errorf("ログイン失敗の行に user_id がある: %v", line["user_id"])
		}
	})
	t.Run("L7/ログアウトしたあとの札", func(t *testing.T) {
		s2 := e.signup(t, 2)
		assertStatus(t, e.logout(s2.access, s2.refresh), 204)
		_, line := lgDo(t, e, buf, "GET", "/api/auth/me", nil, s2.access)
		if _, has := line["user_id"]; has {
			t.Errorf("使えなくなった札の行に user_id がある: %v", line["user_id"])
		}
	})
}

// ---------------------------------------------------------------------------
// 2.2 request_id（R）
// ---------------------------------------------------------------------------

func TestLog_R1_HeaderMatchesLog(t *testing.T) {
	e, buf := lgEnv(t)
	s := e.signup(t, 1)
	cases := []struct {
		name, method, target string
		body                 any
		token                string
	}{
		{"R1/成功", "GET", "/api/recipes", nil, ""},
		{"R1/失敗（401）", "GET", "/api/auth/me", nil, ""},
		{"R1/札つき", "GET", "/api/auth/me", nil, s.access},
		{"R1/404", "GET", "/no-such-path", nil, ""},
		{"R1/405", "GET", "/api/auth/login", nil, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec, line := lgDo(t, e, buf, c.method, c.target, c.body, c.token)
			h := rec.Header().Get("X-Request-Id")
			if h == "" {
				t.Fatalf("返事のヘッダー X-Request-Id がない")
			}
			if h != line["request_id"] {
				t.Errorf("ヘッダー %q とログの request_id %v がちがう", h, line["request_id"])
			}
		})
	}
	t.Run("R1/500", func(t *testing.T) {
		_ = e.store.DB().Close()
		rec, line := lgDo(t, e, buf, "GET", "/api/recipes", nil, "")
		assertStatus(t, rec, 500)
		if h := rec.Header().Get("X-Request-Id"); h == "" || h != line["request_id"] {
			t.Errorf("ヘッダー %q とログの request_id %v がちがう", h, line["request_id"])
		}
	})
}

func TestLog_R2_ClientRequestIDIsNotTrusted(t *testing.T) {
	for _, sent := range []string{"attacker", "0123456789abcdef"} { // 後者は形が正しい 16 進 16 文字（それでも使わない）
		t.Run("R2/"+sent, func(t *testing.T) {
			e, buf := lgEnv(t)
			rec, line := lgDo(t, e, buf, "GET", "/api/recipes", nil, "", "X-Request-Id", sent)
			got := rec.Header().Get("X-Request-Id")
			if got == sent {
				t.Errorf("クライアントの X-Request-Id %q を返事にそのまま使った", sent)
			}
			if !lgReqID.MatchString(got) {
				t.Errorf("返事の X-Request-Id = %q、サーバーが作った 16 進 16 文字のはず", got)
			}
			if line["request_id"] == sent {
				t.Errorf("クライアントの値 %q をログの request_id に使った", sent)
			}
			if got != line["request_id"] {
				t.Errorf("ヘッダー %q とログの request_id %v がちがう", got, line["request_id"])
			}
			lgNoLeak(t, buf, sent) // ログのどこにも出ない
		})
	}
}

func TestLog_R3_DifferentIDEachTime(t *testing.T) {
	e, buf := lgEnv(t)
	rec1, l1 := lgDo(t, e, buf, "GET", "/api/recipes", nil, "")
	rec2, l2 := lgDo(t, e, buf, "GET", "/api/recipes", nil, "")
	if l1["request_id"] == l2["request_id"] {
		t.Errorf("同じ内容の 2 回で request_id が同じ: %v", l1["request_id"])
	}
	if rec1.Header().Get("X-Request-Id") == rec2.Header().Get("X-Request-Id") {
		t.Errorf("同じ内容の 2 回で返事の X-Request-Id が同じ")
	}
}

// ---------------------------------------------------------------------------
// 2.3 出してはいけないもの（S）
// ---------------------------------------------------------------------------

func TestLog_S1_AuthValuesNeverLogged(t *testing.T) {
	e, buf := lgEnv(t)
	reg := withOver(defaultReg(1), map[string]any{"email": lgMarkEmail, "password": lgMarkPw})
	buf.Reset()

	var tokens []string
	assertStatus(t, e.register(reg), 201)               // 登録の成功
	lm := okMap(t, e.login(lgMarkEmail, lgMarkPw), 200) // ログインの成功
	for _, k := range []string{"accessToken", "refreshToken"} {
		if s, _ := lm[k].(string); s != "" {
			tokens = append(tokens, lgTokenParts(s)...)
		}
	}
	e.register(reg)                                                                                                  // 重なり（409）
	e.register(withOver(defaultReg(2), map[string]any{"email": lgMarkEmail, "password": lgMarkPw, "username": "!"})) // 形の誤り（400）
	e.register(withOver(defaultReg(3), map[string]any{"email": lgMarkEmail, "password": "ab1"}))                     // パスワードが短い（400）
	for i := 0; i < 5; i++ {
		e.login(lgMarkEmail, "Wrong-"+lgMarkPw) // パスワードまちがい（401）。5 回でロック
	}
	e.login(lgMarkEmail, lgMarkPw)                    // ロック中（429）
	e.login("nobody-"+lgMarkEmail, "Wrong-"+lgMarkPw) // 登録されていないメール

	t.Run("S1/ログ全体", func(t *testing.T) {
		lines := lgLines(t, buf) // 全行が JSON であることも確かめる
		if len(lgAccess(lines)) < 10 {
			t.Errorf("アクセスログが少なすぎる（%d 行）", len(lgAccess(lines)))
		}
		lgNoLeak(t, buf, append([]string{lgMarkPw, lgMarkEmail, "Wrong-" + lgMarkPw}, tokens...)...)
	})
}

func TestLog_S2_TokensNeverLogged(t *testing.T) {
	e, buf := lgEnv(t)
	s := e.signup(t, 1)
	buf.Reset()

	id := asInt(e.mustRecipe(t, s.access, validRecipe())["id"]) // 投稿
	e.putRecipe(s.access, id, editBody(1, nil))                 // 編集
	e.me(s.access)
	// 札の読みちがい：改ざん・alg=none・別の鍵
	e.me(s.access + "x")
	e.me(signJWT("none", "", map[string]any{"typ": "JWT"}, map[string]any{"sub": "1", "jti": "x", "exp": 9999999999}))
	badTok := signJWT("HS256", "another-key-another-key-another-key", map[string]any{"typ": "JWT"}, map[string]any{"sub": "1", "jti": "y", "exp": 9999999999})
	e.me(badTok)
	e.refresh(s.refresh)
	e.refresh("not-a-real-refresh-token")
	e.deleteRecipe(s.access, id) // 削除
	e.logout(s.access, s.refresh)
	e.me(s.access) // ログアウト後の札

	lines := lgLines(t, buf)
	if len(lgAccess(lines)) < 8 {
		t.Errorf("アクセスログが少なすぎる（%d 行）", len(lgAccess(lines)))
	}
	var marks []string
	for _, tok := range []string{s.access, s.refresh, badTok, "not-a-real-refresh-token"} {
		marks = append(marks, lgTokenParts(tok)...)
	}
	lgNoLeak(t, buf, marks...)
}

func TestLog_S3_PanicLogsNoBodyAndNoPanicValue(t *testing.T) {
	e, pc, buf := lgPanicEnv(t)
	buf.Reset()
	pc.armed.Store(true)

	// 登録は作成日時で時計を使うので panic する。本文に目印のメールとパスワードを入れる
	reg := withOver(defaultReg(1), map[string]any{"email": lgMarkEmail, "password": lgMarkPw})
	rec := lgSafe(t, func() *httptest.ResponseRecorder { return e.register(reg) })
	assertStatus(t, rec, 500)

	lines := lgLines(t, buf)
	if len(lgAccess(lines)) != 1 {
		t.Errorf("アクセスログが %d 行（期待 1 行）", len(lgAccess(lines)))
	}
	if len(lgOthers(lines)) == 0 {
		t.Errorf("エラーの行が出ていない。出力: %s", buf.String())
	}
	// 本文の中身も、panic の値そのものも出さない（panic は種類だけ）
	lgNoLeak(t, buf, lgMarkEmail, lgMarkPw, lgPanicVal)
}

func TestLog_S4_QueryStringNeverLogged(t *testing.T) {
	e, buf := lgEnv(t)
	cases := []struct {
		name, target string
		status       int
		path         string
	}{
		{"S4/一覧", "/api/recipes?token=" + lgMarkQuery + "&sort=created", 200, "/api/recipes"},
		{"S4/不正な before（400）", "/api/recipes?before=" + lgMarkQuery, 400, "/api/recipes"},
		{"S4/404", "/wp-login.php?token=" + lgMarkQuery, 404, "/wp-login.php"},
		{"S4/詳細", "/api/recipes/12?token=" + lgMarkQuery, 404, "/api/recipes/12"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec, line := lgDo(t, e, buf, "GET", c.target, nil, "")
			assertStatus(t, rec, c.status)
			if line["path"] != c.path {
				t.Errorf("path = %v、期待 %q（? 以降を含まない）", line["path"], c.path)
			}
			lgNoLeak(t, buf, lgMarkQuery, "?")
		})
	}
}

func TestLog_S5_DBFailureLogsErrorButNotSentValues(t *testing.T) {
	e, buf := lgEnv(t)
	_ = e.store.DB().Close() // DB の不調
	buf.Reset()

	reg := withOver(defaultReg(1), map[string]any{"email": lgMarkEmail, "password": lgMarkPw})
	rec := e.register(reg)
	assertStatus(t, rec, 500)
	rec2 := e.login(lgMarkEmail, lgMarkPw)
	assertStatus(t, rec2, 500)

	lines := lgLines(t, buf)
	if len(lgAccess(lines)) != 2 {
		t.Errorf("アクセスログが %d 行（期待 2 行）", len(lgAccess(lines)))
	}
	// エラーの内容は出る：request_id・time・level・msg 以外のフィールド（エラーの内容）を持つ行がある
	std := map[string]bool{"time": true, "level": true, "msg": true, "request_id": true}
	hasDetail := false
	for _, o := range lgOthers(lines) {
		for k := range o {
			if !std[k] {
				hasDetail = true
			}
		}
	}
	if !hasDetail {
		t.Errorf("エラーの内容を持つ行がない。出力: %s", buf.String())
	}
	lgNoLeak(t, buf, lgMarkEmail, lgMarkPw)
}

func TestLog_S6_AuthorizationHeaderAndBodyBytesNeverLogged(t *testing.T) {
	e, buf := lgEnv(t)
	buf.Reset()

	// 本文のバイト：壊れた JSON・正しい JSON・64KB を超える本文・JSON でない形
	e.call("POST", "/api/auth/register", `{"email":"`+lgMarkBody, "")
	e.call("POST", "/api/auth/login", map[string]any{"email": "a@example.com", "password": lgMarkBody + "1"}, "")
	e.call("POST", "/api/auth/register", `{"email":"`+lgMarkBody+`","pad":"`+strings.Repeat("x", 70*1024)+`"}`, "")
	e.call("POST", "/api/auth/register", lgMarkBody, "", "Content-Type", "text/plain")
	e.call("POST", "/api/recipes", map[string]any{"title": lgMarkBody}, "")
	// Authorization ヘッダー：札の形でないもの・別の方式
	e.call("GET", "/api/auth/me", nil, lgMarkHdr)
	e.call("GET", "/api/auth/me", nil, "", "Authorization", "Basic "+lgMarkHdr)
	e.call("GET", "/api/recipes", nil, "", "Authorization", lgMarkHdr)

	if n := len(lgAccess(lgLines(t, buf))); n != 8 {
		t.Errorf("アクセスログが %d 行（期待 8 行）", n)
	}
	lgNoLeak(t, buf, lgMarkBody, lgMarkHdr)
}

// ---------------------------------------------------------------------------
// 2.4 path の扱い（P）
// ---------------------------------------------------------------------------

func TestLog_P1_RecipePathAndRoute(t *testing.T) {
	e, buf := lgEnv(t)
	s := e.signup(t, 1)
	realID := asInt(e.mustRecipe(t, s.access, validRecipe())["id"])
	for _, target := range []string{"/api/recipes/12", rid(realID)} {
		t.Run("P1"+target, func(t *testing.T) {
			_, line := lgDo(t, e, buf, "GET", target, nil, "")
			if line["path"] != target {
				t.Errorf("path = %v、期待 %q", line["path"], target)
			}
			if line["route"] != "/api/recipes/{id}" {
				t.Errorf("route = %v、期待 /api/recipes/{id}", line["route"])
			}
		})
	}
	t.Run("P1/PUT・DELETE も同じ型", func(t *testing.T) {
		for _, m := range []string{"PUT", "DELETE"} {
			_, line := lgDo(t, e, buf, m, rid(realID), editBody(1, nil), s.access)
			if line["route"] != "/api/recipes/{id}" {
				t.Errorf("%s の route = %v", m, line["route"])
			}
		}
	})
}

func TestLog_P2_UnmatchedRoute(t *testing.T) {
	e, buf := lgEnv(t)
	rec, line := lgDo(t, e, buf, "GET", "/wp-login.php", nil, "")
	assertStatus(t, rec, 404)
	lgCheckAccess(t, line, "GET", 404)
	if line["path"] != "/wp-login.php" {
		t.Errorf("path = %v、期待 /wp-login.php（そのまま）", line["path"])
	}
	if line["route"] != "unmatched" {
		t.Errorf("route = %v、期待 \"unmatched\"", line["route"])
	}
}

func TestLog_P3_LongPathIsCut(t *testing.T) {
	e, buf := lgEnv(t)
	t.Run("P3/ASCII 1000 文字", func(t *testing.T) {
		long := "/" + strings.Repeat("a", 999) // 全体で 1000 文字
		rec, line := lgDo(t, e, buf, "GET", long, nil, "")
		assertStatus(t, rec, 404)
		got, _ := line["path"].(string)
		if got != long[:200] {
			t.Errorf("path が先頭 200 文字になっていない（長さ %d）", len(got))
		}
		if line["route"] != "unmatched" {
			t.Errorf("route = %v", line["route"])
		}
		if n := len(lgLines(t, buf)); n != 1 {
			t.Errorf("1 行の JSON のはずが %d 行", n)
		}
	})
	t.Run("P3/日本語 300 文字（文字の途中で切らない）", func(t *testing.T) {
		long := "/" + strings.Repeat("あ", 299)
		_, line := lgDo(t, e, buf, "GET", "/"+url.PathEscape(strings.Repeat("あ", 299)), nil, "")
		got, _ := line["path"].(string)
		if !utf8.ValidString(got) {
			t.Errorf("path の切れ目で文字が壊れた: %q", got)
		}
		if utf8.RuneCountInString(got) != 200 {
			t.Errorf("path は 200 文字のはずが %d 文字", utf8.RuneCountInString(got))
		}
		if !strings.HasPrefix(long, got) {
			t.Errorf("path が元の道の先頭になっていない")
		}
	})
}

func TestLog_P4_HostilePathStaysOneLine(t *testing.T) {
	e, buf := lgEnv(t)
	targets := []string{
		"/a%0A%7B%22msg%22%3A%22request%22%2C%22status%22%3A200%7D", // 改行＋偽のアクセスログ
		"/a%0D%0Aline2",
		"/q%22uote",
		"/ctl%01%02%1F%7Fx",
		"/nul%00x",
		"/back%5Cslash",
		"/uni%E2%80%A8sep%E2%80%A9",
		"/bad%FF%FEutf8",
		"/trunc%E3%81",
	}
	for _, target := range targets {
		t.Run("P4"+target, func(t *testing.T) {
			rec := lgSafe(t, func() *httptest.ResponseRecorder {
				buf.Reset()
				return e.call("GET", target, nil, "")
			})
			if rec.Code == 0 {
				t.Fatalf("返事がない")
			}
			raw := buf.String()
			// 1 件 = 1 行。本文の改行が本物の改行として出ない
			if strings.Count(raw, "\n") != 1 || !strings.HasSuffix(raw, "\n") {
				t.Fatalf("ログが 1 行になっていない: %q", raw)
			}
			lines := lgParse(t, raw)
			acc := lgAccess(lines)
			if len(lines) != 1 || len(acc) != 1 {
				t.Fatalf("偽の行ができた疑い。行 %d・アクセスログ %d。出力: %q", len(lines), len(acc), raw)
			}
			// UTF-8 として読める道は、デコードした値がそのまま path に入る
			if want, err := url.PathUnescape(strings.SplitN(target, "?", 2)[0]); err == nil && utf8.ValidString(want) {
				if acc[0]["path"] != want {
					t.Errorf("path = %q、期待 %q", acc[0]["path"], want)
				}
			}
			if _, ok := acc[0]["status"].(float64); !ok {
				t.Errorf("status が入っていない")
			}
		})
	}
}

// ---------------------------------------------------------------------------
// 2.5 置きかえ（M）と契約（setupLogging・logOutput）
// ---------------------------------------------------------------------------

// lgSwapStderr は、標準エラーを一時ファイルに差しかえ、あとで中身を読めるようにする。
func lgSwapStderr(t *testing.T) (read func() string) {
	t.Helper()
	f, err := os.Create(filepath.Join(t.TempDir(), "stderr.txt"))
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stderr
	os.Stderr = f
	t.Cleanup(func() {
		os.Stderr = old
		_ = f.Close()
	})
	return func() string {
		b, _ := os.ReadFile(f.Name())
		return string(b)
	}
}

// lgCheckEveryLine は、全部の行が level と msg を持つ JSON であることを確かめる。
func lgCheckEveryLine(t *testing.T, lines []map[string]any) {
	t.Helper()
	for i, m := range lines {
		if s, _ := m["level"].(string); s == "" {
			t.Errorf("%d 行目に level がない: %v", i+1, m)
		}
		if s, _ := m["msg"].(string); s == "" {
			t.Errorf("%d 行目に msg がない: %v", i+1, m)
		}
	}
}

func lgHasLevel(lines []map[string]any, levels ...string) bool {
	for _, m := range lines {
		for _, lv := range levels {
			if m["level"] == lv {
				return true
			}
		}
	}
	return false
}

func lgOpenStore(t *testing.T, name string) *Store {
	t.Helper()
	store, err := OpenStore(fileDSN(filepath.Join(t.TempDir(), name)))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

// lgRunAndStop は、runServer を動かして、1 回つないでから止める合図を送り、終わるのを待つ。
func lgRunAndStop(t *testing.T, store *Store, handler http.Handler, ln net.Listener) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- runServer(ctx, &http.Server{Handler: handler}, ln, store, newFakeClock(), 2*time.Second)
	}()
	// 待ち受けが始まるまで、つながるのを待つ
	connected := false
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if resp, err := http.Get("http://" + ln.Addr().String() + "/"); err == nil {
			_ = resp.Body.Close()
			connected = true
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !connected {
		// つながらないまま止めると、起動の行が出る前に止めてしまい、後の検査が意味を失う
		t.Fatal("3 秒待っても待ち受けにつながらない")
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("runServer が止まらない")
	}
}

// lgCloseFailStop は、Close が失敗する Store で runServer を動かして止め、出た行を返す。
// runServer がエラー（DB を閉じられない）を返すことも確かめる。
func lgCloseFailStop(t *testing.T, buf *lgBuf) []map[string]any {
	t.Helper()
	store := lgOpenStore(t, "closefail.db")
	store.closeHook = func() error { return errors.New("close failed (test)") }
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- runServer(ctx, &http.Server{Handler: http.NotFoundHandler()}, ln, store, newFakeClock(), 2*time.Second)
	}()
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Errorf("DB を閉じられないのに runServer がエラーを返さない")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("runServer が止まらない")
	}
	return lgLines(t, buf)
}

func TestLog_M1_LifecycleLinesAreJSONOnStdout(t *testing.T) {
	t.Run("M1/起動と止める合図", func(t *testing.T) {
		buf := lgCapture(t)
		readStderr := lgSwapStderr(t)
		store := lgOpenStore(t, "m1.db")
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		lgRunAndStop(t, store, http.NotFoundHandler(), ln)

		lines := lgLines(t, buf)
		if len(lines) < 2 {
			t.Fatalf("起動と止める合図の行が足りない（%d 行）。出力: %s", len(lines), buf.String())
		}
		lgCheckEveryLine(t, lines)
		// 起動の行に待ち受けの場所（アドレス）が入る
		addr := ln.Addr().String()
		found := false
		for _, m := range lines {
			if b, _ := json.Marshal(m); strings.Contains(string(b), addr) {
				found = true
			}
		}
		if !found {
			t.Errorf("待ち受けの場所 %s がどの行にもない。出力: %s", addr, buf.String())
		}
		for _, m := range lines {
			if m["msg"] == "request" {
				t.Errorf("アクセスログではない行の msg が \"request\": %v", m)
			}
		}
		if s := readStderr(); s != "" {
			t.Errorf("標準エラーに出ている: %q", s)
		}
	})

	t.Run("M1/掃除の失敗", func(t *testing.T) {
		buf := lgCapture(t)
		store := lgOpenStore(t, "m1c.db")
		// 掃除が触る表を消して、起動時の掃除を失敗させる
		if _, err := store.DB().Exec("DROP TABLE revoked_tokens"); err != nil {
			t.Fatal(err)
		}
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		lgRunAndStop(t, store, http.NotFoundHandler(), ln)
		lines := lgLines(t, buf)
		lgCheckEveryLine(t, lines)
		if !lgHasLevel(lines, "WARN", "ERROR") {
			t.Errorf("掃除の失敗が WARN／ERROR の行で出ていない。出力: %s", buf.String())
		}
	})

	t.Run("M1/待ちきれない停止", func(t *testing.T) {
		buf := lgCapture(t)
		readStderr := lgSwapStderr(t)
		store := lgOpenStore(t, "m1g.db")
		started := make(chan struct{})
		release := make(chan struct{})
		defer close(release)
		handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			close(started)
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
		go func() { _, _ = http.Get("http://" + ln.Addr().String() + "/") }()
		<-started
		cancel()
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Fatal("runServer が終わらない")
		}
		lines := lgLines(t, buf)
		lgCheckEveryLine(t, lines)
		if !lgHasLevel(lines, "WARN", "ERROR") {
			t.Errorf("待ちきれない停止が WARN／ERROR の行で出ていない。出力: %s", buf.String())
		}
		if s := readStderr(); s != "" {
			t.Errorf("標準エラーに出ている: %q", s)
		}
	})

	t.Run("M1/起動の失敗（ポートが使われている）", func(t *testing.T) {
		buf := &lgBuf{}
		oldOut, oldDef := logOutput, slog.Default()
		logOutput = buf
		t.Cleanup(func() { logOutput = oldOut; slog.SetDefault(oldDef) })
		readStderr := lgSwapStderr(t)

		t.Setenv("COOKSHARE_DB", filepath.Join(t.TempDir(), "m1p.db"))
		t.Setenv("JWT_SECRET", testJWTSecret)
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer ln.Close()
		t.Setenv("COOKSHARE_ADDR", ln.Addr().String())
		if code := realMain(); code != 1 {
			t.Errorf("終了コード = %d、期待 1", code)
		}
		lines := lgParse(t, buf.String())
		lgCheckEveryLine(t, lines)
		if !lgHasLevel(lines, "ERROR") {
			t.Errorf("起動の失敗が ERROR の行で出ていない。出力: %s", buf.String())
		}
		if s := readStderr(); s != "" {
			t.Errorf("標準エラーに出ている: %q", s)
		}
	})

	t.Run("M1/DB を閉じられない", func(t *testing.T) {
		// sql.DB の Close を確実に失敗させる方法がないので、Store のテスト用の足場（closeHook）で失敗させる
		buf := lgCapture(t)
		readStderr := lgSwapStderr(t)
		lines := lgCloseFailStop(t, buf)
		lgCheckEveryLine(t, lines)
		if !lgHasLevel(lines, "WARN", "ERROR") {
			t.Errorf("DB を閉じられないことが WARN／ERROR の行で出ていない。出力: %s", buf.String())
		}
		if s := readStderr(); s != "" {
			t.Errorf("標準エラーに出ている: %q", s)
		}
	})
}

// 返事の書き出しが失敗する ResponseWriter
type lgFailWriter struct{ h http.Header }

func (w *lgFailWriter) Header() http.Header       { return w.h }
func (w *lgFailWriter) WriteHeader(int)           {}
func (w *lgFailWriter) Write([]byte) (int, error) { return 0, errors.New("write: broken pipe") }

func TestLog_M1_WriteFailureLogsWithSameRequestID(t *testing.T) {
	e, buf := lgEnv(t)
	fw := &lgFailWriter{h: http.Header{}}
	buf.Reset()
	e.h.ServeHTTP(fw, httptest.NewRequest("GET", "/api/recipes", nil))

	lines := lgLines(t, buf)
	lgCheckEveryLine(t, lines)
	acc := lgAccess(lines)
	if len(acc) != 1 {
		t.Fatalf("アクセスログが %d 行（期待 1 行）。出力: %s", len(acc), buf.String())
	}
	found := false
	for _, o := range lgOthers(lines) {
		if (o["level"] == "WARN" || o["level"] == "ERROR") && o["request_id"] == acc[0]["request_id"] {
			found = true
		}
	}
	if !found {
		t.Errorf("書き出しの失敗が、同じ request_id の WARN／ERROR の行で出ていない。出力: %s", buf.String())
	}
}

func TestLog_M2_NoStdLogCallsInSource(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	// log.Print / Printf / Println と、同じ仲間（Fatal・Panic）。slog. は含まない（\b で区切る）
	// 標準エラーへの直書き（fmt.Fprint* の os.Stderr）と、別の出力先の log（log.New）も、同じく slog を通らないので拾う
	re := regexp.MustCompile(`\blog\.(Print|Printf|Println|Fatal|Fatalf|Fatalln|Panic|Panicf|Panicln|New)\(|\bfmt\.Fprint(f|ln)?\(\s*os\.Stderr`)
	checked := 0
	for _, ent := range entries {
		name := ent.Name()
		if ent.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		checked++
		src, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		for i, ln := range strings.Split(string(src), "\n") {
			if strings.HasPrefix(strings.TrimSpace(ln), "//") {
				continue // コメントは対象外
			}
			if re.MatchString(ln) {
				t.Errorf("%s:%d に標準 log の呼び出しが残っている: %s", name, i+1, strings.TrimSpace(ln))
			}
		}
	}
	if checked == 0 {
		t.Fatal("検査するソースが 1 つも見つからない（実行場所がちがう？）")
	}
}

func TestLog_M3_ShortSecretLogsErrorAndExits1(t *testing.T) {
	buf := &lgBuf{}
	oldOut, oldDef := logOutput, slog.Default()
	logOutput = buf
	t.Cleanup(func() { logOutput = oldOut; slog.SetDefault(oldDef) })
	readStderr := lgSwapStderr(t)

	const shortSecret = "Kshort-mark-1"
	t.Setenv("COOKSHARE_DB", filepath.Join(t.TempDir(), "m3.db"))
	t.Setenv("JWT_SECRET", shortSecret)
	if code := realMain(); code != 1 {
		t.Errorf("終了コード = %d、期待 1", code)
	}
	lines := lgParse(t, buf.String())
	if len(lines) != 1 {
		t.Fatalf("ログが %d 行（期待 ERROR の 1 行）。出力: %s", len(lines), buf.String())
	}
	if lines[0]["level"] != "ERROR" {
		t.Errorf("level = %v、期待 ERROR", lines[0]["level"])
	}
	if s, _ := lines[0]["msg"].(string); s == "" || s == "request" {
		t.Errorf("msg = %v", lines[0]["msg"])
	}
	// 鍵の値は出さない（標準エラーにも出ない）
	if strings.Contains(buf.String(), shortSecret) {
		t.Errorf("JWT_SECRET の値がログに出ている: %s", buf.String())
	}
	if s := readStderr(); s != "" {
		t.Errorf("標準エラーに出ている: %q", s)
	}
}

// 契約：setupLogging(w) は、JSON の handler を作って slog.Default にする
func TestLog_Contract_SetupLoggingWritesJSONToGivenWriter(t *testing.T) {
	buf := &lgBuf{}
	old := slog.Default()
	t.Cleanup(func() { slog.SetDefault(old) })
	setupLogging(buf)
	slog.Info("contract-check", "k", 1)
	slog.Error("contract-error", "k", "v")
	lines := lgParse(t, buf.String())
	if len(lines) != 2 {
		t.Fatalf("行数 = %d、期待 2。出力: %s", len(lines), buf.String())
	}
	if lines[0]["level"] != "INFO" || lines[1]["level"] != "ERROR" {
		t.Errorf("level = %v / %v", lines[0]["level"], lines[1]["level"])
	}
	if lines[0]["msg"] != "contract-check" || lines[0]["k"] != float64(1) {
		t.Errorf("msg・フィールドが JSON に入っていない: %v", lines[0])
	}
	if _, ok := lines[0]["time"].(string); !ok {
		t.Errorf("time がない")
	}
	// setupLogging の後に作った NewHandler が、差しかえ後の Default を使う（呼ばれた時点で取る）
	buf.Reset()
	e := newTestEnv(t)
	rec := e.call("GET", "/api/recipes", nil, "")
	assertStatus(t, rec, 200)
	if n := len(lgAccess(lgParse(t, buf.String()))); n != 1 {
		t.Errorf("setupLogging 後のアクセスログが %d 行（期待 1 行）", n)
	}
}
