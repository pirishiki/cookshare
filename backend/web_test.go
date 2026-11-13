package main

// 画面を配る・生きているかの確認の「落ちるテスト」。決まりは docs/scenarios-web.md（場面 W1〜W16・H1〜H4）。
// まだ実装がないので、今は NewHandlerWithWeb が未定義でコンパイルエラーになる（あとで別の人が実装して通す）。
// このファイルが前提にする新しい名前は、設計書の「テストの入口」にある NewHandlerWithWeb だけ。
// （起動の場面 B1〜B3 は web_main_test.go）
//
// 守っていること：
//   - 画面の入れ物は fstest.MapFS で作る（本物の frontend/dist は使わない）。
//   - ヘッダー（Cache-Control・Allow・html の Content-Type）は設計書の値と完全一致で比べる。
//     js・css・json・png の Content-Type は OS（Windows のレジストリなど）で表記がゆれるので、種類（メディアタイプ）だけ比べる。
//   - 道のすり抜け（W12）は、URL を http.NewRequest で整えさせず、URL.Path / RawPath を直接組み立てて送る。

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

const (
	webIndexHTML = `<!doctype html><html><head><title>CookShare</title></head><body><div id="app"></div><script type="module" src="/assets/app-ABC123.js"></script></body></html>`
	webJS        = `console.log("cookshare-app");`
	webCSS       = `body{margin:0}`
	webManifest  = `{"name":"CookShare","start_url":"/"}`
	// PNG の先頭の印（0x89 'P' 'N' 'G' CR LF 0x1a LF）に、目印の文字を足したもの
	webPNG = "\x89PNG\r\n\x1a\nICON192-BYTES"

	webLongCache = "public, max-age=31536000, immutable"
)

// webTestFS は、画面の入れ物（frontend/dist をコピーした backend/web/ の中身）の代わり。
func webTestFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html":            {Data: []byte(webIndexHTML)},
		"assets/app-ABC123.js":  {Data: []byte(webJS)},
		"assets/app-ABC123.css": {Data: []byte(webCSS)},
		"manifest.json":         {Data: []byte(webManifest)},
		"icon-192.png":          {Data: []byte(webPNG)},
	}
}

// newWebEnv は、画面つきの入れ物（web）で NewHandlerWithWeb を作る。DB のファイルの場所も返す。
// web に nil を渡すと「画面なし」。
func newWebEnv(t *testing.T, web fs.FS) (*testEnv, string) {
	t.Helper()
	// t.TempDir() を先に呼ぶ：後始末は逆順なので、DB を閉じてからフォルダーが消える
	path := filepath.Join(t.TempDir(), "web.db")
	store, err := OpenStore(fileDSN(path))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = store.DB().Close() })
	clock := newFakeClock()
	return &testEnv{store: store, clock: clock, h: NewHandlerWithWeb(store, clock, testJWTSecret, web)}, path
}

// webGet は、本文なし・札なしで 1 回送る。
func webGet(e *testEnv, method, target string) *httptest.ResponseRecorder {
	return e.call(method, target, nil, "")
}

func assertCacheControl(t *testing.T, rec *httptest.ResponseRecorder, want string) {
	t.Helper()
	if got := rec.Header().Get("Cache-Control"); got != want {
		t.Errorf("Cache-Control = %q、期待 %q", got, want)
	}
}

// assertMediaType は、Content-Type の種類（; charset などを除いたもの）が want のどれかであることを確かめる。
func assertMediaType(t *testing.T, rec *httptest.ResponseRecorder, want ...string) {
	t.Helper()
	ct := rec.Header().Get("Content-Type")
	mt, _, err := mime.ParseMediaType(ct)
	if err != nil {
		t.Errorf("Content-Type %q が読めない: %v", ct, err)
		return
	}
	for _, w := range want {
		if mt == w {
			return
		}
	}
	t.Errorf("Content-Type = %q、期待 %v のどれか", ct, want)
}

