package main

// 4-1 全体の見直しのサーバーの F1：待っている間に相手が切断して、handler が何も書かずに戻ったとき、
// アクセスログが「200・INFO」になっていた（保存していないのに成功に見える）。
// 決まりの本体は docs/scenarios-logging.md の 2.6 節の X13。
//
// 守っていること：
//   - ログの文（msg）は比べない。JSON のフィールド名と値だけ比べる。
//   - 待ちは合図（hook）か、前もって切った ctx。固定の sleep で当てない。
//   - 「ある」の対：切断していないとき・書き出したあとに切れたときは、今までどおり（client_gone を付けない）。

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// cgAssertGone は、アクセスログがちょうど 1 行で、status 0・WARN・client_gone:true か、
// ほかに WARN・ERROR の行がないか（1 つの出来事は 1 行）を確かめる
func cgAssertGone(t *testing.T, buf *lgBuf) {
	t.Helper()
	lines, acc := lgx2Access(t, buf)
	if acc["status"] != float64(0) {
		t.Errorf("status = %v、期待 0（相手に何も送っていない）", acc["status"])
	}
	if acc["level"] != "WARN" {
		t.Errorf("level = %v、期待 WARN", acc["level"])
	}
	if acc["client_gone"] != true {
		t.Errorf("client_gone = %v、期待 true", acc["client_gone"])
	}
	for _, o := range lgOthers(lines) {
		if o["level"] == "WARN" || o["level"] == "ERROR" {
			t.Errorf("アクセスログのほかに %v の行がある（1 つの出来事は 1 行）: %v", o["level"], o)
		}
	}
}

// 包み（withAccessLog）だけの確かめ：切断 × 書いたか × 中断・panic の組み合わせ
func TestClientGone_AccessLogWrapper(t *testing.T) {
	cases := []struct {
		name       string
		cancel     bool // 呼ぶ前に相手が切断している
		next       http.HandlerFunc
		wantStatus float64
		wantLevel  string
		wantGone   bool
		wantAbort  bool
	}{
		{"切断・何も書かずに戻る", true, func(w http.ResponseWriter, r *http.Request) {}, 0, "WARN", true, false},
		{"切断していない・何も書かずに戻る（net/http は 200 を返す）", false, func(w http.ResponseWriter, r *http.Request) {}, 200, "INFO", false, false},
		{"書き出したあとに切断", true, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }, 204, "INFO", false, false},
		{"切断・わざと切る（X10 のまま）", true, func(w http.ResponseWriter, r *http.Request) { panic(http.ErrAbortHandler) }, 0, "WARN", false, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			buf := lgCapture(t)
			h := withAccessLog(slog.Default(), c.next)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if c.cancel {
				cancel()
			}
			_ = lgxServe(h, httptest.NewRecorder(), httptest.NewRequest("GET", "/x", nil).WithContext(ctx))
			_, acc := lgx2Access(t, buf)
			if acc["status"] != c.wantStatus {
				t.Errorf("status = %v、期待 %v", acc["status"], c.wantStatus)
			}
			if acc["level"] != c.wantLevel {
				t.Errorf("level = %v、期待 %v", acc["level"], c.wantLevel)
			}
			if _, has := acc["client_gone"]; has != c.wantGone {
				t.Errorf("client_gone の有無 = %v、期待 %v（%v）", has, c.wantGone, acc["client_gone"])
			}
			if _, has := acc["aborted"]; has != c.wantAbort {
				t.Errorf("aborted の有無 = %v、期待 %v", has, c.wantAbort)
			}
		})
	}
}

