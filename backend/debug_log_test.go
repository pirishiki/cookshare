package main

// DEBUG の行（断った理由の行）の「落ちるテスト」。決まりの本体は docs/scenarios-logging.md の 2.9 節（場面 DG1〜DG22）。
// このファイルは DG1〜DG5・DG7〜DG9・DG11〜DG15・DG18〜DG20・DG22。
// （DG6・DG10 は debug_log_sweep_test.go、DG16・DG17・DG21 は debug_log_static_test.go）
//
// 期待の値は設計書だけから決めた。実装のファイルは、名前（writeJSON・realMain・logOutput・mainContext など）を知るためにだけ読んだ。
//
// 守っていること：
//   - ログの文（msg の日本語など）は比べない。項目の名前と値だけ比べる（msg は "refused"・"request" だけ比べる＝決まった識別子）。
//   - slog.SetDefault で出力先を差しかえ、t.Cleanup で戻す。t.Parallel() は使わない・sleep で待たない・t.Skip は使わない。
//   - 「ない」を確かめるテストには「ある」の対を入れる（refused が出ないことを見るときは、同じ要求の access の行が出ていることも見る）。
//   - 数は「ちょうど」で縛る。

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

// 設計書 2.9 節の名前。実装の定数（refusedLogMsg・envLogLevel）とは別に、設計書の値をここに書く
// （実装の定数がまちがっていたら DG21 が止める）
const (
	dgRefusedMsg = "refused"
	dgEnvName    = "COOKSHARE_LOG_LEVEL"
	dgLogKey     = "log_level"
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

// dgCaptureLevel は、slog の出力先を受け皿に差しかえる（重さの下限は level）。テストの終わりに元へ戻す。
// NewHandler は「呼ばれた時点の slog.Default()」を取るので、環境を作る前に呼ぶこと（2.8 節）
func dgCaptureLevel(t *testing.T, level slog.Level) *lgBuf {
	t.Helper()
	buf := &lgBuf{}
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(buf, &slog.HandlerOptions{Level: level})))
	t.Cleanup(func() { slog.SetDefault(old) })
	return buf
}

// dgCapture は、DEBUG 以上を出す受け皿（2.9.4 節：handler のテストの DEBUG の作り方）
func dgCapture(t *testing.T) *lgBuf { return dgCaptureLevel(t, slog.LevelDebug) }

// dgEnv は、DEBUG にしてから環境を作る
func dgEnv(t *testing.T) (*testEnv, *lgBuf) {
	t.Helper()
	buf := dgCapture(t)
	return newTestEnv(t), buf
}

func dgEqStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// dgBody は、返事の本文から code と、fields があるときの項目の名前（昇順）を取り出す
func dgBody(t *testing.T, rec *httptest.ResponseRecorder) (code string, fields []string, hasFields bool) {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("返事が JSON のオブジェクトではない: %v。本文: %.200s", err, rec.Body.String())
	}
	code, _ = m["code"].(string)
	if f, ok := m["fields"].(map[string]any); ok {
		hasFields = true
		for k := range f {
			fields = append(fields, k)
		}
		sort.Strings(fields)
	}
	return code, fields, hasFields
}

// dgLineFields は、ログの 1 行の fields（文字の配列）を取り出す。fields の項目がなければ has=false。配列でない・文字でない要素なら bad=true
func dgLineFields(m map[string]any) (fields []string, has, bad bool) {
	raw, ok := m["fields"]
	if !ok {
		return nil, false, false
	}
	arr, ok := raw.([]any)
	if !ok {
		return nil, true, true
	}
	fields = []string{}
	for _, v := range arr {
		s, ok := v.(string)
		if !ok {
			return nil, true, true
		}
		fields = append(fields, s)
	}
	return fields, true, false
}

func dgDump(lines []map[string]any) string {
	var sb strings.Builder
	for _, m := range lines {
		b, _ := json.Marshal(m)
		sb.Write(b)
		sb.WriteByte('\n')
	}
	return sb.String()
}

// refused の行に付いてよい項目（2.9.1 節：request_id・status・code・fields。time・level・msg は slog の共通）。
// detail・送られた値・recipe・parent など、これ以外の項目が付いたら止める
var dgRefusedKeys = map[string]bool{"time": true, "level": true, "msg": true, "request_id": true, "status": true, "code": true, "fields": true}

// dgCheckRefused は、1 回の要求のログ（lines）に、
// アクセスログがちょうど 1 行・refused の行がちょうど 1 行あり、決まりどおりの中身（2.9.1 節）であることを確かめる。
// 返事（rec）の status・code・fields と、行の status・code・fields が同じ。refused のほうが access より先。返した 2 行を呼び出し側がさらに調べられる
func dgCheckRefused(t *testing.T, lines []map[string]any, rec *httptest.ResponseRecorder) (ref, acc map[string]any) {
	t.Helper()
	refIdx, accIdx, nRef, nAcc := -1, -1, 0, 0
	for i, m := range lines {
		switch m["msg"] {
		case dgRefusedMsg:
			nRef++
			refIdx, ref = i, m
		case "request":
			nAcc++
			accIdx, acc = i, m
		}
	}
	if nAcc != 1 {
		t.Fatalf("アクセスログが %d 行（期待 ちょうど 1 行）。出力:\n%s", nAcc, dgDump(lines))
	}
	if nRef != 1 {
		t.Fatalf("msg が %q の行が %d 行（期待 ちょうど 1 行）。出力:\n%s", dgRefusedMsg, nRef, dgDump(lines))
	}
	if ref["level"] != "DEBUG" {
		t.Errorf("refused の level = %v、期待 DEBUG", ref["level"])
	}
	if acc["level"] != "INFO" {
		t.Errorf("アクセスログの level = %v、期待 INFO のまま（400 番台の重さは変えない）", acc["level"])
	}
	if ref["request_id"] != acc["request_id"] || ref["request_id"] == nil {
		t.Errorf("request_id が、アクセスログ %v と refused %v でちがう", acc["request_id"], ref["request_id"])
	}
	if ref["status"] != float64(rec.Code) {
		t.Errorf("refused の status = %v、返事は %d", ref["status"], rec.Code)
	}
	wantCode, wantFields, wantHas := dgBody(t, rec)
	if ref["code"] != wantCode || wantCode == "" {
		t.Errorf("refused の code = %v、返事の code は %q", ref["code"], wantCode)
	}
	gotFields, has, bad := dgLineFields(ref)
	switch {
	case bad:
		t.Errorf("fields が文字の配列ではない: %v", ref["fields"])
	case has != wantHas:
		t.Errorf("fields の項目の有無 = %v、返事の fields の有無 = %v（返事に fields がなければ付けない）", has, wantHas)
	case has && !dgEqStrings(gotFields, wantFields):
		t.Errorf("fields = %v、期待 %v（返事の fields の名前だけ・昇順）", gotFields, wantFields)
	}
	for k := range ref {
		if !dgRefusedKeys[k] {
			t.Errorf("refused の行に決まりにない項目 %q がある（detail・値・recipe・parent は出さない）: %v", k, ref[k])
		}
	}
	if refIdx > accIdx {
		t.Errorf("refused の行がアクセスログより後に出た（書き出す前＝アクセスログより先に出すはず）")
	}
	return ref, acc
}