// assertIndex は、index.html の返事（200・中身・Content-Type・no-cache）を確かめる。
func assertIndex(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	assertStatus(t, rec, 200)
	if rec.Body.String() != webIndexHTML {
		t.Errorf("本文が index.html ではない: %q", rec.Body.String())
	}
	if got := rec.Header().Get("Content-Type"); got != "text/html; charset=utf-8" {
		t.Errorf("Content-Type = %q、期待 %q", got, "text/html; charset=utf-8")
	}
	assertCacheControl(t, rec, "no-cache")
}

// assertWeb404 は、画面側の 404（API と同じ JSON の形・no-cache・index.html を返さない）を確かめる。
func assertWeb404(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	assertErr(t, rec, 404, "not_found")
	assertCacheControl(t, rec, "no-cache")
	if strings.Contains(rec.Body.String(), "<html") || strings.Contains(rec.Body.String(), "cookshare-app") {
		t.Errorf("404 の本文に index.html などの中身が入っている: %q", rec.Body.String())
	}
}

// assertAPI404 は、API 側の 404（今までどおり JSON・index.html を返さない）を確かめる。
func assertAPI404(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	assertErr(t, rec, 404, "not_found")
	if strings.Contains(rec.Body.String(), "<html") {
		t.Errorf("API の 404 に index.html が返っている: %q", rec.Body.String())
	}
}

// ---------------------------------------------------------------------------
// W1〜W16
// ---------------------------------------------------------------------------

// W1：GET / は index.html
func TestWebW1_RootReturnsIndex(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	assertIndex(t, webGet(e, "GET", "/"))
}

// W2：/assets/ にあるファイルは、正しい Content-Type と長いキャッシュ
func TestWebW2_AssetsExistingFile(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	cases := []struct {
		name, target, body string
		types              []string
	}{
		{"js", "/assets/app-ABC123.js", webJS, []string{"text/javascript", "application/javascript"}},
		{"css", "/assets/app-ABC123.css", webCSS, []string{"text/css"}},
	}
	for _, c := range cases {
		t.Run("W2/"+c.name, func(t *testing.T) {
			rec := webGet(e, "GET", c.target)
			assertStatus(t, rec, 200)
			if rec.Body.String() != c.body {
				t.Errorf("本文 = %q、期待 %q", rec.Body.String(), c.body)
			}
			assertMediaType(t, rec, c.types...)
			assertCacheControl(t, rec, webLongCache)
		})
	}
}

// W3：/assets/ にないファイルは 404（index.html を返さない）。JSON の 404・no-cache
func TestWebW3_AssetsMissingIs404NotIndex(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{
		"/assets/app-OLD999.js", // 古い版のファイル名（JS の場所に HTML が返ってはいけない）
		"/assets/app-OLD999.css",
		"/assets/old/app-OLD999.js", // 深い場所
		"/assets/nofile",            // 拡張子なし（/assets の下は画面の URL ではない）
	} {
		t.Run("W3/"+target, func(t *testing.T) {
			assertWeb404(t, webGet(e, "GET", target))
		})
	}
}

// W4：画面の URL（履歴モード）は index.html
func TestWebW4_HistoryModeUrlsReturnIndex(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{"/recipes/12", "/login", "/recipes/12/edit", "/register", "/recipes/new"} {
		t.Run("W4/"+target, func(t *testing.T) {
			assertIndex(t, webGet(e, "GET", target))
		})
	}
}

