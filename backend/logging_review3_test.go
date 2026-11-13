package main

// 構造化ログの 3 回目のレビューで見つかった抜け（X10・X11・X12）の「落ちるテスト」。
// 決まりは docs/scenarios-logging.md の 2.6 節（X10〜X12）と 2.8 節（契約と補足）。
// logging_test.go・logging_review_test.go・logging_review2_test.go の道具を再利用する。
//
// 守っていること：
//   - ログの文（msg）は比べない。JSON のフィールド名と値だけ比べる。
//   - slog.SetDefault は lgCapture が t.Cleanup で戻す。t.Parallel() は使わない。
//   - 待ちは「条件が成り立つまで短い間隔で確かめる（上限つき）」か「合図（チャネル）」。固定の sleep では当てない。

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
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
// X10：next 自身が http.ErrAbortHandler を投げる（わざと接続を切る）
// ---------------------------------------------------------------------------

func TestLog3_X10_HandlerAbortIsWarnAndNotPanic(t *testing.T) {
	// 書き出し前と書き出し後の 2 通り。どちらも「panic ではない」ので、500 の JSON を足さず、ERROR も出さない
	cases := []struct {
		name       string
		next       http.HandlerFunc
		wantWrites int
		// アクセスログの status：何も書かずに切ったときは、相手に何も送っていないので 0（200 と書くと事実とちがう）。
		// 書き出し済みなら、書き出した状態番号のまま
		wantStatus float64
	}{
		{
			name: "X10/1 何も書かずに ErrAbortHandler",
			next: func(w http.ResponseWriter, r *http.Request) {
				panic(http.ErrAbortHandler)
			},
			wantWrites: 0,
			wantStatus: 0,
		},
		{
			name: "X10/2 本文を書いたあとに ErrAbortHandler",
			next: func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(200)
				_, _ = w.Write([]byte(`{"items":[`))
				panic(http.ErrAbortHandler)
			},
			wantWrites: 1,
			wantStatus: 200,
		},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			buf := lgCapture(t)
			h := withAccessLog(slog.Default(), c.next)
			rec := &lgx2Recorder{}
			leaked := lgxServe(h, rec, httptest.NewRequest("GET", "/x", nil))

			// 漏れる値は http.ErrAbortHandler そのもの（net/http が静かに接続を切る）
			if leaked != http.ErrAbortHandler {
				t.Errorf("漏れた値 = %v（%T）、期待 http.ErrAbortHandler そのもの", leaked, leaked)
			}
			// 500 の JSON を足さない（Write は next がした分だけ）
			status, writes := rec.snapshot()
			if len(writes) != c.wantWrites {
				t.Errorf("Write が %d 回（期待 %d 回。500 の JSON を足した疑い）。中身: %q", len(writes), c.wantWrites, writes)
			}
			if strings.Contains(strings.Join(writes, ""), "server_error") {
				t.Errorf("エラーの JSON が足された: %q", writes)
			}
			if c.wantWrites == 0 && status == 500 {
				t.Errorf("状態番号 = 500。何も書いていないのに 500 を送った")
			}

			lines, acc := lgx2Access(t, buf)
			if acc["level"] != "WARN" {
				t.Errorf("level = %v、期待 WARN", acc["level"])
			}
			if acc["status"] != c.wantStatus {
				t.Errorf("status = %v、期待 %v", acc["status"], c.wantStatus)
			}
			if acc["aborted"] != true {
				t.Errorf("aborted = %v、期待 true", acc["aborted"])
			}
			if _, has := acc["panic"]; has {
				t.Errorf("panic の項目が付いている（panic ではない）: %v", acc["panic"])
			}
			// stack つきのエラー行（level が ERROR の行）は 1 行も出ない
			if lgHasLevel(lines, "ERROR") {
				t.Errorf("ERROR の行が出ている。出力: %s", buf.String())
			}
		})
	}
}

// ---------------------------------------------------------------------------
// X11：つないだだけで何も送らない新しい接続も、in_flight に数える
// ---------------------------------------------------------------------------