// dgAssertPaired は、全体のログについて「400 番台のアクセスログ 1 行ごとに、同じ request_id・同じ status の refused がちょうど 1 行。
// それ以外の request_id には 0 行」を確かめる。数えた 400 番台の数を返す
func dgAssertPaired(t *testing.T, lines []map[string]any) int {
	t.Helper()
	refByID := map[string][]map[string]any{}
	nRef := 0
	for _, m := range lines {
		if m["msg"] == dgRefusedMsg {
			id, _ := m["request_id"].(string)
			refByID[id] = append(refByID[id], m)
			nRef++
		}
	}
	n4 := 0
	for _, acc := range lgAccess(lines) {
		id, _ := acc["request_id"].(string)
		st, _ := acc["status"].(float64)
		rs := refByID[id]
		if st >= 400 && st < 500 {
			n4++
			if len(rs) != 1 {
				t.Errorf("status %v の request_id %s に refused が %d 行（期待 ちょうど 1 行）", st, id, len(rs))
			} else if rs[0]["status"] != st {
				t.Errorf("request_id %s の refused の status = %v、アクセスログは %v", id, rs[0]["status"], st)
			}
		} else if len(rs) != 0 {
			t.Errorf("status %v（400 番台でない）の request_id %s に refused が %d 行（期待 0 行）", st, id, len(rs))
		}
	}
	if nRef != n4 {
		t.Errorf("refused が %d 行、400 番台のアクセスログが %d 行（ちょうど同じ数のはず）", nRef, n4)
	}
	return n4
}

func dgCount(lines []map[string]any, msg string) int {
	n := 0
	for _, m := range lines {
		if m["msg"] == msg {
			n++
		}
	}
	return n
}

// ---------------------------------------------------------------------------
// DG1：下限が INFO（既定）なら、refused は出ない
// ---------------------------------------------------------------------------

func TestDG1_DefaultInfoHasNoRefusedLines(t *testing.T) {
	buf := &lgBuf{}
	old := slog.Default()
	t.Cleanup(func() { slog.SetDefault(old) })
	setupLogging(buf) // 今までどおりの INFO から（2.9.4 節）
	e := newTestEnv(t)
	a := e.signup(t, 1)
	e.signup(t, 2)
	cases := []struct {
		name, method, target string
		body                 any
		token                string
		status               int
	}{
		{"DG1/400", "POST", "/api/auth/register", "{壊れた", "", 400},
		{"DG1/401", "GET", "/api/auth/me", nil, "", 401},
		{"DG1/404", "GET", "/api/recipes/99999", nil, "", 404},
		{"DG1/409", "POST", "/api/auth/register", defaultReg(1), "", 409},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			buf.Reset()
			rec := e.call(c.method, c.target, c.body, c.token)
			assertStatus(t, rec, c.status)
			lines := lgLines(t, buf)
			// 「ある」の対：アクセスログは今までどおり 1 行（INFO・同じ status）
			acc := lgAccess(lines)
			if len(acc) != 1 || acc[0]["status"] != float64(c.status) || acc[0]["level"] != "INFO" {
				t.Fatalf("アクセスログが今までどおりではない: %s", dgDump(lines))
			}
			if n := dgCount(lines, dgRefusedMsg); n != 0 {
				t.Errorf("INFO なのに refused の行が %d 行（期待 0 行）", n)
			}
			if len(lines) != 1 {
				t.Errorf("ログが %d 行（アクセスログ 1 行だけのはず）", len(lines))
			}
		})
	}
	_ = a
}

// ---------------------------------------------------------------------------
// DG2：項目つきの 400
// ---------------------------------------------------------------------------

func TestDG2_RefusedRowHasCodeAndFieldNames(t *testing.T) {
	e, buf := dgEnv(t)
	buf.Reset()
	rec := e.register(withOver(defaultReg(1), map[string]any{"email": "not-an-email", "password": "ab1"}))
	assertStatus(t, rec, 400)
	// 前提の確かめ：返事の fields が email と password
	code, fields, has := dgBody(t, rec)
	if code != "invalid" || !has || !dgEqStrings(fields, []string{"email", "password"}) {
		t.Fatalf("（前提）返事が code=invalid・fields=[email password] ではない: %s", rec.Body.String())
	}
	ref, _ := dgCheckRefused(t, lgLines(t, buf), rec)
	if ref["code"] != "invalid" || ref["status"] != float64(400) {
		t.Errorf("code=%v status=%v、期待 invalid・400", ref["code"], ref["status"])
	}
	if got, _, _ := dgLineFields(ref); !dgEqStrings(got, []string{"email", "password"}) {
		t.Errorf("fields = %v、期待 [email password]（名前の順）", got)
	}
}

// ---------------------------------------------------------------------------
// DG3：項目のない断り
// ---------------------------------------------------------------------------

func TestDG3_RefusedWithoutFields(t *testing.T) {
	e, buf := dgEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	id := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	cases := []struct {
		name, method, target string
		body                 any
		token                string
		hdr                  []string
		status               int
	}{
		{"DG3/401", "GET", "/api/auth/me", nil, "", nil, 401},
		{"DG3/403", "PUT", rid(id), editBody(1, nil), b.access, nil, 403},
		{"DG3/404", "GET", rid(99999), nil, "", nil, 404},
		{"DG3/405", "GET", "/api/auth/login", nil, "", nil, 405},
		{"DG3/415", "POST", "/api/auth/register", `{"a":1}`, "", []string{"Content-Type", "text/plain"}, 415},
		{"DG3/400 大きすぎる本文", "POST", "/api/auth/register", `{"email":"x@example.com","pad":"` + strings.Repeat("x", 200*1024) + `"}`, "", nil, 400},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			buf.Reset()
			rec := e.call(c.method, c.target, c.body, c.token, c.hdr...)
			assertStatus(t, rec, c.status)
			if _, _, has := dgBody(t, rec); has {
				t.Fatalf("（前提）この断りの返事に fields がある。DG3 は項目のない断りの場面: %s", rec.Body.String())
			}
			ref, _ := dgCheckRefused(t, lgLines(t, buf), rec)
			if _, has, _ := dgLineFields(ref); has {
				t.Errorf("項目のない断りに fields が付いた: %v", ref["fields"])
			}
		})
	}
}

// ---------------------------------------------------------------------------
// DG4：writeError を通らない 409（編集・親）。返事のレシピの中身は出さない
// ---------------------------------------------------------------------------

