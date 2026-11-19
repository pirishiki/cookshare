package main

// このファイルは、auth_test.go / recipes_test.go / errors_test.go / validate_test.go が
// 共通で使う道具（時計・環境の立ち上げ・要求の送り方・札の細工・DB の確認）をまとめたもの。
// 本番のコードは一切使わず、設計書 6 節の入口（NewHandler・Clock・OpenStore・fileDSN・Store.DB）だけを使う。

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode"
)

// ---------------------------------------------------------------------------
// 文言（SNS の機能定義書 4 節・設計書 2 節と同じ）
// ---------------------------------------------------------------------------

const (
	msgEmailEmpty   = "メールアドレスを入力してください"
	msgEmailBad     = "正しいメールアドレスを入力してください"
	msgEmailDup     = "このメールアドレスは既に登録されています"
	msgPwShort      = "パスワードは8文字以上で入力してください"
	msgPwKind       = "パスワードは英字と数字を含めて入力してください"
	msgPwBytes      = "パスワードは 72 バイト以内にしてください"
	msgUserFormat   = "ユーザー名は半角英数字と _ で 2〜30 文字にしてください"
	msgUserDup      = "このユーザー名は既に使用されています"
	msgUserReserved = "このユーザー名は使えません"
	msgNameEmpty    = "表示名を入れてください"
	msgNameLong     = "表示名は30文字以内で入力してください"
	msgBadCred      = "メールアドレスまたはパスワードが正しくありません"
	msgReadFail     = "送られてきた内容を読み取れませんでした"
	msgRelogin      = "もう一度ログインしてください"
)

const testJWTSecret = "cookshare-test-secret-0123456789abcdef"

// ---------------------------------------------------------------------------
// 時計
// ---------------------------------------------------------------------------

// fakeClock は、テストが好きなだけ進められる時計。複数の goroutine から触っても安全にしてある。
type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

// noPostRateLimit は、投稿の速さの上限（L3：1 人 1 時間 30 件。docs/api-design-limits.md）を、このテストの間だけ外す。
// 一覧の続き・並び・家系図など、上限とは別の決まりを確かめるために、時計を止めたまま 1 人で 30 件を超えて作るテストで使う。
// 上限そのもののテスト（limits_*_test.go）では使わない（既定の 30 件で確かめる）。終わったら元の値に戻す
func noPostRateLimit(t *testing.T) {
	t.Helper()
	old := maxPostsPerHour
	maxPostsPerHour = 1 << 30
	t.Cleanup(func() { maxPostsPerHour = old })
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Date(2026, 11, 6, 6, 7, 31, 0, time.UTC)}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// ---------------------------------------------------------------------------
// 環境（テストごとに別の DB・別の時計）
// ---------------------------------------------------------------------------

type testEnv struct {
	store *Store
	clock *fakeClock
	h     http.Handler
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	// t.TempDir() を先に呼ぶ：後始末は逆順なので、DB を閉じてからフォルダーが消える（Windows で消せなくなるのを防ぐ）
	path := filepath.Join(t.TempDir(), "test.db")
	store, err := OpenStore(fileDSN(path))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = store.DB().Close() })
	clock := newFakeClock()
	return &testEnv{store: store, clock: clock, h: NewHandler(store, clock, testJWTSecret)}
}

// ---------------------------------------------------------------------------
// 要求の送り方
// ---------------------------------------------------------------------------

// omit は、欄ごと送らない（キーを消す）ことを表す目印。
type omit struct{}

// call は 1 回要求を送る。
//   - body: nil なら本文なし。string / []byte はそのまま送る（壊れた JSON を送るため）。それ以外は JSON にして送る。
//   - token: 空でなければ Authorization: Bearer を付ける。
//   - hdr: ヘッダーの「名前, 値, 名前, 値…」。値が "-" なら、そのヘッダーを消す。
//
// goroutine の中からも呼ぶので、t は受け取らず、失敗したら panic にする。
func (e *testEnv) call(method, target string, body any, token string, hdr ...string) *httptest.ResponseRecorder {
	var rd io.Reader
	switch b := body.(type) {
	case nil:
	case string:
		rd = strings.NewReader(b)
	case []byte:
		rd = bytes.NewReader(b)
	default:
		buf, err := json.Marshal(b)
		if err != nil {
			panic(fmt.Sprintf("json.Marshal: %v", err))
		}
		rd = bytes.NewReader(buf)
	}
	req := httptest.NewRequest(method, target, rd)
	if body != nil || method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		if hdr[i+1] == "-" {
			req.Header.Del(hdr[i])
		} else {
			req.Header.Set(hdr[i], hdr[i+1])
		}
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

// runConcurrent は、n 個の要求を「よーいどん」でいっせいに送る（本物の同時実行）。
func runConcurrent(n int, f func(i int) *httptest.ResponseRecorder) []*httptest.ResponseRecorder {
	out := make([]*httptest.ResponseRecorder, n)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			out[i] = f(i)
		}(i)
	}
	close(start)
	wg.Wait()
	return out
}