// W5：frontend/public のファイル（manifest.json・icon-192.png）は、あればそのファイル・no-cache
func TestWebW5_PublicFiles(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	cases := []struct {
		target, body string
		types        []string
	}{
		{"/manifest.json", webManifest, []string{"application/json", "application/manifest+json"}},
		{"/icon-192.png", webPNG, []string{"image/png"}},
	}
	for _, c := range cases {
		t.Run("W5/"+c.target, func(t *testing.T) {
			rec := webGet(e, "GET", c.target)
			assertStatus(t, rec, 200)
			if rec.Body.String() != c.body {
				t.Errorf("本文 = %q、期待 %q", rec.Body.String(), c.body)
			}
			assertMediaType(t, rec, c.types...)
			assertCacheControl(t, rec, "no-cache")
		})
	}
	// 入れ物に manifest.json がなければ、W6 と同じ 404（index.html を返さない）
	t.Run("W5/入れ物になければ 404", func(t *testing.T) {
		fsys := webTestFS()
		delete(fsys, "manifest.json")
		e2, _ := newWebEnv(t, fsys)
		assertWeb404(t, webGet(e2, "GET", "/manifest.json"))
	})
}

// W6：拡張子つきで、ないものは 404（JSON）。index.html を返さない
func TestWebW6_UnknownFileWithExtensionIs404(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{"/favicon.ico", "/robots.txt", "/sw.js", "/recipes/12.json", "/a/b/c.png"} {
		t.Run("W6/"+target, func(t *testing.T) {
			assertWeb404(t, webGet(e, "GET", target))
		})
	}
}

// W7：/index.html は 200 で index.html（転送しない）
func TestWebW7_IndexHtmlDirectNoRedirect(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	rec := webGet(e, "GET", "/index.html")
	if rec.Code >= 300 && rec.Code < 400 {
		t.Fatalf("転送（%d）している。Location=%q", rec.Code, rec.Header().Get("Location"))
	}
	assertIndex(t, rec)
	if loc := rec.Header().Get("Location"); loc != "" {
		t.Errorf("Location ヘッダーがある: %q", loc)
	}
}

// W8：HEAD は GET と同じ状態・ヘッダーで、本文なし
func TestWebW8_HeadSameAsGetWithoutBody(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{"/", "/assets/app-ABC123.js", "/assets/app-ABC123.css", "/recipes/12", "/manifest.json"} {
		t.Run("W8/"+target, func(t *testing.T) {
			get := webGet(e, "GET", target)
			head := webGet(e, "HEAD", target)
			assertStatus(t, head, get.Code)
			if head.Code != 200 {
				t.Errorf("状態番号 = %d、期待 200", head.Code)
			}
			if head.Body.Len() != 0 {
				t.Errorf("HEAD の返事に本文がある（%d バイト）", head.Body.Len())
			}
			for _, h := range []string{"Content-Type", "Cache-Control"} {
				if g, hd := get.Header().Get(h), head.Header().Get(h); g != hd {
					t.Errorf("%s が GET（%q）と HEAD（%q）でちがう", h, g, hd)
				}
			}
		})
	}
	// ないファイルの HEAD も、GET と同じ状態番号・Cache-Control
	t.Run("W8/ないファイル", func(t *testing.T) {
		get := webGet(e, "GET", "/assets/none.js")
		head := webGet(e, "HEAD", "/assets/none.js")
		assertStatus(t, head, 404)
		assertStatus(t, get, 404)
		assertCacheControl(t, head, "no-cache")
	})
}

// W9：画面の道に GET・HEAD 以外は 405・Allow: GET, HEAD（API と同じ JSON の形）
func TestWebW9_MethodNotAllowedOnWebPaths(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	cases := []struct{ method, target string }{
		{"POST", "/"},
		{"PUT", "/assets/x.js"},
		{"DELETE", "/login"},
		{"PUT", "/assets/app-ABC123.js"}, // あるファイルでも同じ
		{"POST", "/recipes/12"},
		{"PATCH", "/"},
		{"DELETE", "/index.html"},
	}
	for _, c := range cases {
		t.Run("W9/"+c.method+" "+c.target, func(t *testing.T) {
			rec := webGet(e, c.method, c.target)
			assertErr(t, rec, 405, "method_not_allowed")
			if got := rec.Header().Get("Allow"); got != "GET, HEAD" {
				t.Errorf("Allow = %q、期待 %q", got, "GET, HEAD")
			}
		})
	}
}