func TestDG4_ConflictRowsDoNotLeakRecipe(t *testing.T) {
	const (
		markTitle = "LeakTitle-Xyz-409"
		markIngr  = "LeakIngr-Xyz-409"
		markStep  = "LeakStep-Xyz-409"
	)
	marks := map[string]any{
		"title":       markTitle,
		"ingredients": []map[string]any{ing(markIngr, "1g"), ing("塩", "少々")},
		"steps":       []string{markStep, "煮る"},
	}
	e, buf := dgEnv(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	id := asInt(e.mustRecipe(t, a.access, withOver(validRecipe(), marks))["id"])
	e.mustPut(t, a.access, id, editBody(1, marks)) // 版を 2 にする（印を入れたまま）

	t.Run("DG4/編集の食いちがい", func(t *testing.T) {
		buf.Reset()
		rec := e.putRecipe(a.access, id, editBody(1, marks)) // 古い版 → 409
		assertStatus(t, rec, 409)
		if !strings.Contains(rec.Body.String(), markTitle) {
			t.Fatalf("（前提）409 の返事にレシピの中身がない。ログに出ないことの確かめにならない: %s", rec.Body.String())
		}
		ref, _ := dgCheckRefused(t, lgLines(t, buf), rec)
		if ref["code"] != "conflict" {
			t.Errorf("code = %v、期待 conflict", ref["code"])
		}
		lgNoLeak(t, buf, markTitle, markIngr, markStep)
	})
	t.Run("DG4/親の食いちがい", func(t *testing.T) {
		parent := e.getRecipe(t, id) // 親の詳細を読む分のアクセスログが混ざらないように、先に読んでから空にする
		buf.Reset()
		rec := e.postRecipe(b.access, arrangeBody(parent, map[string]any{"parentVersion": 99}), nextKey())
		assertStatus(t, rec, 409)
		if !strings.Contains(rec.Body.String(), markTitle) {
			t.Fatalf("（前提）409 の返事に親の中身がない: %s", rec.Body.String())
		}
		ref, _ := dgCheckRefused(t, lgLines(t, buf), rec)
		if ref["code"] != "conflict" {
			t.Errorf("code = %v、期待 conflict", ref["code"])
		}
		lgNoLeak(t, buf, markTitle, markIngr, markStep)
	})
}

// ---------------------------------------------------------------------------
// DG5：番号札が別のレシピで使われている 409（fields つき）
// ---------------------------------------------------------------------------

func TestDG5_KeyConflictHasIdempotencyKeyField(t *testing.T) {
	e, buf := dgEnv(t)
	noRates(t)
	a := e.signup(t, 1)
	b := e.signup(t, 2)
	r1 := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	r2 := asInt(e.mustRecipe(t, a.access, validRecipe())["id"])
	key := nextKey()
	post := func(recipe int64) *httptest.ResponseRecorder {
		return e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", recipe), map[string]any{"result": "good"}, b.access, "Idempotency-Key", key)
	}
	assertStatus(t, post(r1), 201) // 1 回目は通る（番号札が r1 の記録として残る）
	buf.Reset()
	rec := post(r2) // 同じ番号札を別のレシピに使う
	assertStatus(t, rec, 409)
	if _, f, _ := dgBody(t, rec); !dgEqStrings(f, []string{"idempotencyKey"}) {
		t.Fatalf("（前提）返事の fields = %v、期待 [idempotencyKey]", f)
	}
	ref, _ := dgCheckRefused(t, lgLines(t, buf), rec)
	if got, _, _ := dgLineFields(ref); !dgEqStrings(got, []string{"idempotencyKey"}) {
		t.Errorf("fields = %v、期待 [idempotencyKey]", got)
	}
	if ref["code"] != "conflict" {
		t.Errorf("code = %v、期待 conflict", ref["code"])
	}
}

// ---------------------------------------------------------------------------
// DG7：項目の名前はサーバーが決めた名前だけ（送られたキー・値は出さない）
// ---------------------------------------------------------------------------

func TestDG7_FieldNamesAreServerChosenOnly(t *testing.T) {
	const (
		leakKey = "LeakKeyXyz"
		leakVal = "LeakValXyz"
		leakPw  = "LeakPwXyz"
	)
	e, buf := dgEnv(t)
	s := e.signup(t, 1)
	cases := []struct {
		name  string
		path  string
		token string
		body  map[string]any
	}{
		{"DG7/登録：知らないキー＋値に目印", "/api/auth/register", "", map[string]any{
			"email": leakVal + "-not-email", "password": leakPw, "username": "user_dg7", "displayName": "名前", leakKey: leakVal,
		}},
		{"DG7/投稿：知らないキー＋空の題", "/api/recipes", s.access, withOver(validRecipe(), map[string]any{"title": "", leakKey: leakVal})},
		{"DG7/投稿：材料の行の知らないキー＋空の名前", "/api/recipes", s.access, withOver(validRecipe(), map[string]any{
			"ingredients": []map[string]any{{"name": "", "amount": "1g", leakKey: leakVal}},
		})},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			buf.Reset()
			rec := e.call("POST", c.path, c.body, c.token)
			assertStatus(t, rec, 400)
			if _, f, has := dgBody(t, rec); !has || len(f) == 0 {
				t.Fatalf("（前提）返事に fields がない。項目の名前の確かめにならない: %s", rec.Body.String())
			}
			ref, _ := dgCheckRefused(t, lgLines(t, buf), rec) // fields が返事のキーと同じ集合であることも、ここで確かめる
			got, _, _ := dgLineFields(ref)
			for _, name := range got {
				if strings.Contains(name, leakKey) || strings.Contains(name, leakVal) || strings.Contains(name, leakPw) {
					t.Errorf("fields に送られたキー・値が入った: %q", name)
				}
			}
			lgNoLeak(t, buf, leakKey, leakVal, leakPw)
		})
	}
}

// ---------------------------------------------------------------------------
// DG8：DEBUG にして S1〜S6 を流し直す（logging_test.go の S1〜S6 と同じ操作。出力先だけ DEBUG にする）
// ---------------------------------------------------------------------------

