package main

// 写真の PUT の時間切れを延ばす相手（photo-design.md の 3 節「早い返事」・P25）。
// 延ばすのは「このアプリが署名した札」がある PUT。期限切れ・ログアウト済み・他人でも延ばす。
// 延ばさないと、遅い回線では 401・403・404 の返事が届く前に接続が切れ、画面は「分かりません」を出し続ける。

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

// 札の種類 × 行き先 × メソッドの全部のマス。延ばすときは、読み取りと書き出しを 1 回ずつ。
// 作者があるレシピへ送る PUT だけは、順番が来たところで書き出しをもう 1 回数え直す
func TestPhotoDeadline_Matrix(t *testing.T) {
	e := newPhEnv(t)

	expired := e.signup(t, e.nextUser()).access
	loggedOut := e.signup(t, e.nextUser())
	e.clock.Advance(16 * time.Minute) // ここまでに出した札は、期限切れになる
	o, x := e.relogin(t, e.o), e.relogin(t, e.x)
	loggedOut = e.relogin(t, loggedOut)
	assertStatus(t, e.logout(loggedOut.access, loggedOut.refresh), 204)

	forger := &App{secret: []byte(strings.Repeat("z", 64)), clock: e.clock}
	forged, err := forger.signAccess(1, 1)
	if err != nil {
		t.Fatal(err)
	}
	parts := strings.Split(o.access, ".")
	algNone := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none","typ":"JWT"}`)) + "." + parts[1] + "." + parts[2]
	otherSig := parts[0] + "." + parts[1] + "." + strings.Split(x.access, ".")[2]

	tokens := []struct {
		name, token string
		signed      bool // このアプリが署名した札か
	}{
		{"作者", o.access, true},
		{"他人", x.access, true},
		{"期限切れ", expired, true},
		{"ログアウト済み", loggedOut.access, true},
		{"札なし", "", false},
		{"でたらめ", "garbage.token.value", false},
		{"ほかの鍵の署名", forged, false},
		{"別の札の署名を付けかえた", otherSig, false},
		{"alg が none", algNone, false},
	}
	targets := []struct {
		name   string
		recipe int64
	}{{"あるレシピ", e.r}, {"ないレシピ", 999999}, {"読めない番号", 0}}

	for _, tk := range tokens {
		for _, tg := range targets {
			for _, method := range []string{"PUT", "DELETE", "GET", "POST"} {
				t.Run(tk.name+"／"+tg.name+"／"+method, func(t *testing.T) {
					rec, _, _ := e.serveWithDeadlines(method, tg.recipe, tk.token, nextKey(), phReqOf(phAuto(phTinyJPEG())))
					want := 0
					if method == "PUT" && tk.signed {
						want = 1
					}
					wantWrites := want
					if method == "PUT" && tk.name == "作者" && tg.name == "あるレシピ" {
						wantWrites = 2
					}
					if len(rec.reads) != want || len(rec.writes) != wantWrites {
						t.Errorf("期限を延ばした回数 reads=%d writes=%d、期待 %d・%d（状態番号 %d）", len(rec.reads), len(rec.writes), want, wantWrites, rec.Code)
					}
					if len(rec.writes) == 2 && rec.writes[1].Before(rec.writes[0]) {
						t.Errorf("数え直した書き出しの期限が、前より短い")
					}
				})
			}
		}
	}
}

type phFailingStore struct{ PhotoStore }

func (phFailingStore) Put(context.Context, string, []byte, string) error {
	return errors.New("置き場の失敗（テスト）")
}