// W10：/api の下のない道は、今までどおり 404（JSON）。index.html を返さない
func TestWebW10_ApiUnknownStaysJSON404(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{"/api/xxx", "/api", "/api/", "/api/recipes/abc", "/api/auth/unknown", "/api/xxx/yyy"} {
		t.Run("W10/"+target, func(t *testing.T) {
			assertAPI404(t, webGet(e, "GET", target))
		})
	}
	// ない道への POST も、画面側の 405 に横取りされない（API の 404 のまま）
	t.Run("W10/POST /api/xxx", func(t *testing.T) {
		assertAPI404(t, webGet(e, "POST", "/api/xxx"))
	})
}

// W11：ディレクトリ（/assets/・/assets）は 404。ファイルの一覧を出さない
func TestWebW11_DirectoryListingNotShown(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{"/assets/", "/assets", "/assets/?x=1"} {
		t.Run("W11/"+target, func(t *testing.T) {
			rec := webGet(e, "GET", target)
			if rec.Code >= 300 && rec.Code < 400 {
				t.Fatalf("転送（%d）している。Location=%q", rec.Code, rec.Header().Get("Location"))
			}
			assertWeb404(t, rec)
			if strings.Contains(rec.Body.String(), "app-ABC123") {
				t.Errorf("ファイルの一覧が出ている: %q", rec.Body.String())
			}
		})
	}
}

// W12：道のすり抜け。埋め込んだファイルの外は読めない／404 か index.html／500 にならない／3xx を返さない
func TestWebW12_PathTraversalAndOpenRedirect(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())

	// 外にある本物のファイル（backend/go.mod）の先頭の行。本文に出たら外が読めている
	goMod, err := os.ReadFile("go.mod")
	if err != nil {
		t.Fatalf("go.mod を読めない（テストの実行場所が backend ではない？）: %v", err)
	}
	goModMark := strings.SplitN(strings.TrimSpace(string(goMod)), "\n", 2)[0] // 例 "module cookshare"

	// raw は「要求行に書かれる生の URL」。%2f や %00 は、URL.Path（戻した形）と URL.RawPath（元の形）の両方に反映される
	attacks := []string{
		"/assets/../index.html",
		"/..%2f",
		"/%2e%2e/",
		"/assets/..%2f..%2fgo.mod",
		`/\evil.com`,
		`/assets/..\index.html`,
		"/assets/..%5c..%5cgo.mod",
		"/%00",
		"/assets/%00",
		"/index.html%00.png",
		"//evil.com",
		"///evil.com",
		"//evil.com/assets/x.js",
		"/%2fevil.com", // 戻すと //evil.com
		"/assets//evil.com",
		"/assets/../../go.mod",
		"/../go.mod",
		"/%2e%2e/go.mod",
		"/assets/%2e%2e/%2e%2e/go.mod",
		"/..%2fgo.mod",
	}
	for _, raw := range attacks {
		for _, method := range []string{"GET", "HEAD"} {
			t.Run("W12/"+method+" "+raw, func(t *testing.T) {
				rec, panicked := webRawServe(t, e.h, method, raw)
				if panicked {
					return
				}
				if rec.Code >= 300 && rec.Code < 400 {
					t.Errorf("転送（%d）を返している。Location=%q", rec.Code, rec.Header().Get("Location"))
				}
				if rec.Code >= 500 {
					t.Errorf("状態番号 = %d（500 番台にならない）。本文: %s", rec.Code, rec.Body.String())
				}
				if loc := rec.Header().Get("Location"); loc != "" {
					t.Errorf("Location ヘッダーがある: %q", loc)
				}
				switch rec.Code {
				case 404:
					// 404 でよい
				case 200:
					// 200 なら index.html でなければならない（HEAD は本文なし）
					if method == "GET" && rec.Body.String() != webIndexHTML {
						t.Errorf("200 だが index.html ではない: %q", rec.Body.String())
					}
				default:
					t.Errorf("状態番号 = %d、期待 404 か 200（index.html）", rec.Code)
				}
				body := rec.Body.String()
				if goModMark != "" && strings.Contains(body, goModMark) {
					t.Errorf("入れ物の外のファイル（go.mod）の中身が返っている: %q", body)
				}
				if strings.Contains(body, "evil.com") {
					t.Errorf("本文に evil.com が入っている: %q", body)
				}
			})
		}
	}
}