func TestDG8_SecretsStayOutWithDebug(t *testing.T) {
	t.Run("DG8/S1 登録・ログイン", func(t *testing.T) {
		e, buf := dgEnv(t)
		reg := withOver(defaultReg(1), map[string]any{"email": lgMarkEmail, "password": lgMarkPw})
		buf.Reset()
		var tokens []string
		assertStatus(t, e.register(reg), 201)
		lm := okMap(t, e.login(lgMarkEmail, lgMarkPw), 200)
		for _, k := range []string{"accessToken", "refreshToken"} {
			if s, _ := lm[k].(string); s != "" {
				tokens = append(tokens, lgTokenParts(s)...)
			}
		}
		e.register(reg)
		e.register(withOver(defaultReg(2), map[string]any{"email": lgMarkEmail, "password": lgMarkPw, "username": "!"}))
		e.register(withOver(defaultReg(3), map[string]any{"email": lgMarkEmail, "password": "ab1"}))
		for i := 0; i < 5; i++ {
			e.login(lgMarkEmail, "Wrong-"+lgMarkPw)
		}
		e.login(lgMarkEmail, lgMarkPw)
		e.login("nobody-"+lgMarkEmail, "Wrong-"+lgMarkPw)
		lines := lgLines(t, buf)
		if n := dgAssertPaired(t, lines); n < 5 { // 「ある」の対：断った理由の行が本当に出ている
			t.Errorf("400 番台が %d 件しか数えられない（5 件以上のはず）", n)
		}
		lgNoLeak(t, buf, append([]string{lgMarkPw, lgMarkEmail, "Wrong-" + lgMarkPw}, tokens...)...)
	})

	t.Run("DG8/S2 札", func(t *testing.T) {
		e, buf := dgEnv(t)
		s := e.signup(t, 1)
		buf.Reset()
		id := asInt(e.mustRecipe(t, s.access, validRecipe())["id"])
		e.putRecipe(s.access, id, editBody(1, nil))
		e.me(s.access)
		e.me(s.access + "x")
		e.me(signJWT("none", "", map[string]any{"typ": "JWT"}, map[string]any{"sub": "1", "jti": "x", "exp": 9999999999}))
		badTok := signJWT("HS256", "another-key-another-key-another-key", map[string]any{"typ": "JWT"}, map[string]any{"sub": "1", "jti": "y", "exp": 9999999999})
		e.me(badTok)
		e.refresh(s.refresh)
		e.refresh("not-a-real-refresh-token")
		e.deleteRecipe(s.access, id)
		e.logout(s.access, s.refresh)
		e.me(s.access)
		lines := lgLines(t, buf)
		if n := dgAssertPaired(t, lines); n < 4 {
			t.Errorf("400 番台が %d 件しか数えられない（4 件以上のはず）", n)
		}
		var marks []string
		for _, tok := range []string{s.access, s.refresh, badTok, "not-a-real-refresh-token"} {
			marks = append(marks, lgTokenParts(tok)...)
		}
		lgNoLeak(t, buf, marks...)
	})

	t.Run("DG8/S3 panic", func(t *testing.T) {
		buf := dgCapture(t)
		pe, pc := dgPanicEnvOn(t)
		// 「ある」の対：先に目印入りの本文を 400 で断らせて、refused の行がこのログに出ていることを見る
		bad := e400(pe, lgMarkEmail, lgMarkPw)
		assertStatus(t, bad, 400)
		pc.armed.Store(true)
		reg := withOver(defaultReg(1), map[string]any{"email": lgMarkEmail, "password": lgMarkPw})
		rec := lgSafe(t, func() *httptest.ResponseRecorder { return pe.register(reg) })
		assertStatus(t, rec, 500)
		lines := lgLines(t, buf)
		if n := dgAssertPaired(t, lines); n != 1 {
			t.Errorf("400 番台が %d 件（期待 1 件）", n)
		}
		lgNoLeak(t, buf, lgMarkEmail, lgMarkPw, lgPanicVal)
	})

	t.Run("DG8/S4 クエリ", func(t *testing.T) {
		e, buf := dgEnv(t)
		buf.Reset()
		for _, target := range []string{
			"/api/recipes?token=" + lgMarkQuery + "&sort=created",
			"/api/recipes?before=" + lgMarkQuery,
			"/wp-login.php?token=" + lgMarkQuery,
			"/api/recipes/12?token=" + lgMarkQuery,
		} {
			e.call("GET", target, nil, "")
		}
		lines := lgLines(t, buf)
		if n := dgAssertPaired(t, lines); n != 3 { // 400・404・404
			t.Errorf("400 番台が %d 件（期待 3 件）", n)
		}
		lgNoLeak(t, buf, lgMarkQuery, "?")
	})

	t.Run("DG8/S5 DB の不調", func(t *testing.T) {
		e, buf := dgEnv(t)
		_ = e.store.DB().Close()
		buf.Reset()
		assertStatus(t, e.register(withOver(defaultReg(1), map[string]any{"email": lgMarkEmail, "password": lgMarkPw})), 500)
		assertStatus(t, e.login(lgMarkEmail, lgMarkPw), 500)
		lines := lgLines(t, buf)
		if n := dgCount(lines, dgRefusedMsg); n != 0 {
			t.Errorf("5xx なのに refused が %d 行", n)
		}
		dgAssertPaired(t, lines)
		lgNoLeak(t, buf, lgMarkEmail, lgMarkPw)
	})

	t.Run("DG8/S6 本文のバイトとヘッダー", func(t *testing.T) {
		e, buf := dgEnv(t)
		buf.Reset()
		e.call("POST", "/api/auth/register", `{"email":"`+lgMarkBody, "")
		e.call("POST", "/api/auth/login", map[string]any{"email": "a@example.com", "password": lgMarkBody + "1"}, "")
		e.call("POST", "/api/auth/register", `{"email":"`+lgMarkBody+`","pad":"`+strings.Repeat("x", 70*1024)+`"}`, "")
		e.call("POST", "/api/auth/register", lgMarkBody, "", "Content-Type", "text/plain")
		e.call("POST", "/api/recipes", map[string]any{"title": lgMarkBody}, "")
		e.call("GET", "/api/auth/me", nil, lgMarkHdr)
		e.call("GET", "/api/auth/me", nil, "", "Authorization", "Basic "+lgMarkHdr)
		e.call("GET", "/api/recipes", nil, "", "Authorization", lgMarkHdr)
		lines := lgLines(t, buf)
		if n := len(lgAccess(lines)); n != 8 {
			t.Errorf("アクセスログが %d 行（期待 8 行）", n)
		}
		if n := dgAssertPaired(t, lines); n < 7 { // 8 件のうち 1 件（一覧）は 200
			t.Errorf("400 番台が %d 件（7 件以上のはず）", n)
		}
		lgNoLeak(t, buf, lgMarkBody, lgMarkHdr)
	})
}

// e400 は、目印入りの壊れた登録（形の誤り）を送って 400 の返事を返す
func e400(e *testEnv, email, pw string) *httptest.ResponseRecorder {
	return e.register(withOver(defaultReg(9), map[string]any{"email": email, "password": pw, "username": "!"}))
}

// dgPanicEnvOn は、いまの slog.Default()（呼ぶ前に差しかえておく）で、時計が panic できる環境を作る
func dgPanicEnvOn(t *testing.T) (*testEnv, *lgPanicClock) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "panic.db")
	store, err := OpenStore(fileDSN(path))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = store.DB().Close() })
	pc := &lgPanicClock{inner: newFakeClock()}
	return &testEnv{store: store, clock: pc.inner, h: NewHandler(store, pc, testJWTSecret)}, pc
}

// ---------------------------------------------------------------------------
// DG9：400 番台でない返事・切断では refused は出ない（同じログに refused が本当に出ていることも見る）
// ---------------------------------------------------------------------------

