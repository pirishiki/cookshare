package main

// 読めない番号の一括テスト（チェックリスト B3：「番号として読めない id が、メソッドによって 404 と 405 に分かれないか」の機械化）。
//
// {id} のある全部の道（bsRoutes から自動で拾う）に、全部のメソッド × 壊れた番号（bsPathIDs）を流す。
//   - 札があるとき：状態番号は、ちょうど 404（メソッドによらない。405 や 401 になる道があれば落ちる）
//   - 札がないとき：401 か 404（どちらの道もある。札の確認と番号の形のどちらが先かは道ごとの設計。ここでは 5xx・形のくずれだけを止める）
//   - どちらも：返事は JSON で code がある（HEAD は本文がない）
//
// 道が増えたら bsRoutes に足せば、ここも自動で増える（表を別に持たない）。
// 状態を持つ：いいえ（読めない番号は何も変えない。保存が変わらないことは、broken_inputs_sweep_test.go の E3 が全道で見る）。

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
)

// uiMethods は、流すメソッド。POST・PUT・DELETE が本物の道になる道でも、番号が読めなければ何も起きないので全部流してよい
var uiMethods = []string{"GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"}

// uiVerdict は、読めない番号への返事の合否を決める純粋な関数（悪い例の表 TestUnreadableID_VerdictRejectsBadExamples で止める）。
// 合格なら空の文字、不合格なら理由。
func uiVerdict(method string, hasToken bool, status int, contentType, body string) string {
	// 札がある：ちょうど 404。札がない：401 か 404
	if hasToken {
		if status != http.StatusNotFound {
			return fmt.Sprintf("札つきで 404 のはずが %d", status)
		}
	} else if status != http.StatusUnauthorized && status != http.StatusNotFound {
		return fmt.Sprintf("札なしで 401 か 404 のはずが %d", status)
	}
	// HEAD は本文を返さない（返事の形は GET と同じ道で見る）
	if method == "HEAD" {
		return ""
	}
	if !strings.HasPrefix(contentType, "application/json") {
		return fmt.Sprintf("Content-Type が JSON でない（%q）", contentType)
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		return "本文が JSON でない: " + body
	}
	if code, _ := m["code"].(string); code == "" {
		return "JSON に code がない: " + body
	}
	return ""
}

// uiTemplates は、bsRoutes の {id} のある道を、重ならないように集めた一覧（並びは固定）
func uiTemplates() []string {
	seen := map[string]bool{}
	var out []string
	for _, r := range bsRoutes {
		if r.idOf == "" || seen[r.tmpl] {
			continue
		}
		seen[r.tmpl] = true
		out = append(out, r.tmpl)
	}
	sort.Strings(out)
	return out
}

func TestUnreadableID_AllMethodsAre404(t *testing.T) {
	c := newBsCtx(t)
	templates := uiTemplates()
	var failures []string
	cells := 0
	for _, tmpl := range templates {
		for _, id := range bsPathIDs {
			if id.raw == "" {
				continue // 空は「/api/recipes//tips」のように道が別の形になる。知らない道として TestBrokenSweep_AllCells が見る
			}
			target := strings.ReplaceAll(tmpl, "{id}", id.raw)
			for _, method := range uiMethods {
				for _, withToken := range []bool{true, false} {
					token := ""
					if withToken {
						token = c.a.access
					}
					var rec *httptest.ResponseRecorder = c.call(method, target, nil, token)
					cells++
					if msg := uiVerdict(method, withToken, rec.Code, rec.Header().Get("Content-Type"), rec.Body.String()); msg != "" {
						failures = append(failures, fmt.Sprintf("%s %s（番号：%s・札%v）：%s", method, tmpl, id.name, map[bool]string{true: "あり", false: "なし"}[withToken], msg))
					}
				}
			}
		}
	}
	for _, f := range failures {
		t.Error(f)
	}
	// 数を「ちょうど」で縛る（道・番号・メソッドの拾い漏れで、空の繰り返しが緑になるのを防ぐ）。道か壊れ方を足したら、この式の数も直る
	want := len(templates) * (len(bsPathIDs) - 1) * len(uiMethods) * 2
	if cells != want {
		t.Errorf("流したマスが %d 個（道 %d × 番号 %d × メソッド %d × 札 2 ＝ %d のはず）", cells, len(templates), len(bsPathIDs)-1, len(uiMethods), want)
	}
	// 下限（道が表から消えて「全部通った」と見えるのを防ぐ。2026-11-25 の実数：道 12 × 番号 12 × メソッド 7 × 札 2）
	if len(templates) < 12 {
		t.Errorf("{id} のある道が %d 本しかない（11 本以上のはず）。bsRoutes の作りが変わっていないか", len(templates))
	}
	t.Logf("流したマス：%d（道 %d 本）", cells, len(templates))
}

// 悪い例の表：判定の部品が壊れて何でも合格にならないことを確かめる（実物にだけ当てると、部品が壊れても緑になる）
func TestUnreadableID_VerdictRejectsBadExamples(t *testing.T) {
	json404 := `{"code":"not_found"}`
	good := []struct {
		name, method string
		tok          bool
		status       int
		ct, body     string
	}{
		{"札つき 404", "GET", true, 404, "application/json; charset=utf-8", json404},
		{"札なし 401", "PUT", false, 401, "application/json", `{"code":"unauthorized"}`},
		{"札なし 404", "DELETE", false, 404, "application/json", json404},
		{"HEAD は本文なし", "HEAD", true, 404, "", ""},
	}
	for _, g := range good {
		if msg := uiVerdict(g.method, g.tok, g.status, g.ct, g.body); msg != "" {
			t.Errorf("%s：合格のはずが「%s」", g.name, msg)
		}
	}
	bad := []struct {
		name, method string
		tok          bool
		status       int
		ct, body     string
	}{
		{"札つきの 405", "POST", true, 405, "application/json", `{"code":"method_not_allowed"}`},
		{"札つきの 401", "GET", true, 401, "application/json", `{"code":"unauthorized"}`},
		{"札つきの 400", "GET", true, 400, "application/json", `{"code":"invalid"}`},
		{"札つきの 200", "GET", true, 200, "application/json", `{"code":"x"}`},
		{"札つきの 500", "GET", true, 500, "application/json", `{"code":"internal"}`},
		{"札なしの 405", "PATCH", false, 405, "application/json", `{"code":"method_not_allowed"}`},
		{"札なしの 500", "GET", false, 500, "application/json", `{"code":"internal"}`},
		{"英語の text/plain", "GET", true, 404, "text/plain; charset=utf-8", "404 page not found"},
		{"JSON でない本文", "GET", true, 404, "application/json", "not json"},
		{"code がない", "GET", true, 404, "application/json", `{"message":"x"}`},
		{"code が空", "GET", true, 404, "application/json", `{"code":""}`},
	}
	for _, b := range bad {
		if msg := uiVerdict(b.method, b.tok, b.status, b.ct, b.body); msg == "" {
			t.Errorf("%s：不合格のはずが通った", b.name)
		}
	}
}
