package main

// review7_10_test.go の続き。#7〜#10 のレビュー（Opus）で出た指摘への、追加のテスト。
// 決まりは docs/api-design-minimum.md 2 節と docs/scenarios-minimum.md 3.8 節（H12・H13）。

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// 番号札の鍵を待っている間に、相手が（本物の接続で）切断したら、何も保存せずにやめる。
// 鍵はふさがれたまま（開けない）で、サーバーの処理が終わることを確かめる
func TestReview7_DisconnectWhileWaitingStopsAndSavesNothing(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	a := newApp(e.store, e.clock, testJWTSecret)

	slot := a.idemSlot(s.id, "key-cancel")
	slot <- struct{}{} // 最初の投稿が処理中の状態にする（このテストでは、最後まで開けない）
	defer func() { <-slot }()
	waiting := make(chan struct{})
	a.idemWaitHook = func() { close(waiting) }

	finished := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a.serve(w, r)
		close(finished)
	}))
	defer srv.Close()

	payload, err := json.Marshal(validRecipe())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", srv.URL+"/api/recipes", bytes.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.access)
	req.Header.Set("Idempotency-Key", "key-cancel")
	clientDone := make(chan struct{})
	go func() {
		if resp, err := http.DefaultClient.Do(req); err == nil {
			_ = resp.Body.Close()
		}
		close(clientDone)
	}()

	select {
	case <-waiting:
	case <-time.After(5 * time.Second):
		t.Fatal("鍵の待ちに入らない")
	}
	cancel() // 相手が接続を切る
	<-clientDone

	select {
	case <-finished: // 鍵がふさがったままでも、切断に気づいて処理が終わった
	case <-time.After(5 * time.Second):
		t.Fatal("相手が切断したのに、鍵の待ちが終わらない")
	}
	if n := e.count(t, "SELECT COUNT(*) FROM recipes"); n != 0 {
		t.Errorf("切断されたのに、レシピが %d 件できた", n)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM idempotency_keys"); n != 0 {
		t.Errorf("切断されたのに、番号札が %d 行できた", n)
	}
}

// 番号札の鍵を持つのは、DB の処理の間だけ。本文を読んでいる間（送るのが遅い相手）は、鍵を持たない
func TestReview7_SlowBodyDoesNotHoldTheSlot(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	a := newApp(e.store, e.clock, testJWTSecret)

	pr, pw := io.Pipe()
	req := httptest.NewRequest("POST", "/api/recipes", pr)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.access)
	req.Header.Set("Idempotency-Key", "key-slow")
	done := make(chan struct{})
	go func() { a.serve(httptest.NewRecorder(), req); close(done) }()

	// 本文がまだ届いていない間、同じ鍵を取れる（取れなければ、本文を読む間も鍵を持っている）
	slot := a.idemSlot(s.id, "key-slow")
	taken := false
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case slot <- struct{}{}:
			taken = true
		default:
		}
		if taken {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !taken {
		t.Error("本文を読んでいる間も、番号札の鍵を持っている")
	} else {
		<-slot
	}
	_ = pw.Close() // 本文を閉じて、処理を終わらせる
	<-done
}

// メールの欄も、共通の判定を通る（見た目が同じで中身がちがうメールを作らせない）
func TestReview9_EmailUsesCommonRules(t *testing.T) {
	e := newTestEnv(t)
	for _, inv := range invisibleOnly[:12] {
		for _, email := range []string{"a" + inv + "b@example.com", "ab@exa" + inv + "mple.com"} {
			rec := e.register(withOver(defaultReg(70), map[string]any{"email": email}))
			assertFieldErr(t, rec, "email", "")
		}
	}
	for _, bad := range []string{"a" + rlo + "b@example.com", "ab@example.com" + pdi + "x"} {
		assertFieldErr(t, e.register(withOver(defaultReg(71), map[string]any{"email": bad})), "email", "")
	}
	if n := e.count(t, "SELECT COUNT(*) FROM users"); n != 0 {
		t.Errorf("使えない字入りのメールで、ユーザーが %d 人できた", n)
	}

	// 前後の「空白と同じ字」は取る（改行しない空白 U+00A0 や、幅のない空白もふくむ）
	nbsp := string(rune(0xA0))
	body := withOver(defaultReg(72), map[string]any{"email": nbsp + " " + zwsp + "padded@example.com" + nbsp})
	m := okMap(t, e.register(body), 201)
	if got := dig(m, "user", "email"); got != "padded@example.com" {
		t.Errorf("メール = %v、前後の空白と同じ字が取られていない", got)
	}
	// ログインでも、同じ取り方をする
	okMap(t, e.login(nbsp+"padded@example.com"+zwsp, "password1"), 200)
}

func TestReview9_ValidateEmailTrimsAndRejects(t *testing.T) {
	nbsp := string(rune(0xA0))
	if got, msg := validateEmail(nbsp + "a@b.com" + zwsp); got != "a@b.com" || msg != "" {
		t.Errorf("validateEmail = %q, %q", got, msg)
	}
	if _, msg := validateEmail("a" + string(rune(0x2800)) + "@b.com"); msg != textEmailBad {
		t.Errorf("点字の空白入り: msg = %q", msg)
	}
	if _, msg := validateEmail(zwsp + " "); msg != textEmailEmpty {
		t.Errorf("見えない字だけ: msg = %q、期待 %q", msg, textEmailEmpty)
	}
}