func TestDG9_NoRefusedOutsideClientErrors(t *testing.T) {
	buf := dgCapture(t)
	e := newTestEnv(t)
	s := e.signup(t, 1)
	id := asInt(e.mustRecipe(t, s.access, validRecipe())["id"])
	pe, pc := dgPanicEnvOn(t)
	ps := pe.signup(t, 1)
	app := newApp(e.store, e.clock, testJWTSecret)
	gone := withAccessLog(slog.Default(), app.serve)
	buf.Reset()

	var want []float64 // 送った順の status（アクセスログに 1 行ずつ出るはず）
	do := func(status float64, rec *httptest.ResponseRecorder) {
		want = append(want, status)
		if rec != nil && float64(rec.Code) != status {
			t.Fatalf("（前提）状態番号 = %d、期待 %v", rec.Code, status)
		}
	}
	do(400, e.register("{壊れた"))                     // 「ある」の対：これだけが refused を出す
	do(200, e.call("GET", "/api/recipes", nil, "")) // 2xx
	do(201, e.register(defaultReg(2)))              // 2xx（201）
	do(204, e.deleteRecipe(s.access, id))           // 204
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // 相手の切断（X13）
	_ = lgxServe(gone, httptest.NewRecorder(), httptest.NewRequest("GET", "/api/healthz", nil).WithContext(ctx))
	do(0, nil)
	pc.armed.Store(true) // panic の 500
	do(500, lgSafe(t, func() *httptest.ResponseRecorder { return pe.me(ps.access) }))
	_ = e.store.DB().Close() // DB の不調の 500
	do(500, e.call("GET", "/api/recipes", nil, ""))

	lines := lgLines(t, buf)
	accs := lgAccess(lines)
	if len(accs) != len(want) {
		t.Fatalf("アクセスログが %d 行（期待 %d 行）。出力:\n%s", len(accs), len(want), dgDump(lines))
	}
	for i, a := range accs {
		if a["status"] != want[i] {
			t.Errorf("%d 番目のアクセスログの status = %v、期待 %v", i+1, a["status"], want[i])
		}
	}
	if n := dgAssertPaired(t, lines); n != 1 {
		t.Errorf("400 番台が %d 件（期待 1 件）", n)
	}
	if n := dgCount(lines, dgRefusedMsg); n != 1 {
		t.Errorf("refused が %d 行（400 の 1 件だけのはず）", n)
	}
}

// ---------------------------------------------------------------------------
// DG11：code を答えられない値を 400 番台で渡す（作りのまちがい）
// ---------------------------------------------------------------------------

func TestDG11_CodelessValueLogsErrorOnce(t *testing.T) {
	type noCode struct{ X int }
	cases := []struct {
		name      string
		status    int
		v         any
		wantError bool // 作りのまちがいの ERROR が出るか
	}{
		{"map・400", 400, map[string]any{"code": "invalid", "detail": "x"}, true},
		{"map・499", 499, map[string]any{"code": "x"}, true},
		{"code のない struct・404", 404, noCode{1}, true},
		{"errorBody・400（対：code を答えられる）", 400, errorBody{Code: "invalid", Detail: "x"}, false},
		{"map・399（400 番台でない）", 399, map[string]any{"a": 1}, false},
		{"map・500（400 番台でない）", 500, map[string]any{"a": 1}, false},
		{"map・200（400 番台でない）", 200, map[string]any{"a": 1}, false},
	}
	for _, level := range []slog.Level{slog.LevelInfo, slog.LevelDebug} {
		for _, c := range cases {
			t.Run(fmt.Sprintf("DG11/%s/%s", level, c.name), func(t *testing.T) {
				buf := dgCaptureLevel(t, level)
				rec := httptest.NewRecorder()
				writeJSON(rec, c.status, c.v)
				// 返事はそのまま返す
				if rec.Code != c.status {
					t.Errorf("状態番号 = %d、期待 %d", rec.Code, c.status)
				}
				var got map[string]any
				if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || len(got) == 0 {
					t.Errorf("返事の本文が JSON として返っていない: %q（%v）", rec.Body.String(), err)
				}
				lines := lgLines(t, buf)
				nErr := 0
				for _, m := range lines {
					if m["level"] == "ERROR" {
						nErr++
						if m["refused_without_code"] != true {
							t.Errorf("ERROR の行に refused_without_code: true がない: %v", m)
						}
					}
				}
				wantErr := 0
				if c.wantError {
					wantErr = 1
				}
				if nErr != wantErr {
					t.Errorf("ERROR の行が %d 行（期待 %d 行）。出力:\n%s", nErr, wantErr, dgDump(lines))
				}
				// refused の行は、code を答えられない値では出さない。errorBody の 400 は、DEBUG のときだけ出す（対）
				wantRef := 0
				if c.status == 400 && !c.wantError && level == slog.LevelDebug {
					wantRef = 1
				}
				if n := dgCount(lines, dgRefusedMsg); n != wantRef {
					t.Errorf("refused が %d 行（期待 %d 行）。出力:\n%s", n, wantRef, dgDump(lines))
				}
			})
		}
	}
}

// ---------------------------------------------------------------------------
// DG18：400 番台の返事の書き出しに失敗しても、refused は残る
// ---------------------------------------------------------------------------

func TestDG18_RefusedKeptWhenWriteFails(t *testing.T) {
	e, buf := dgEnv(t)
	fw := &lgFailWriter{h: http.Header{}}
	req := httptest.NewRequest("POST", "/api/auth/register", strings.NewReader("{壊れた"))
	req.Header.Set("Content-Type", "application/json")
	buf.Reset()
	e.h.ServeHTTP(fw, req)
	lines := lgLines(t, buf)
	var refIdx, warnIdx, nRef, nWarn int
	refIdx, warnIdx = -1, -1
	var acc map[string]any
	for i, m := range lines {
		switch {
		case m["msg"] == dgRefusedMsg:
			nRef++
			refIdx = i
		case m["msg"] == "request":
			acc = m
		case m["level"] == "WARN":
			nWarn++
			warnIdx = i
		}
	}
	if acc == nil || acc["status"] != float64(400) {
		t.Fatalf("（前提）400 のアクセスログがない: %s", dgDump(lines))
	}
	if nRef != 1 {
		t.Fatalf("refused が %d 行（期待 ちょうど 1 行）。出力:\n%s", nRef, dgDump(lines))
	}
	if lines[refIdx]["request_id"] != acc["request_id"] || lines[refIdx]["status"] != float64(400) || lines[refIdx]["code"] != "invalid" {
		t.Errorf("refused の中身がちがう: %v", lines[refIdx])
	}
	if nWarn != 1 { // 今までどおりの「返事の書き出しに失敗」
		t.Errorf("書き出しの失敗の WARN が %d 行（期待 ちょうど 1 行）。出力:\n%s", nWarn, dgDump(lines))
	} else {
		if lines[warnIdx]["request_id"] != acc["request_id"] {
			t.Errorf("WARN の request_id がアクセスログとちがう")
		}
		if refIdx > warnIdx {
			t.Errorf("refused は書き出す前に出すので、書き出しの失敗の WARN より先のはず")
		}
	}
}

