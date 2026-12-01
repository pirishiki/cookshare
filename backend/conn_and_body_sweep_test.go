package main

// 全部の道（broken_inputs_sweep_test.go の bsRoutes）に流す、2 つの一括テスト（3-4 のレビュー 1 回目の必須 1・必須 3。2026-11-27）。
// 道を bsRoutes に足せば、ここも自動で増える。
//   1. 本文を読む道は、JSON の前後に「JSON の空白でない空白」（全角の空白など）が付いた本文を 400 にする
//      （bytes.TrimSpace で取ったあとの中身を読むと、通ってしまう）
//   2. どの道も、返事を書くときに DB の接続を持っていない（接続は 1 本。持ったまま書くと、受け取りが遅い相手がいる間、ほかの要求が全部待つ）。
//      ここで本物の返事を流すのは、正しい入力と、番号のある道の「ない番号」（404）だけ。500 などの失敗の道は、コードの書き方で確かめる
//      （conn_held_static_test.go）

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestBodySweep_NonJSONSpaceAroundObject(t *testing.T) {
	c := newBsCtx(t)
	wraps := []struct{ name, head, tail string }{
		{"前に全角の空白", string(rune(0x3000)), ""},
		{"後ろに改行しない空白", "", string(rune(0x00A0))},
		{"前に垂直タブ", "\v", ""},
	}
	routes := 0
	for _, r := range bsRoutes {
		if r.body == nil || r.tolerant != "" {
			continue // 本文を読まない道。logout は、読めない本文でも 204 にする決まり
		}
		routes++
		for _, w := range wraps {
			req := c.base(r)
			raw, err := json.Marshal(r.body(c))
			if err != nil {
				t.Fatal(err)
			}
			rec := c.call(req.method, req.target, w.head+string(raw)+w.tail, req.token, req.hdr...)
			if rec.Code != 400 {
				t.Errorf("[%s] %s：状態 %d、期待 400。本文: %.200s", r.name, w.name, rec.Code, rec.Body.String())
			}
		}
	}
	// 実数で「ちょうど」に縛る（道が抜けたら落ちる。本文を読む道を足したら、この数も直す）
	if routes != 10 {
		t.Fatalf("本文を読む道が %d、期待 10", routes)
	}
}

// connProbe は、返事を書く瞬間に、DB の接続が空いているかを確かめる ResponseWriter
type connProbe struct {
	*httptest.ResponseRecorder
	store  *Store
	probes int
	held   int
}

func (p *connProbe) probe() {
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	var n int
	p.probes++
	if err := p.store.DB().QueryRowContext(ctx, "SELECT 1").Scan(&n); err != nil {
		p.held++
	}
}

func (p *connProbe) WriteHeader(status int) {
	p.probe()
	p.ResponseRecorder.WriteHeader(status)
}

func (p *connProbe) Write(b []byte) (int, error) {
	p.probe()
	return p.ResponseRecorder.Write(b)
}

func (c *bsCtx) serveProbed(req bsReq) *connProbe {
	var rd io.Reader
	switch b := req.body.(type) {
	case nil:
	case string:
		rd = strings.NewReader(b)
	case []byte:
		rd = bytes.NewReader(b)
	default:
		buf, err := json.Marshal(b)
		if err != nil {
			panic(err)
		}
		rd = bytes.NewReader(buf)
	}
	r := httptest.NewRequest(req.method, req.target, rd)
	if req.body != nil || req.method == http.MethodPost {
		r.Header.Set("Content-Type", "application/json")
	}
	if req.token != "" {
		r.Header.Set("Authorization", "Bearer "+req.token)
	}
	for i := 0; i+1 < len(req.hdr); i += 2 {
		if req.hdr[i+1] == "-" {
			r.Header.Del(req.hdr[i])
		} else {
			r.Header.Set(req.hdr[i], req.hdr[i+1])
		}
	}
	p := &connProbe{ResponseRecorder: httptest.NewRecorder(), store: c.store}
	c.h.ServeHTTP(p, r)
	return p
}

// 検査の部品が壊れていないことを、わざと接続を持った状態で確かめる（いつも「空いている」なら、下のテストは何も見ていない）
func TestConnSweep_ProbeDetectsHeldConnection(t *testing.T) {
	e := newTestEnv(t)
	p := &connProbe{ResponseRecorder: httptest.NewRecorder(), store: e.store}
	p.probe()
	tx, err := e.store.DB().Begin()
	if err != nil {
		t.Fatal(err)
	}
	p.probe()
	if err := tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if p.probes != 2 || p.held != 1 {
		t.Fatalf("probes %d・held %d、期待 2・1", p.probes, p.held)
	}
}

func TestConnSweep_NotHeldWhileWriting(t *testing.T) {
	c := newBsCtx(t)
	for _, r := range bsRoutes {
		// ない番号（404 の道）を先に流してから、正しい入力（bsRoutes の並びは、正しい入力を順に通せる順）
		if r.idOf != "" {
			req := c.base(r)
			req.target = strings.Replace(r.tmpl, "{id}", "999999", 1)
			// 404 ちょうどを確かめる（手前の 401・400 で終わると、読み出しまで進まないまま通ってしまう）
			p := c.serveProbed(req)
			if p.Code != 404 || p.probes == 0 {
				t.Errorf("[%s] ない番号：状態 %d・確かめた回数 %d、期待 404・1 回以上。本文: %.200s", r.name, p.Code, p.probes, p.Body.String())
			}
			if p.held > 0 {
				t.Errorf("[%s] ない番号（状態 %d）：DB の接続を持ったまま返事を書いた", r.name, p.Code)
			}
		}
		p := c.serveProbed(c.base(r))
		if p.Code != r.want {
			t.Errorf("[%s] 正しい入力の状態番号 = %d、期待 %d。本文: %.200s", r.name, p.Code, r.want, p.Body.String())
		}
		if p.probes == 0 {
			t.Errorf("[%s] 返事を書く瞬間を 1 回も確かめていない", r.name)
		}
		if p.held > 0 {
			t.Errorf("[%s] DB の接続を持ったまま返事を書いた（状態 %d）", r.name, p.Code)
		}
	}
}