// 順番が来たあとの返事は、どの結果でも、書き出しの期限を数え直したあとに書く（延ばす 2 回目が、鍵のすぐあとにある）。
// 成功だけを見ると、数え直しを鍵の中の「保存済み」「断り」より後ろへ動かしても通るので、全部の結果を並べる
func TestPhotoDeadline_EveryReplyAfterLockRecountsWriteDeadline(t *testing.T) {
	good := func() phReq { return phReqOf(phAuto(phTinyJPEG())) }
	cases := []struct {
		name   string
		setup  func(t *testing.T, e *phEnv)
		req    func() phReq
		status int
	}{
		{"初めての保存", nil, good, http.StatusCreated},
		{"替えた", func(t *testing.T, e *phEnv) {
			assertStatus(t, e.putImg(e.o.access, e.r, "first", phJPEG(10, 10)), 201)
		}, good, http.StatusOK},
		{"壊れた写真", nil, func() phReq { return phReqOf(phFile("a.jpg", "image/jpeg", []byte{0xFF, 0xD8, 0xFF, 0x00})) }, http.StatusBadRequest},
		{"使えない形式", nil, func() phReq { return phReqOf(phFile("a.gif", "image/gif", []byte("GIF89a......"))) }, http.StatusUnsupportedMediaType},
		{"大きすぎる", nil, func() phReq { return phReqOf(phFile("a.jpg", "image/jpeg", make([]byte, photoMaxFileBytes+1))) }, http.StatusRequestEntityTooLarge},
		{"上限", func(t *testing.T, e *phEnv) { swapVar(t, &maxPhotosPerUser, 0) }, good, http.StatusTooManyRequests},
		{"置き場の失敗", func(t *testing.T, e *phEnv) { e.app.photos = phFailingStore{e.app.photos} }, good, http.StatusBadGateway},
		{"DB の失敗", func(t *testing.T, e *phEnv) {
			e.app.beforeTxHook = func(op string) {
				if op == "photo" {
					e.exec(t, "DROP TABLE write_log")
				}
			}
		}, good, http.StatusInternalServerError},
		{"送っている間にレシピが消えた", func(t *testing.T, e *phEnv) {
			e.app.beforeTxHook = func(op string) {
				if op == "photo" {
					assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
				}
			}
		}, good, http.StatusNotFound},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			if c.setup != nil {
				c.setup(t, e)
			}
			rec, _, _ := e.serveWithDeadlines("PUT", e.r, e.o.access, nextKey(), c.req())
			if rec.Code != c.status {
				t.Fatalf("状態番号 %d、期待 %d（%s）", rec.Code, c.status, rec.Body.String())
			}
			if len(rec.writes) != 2 || rec.writesAtReply != 2 {
				t.Errorf("書き出しの期限を延ばした回数 %d（返事を書き始めた時点では %d）、期待 どちらも 2（最初と、順番が来たところ）", len(rec.writes), rec.writesAtReply)
			}
		})
	}

	// 順番を待っている間に、同じ番号札がほかで済んだ：保存済みの 200（同じレシピ）・409（別のレシピ）
	for _, c := range []struct {
		name    string
		another bool
		status  int
	}{{"待っている間に同じ札が済んだ", false, http.StatusOK}, {"待っている間に同じ札が別のレシピで済んだ", true, http.StatusConflict}} {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			rowRecipe := e.r
			if c.another {
				rowRecipe = e.newRecipe(t, e.o)
			}
			const key = "lock-key"
			name := userKeyName(e.o.id, key)
			release, ok := e.app.photoLocks.acquire(context.Background(), name)
			if !ok {
				t.Fatal("鍵を取れない")
			}
			release = sync.OnceFunc(release)
			defer release()
			done := make(chan *phDeadlineRec, 1)
			go func() {
				rec, _, _ := e.serveWithDeadlines("PUT", e.r, e.o.access, key, good())
				done <- rec
			}()
			phWaitForLock(t, e, name)
			e.exec(t, "INSERT INTO photo_keys (key, user_id, recipe_id, photo_json, created_at) VALUES (?, ?, ?, ?, ?)",
				key, e.o.id, rowRecipe, `{"url":"/photos/00000000000000000000000000000000.jpg","width":1,"height":1}`, formatTS(e.clock.Now()))
			release()
			rec := <-done
			if rec.Code != c.status {
				t.Fatalf("状態番号 %d、期待 %d（%s）", rec.Code, c.status, rec.Body.String())
			}
			if len(rec.writes) != 2 || rec.writesAtReply != 2 {
				t.Errorf("書き出しの期限を延ばした回数 %d（返事を書き始めた時点では %d）、期待 どちらも 2", len(rec.writes), rec.writesAtReply)
			}
		})
	}
}

// phWaitForLock は、もう 1 本の要求が、その鍵の順番待ちに入るまで待つ
func phWaitForLock(t *testing.T, e *phEnv, name string) {
	t.Helper()
	waiting := func() bool {
		e.app.photoLocks.mu.Lock()
		defer e.app.photoLocks.mu.Unlock()
		l := e.app.photoLocks.locks[name]
		return l != nil && l.users == 2
	}
	for limit := time.Now().Add(10 * time.Second); !waiting(); {
		if time.Now().After(limit) {
			t.Fatal("要求が鍵の順番待ちに入らない")
		}
		time.Sleep(10 * time.Millisecond) // 状態を見にいく間隔（待ちの合図は鍵の中の数で、時間では決めない）
	}
}

// phSlowPut は、本物のサーバーに、本文を 8 回に分けて間をあけて送り、返事を読む。
// ここの Sleep は「相手を待つ」ためではなく、「送るのにサーバーの時間切れより長くかかる」状況を作るため（送り終わりは必ず時間切れより後になる）
func phSlowPut(t *testing.T, addr string, recipe int64, token, key, ctype string, body []byte, gap time.Duration) (int, error) {
	t.Helper()
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(30 * time.Second)) // テストが止まらないための上限
	head := fmt.Sprintf("PUT %s HTTP/1.1\r\nHost: test\r\nAuthorization: Bearer %s\r\nIdempotency-Key: %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nConnection: close\r\n\r\n",
		phURL(recipe), token, key, ctype, len(body))
	if _, err := io.WriteString(conn, head); err != nil {
		return 0, err
	}
	const pieces = 8
	step := len(body)/pieces + 1
	for rest := body; len(rest) > 0; {
		time.Sleep(gap)
		n := min(step, len(rest))
		if _, err := conn.Write(rest[:n]); err != nil {
			break // 切られても、返事が先に届いていれば読める。読めるかは下で確かめる
		}
		rest = rest[n:]
	}
	res, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if _, err := io.ReadAll(res.Body); err != nil {
		return 0, err
	}
	return res.StatusCode, nil
}