// ---------------------------------------------------------------------------
// DG19：札の確認のあとに呼ぶ人が消えた 401
// ---------------------------------------------------------------------------

func TestDG19_CallerGone401HasRefusedAndInfo(t *testing.T) {
	buf := dgCapture(t)
	e := newFlEnv(t)
	id := asInt(e.mustRecipe(t, e.a.access, validRecipe())["id"])
	buf.Reset()
	var fired atomic.Bool
	e.app.beforeTxHook = func(op string) {
		if op == "delete" && fired.CompareAndSwap(false, true) {
			e.exec(t, "DELETE FROM users WHERE id = ?", e.a.id)
		}
	}
	rec := e.call("DELETE", rid(id), nil, e.a.access)
	e.app.beforeTxHook = nil
	if !fired.Load() {
		t.Fatalf("（前提）差しこみ口 delete が呼ばれていない")
	}
	assertErr(t, rec, 401, "unauthorized")
	lines := lgLines(t, buf)
	ref, acc := dgCheckRefused(t, lines, rec)
	if ref["code"] != "unauthorized" {
		t.Errorf("code = %v、期待 unauthorized", ref["code"])
	}
	// 今までどおりの INFO の行（アクセスログと refused 以外で、同じ request_id の INFO）がちょうど 1 行
	nInfo := 0
	for _, m := range lines {
		if m["msg"] != "request" && m["msg"] != dgRefusedMsg && m["level"] == "INFO" && m["request_id"] == acc["request_id"] {
			nInfo++
		}
	}
	if nInfo != 1 {
		t.Errorf("今までどおりの INFO の行が %d 行（期待 ちょうど 1 行）。出力:\n%s", nInfo, dgDump(lines))
	}
}

// ---------------------------------------------------------------------------
// DG20：いちばん長くなる入力でも、refused の 1 行は 1,000 字以内
// ---------------------------------------------------------------------------

func TestDG20_RefusedLineStaysShort(t *testing.T) {
	e, buf := dgEnv(t)
	s := e.signup(t, 1)
	badIngs := make([]map[string]any, maxIngredients) // 上限いっぱいの材料が、全部悪い
	for i := range badIngs {
		badIngs[i] = ing("", "")
	}
	body := withOver(validRecipe(), map[string]any{
		"title":          "",
		"description":    strings.Repeat("あ", 1001),
		"ingredients":    badIngs,
		"steps":          make([]string, maxSteps), // 上限いっぱいの手順が、全部空
		"cookingMinutes": 0,
		"servings":       0,
	})
	buf.Reset()
	rec := e.postRecipe(s.access, body, "")
	assertStatus(t, rec, 400)
	if _, f, has := dgBody(t, rec); !has || len(f) < 4 {
		t.Fatalf("（前提）項目の理由が多い入力になっていない（fields = %v）", f)
	}
	dgCheckRefused(t, lgLines(t, buf), rec)
	n := 0
	for _, raw := range strings.Split(strings.TrimSuffix(buf.String(), "\n"), "\n") {
		if strings.Contains(raw, `"msg":"`+dgRefusedMsg+`"`) {
			n++
			if c := utf8.RuneCountInString(raw); c > 1000 {
				t.Errorf("refused の 1 行が %d 字（1,000 字以内のはず）", c)
			}
		}
	}
	if n != 1 {
		t.Errorf("refused の行が %d 行（期待 1 行）", n)
	}
}

// ---------------------------------------------------------------------------
// DG12・DG13・DG14・DG22：COOKSHARE_LOG_LEVEL（realMain を通す）
// ---------------------------------------------------------------------------

// dgStartBuf は、ログの受け皿。起動の行（INFO で addr を持つ行）が出たら ready を閉じ、待ち受けの場所を覚える
// （待ち受けは 127.0.0.1:0 で始めるので、本当の場所は起動の行から分かる。固定の時間で待たない）
type dgStartBuf struct {
	lgBuf
	amu   sync.Mutex
	addr  string
	ready chan struct{}
	once  sync.Once
}

func (b *dgStartBuf) Write(p []byte) (int, error) {
	n, err := b.lgBuf.Write(p)
	var m map[string]any
	if json.Unmarshal(p, &m) == nil && m["level"] == "INFO" {
		if a, ok := m["addr"].(string); ok {
			b.amu.Lock()
			b.addr = a
			b.amu.Unlock()
			b.once.Do(func() { close(b.ready) })
		}
	}
	return n, err
}

func (b *dgStartBuf) Addr() string {
	b.amu.Lock()
	defer b.amu.Unlock()
	return b.addr
}

type dgRun struct {
	out  *dgStartBuf
	code int
	db   string // DB のファイルの場所（できていないことを確かめる）
}

// dgRealMain は、realMain を本当に呼ぶ。level が nil なら COOKSHARE_LOG_LEVEL を未設定にする。
// during が nil なら、止める合図を最初から出しておく（読めない値の確かめで、仮の実装がサーバーを動かし続けて止まらなくなるのを防ぐ）。
// during があれば、起動の行が出たあとに呼び（待ち受けの場所を渡す）、戻ったら止める合図を出す
func dgRealMain(t *testing.T, level *string, secret string, during func(addr string)) dgRun {
	t.Helper()
	out := &dgStartBuf{ready: make(chan struct{})}
	swapVar(t, &logOutput, io.Writer(out))
	old := slog.Default()
	t.Cleanup(func() { slog.SetDefault(old) })
	db := filepath.Join(t.TempDir(), "dg.db")
	t.Setenv("COOKSHARE_DB", db)
	t.Setenv("JWT_SECRET", secret)
	t.Setenv("COOKSHARE_ADDR", "127.0.0.1:0")
	t.Setenv(envDevNoWebName, "1") // 画面のファイルがなくても起動できるように（開発の印）
	for _, k := range []string{envPhotoDir, envPhotoBucket, envPhotoRegion} {
		t.Setenv(k, "")
	}
	if level == nil {
		t.Setenv(dgEnvName, "x") // 後始末で元の状態に戻すための登録
		if err := os.Unsetenv(dgEnvName); err != nil {
			t.Fatal(err)
		}
	} else {
		t.Setenv(dgEnvName, *level)
	}
	ctx, cancel := context.WithCancel(context.Background())
	swapVar(t, &mainContext, func() (context.Context, context.CancelFunc) { return ctx, cancel })

	done := make(chan int, 1)
	go func() { done <- realMain() }()
	var code int
	if during == nil {
		cancel()
	} else {
		select {
		case <-out.ready:
			during(out.Addr())
		case c := <-done:
			t.Fatalf("realMain が起動の行を出す前に終わった（終了コード %d）。出力: %s", c, out.String())
		case <-time.After(15 * time.Second):
			t.Fatalf("起動の行が出ない。出力: %s", out.String())
		}
		cancel()
	}
	select {
	case code = <-done:
	case <-time.After(15 * time.Second):
		t.Fatalf("realMain が終わらない。出力: %s", out.String())
	}
	return dgRun{out: out, code: code, db: db}
}