// lgx3Stop は、lgx2Stop と同じ流れで、http.Server を呼び出し側が用意できるようにしたもの
// （ConnState で「接続が Shutdown の数え方に入った」合図を取るため）。
func lgx3Stop(t *testing.T, buf *lgBuf, store *Store, ln net.Listener, srv *http.Server, grace time.Duration, afterStart func()) ([]map[string]any, error) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- runServer(ctx, srv, ln, store, newFakeClock(), grace)
	}()
	// 起動の行が出るまで待つ（止める合図が起動より前に届く偶然をなくす）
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

func TestLog3_X11_InFlightCountsNewIdleConnection(t *testing.T) {
	// 強制停止の行から in_flight の値を取り出す（整数で、level が ERROR）
	inFlight := func(t *testing.T, lines []map[string]any) int {
		t.Helper()
		line := lgx2InFlightLine(t, lines)
		if line["level"] != "ERROR" {
			t.Errorf("強制停止の行の level = %v、期待 ERROR", line["level"])
		}
		v, ok := line["in_flight"].(float64)
		if !ok || v != float64(int(v)) {
			t.Fatalf("in_flight = %v（%T）、整数のはず", line["in_flight"], line["in_flight"])
		}
		return int(v)
	}

	t.Run("X11/1 何も送らない新しい接続 1 本：in_flight が 1・戻り値が nil でない", func(t *testing.T) {
		buf := lgCapture(t)
		store := lgOpenStore(t, "x11a.db")
		ln := lgx2Listen(t)

		var newConns atomic.Int32 // net/http が数え始めた新しい接続の数（StateNew になった数）
		srv := &http.Server{
			Handler: http.NotFoundHandler(),
			ConnState: func(_ net.Conn, st http.ConnState) {
				if st == http.StateNew {
					newConns.Add(1)
				}
			},
		}
		var idle net.Conn
		defer func() {
			if idle != nil {
				_ = idle.Close()
			}
		}()
		lines, err := lgx3Stop(t, buf, store, ln, srv, 300*time.Millisecond, func() {
			c, derr := net.Dial("tcp", ln.Addr().String())
			if derr != nil {
				t.Fatal(derr)
			}
			idle = c // つないだだけ。何も送らない
			if !lgxWaitFor(3*time.Second, func() bool { return newConns.Load() >= 1 }) {
				t.Fatal("サーバーが新しい接続を受けない")
			}
		})
		if err == nil {
			t.Errorf("待ちきれない強制停止なのに runServer が nil を返した")
		}
		if got := inFlight(t, lines); got != 1 {
			t.Errorf("in_flight = %d、期待 1（何も送らない新しい接続を数えていない疑い。強制停止なのに 0 は矛盾）", got)
		}
	})

	t.Run("X11/2 止まらない handler 1 本＋何も送らない新しい接続 1 本：in_flight が 2", func(t *testing.T) {
		buf := lgCapture(t)
		store := lgOpenStore(t, "x11b.db")
		ln := lgx2Listen(t)

		started := make(chan struct{}, 1)
		release := make(chan struct{})
		handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case started <- struct{}{}:
			default:
			}
			<-release // 終わらない処理
		})
		var newConns atomic.Int32
		srv := &http.Server{
			Handler: handler,
			ConnState: func(_ net.Conn, st http.ConnState) {
				if st == http.StateNew {
					newConns.Add(1)
				}
			},
		}
		var wg sync.WaitGroup
		defer wg.Wait()
		defer close(release) // 先に release を閉じてから wg を待つ（defer は逆順）
		var idle net.Conn
		defer func() {
			if idle != nil {
				_ = idle.Close()
			}
		}()
		lines, err := lgx3Stop(t, buf, store, ln, srv, 300*time.Millisecond, func() {
			wg.Add(1)
			go func() {
				defer wg.Done()
				c := &http.Client{Transport: &http.Transport{}, Timeout: 10 * time.Second}
				if resp, rerr := c.Get("http://" + ln.Addr().String() + "/"); rerr == nil {
					_ = resp.Body.Close()
				}
			}()
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("リクエストが handler に届かない")
			}
			c, derr := net.Dial("tcp", ln.Addr().String())
			if derr != nil {
				t.Fatal(derr)
			}
			idle = c
			// 処理中の接続 1 本＋何も送らない接続 1 本で、新しい接続が合計 2 本になるのを待つ
			if !lgxWaitFor(3*time.Second, func() bool { return newConns.Load() >= 2 }) {
				t.Fatal("サーバーが 2 本目の接続を受けない")
			}
		})
		if err == nil {
			t.Errorf("待ちきれない強制停止なのに runServer が nil を返した")
		}
		if got := inFlight(t, lines); got != 2 {
			t.Errorf("in_flight = %d、期待 2（処理中 1＋新しい接続 1）", got)
		}
	})
}