// webRawServe は、生の URL（raw）を URL.Path / RawPath に直接入れて ServeHTTP する。
// http.NewRequest は URL を整えたり断ったりするので使わない。panic したらテストの失敗にして panicked=true を返す。
func webRawServe(t *testing.T, h http.Handler, method, raw string) (rec *httptest.ResponseRecorder, panicked bool) {
	t.Helper()
	u, err := url.ParseRequestURI(raw)
	if err != nil {
		t.Fatalf("テストの URL %q を組み立てられない: %v", raw, err)
	}
	req := httptest.NewRequest(method, "/", nil)
	req.URL = u
	req.RequestURI = raw
	rec = httptest.NewRecorder()
	func() {
		defer func() {
			if r := recover(); r != nil {
				t.Errorf("panic が漏れた（500 の返事にするはず）: %v", r)
				panicked = true
			}
		}()
		h.ServeHTTP(rec, req)
	}()
	return rec, panicked
}

// W13：クエリは無視して index.html
func TestWebW13_QueryIgnored(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{"/?x=1", "/recipes/1?utm=a", "/login?next=%2Frecipes%2F1", "/index.html?x=1"} {
		t.Run("W13/"+target, func(t *testing.T) {
			assertIndex(t, webGet(e, "GET", target))
		})
	}
}

// W14：画面の入れ物が nil（と NewHandler）は今までどおり。/ は 404 JSON
func TestWebW14_NoWebKeepsOldBehavior(t *testing.T) {
	envNil, _ := newWebEnv(t, nil)
	envOld := newTestEnv(t) // 画面なしの NewHandler
	for name, e := range map[string]*testEnv{"NewHandlerWithWeb(nil)": envNil, "NewHandler": envOld} {
		for _, target := range []string{"/", "/recipes/12", "/index.html", "/assets/app-ABC123.js", "/favicon.ico"} {
			t.Run("W14/"+name+" "+target, func(t *testing.T) {
				assertAPI404(t, webGet(e, "GET", target))
			})
		}
		// API は今までどおり動く
		t.Run("W14/"+name+" API", func(t *testing.T) {
			okMap(t, webGet(e, "GET", "/api/recipes"), 200)
		})
	}
}

// W15：アクセスログ。画面・assets・healthz の要求も 1 行。route は web・assets・healthz。? 以降は出さない
func TestWebW15_AccessLogRoutes(t *testing.T) {
	buf := lgCapture(t) // ログの差しかえは、ハンドラーを作る前（NewHandlerWithWeb が作った時点の slog.Default を使うため）
	e, _ := newWebEnv(t, webTestFS())

	cases := []struct {
		name, method, target string
		wantStatus           int
		wantRoute, wantPath  string
	}{
		{"画面のトップ", "GET", "/", 200, "web", "/"},
		{"画面の URL", "GET", "/recipes/12", 200, "web", "/recipes/12"},
		{"index.html", "GET", "/index.html", 200, "web", "/index.html"},
		{"manifest", "GET", "/manifest.json", 200, "web", "/manifest.json"},
		{"assets（ある）", "GET", "/assets/app-ABC123.js", 200, "assets", "/assets/app-ABC123.js"},
		{"assets（ない）", "GET", "/assets/old.js", 404, "assets", "/assets/old.js"},
		{"healthz", "GET", "/api/healthz", 200, "healthz", "/api/healthz"},
		{"クエリつき", "GET", "/recipes/1?utm=" + lgMarkQuery, 200, "web", "/recipes/1"},
		{"HEAD", "HEAD", "/", 200, "web", "/"},
		// 既存の route の決まりは変わらない
		{"API（一覧）", "GET", "/api/recipes", 200, "/api/recipes", "/api/recipes"},
		{"API（ない道）", "GET", "/api/xxx", 404, "unmatched", "/api/xxx"},
	}
	for _, c := range cases {
		t.Run("W15/"+c.name, func(t *testing.T) {
			rec, line := lgDo(t, e, buf, c.method, c.target, nil, "")
			assertStatus(t, rec, c.wantStatus)
			lgCheckAccess(t, line, c.method, c.wantStatus)
			if line["route"] != c.wantRoute {
				t.Errorf("route = %v、期待 %q", line["route"], c.wantRoute)
			}
			if line["path"] != c.wantPath {
				t.Errorf("path = %v、期待 %q（? 以降は出さない）", line["path"], c.wantPath)
			}
			if id := rec.Header().Get("X-Request-Id"); id == "" || id != line["request_id"] {
				t.Errorf("X-Request-Id ヘッダー（%q）が request_id（%v）と一致しない", id, line["request_id"])
			}
			lgNoLeak(t, buf, lgMarkQuery)
		})
	}
}