func strp(s string) *string { return &s }

// dgStartAndSend400 は、起動して 400 を 1 回送り、止めて、ログを返す
func dgStartAndSend400(t *testing.T, level *string) (run dgRun, lines []map[string]any, status int) {
	t.Helper()
	run = dgRealMain(t, level, testJWTSecret, func(addr string) {
		client := &http.Client{Timeout: 10 * time.Second}
		defer client.CloseIdleConnections()
		resp, err := client.Post("http://"+addr+"/api/auth/register", "application/json", strings.NewReader("{壊れた"))
		if err != nil {
			t.Errorf("起動したサーバーに送れない: %v", err)
			return
		}
		status = resp.StatusCode
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
	})
	return run, lgParse(t, run.out.String()), status
}

func dgDBLine(lines []map[string]any) map[string]any {
	for _, m := range lines {
		if _, ok := m["db"]; ok && m["msg"] != "request" {
			return m
		}
	}
	return nil
}

func TestDG12_InfoLevelStartsWithoutRefused(t *testing.T) {
	cases := []struct {
		name  string
		level *string
	}{
		{"未設定", nil},
		{"空", strp("")},
		{"info", strp("info")},
		{"INFO", strp("INFO")},
	}
	for _, c := range cases {
		t.Run("DG12/"+c.name, func(t *testing.T) {
			run, lines, status := dgStartAndSend400(t, c.level)
			if run.code != 0 {
				t.Fatalf("終了コード = %d、期待 0（起動して、止める合図で止まる）。出力: %s", run.code, run.out.String())
			}
			db := dgDBLine(lines)
			if db == nil {
				t.Fatalf("DB を開いた行（項目 db）がない。出力: %s", run.out.String())
			}
			if db["log_level"] != "info" {
				t.Errorf("DB を開いた行の %s = %v、期待 \"info\"", dgLogKey, db["log_level"])
			}
			// 「ある」の対：400 は本当に送れて、アクセスログが出ている
			acc := lgAccess(lines)
			if status != 400 || len(acc) != 1 || acc[0]["status"] != float64(400) {
				t.Fatalf("（前提）400 を送れていない（status=%d・アクセスログ %d 行）。出力: %s", status, len(acc), run.out.String())
			}
			if n := dgCount(lines, dgRefusedMsg); n != 0 {
				t.Errorf("INFO なのに refused が %d 行", n)
			}
		})
	}
}

func TestDG13_DebugLevelStartsWithRefused(t *testing.T) {
	for _, v := range []string{"debug", "DEBUG", "Debug"} {
		t.Run("DG13/"+v, func(t *testing.T) {
			run, lines, status := dgStartAndSend400(t, strp(v))
			if run.code != 0 {
				t.Fatalf("終了コード = %d、期待 0。出力: %s", run.code, run.out.String())
			}
			db := dgDBLine(lines)
			if db == nil {
				t.Fatalf("DB を開いた行（項目 db）がない。出力: %s", run.out.String())
			}
			if db["log_level"] != "debug" {
				t.Errorf("DB を開いた行の %s = %v、期待 \"debug\"（小文字）", dgLogKey, db["log_level"])
			}
			acc := lgAccess(lines)
			if status != 400 || len(acc) != 1 {
				t.Fatalf("（前提）400 を送れていない（status=%d・アクセスログ %d 行）", status, len(acc))
			}
			if n := dgCount(lines, dgRefusedMsg); n != 1 {
				t.Fatalf("refused が %d 行（期待 ちょうど 1 行）。出力: %s", n, run.out.String())
			}
			for _, m := range lines {
				if m["msg"] == dgRefusedMsg && (m["request_id"] != acc[0]["request_id"] || m["status"] != float64(400)) {
					t.Errorf("refused の request_id・status がアクセスログとちがう: %v / %v", m, acc[0])
				}
			}
		})
	}
}

// parseLogLevel（環境変数の値を読む純粋な関数。2.9.4 節）。realMain とは別に、読める値・読めない値を表で確かめる
func TestDG12_DG13_DG14_ParseLogLevelTable(t *testing.T) {
	good := []struct {
		in    string
		level slog.Level
		name  string
	}{
		{"", slog.LevelInfo, "info"},
		{"info", slog.LevelInfo, "info"},
		{"INFO", slog.LevelInfo, "info"},
		{"Info", slog.LevelInfo, "info"},
		{"debug", slog.LevelDebug, "debug"},
		{"DEBUG", slog.LevelDebug, "debug"},
		{"Debug", slog.LevelDebug, "debug"},
	}
	for _, c := range good {
		level, name, ok := parseLogLevel(c.in)
		if !ok || level != c.level || name != c.name {
			t.Errorf("parseLogLevel(%q) = (%v, %q, %v)、期待 (%v, %q, true)", c.in, level, name, ok, c.level, c.name)
		}
	}
	for _, in := range []string{"debg", " debug", "debug ", "\tdebug", "debug\n", "1", "true", "warn", "WARN", "error", "trace", "debug,info", "ｄｅｂｕｇ", "off",
		// 小文字にすると i・k・s になる別の字（レビュー R1：strings.ToLower は U+0130 の「İ」を「i」にするので、İnfo が info として読めていた）
		"İnfo", "İNFO", "debuɡ", "ınfo", "Kinfo", "debug\x00"} {
		if _, name, ok := parseLogLevel(in); ok {
			t.Errorf("parseLogLevel(%q) が読めた（name=%q）。読めない値のはず（前後の空白も取らない）", in, name)
		}
	}
}

// setupLoggingLevel の契約：下限を決めて slog.Default にする
func TestDG13_SetupLoggingLevelSetsFloor(t *testing.T) {
	old := slog.Default()
	t.Cleanup(func() { slog.SetDefault(old) })
	for _, c := range []struct {
		level     slog.Level
		wantDebug int
	}{{slog.LevelDebug, 1}, {slog.LevelInfo, 0}} {
		buf := &lgBuf{}
		setupLoggingLevel(buf, c.level)
		slog.Debug("dg-contract-debug")
		slog.Info("dg-contract-info")
		lines := lgParse(t, buf.String())
		nDebug := 0
		for _, m := range lines {
			if m["level"] == "DEBUG" {
				nDebug++
			}
		}
		if nDebug != c.wantDebug {
			t.Errorf("下限 %v のとき DEBUG の行が %d 行（期待 %d 行）。出力: %s", c.level, nDebug, c.wantDebug, buf.String())
		}
		if len(lines) != c.wantDebug+1 { // INFO は、どちらの下限でも 1 行出る（「ある」の対）
			t.Errorf("下限 %v のとき全部で %d 行（期待 %d 行）", c.level, len(lines), c.wantDebug+1)
		}
	}
}