// 本物の道：鍵を待っている間に相手が切断する 5 か所と、healthz
func TestClientGone_RealRoads(t *testing.T) {
	// cgReq は、札つきの JSON の要求を ctx で作る
	cgReq := func(ctx context.Context, method, target, token, key, body string) *http.Request {
		req := httptest.NewRequest(method, target, strings.NewReader(body)).WithContext(ctx)
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		return req
	}

	t.Run("ログイン（メールごとの鍵）", func(t *testing.T) {
		buf := lgCapture(t)
		e := newTestEnv(t)
		s := e.signup(t, 1)
		a := newApp(e.store, e.clock, testJWTSecret)
		h := withAccessLog(slog.Default(), a.serve)
		slot := a.loginSlot(s.email)
		slot <- struct{}{} // 別のログインが鍵を持っている
		defer func() { <-slot }()
		ctx, cancel := context.WithCancel(context.Background())
		a.loginWaitHook = cancel // 待ちに入ったら、相手が切断する
		buf.Reset()
		_ = lgxServe(h, httptest.NewRecorder(), cgReq(ctx, "POST", "/api/auth/login", "", "", `{"email":"`+s.email+`","password":"wrong-password1"}`))
		cgAssertGone(t, buf)
	})

	// 番号札の鍵（acquireSlot）を使う 3 つの道
	idemRoads := []struct {
		name   string
		target func(recipe int64) string
		body   string
	}{
		{"レシピの投稿", func(int64) string { return "/api/recipes" }, ""},
		{"作ってみた", func(r int64) string { return fmt.Sprintf("/api/recipes/%d/cooks", r) }, `{"result":"good"}`},
		{"コメント", func(r int64) string { return fmt.Sprintf("/api/recipes/%d/comments", r) }, `{"body":"おいしかったです"}`},
	}
	for _, rd := range idemRoads {
		t.Run(rd.name+"（番号札の鍵）", func(t *testing.T) {
			buf := lgCapture(t)
			e := newTestEnv(t)
			author := e.signup(t, 1)
			other := e.signup(t, 2)
			recipe := asInt(e.mustRecipe(t, author.access, validRecipe())["id"])
			a := newApp(e.store, e.clock, testJWTSecret)
			h := withAccessLog(slog.Default(), a.serve)
			key := nextKey()
			slot := a.idemSlot(other.id, key)
			slot <- struct{}{} // 同じ札の 1 本目が鍵を持っている
			defer func() { <-slot }()
			ctx, cancel := context.WithCancel(context.Background())
			a.idemWaitHook = cancel
			body := rd.body
			if body == "" {
				b, _ := json.Marshal(validRecipe())
				body = string(b)
			}
			buf.Reset()
			_ = lgxServe(h, httptest.NewRecorder(), cgReq(ctx, "POST", rd.target(recipe), other.access, key, body))
			cgAssertGone(t, buf)
		})
	}

	t.Run("写真（札ごとの鍵）", func(t *testing.T) {
		buf := lgCapture(t)
		e := newPhEnv(t)
		key := nextKey()
		release, ok := e.app.photoLocks.acquire(context.Background(), userKeyName(e.o.id, key))
		if !ok {
			t.Fatal("鍵を取れない")
		}
		defer release()
		b, ct := phBody(phAuto(phJPEG(8, 8)))
		ctx, cancel := context.WithCancel(context.Background())
		cancel() // 鍵の待ちで諦める（本文は鍵の前に読む＝TestPhotoImpl_BodyIsReadBeforeWaitingForKeyLock）
		req := httptestRequest("PUT", phURL(e.r), phReq{body: bytes.NewReader(b), ctype: ct, cl: int64(len(b))}, e.o.access, key).WithContext(ctx)
		buf.Reset()
		_ = lgxServe(e.h, newRecorder(), req)
		cgAssertGone(t, buf)
	})

	t.Run("healthz", func(t *testing.T) {
		buf := lgCapture(t)
		e := newTestEnv(t)
		a := newApp(e.store, e.clock, testJWTSecret)
		h := withAccessLog(slog.Default(), a.serve)
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		buf.Reset()
		_ = lgxServe(h, httptest.NewRecorder(), httptest.NewRequest("GET", "/api/healthz", nil).WithContext(ctx))
		cgAssertGone(t, buf)
	})
}