// W16：Cache-Control。API の JSON は no-store、画面と 404 は no-cache、/assets/* の成功だけが長いキャッシュ
func TestWebW16_CacheControlEverywhere(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	reg := defaultReg(1)

	type c struct {
		name, method, target string
		body                 any
		token                string
		status               int
		want                 string
	}
	cases := []c{
		// API：全部 no-store（成功もエラーも）
		{"API 一覧 200", "GET", "/api/recipes", nil, "", 200, "no-store"},
		{"API 登録 201", "POST", "/api/auth/register", reg, "", 201, "no-store"},
		{"API 登録 400（壊れた JSON）", "POST", "/api/auth/register", "{", "", 400, "no-store"},
		{"API ログイン 200", "POST", "/api/auth/login", map[string]any{"email": reg["email"], "password": reg["password"]}, "", 200, "no-store"},
		{"API 401", "GET", "/api/auth/me", nil, "", 401, "no-store"},
		{"API 404（ない道）", "GET", "/api/xxx", nil, "", 404, "no-store"},
		{"API 404（レシピなし）", "GET", "/api/recipes/9999", nil, "", 404, "no-store"},
		{"API 405", "DELETE", "/api/recipes", nil, "", 405, "no-store"},
		{"API healthz 200", "GET", "/api/healthz", nil, "", 200, "no-store"},
		// 画面と、画面側の 404・405：no-cache
		{"画面 /", "GET", "/", nil, "", 200, "no-cache"},
		{"画面 /recipes/1", "GET", "/recipes/1", nil, "", 200, "no-cache"},
		{"画面 /index.html", "GET", "/index.html", nil, "", 200, "no-cache"},
		{"画面 /manifest.json", "GET", "/manifest.json", nil, "", 200, "no-cache"},
		{"画面 /icon-192.png", "GET", "/icon-192.png", nil, "", 200, "no-cache"},
		{"画面 404 /favicon.ico", "GET", "/favicon.ico", nil, "", 404, "no-cache"},
		{"画面 404 /assets/old.js", "GET", "/assets/old.js", nil, "", 404, "no-cache"},
		{"画面 404 /assets/", "GET", "/assets/", nil, "", 404, "no-cache"},
		{"画面 405 POST /", "POST", "/", nil, "", 405, "no-cache"},
		{"画面 405 PUT /assets/x.js", "PUT", "/assets/x.js", nil, "", 405, "no-cache"},
		// /assets/* の成功だけが長いキャッシュ
		{"assets js 200", "GET", "/assets/app-ABC123.js", nil, "", 200, webLongCache},
		{"assets css 200", "GET", "/assets/app-ABC123.css", nil, "", 200, webLongCache},
	}
	for _, tc := range cases {
		t.Run("W16/"+tc.name, func(t *testing.T) {
			rec := e.call(tc.method, tc.target, tc.body, tc.token)
			assertStatus(t, rec, tc.status)
			assertCacheControl(t, rec, tc.want)
		})
	}
}