// dgHugeLen は、環境変数に入れる「巨大な値」の長さ。設計書は 300,000 文字。
// Windows は環境変数 1 つが約 32,767 文字までなので、そこでは 30,000 文字にする（realMain を通すため、環境変数で渡すしかない）
func dgHugeLen() int {
	if runtime.GOOS == "windows" {
		return 30000
	}
	return 300000
}

const dgHugeMark = "LEAK-MARK-DG14-"

// dgUnreadableValues は、読めない値（DG14）。最後の 2 つは、目印入りの巨大な値と、全角の「debug」（文字数とバイト数がちがう）
func dgUnreadableValues() []struct{ label, value string } {
	return []struct{ label, value string }{
		{"debg", "debg"},
		{"前に空白", " debug"},
		{"後ろに空白", "debug "},
		{"1", "1"},
		{"true", "true"},
		{"warn", "warn"},
		{"error", "error"},
		{"trace", "trace"},
		{"巨大", dgHugeMark + strings.Repeat("x", dgHugeLen()-len(dgHugeMark))},
		{"全角", "ｄｅｂｕｇ"},
	}
}

// dgLeaks は、ログの行の文字の項目（time 以外）に、値がそのまま（または長い値はふくまれて）入っているかを返す
func dgLeaks(lines []map[string]any, value string) bool {
	for _, m := range lines {
		for k, v := range m {
			s, ok := v.(string)
			if !ok || k == "time" {
				continue
			}
			if s == value || (len(value) >= 8 && strings.Contains(s, value)) {
				return true
			}
		}
	}
	return false
}

func TestDG14_UnreadableValueStopsStartup(t *testing.T) {
	for _, c := range dgUnreadableValues() {
		for _, shortSecret := range []bool{false, true} {
			name := "DG14/" + c.label
			secret := testJWTSecret
			if shortSecret {
				name += "/JWT_SECRET も短い"
				secret = "short-secret-dg14"
			}
			t.Run(name, func(t *testing.T) {
				run := dgRealMain(t, strp(c.value), secret, nil)
				if run.code != 1 {
					t.Errorf("終了コード = %d、期待 1", run.code)
				}
				lines := lgParse(t, run.out.String())
				if len(lines) != 1 {
					t.Fatalf("ログが %d 行（期待 ERROR の 1 行だけ。JWT_SECRET が短くても、先に確かめるのでこの 1 行だけ）。出力: %.500s", len(lines), run.out.String())
				}
				if lines[0]["level"] != "ERROR" {
					t.Errorf("level = %v、期待 ERROR", lines[0]["level"])
				}
				if s, _ := lines[0]["msg"].(string); s == "" || s == "request" {
					t.Errorf("msg = %v", lines[0]["msg"])
				}
				// 前提の確かめ：この 1 行は、環境変数の値のまちがいの行（JWT_SECRET の行ではない）
				if !strings.Contains(run.out.String(), dgEnvName) {
					t.Errorf("この 1 行が %s のまちがいを知らせる行になっていない: %.300s", dgEnvName, run.out.String())
				}
				if dgLeaks(lines, c.value) {
					t.Errorf("入っていた値がログの項目に出ている: %.300s", run.out.String())
				}
				if strings.Contains(run.out.String(), dgHugeMark) || strings.Contains(run.out.String(), secret) {
					t.Errorf("目印（または JWT_SECRET の値）がログに出ている")
				}
				if matches, _ := filepath.Glob(run.db + "*"); len(matches) != 0 {
					t.Errorf("DB のファイルができている: %v", matches)
				}
			})
		}
	}
}

func TestDG22_UnreadableValueRowHasNameListAndLength(t *testing.T) {
	for _, c := range dgUnreadableValues() {
		t.Run("DG22/"+c.label, func(t *testing.T) {
			run := dgRealMain(t, strp(c.value), testJWTSecret, nil)
			lines := lgParse(t, run.out.String())
			if len(lines) != 1 {
				t.Fatalf("ログが %d 行（期待 1 行）。出力: %.500s", len(lines), run.out.String())
			}
			raw := run.out.String()
			// 環境変数の名前・読める値の一覧は、どの項目名・どの形で持つかを設計書が決めていないので、行の中にあることだけ見る
			for _, want := range []string{dgEnvName, "debug", "info"} {
				if !strings.Contains(raw, want) {
					t.Errorf("行に %q がない（環境変数の名前と読める値の一覧が入るはず）: %.300s", want, raw)
				}
			}
			v, ok := lines[0]["value_len"].(float64)
			if !ok {
				t.Fatalf("value_len が数ではない: %v", lines[0]["value_len"])
			}
			if int(v) != utf8.RuneCountInString(c.value) {
				t.Errorf("value_len = %v、期待 %d（バイト数でなく文字数）", v, utf8.RuneCountInString(c.value))
			}
		})
	}
}

// ---------------------------------------------------------------------------
// DG15：DEBUG のときのほかの行の重さ
// ---------------------------------------------------------------------------

func TestDG15_OtherLinesKeepTheirLevels(t *testing.T) {
	buf := dgCapture(t)
	e := newTestEnv(t)

	// healthz の成功は INFO のまま
	buf.Reset()
	rec := e.call("GET", "/api/healthz", nil, "")
	assertStatus(t, rec, 200)
	acc := lgAccess(lgLines(t, buf))
	if len(acc) != 1 || acc[0]["route"] != "healthz" || acc[0]["level"] != "INFO" || acc[0]["status"] != float64(200) {
		t.Errorf("healthz の成功の行が INFO のままではない: %s", buf.String())
	}

	// http.Server の ErrorLog は WARN のまま（newServer は、差しかえたあとの slog.Default() を使う）
	buf.Reset()
	newServer(e.h).ErrorLog.Print("dg15-errorlog")
	lines := lgLines(t, buf)
	if len(lines) != 1 || lines[0]["level"] != "WARN" {
		t.Errorf("ErrorLog の行が WARN の 1 行ではない: %s", buf.String())
	}

	// 起動・止める行も DEBUG にならない。ここまでの全部の行で、DEBUG は refused だけ（「ある」の対：refused を 1 つ出させておく）
	store := lgOpenStore(t, "dg15.db")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	buf.Reset()
	assertStatus(t, e.register("{壊れた"), 400)
	lgRunAndStop(t, store, http.NotFoundHandler(), ln)
	lines = lgLines(t, buf)
	nRefused := 0
	for _, m := range lines {
		if m["level"] == "DEBUG" {
			if m["msg"] != dgRefusedMsg {
				t.Errorf("refused 以外の DEBUG の行がある: %v", m)
			} else {
				nRefused++
			}
		}
	}
	if nRefused != 1 {
		t.Errorf("DEBUG の refused が %d 行（期待 1 行）。出力:\n%s", nRefused, dgDump(lines))
	}
}