// ---------------------------------------------------------------------------
// 返事の確かめ
// ---------------------------------------------------------------------------

func assertStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("状態番号 = %d、期待 %d。本文: %s", rec.Code, want, rec.Body.String())
	}
}

func assertJSONHeader(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	if got := strings.ToLower(strings.ReplaceAll(rec.Header().Get("Content-Type"), " ", "")); got != "application/json;charset=utf-8" {
		t.Errorf("Content-Type = %q、期待 application/json; charset=utf-8", rec.Header().Get("Content-Type"))
	}
}

func decodeMap(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("返事が JSON のオブジェクトではない: %v。本文: %s", err, rec.Body.String())
	}
	return m
}

// okMap は、成功の返事（状態番号と JSON の形）を確かめて、中身を返す。
func okMap(t *testing.T, rec *httptest.ResponseRecorder, status int) map[string]any {
	t.Helper()
	assertStatus(t, rec, status)
	assertJSONHeader(t, rec)
	return decodeMap(t, rec)
}

// assertErr は、エラーの返事の共通の形（設計書 1 節）を確かめて、fields を返す（なければ nil）。
func assertErr(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) map[string]string {
	t.Helper()
	assertStatus(t, rec, status)
	assertJSONHeader(t, rec)
	m := decodeMap(t, rec)
	for k := range m {
		if k != "code" && k != "detail" && k != "fields" {
			t.Errorf("エラーの返事に決まりにないキー %q がある: %s", k, rec.Body.String())
		}
	}
	if m["code"] != code {
		t.Errorf("code = %v、期待 %q", m["code"], code)
	}
	if d, ok := m["detail"].(string); !ok || d == "" {
		t.Errorf("detail が空か文字でない: %s", rec.Body.String())
	}
	var fields map[string]string
	if raw, ok := m["fields"]; ok {
		obj, ok := raw.(map[string]any)
		if !ok {
			t.Fatalf("fields がオブジェクトでない: %s", rec.Body.String())
		}
		fields = map[string]string{}
		for k, v := range obj {
			s, ok := v.(string)
			if !ok {
				t.Fatalf("fields.%s が文字でない: %s", k, rec.Body.String())
			}
			fields[k] = s
		}
	}
	return fields
}

// assertFieldErr は、400 invalid で、指定した欄に理由が入っていることを確かめる。msg が空なら「何か入っている」だけ確かめる。
func assertFieldErr(t *testing.T, rec *httptest.ResponseRecorder, field, msg string) map[string]string {
	t.Helper()
	fields := assertErr(t, rec, 400, "invalid")
	got, ok := fields[field]
	if !ok || got == "" {
		t.Fatalf("fields.%s がない。fields=%v", field, fields)
	}
	if msg != "" && got != msg {
		t.Errorf("fields.%s = %q、期待 %q", field, got, msg)
	}
	return fields
}

// dig は、入れ子の JSON から path のとおりに値を取り出す（なければ nil）。
func dig(m map[string]any, path ...string) any {
	var cur any = m
	for _, p := range path {
		obj, ok := cur.(map[string]any)
		if !ok {
			return nil
		}
		cur = obj[p]
	}
	return cur
}

// asInt は JSON の数（float64）を int64 にする。数でなければ -1。
func asInt(v any) int64 {
	f, ok := v.(float64)
	if !ok {
		return -1
	}
	return int64(f)
}