// ---------------------------------------------------------------------------
// H1〜H4：GET /api/healthz
// ---------------------------------------------------------------------------

// H1：DB が使えれば 200・{"status":"ok"}・no-store。札は要らない
func TestHealthzH1_OK(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	rec := webGet(e, "GET", "/api/healthz")
	assertStatus(t, rec, 200)
	assertJSONHeader(t, rec)
	assertCacheControl(t, rec, "no-store")
	if got := strings.TrimSpace(rec.Body.String()); got != `{"status":"ok"}` {
		t.Errorf("本文 = %q、期待 %q", got, `{"status":"ok"}`)
	}
	// 画面なしの入れ物でも同じ（healthz は /api の道）
	t.Run("H1/画面なし", func(t *testing.T) {
		e2, _ := newWebEnv(t, nil)
		rec := webGet(e2, "GET", "/api/healthz")
		assertStatus(t, rec, 200)
		assertCacheControl(t, rec, "no-store")
	})
}

// H2：DB が閉じている・読めないときは 503（JSON・code=unavailable・no-store）。生きているのに 200／死んでいるのに 200 にならない
func TestHealthzH2_DBClosedIs503(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	// 閉じる前は 200（いつも 503 を返すだけの実装を通さないため）
	assertStatus(t, webGet(e, "GET", "/api/healthz"), 200)

	if err := e.store.DB().Close(); err != nil {
		t.Fatalf("DB を閉じられない: %v", err)
	}
	for i := 0; i < 3; i++ { // 何度呼んでも 503（1 回目だけ 503 にならない）
		rec := webGet(e, "GET", "/api/healthz")
		assertErr(t, rec, 503, "unavailable")
		assertCacheControl(t, rec, "no-store")
	}
	// HEAD も 503（死んでいるのに 200 にならない）
	assertStatus(t, webGet(e, "HEAD", "/api/healthz"), 503)
}

// H3：POST は 405・Allow: GET, HEAD。HEAD は 200 で本文なし
func TestHealthzH3_MethodsAndHead(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, m := range []string{"POST", "PUT", "DELETE"} {
		t.Run("H3/"+m, func(t *testing.T) {
			rec := webGet(e, m, "/api/healthz")
			assertErr(t, rec, 405, "method_not_allowed")
			if got := rec.Header().Get("Allow"); got != "GET, HEAD" {
				t.Errorf("Allow = %q、期待 %q", got, "GET, HEAD")
			}
		})
	}
	t.Run("H3/HEAD", func(t *testing.T) {
		rec := webGet(e, "HEAD", "/api/healthz")
		assertStatus(t, rec, 200)
		if rec.Body.Len() != 0 {
			t.Errorf("HEAD の返事に本文がある: %q", rec.Body.String())
		}
		assertCacheControl(t, rec, "no-store")
	})
}

// webSnapshot は、DB の全部の表の全部の行を 1 つの文字にする（healthz が何も書き換えないことの比べ用）。
func webSnapshot(t *testing.T, db *sql.DB) string {
	t.Helper()
	// 接続が 1 本なので、行を読んでいる最中に別の問い合わせをすると止まる。表の名前を先に全部集めて閉じる
	nameRows, err := db.Query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
	if err != nil {
		t.Fatalf("表の一覧を読めない: %v", err)
	}
	var names []string
	for nameRows.Next() {
		var n string
		if err := nameRows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		names = append(names, n)
	}
	if err := nameRows.Close(); err != nil {
		t.Fatal(err)
	}
	sort.Strings(names)

	var sb strings.Builder
	for _, n := range names {
		rows, err := db.Query(`SELECT * FROM "` + n + `" ORDER BY rowid`)
		if err != nil {
			// WITHOUT ROWID の表は rowid がない。並び順なしで読み直す
			rows, err = db.Query(`SELECT * FROM "` + n + `"`)
			if err != nil {
				t.Fatalf("表 %s を読めない: %v", n, err)
			}
		}
		cols, _ := rows.Columns()
		fmt.Fprintf(&sb, "[%s]\n", n)
		for rows.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := rows.Scan(ptrs...); err != nil {
				t.Fatal(err)
			}
			for _, v := range vals {
				if b, ok := v.([]byte); ok {
					v = string(b)
				}
				fmt.Fprintf(&sb, "%v|", v)
			}
			sb.WriteString("\n")
		}
		if err := rows.Close(); err != nil {
			t.Fatal(err)
		}
	}
	return sb.String()
}