// ---------------------------------------------------------------------------
// X12：本物の db.Close() が失敗する Store で、closeHook が失敗を消さない
// ---------------------------------------------------------------------------

var errLgx3RealClose = errors.New("real driver close failed (test)")

// lgx3Connector は、Close が必ず error を返す偽の接続を作る driver.Connector。
type lgx3Connector struct{}

func (lgx3Connector) Connect(context.Context) (driver.Conn, error) { return &lgx3Conn{}, nil }
func (lgx3Connector) Driver() driver.Driver                        { return lgx3Driver{} }

type lgx3Driver struct{}

func (lgx3Driver) Open(string) (driver.Conn, error) { return &lgx3Conn{}, nil }

type lgx3Conn struct{}

func (*lgx3Conn) Prepare(string) (driver.Stmt, error) { return nil, errors.New("not supported") }
func (*lgx3Conn) Close() error                        { return errLgx3RealClose }
func (*lgx3Conn) Begin() (driver.Tx, error)           { return nil, errors.New("not supported") }
func (*lgx3Conn) Ping(context.Context) error          { return nil }

// lgx3FailingStore は、db.Close() が確実に失敗する Store を作る（接続を 1 本、池に残してある）。
func lgx3FailingStore(t *testing.T) *Store {
	t.Helper()
	db := sql.OpenDB(lgx3Connector{})
	if err := db.Ping(); err != nil { // 接続を 1 本作って池へ返す
		t.Fatal(err)
	}
	// 前提：Store を通さない素の db.Close() が、本当に失敗する
	probe := sql.OpenDB(lgx3Connector{})
	if err := probe.Ping(); err != nil {
		t.Fatal(err)
	}
	if err := probe.Close(); err == nil {
		t.Fatal("前提がくずれた：偽のドライバーなのに db.Close() が失敗しない")
	}
	return &Store{db: db}
}

func TestLog3_X12_CloseHookDoesNotMaskRealCloseFailure(t *testing.T) {
	// 本物の失敗が返っているか。包まれていても errors.Is か文字で見つかればよい
	isReal := func(err error) bool {
		return err != nil && (errors.Is(err, errLgx3RealClose) || strings.Contains(err.Error(), errLgx3RealClose.Error()))
	}

	t.Run("X12/1 closeHook が nil：本物の失敗が返る", func(t *testing.T) {
		store := lgx3FailingStore(t)
		if err := store.Close(); !isReal(err) {
			t.Errorf("Close = %v、期待 本物の失敗（%v）", err, errLgx3RealClose)
		}
	})

	t.Run("X12/2 closeHook が nil を返す：本物の失敗を消さない", func(t *testing.T) {
		store := lgx3FailingStore(t)
		store.closeHook = func() error { return nil }
		if err := store.Close(); !isReal(err) {
			t.Errorf("Close = %v、期待 本物の失敗（%v）。hook が nil で上書きして失敗を消した疑い", err, errLgx3RealClose)
		}
	})

	t.Run("X12/3 closeHook が別のエラーを返す：本物の失敗が返る", func(t *testing.T) {
		store := lgx3FailingStore(t)
		store.closeHook = func() error { return errors.New("hook error (test)") }
		err := store.Close()
		if err == nil {
			t.Fatalf("Close が nil を返した")
		}
		if !isReal(err) {
			t.Errorf("Close = %v、期待 本物の失敗（%v）。hook のエラーで本物の失敗を置きかえた疑い", err, errLgx3RealClose)
		}
	})
}