// 本物のサーバー：順番待ち（同じ番号札の鍵）が長引いて、最初の書き出しの期限を過ぎても、そのあと保存した返事は読める。
// 読み取り・置き場・古い写真の削除だけで期限いっぱいになることがあるので、順番が来たところで書き出しの期限を数え直す
func TestPhotoDeadline_ReplyAfterLongLockWaitIsReadable(t *testing.T) {
	e := newPhEnv(t)
	swapVar(t, &photoReadTimeout, 2*time.Second) // 本物は 60 秒・20 秒・10 秒。テストでは縮める
	swapVar(t, &photoPutTimeout, 3*time.Second)
	swapVar(t, &photoWriteMargin, 100*time.Millisecond)
	window := photoReadTimeout + photoPutTimeout + photoWriteMargin

	srv := newServer(e.h)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	const key = "wait-key"
	name := userKeyName(e.o.id, key)
	release, ok := e.app.photoLocks.acquire(context.Background(), name) // 先の 1 本が鍵を持っている状況
	if !ok {
		t.Fatal("鍵を取れない")
	}
	release = sync.OnceFunc(release)
	defer release()

	body, ctype := phBody(phAuto(phJPEG(12, 12)))
	type result struct {
		status int
		err    error
	}
	done := make(chan result, 1)
	go func() {
		status, err := phSlowPut(t, ln.Addr().String(), e.r, e.o.access, key, ctype, body, time.Millisecond)
		done <- result{status, err}
	}()

	phWaitForLock(t, e, name)
	// ここの Sleep は、最初の書き出しの期限を確実に過ぎさせるため。順番待ちに入った時刻から数える
	// （送り始めた時刻から数えると、遅い機械ではサーバーが要求を受けるのが遅れ、期限を過ぎないまま鍵を放して、直しを壊しても通る）
	time.Sleep(window + 500*time.Millisecond)
	release()

	got := <-done
	if got.err != nil {
		t.Fatalf("返事を読めない（保存したのに、画面では「分かりません」になる）: %v", got.err)
	}
	if got.status != http.StatusCreated {
		t.Errorf("状態番号 %d、期待 201", got.status)
	}
}

// 本物のサーバー：全体の時間切れより長くかけて送っても、署名の正しい札の返事は全部読める
func TestPhotoDeadline_SlowUploadCanReadEarlyReply(t *testing.T) {
	e := newPhEnv(t)
	expired := e.signup(t, e.nextUser()).access
	empty := e.newRecipe(t, e.o) // 写真がまだないレシピ（付けると 201）
	e.clock.Advance(16 * time.Minute)
	o, x := e.relogin(t, e.o), e.relogin(t, e.x)
	if rec := e.putImg(o.access, e.r, "done-key", phJPEG(10, 10)); rec.Code != http.StatusCreated {
		t.Fatalf("前提の保存 %d %s", rec.Code, rec.Body.String())
	}

	srv := newServer(e.h)
	srv.ReadTimeout = 300 * time.Millisecond // 本物は 15 秒・30 秒。テストでは縮める
	srv.WriteTimeout = 300 * time.Millisecond
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	big, bigType := phBody(phFile("photo.jpg", "image/jpeg", bytes.Repeat([]byte{0}, 1<<20)))
	small, smallType := phBody(phAuto(phJPEG(12, 12)))
	cases := []struct {
		name       string
		recipe     int64
		token, key string
		ctype      string
		body       []byte
		status     int
	}{
		{"期限切れの札", e.r, expired, "k1", bigType, big, http.StatusUnauthorized},
		{"他人のレシピ", e.r, x.access, "k2", bigType, big, http.StatusForbidden},
		{"ないレシピ", 999999, o.access, "k3", bigType, big, http.StatusNotFound},
		{"保存済みの送り直し", e.r, o.access, "done-key", bigType, big, http.StatusOK},
		{"作者の正しい写真", empty, o.access, "k4", smallType, small, http.StatusCreated},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			status, err := phSlowPut(t, ln.Addr().String(), c.recipe, c.token, c.key, c.ctype, c.body, 150*time.Millisecond)
			if err != nil {
				t.Fatalf("返事を読めない（画面では「分かりません」になる）: %v", err)
			}
			if status != c.status {
				t.Errorf("状態番号 %d、期待 %d", status, c.status)
			}
		})
	}
}