// H4：healthz は DB に書かない・書き込み中のロックに待たされない・同時に 50 回呼んでも全部 200
func TestHealthzH4_ReadOnlyNoLockContention(t *testing.T) {
	t.Run("H4/呼んでも DB のデータが変わらない", func(t *testing.T) {
		e, _ := newWebEnv(t, webTestFS())
		s := e.signup(t, 1)
		e.seedRecipes(t, s.access, 2, "healthz確認")
		before := webSnapshot(t, e.store.DB())
		if !strings.Contains(before, "healthz確認1") {
			t.Fatalf("テストの準備が足りない（レシピの行がない）: %s", before)
		}
		for i := 0; i < 5; i++ {
			assertStatus(t, webGet(e, "GET", "/api/healthz"), 200)
			assertStatus(t, webGet(e, "HEAD", "/api/healthz"), 200)
		}
		if after := webSnapshot(t, e.store.DB()); after != before {
			t.Errorf("healthz を呼んだら DB の中身が変わった。\n前:\n%s\n後:\n%s", before, after)
		}
	})

	t.Run("H4/別の接続が書き込みのロックを持っていても待たされない", func(t *testing.T) {
		e, path := newWebEnv(t, webTestFS())
		// アプリの接続は 1 本なので、別の接続（同じファイル）で「書き込みの予約」を取って持ったままにする
		other, err := sql.Open("sqlite", fileDSN(path))
		if err != nil {
			t.Fatal(err)
		}
		other.SetMaxOpenConns(1)
		t.Cleanup(func() { _ = other.Close() })
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		conn, err := other.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
			t.Fatalf("書き込みの予約を取れない: %v", err)
		}
		t.Cleanup(func() {
			_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
			_ = conn.Close()
		})

		// healthz が書き込む作りなら、予約が空くまで（busy_timeout の 5 秒）待たされる。読むだけなら、すぐ返る
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- webGet(e, "GET", "/api/healthz") }()
		select {
		case rec := <-done:
			assertStatus(t, rec, 200)
		case <-time.After(2 * time.Second):
			t.Fatal("healthz が 2 秒たっても返らない（書き込み・長いロックの疑い）")
		}
	})

	t.Run("H4/同時に 50 回呼んでも全部 200・ほかの要求も遅れない", func(t *testing.T) {
		e, _ := newWebEnv(t, webTestFS())
		start := time.Now()
		recs := runConcurrent(51, func(i int) *httptest.ResponseRecorder {
			if i == 50 {
				// 同時に、ふつうの書き込み（登録）も 1 件通す
				return e.register(defaultReg(50))
			}
			return webGet(e, "GET", "/api/healthz")
		})
		for i, rec := range recs[:50] {
			if rec.Code != 200 {
				t.Errorf("%d 番目の healthz = %d、期待 200。本文: %s", i, rec.Code, rec.Body.String())
			}
		}
		if recs[50].Code != 201 {
			t.Errorf("同時に送った登録 = %d、期待 201。本文: %s", recs[50].Code, recs[50].Body.String())
		}
		if d := time.Since(start); d > 5*time.Second {
			t.Errorf("全部で %v かかった（healthz がほかの要求を遅らせている疑い）", d)
		}
	})
}