var isoUTC = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$`)

func assertISOUTC(t *testing.T, v any, what string) {
	t.Helper()
	s, ok := v.(string)
	if !ok || !isoUTC.MatchString(s) {
		t.Errorf("%s = %v、UTC の日時の文字（2026-11-06T06:07:31Z の形）ではない", what, v)
	}
}

// ---------------------------------------------------------------------------
// DB を調べる
// ---------------------------------------------------------------------------

func (e *testEnv) count(t *testing.T, query string, args ...any) int {
	t.Helper()
	var n int
	if err := e.store.DB().QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatalf("DB の件数取得に失敗: %v（%s）", err, query)
	}
	return n
}

func (e *testEnv) queryString(t *testing.T, query string, args ...any) string {
	t.Helper()
	var s string
	if err := e.store.DB().QueryRow(query, args...).Scan(&s); err != nil {
		t.Fatalf("DB の取得に失敗: %v（%s）", err, query)
	}
	return s
}

func (e *testEnv) exec(t *testing.T, query string, args ...any) {
	t.Helper()
	if _, err := e.store.DB().Exec(query, args...); err != nil {
		t.Fatalf("DB の実行に失敗: %v（%s）", err, query)
	}
}

func sha256hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// ---------------------------------------------------------------------------
// ユーザー登録・ログインの道具
// ---------------------------------------------------------------------------

// defaultReg は、n 番目の「正しい登録の入力」。n がちがえばメールもユーザー名も重ならない。
func defaultReg(n int) map[string]any {
	return map[string]any{
		"email":       fmt.Sprintf("user%d@example.com", n),
		"password":    "password1",
		"username":    fmt.Sprintf("user_%d", n),
		"displayName": fmt.Sprintf("ユーザー%d", n),
	}
}

// withOver は、base の一部を差しかえた新しい map を返す。値が omit{} ならそのキーを消す。
func withOver(base map[string]any, over map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range base {
		out[k] = v
	}
	for k, v := range over {
		if _, ok := v.(omit); ok {
			delete(out, k)
		} else {
			out[k] = v
		}
	}
	return out
}

func (e *testEnv) register(body any) *httptest.ResponseRecorder {
	return e.call("POST", "/api/auth/register", body, "")
}

func (e *testEnv) login(email, password string) *httptest.ResponseRecorder {
	return e.call("POST", "/api/auth/login", map[string]any{"email": email, "password": password}, "")
}

type session struct {
	id       int64
	email    string
	password string
	username string
	access   string
	refresh  string
}

// signup は、n 番目のユーザーを登録してログインし、札を返す（失敗したらテストを止める）。
func (e *testEnv) signup(t *testing.T, n int) session {
	t.Helper()
	body := defaultReg(n)
	m := okMap(t, e.register(body), 201)
	s := session{
		id:       asInt(dig(m, "user", "id")),
		email:    body["email"].(string),
		password: body["password"].(string),
		username: body["username"].(string),
	}
	return e.loginSession(t, s)
}

// loginSession は、s のメールとパスワードでログインして、札を入れた s を返す。
func (e *testEnv) loginSession(t *testing.T, s session) session {
	t.Helper()
	lm := okMap(t, e.login(s.email, s.password), 200)
	s.access, _ = lm["accessToken"].(string)
	s.refresh, _ = lm["refreshToken"].(string)
	if s.access == "" || s.refresh == "" {
		t.Fatalf("ログインの返事に札がない: %v", lm)
	}
	return s
}

func (e *testEnv) me(token string) *httptest.ResponseRecorder {
	return e.call("GET", "/api/auth/me", nil, token)
}

func (e *testEnv) refresh(refreshToken string) *httptest.ResponseRecorder {
	return e.call("POST", "/api/auth/refresh", map[string]any{"refreshToken": refreshToken}, "")
}

func (e *testEnv) logout(access, refreshToken string) *httptest.ResponseRecorder {
	return e.call("POST", "/api/auth/logout", map[string]any{"refreshToken": refreshToken}, access)
}

// assertMeOK は、札が通って /api/auth/me が自分の情報を返すことを確かめる。
func (e *testEnv) assertMeOK(t *testing.T, token string, wantID int64) {
	t.Helper()
	m := okMap(t, e.me(token), 200)
	if got := asInt(dig(m, "user", "id")); got != wantID {
		t.Errorf("me の user.id = %d、期待 %d", got, wantID)
	}
}

// assertUnauthorized は、札がだめで 401（unauthorized）になることを確かめる。
func (e *testEnv) assertUnauthorized(t *testing.T, token string) {
	t.Helper()
	assertErr(t, e.me(token), 401, "unauthorized")
}

// ---------------------------------------------------------------------------
// 札（JWT）を手で作る：標準ライブラリだけ
// ---------------------------------------------------------------------------

func b64url(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}

// signJWT は、alg に応じた署名で札を作る。alg が "none" のときは署名を空にする。
func signJWT(alg string, key string, header, claims map[string]any) string {
	h := withOver(header, map[string]any{"alg": alg})
	signing := b64url(mustJSON(h)) + "." + b64url(mustJSON(claims))
	var newHash func() hash.Hash
	switch alg {
	case "HS256":
		newHash = sha256.New
	case "HS384":
		newHash = sha512.New384
	default:
		return signing + "."
	}
	mac := hmac.New(newHash, []byte(key))
	mac.Write([]byte(signing))
	return signing + "." + b64url(mac.Sum(nil))
}

// jwtParts は、本物の札を 3 つに分けて、ヘッダーと中身を返す。
// 数字は json.Number のまま持つ（作り直したときに桁や形が変わらないように）。
func jwtParts(t *testing.T, tok string) (header, claims map[string]any, sig string) {
	t.Helper()
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		t.Fatalf("札が 3 つの部分に分かれない: %q", tok)
	}
	dec := func(s string) map[string]any {
		raw, err := base64.RawURLEncoding.DecodeString(s)
		if err != nil {
			t.Fatalf("札の base64 が読めない: %v", err)
		}
		d := json.NewDecoder(bytes.NewReader(raw))
		d.UseNumber()
		var m map[string]any
		if err := d.Decode(&m); err != nil {
			t.Fatalf("札の JSON が読めない: %v", err)
		}
		return m
	}
	return dec(parts[0]), dec(parts[1]), parts[2]
}

// ---------------------------------------------------------------------------
// レシピの道具
// ---------------------------------------------------------------------------

func ing(name, amount string) map[string]any {
	return map[string]any{"name": name, "amount": amount}
}

// validRecipe は「正しいレシピの入力」（材料 2 行・手順 2 個）。
func validRecipe() map[string]any {
	return map[string]any{
		"title":          "肉じゃが",
		"description":    "ほくほくの定番",
		"ingredients":    []map[string]any{ing("鶏もも肉", "300g"), ing("玉ねぎ", "1個")},
		"steps":          []string{"切る", "煮る"},
		"cookingMinutes": 30,
		"servings":       2,
	}
}

// ingN は、材料を n 行つくる。
func ingN(n int) []map[string]any {
	out := make([]map[string]any, n)
	for i := range out {
		out[i] = ing(fmt.Sprintf("材料%d", i+1), "適量")
	}
	return out
}

// stepsN は、手順を n 個つくる。
func stepsN(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("手順%d", i+1)
	}
	return out
}

// postRecipe は、レシピを投稿する。idemKey が空でなければ Idempotency-Key を付ける。
func (e *testEnv) postRecipe(token string, body any, idemKey string) *httptest.ResponseRecorder {
	if idemKey == "" {
		return e.call("POST", "/api/recipes", body, token)
	}
	return e.call("POST", "/api/recipes", body, token, "Idempotency-Key", idemKey)
}

// mustRecipe は、投稿が 201 で通ることを確かめて、recipe の中身を返す。
func (e *testEnv) mustRecipe(t *testing.T, token string, body any) map[string]any {
	t.Helper()
	m := okMap(t, e.postRecipe(token, body, ""), 201)
	r, ok := m["recipe"].(map[string]any)
	if !ok {
		t.Fatalf("返事に recipe がない: %v", m)
	}
	return r
}

// seedRecipes は、n 件のレシピを（古い順に）投稿して、id を古い順で返す。
// 1 件ごとに時計を 1 秒進める（投稿日時が全部同じにならないように）。
func (e *testEnv) seedRecipes(t *testing.T, token string, n int, titlePrefix string) []int64 {
	t.Helper()
	ids := make([]int64, 0, n)
	for i := 0; i < n; i++ {
		body := validRecipe()
		body["title"] = fmt.Sprintf("%s%d", titlePrefix, i+1)
		r := e.mustRecipe(t, token, body)
		ids = append(ids, asInt(r["id"]))
		e.clock.Advance(time.Second)
	}
	return ids
}

// listPage は一覧を 1 回読んで、items の id・nextBefore・返事全体を返す。before が 0 以下なら ?before を付けない。
func (e *testEnv) listPage(t *testing.T, before int64) (ids []int64, next any, m map[string]any) {
	t.Helper()
	target := "/api/recipes"
	if before > 0 {
		target = fmt.Sprintf("/api/recipes?before=%d", before)
	}
	m = okMap(t, e.call("GET", target, nil, ""), 200)
	items, ok := m["items"].([]any)
	if !ok {
		t.Fatalf("items が配列でない: %v", m["items"])
	}
	for _, it := range items {
		obj, _ := it.(map[string]any)
		ids = append(ids, asInt(obj["id"]))
	}
	return ids, m["nextBefore"], m
}

// ---------------------------------------------------------------------------
// 文字列の道具
// ---------------------------------------------------------------------------

func rep(s string, n int) string { return strings.Repeat(s, n) }

// hasJapanese は、ひらがな・カタカナ・漢字が 1 字でも入っているか。
func hasJapanese(s string) bool {
	for _, r := range s {
		if unicode.Is(unicode.Hiragana, r) || unicode.Is(unicode.Katakana, r) || unicode.Is(unicode.Han, r) {
			return true
		}
	}
	return false
}
