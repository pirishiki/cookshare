package main

// 写真の PUT の時間切れを延ばす相手（photo-design.md の 3 節「早い返事」・P25）。
// 延ばすのは「このアプリが署名した札」がある PUT。期限切れ・ログアウト済み・他人でも延ばす。
// 延ばさないと、遅い回線では 401・403・404 の返事が届く前に接続が切れ、画面は「分かりません」を出し続ける。

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

// 札の種類 × 行き先 × メソッドの全部のマス。延ばすときは、読み取りと書き出しを 1 回ずつ
func TestPhotoDeadline_Matrix(t *testing.T) {
	e := newPhEnv(t)

	expired := e.signup(t, e.nextUser()).access
	loggedOut := e.signup(t, e.nextUser())
	e.clock.Advance(16 * time.Minute) // ここまでに出した札は、期限切れになる
	o, x := e.relogin(t, e.o), e.relogin(t, e.x)
	loggedOut = e.relogin(t, loggedOut)
	assertStatus(t, e.logout(loggedOut.access, loggedOut.refresh), 204)

	forger := &App{secret: []byte(strings.Repeat("z", 64)), clock: e.clock}
	forged, err := forger.signAccess(1)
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
					if len(rec.reads) != want || len(rec.writes) != want {
						t.Errorf("期限を延ばした回数 reads=%d writes=%d、期待 %d ずつ（状態番号 %d）", len(rec.reads), len(rec.writes), want, rec.Code)
					}
				})
			}
		}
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
