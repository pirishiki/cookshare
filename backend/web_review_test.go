package main

// 最初のレビュー（Opus）で足した場面 R1〜R12 の「落ちるテスト」。決まりは docs/scenarios-web.md の 5 節・5.1 節。
// 関数名の接頭辞は TestWebR<場面番号>。既存の web_test.go・web_main_test.go の道具（newWebEnv・webGet・
// assertIndex・assertWeb404・webRefusalRun・lgCapture・lgDo など）をそのまま使う。
//
// 守っていること：
//   - webFiles を書きかえる道具（webRefusalRun）を使うので t.Parallel は使わない。
//   - 待ちは time.Sleep ではなく、合図（チャネル・タイマーの発火）で行う。
//     例外は R1 の「登録が DB の接続を取ったか」の確認だけで、sql.DB の統計（InUse）を見て待つ。
//   - R1 の「待ちが上限を超えたら 503」は、healthzTimeout（変数）を短い値に書きかえて確かめる。

import (
	"context"
	"database/sql"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

// ---------------------------------------------------------------------------
// 道具
// ---------------------------------------------------------------------------

// rNoErrorLogs は、ログ全体（アクセスログもふくむ）に level=ERROR の行が 1 つもないことを確かめる。
func rNoErrorLogs(t *testing.T, buf *lgBuf) {
	t.Helper()
	for _, m := range lgLines(t, buf) {
		if m["level"] == "ERROR" {
			t.Errorf("ERROR のログがある: %v", m)
		}
	}
}

// rPlainFS は、index.html と assets の js だけを持つ入れ物。
func rPlainFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html":           {Data: []byte(webIndexHTML)},
		"assets/app-ABC123.js": {Data: []byte(webJS)},
	}
}

// ---------------------------------------------------------------------------
// R1：healthz は 8 秒まで待つ（別の接続が 4.0 秒書き込みを持ち、その間に登録が待っている）
// ---------------------------------------------------------------------------

func TestWebR1_HealthzWaitsWhileAppRequestIsWaiting(t *testing.T) {
	buf := lgCapture(t) // ハンドラーを作る前に差しかえる
	e, path := newWebEnv(t, webTestFS())

	// 外の接続（同じ DB ファイル）が BEGIN IMMEDIATE を持つ（H4 と同じ書き方）
	other, err := sql.Open("sqlite", fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	other.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = other.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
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

	// 4.0 秒後に予約を手放す合図（タイマーの発火）。busy_timeout（5 秒）より前なので、登録は待てば通る
	released := make(chan struct{})
	// 4.0 秒（busy_timeout の 5 秒との差を 1 秒にして、遅い CI で登録の処理が遅れても「ロックが先に空いた」で落ちにくくする）
	timer := time.AfterFunc(4000*time.Millisecond, func() {
		_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		close(released)
	})
	defer timer.Stop()

	// 登録を別の goroutine で送る（ロックが空くまで DB の中で待つ）
	regDone := make(chan *httptest.ResponseRecorder, 1)
	go func() { regDone <- e.register(defaultReg(1)) }()

	// 登録が DB の接続を取った（待ち始めた）ことを確かめてから healthz を呼ぶ
	deadline := time.Now().Add(3 * time.Second)
	for e.store.DB().Stats().InUse == 0 {
		if time.Now().After(deadline) {
			t.Fatal("登録が DB の接続を取らない（テストの前提が作れない）")
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case <-released:
		t.Fatal("healthz を呼ぶ前にロックが空いてしまった（テストの前提が作れない）")
	default:
	}

	hzDone := make(chan *httptest.ResponseRecorder, 1)
	go func() { hzDone <- webGet(e, "GET", "/api/healthz") }()
	select {
	case rec := <-hzDone:
		// 3 秒を超える待ちでも、8 秒までは待つので 200（偽の 503 を出さない）
		assertStatus(t, rec, 200)
		assertCacheControl(t, rec, "no-store")
	case <-time.After(15 * time.Second):
		t.Fatal("healthz が 15 秒たっても返らない")
	}
	select {
	case rec := <-regDone:
		assertStatus(t, rec, 201)
	case <-time.After(15 * time.Second):
		t.Fatal("登録が 15 秒たっても返らない")
	}
	rNoErrorLogs(t, buf)
}

// ---------------------------------------------------------------------------
// R2：Range つきの要求は 416 も 206 も出さず、200 で全体を返す（Accept-Ranges も付けない）
// ---------------------------------------------------------------------------

func TestWebR2_RangeIsIgnored(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	targets := []struct {
		target, body, cache string
	}{
		{"/", webIndexHTML, "no-cache"},
		{"/assets/app-ABC123.js", webJS, webLongCache},
		{"/recipes/1", webIndexHTML, "no-cache"},
	}
	ranges := []string{"bytes=999999-", "bytes=0-5", "bytes=0-1,3-4", "bytes=abc", "bytes=-0"}
	for _, tg := range targets {
		for _, rg := range ranges {
			t.Run("R2/"+tg.target+" "+rg, func(t *testing.T) {
				rec := e.call("GET", tg.target, nil, "", "Range", rg)
				assertStatus(t, rec, 200) // 416・206 でない
				if rec.Body.String() != tg.body {
					t.Errorf("本文が全体ではない: %q", rec.Body.String())
				}
				if v := rec.Header().Get("Accept-Ranges"); v != "" {
					t.Errorf("Accept-Ranges = %q、付けないはず", v)
				}
				if v := rec.Header().Get("Content-Range"); v != "" {
					t.Errorf("Content-Range = %q、付けないはず", v)
				}
				assertCacheControl(t, rec, tg.cache)
			})
		}
	}
}

// ---------------------------------------------------------------------------
// R3：「.」で始まる名前の要素を含む道は、入れ物にあっても配らない（404）
// ---------------------------------------------------------------------------

func TestWebR3_DotPathsAreNotServed(t *testing.T) {
	const secret = "SECRET-DOTFILE-CONTENT"
	web := rPlainFS()
	for _, name := range []string{".gitkeep", ".env", "assets/.x", "a/.b/c", ".well-known/x"} {
		web[name] = &fstest.MapFile{Data: []byte(secret)}
	}
	e, _ := newWebEnv(t, web)
	for _, target := range []string{"/.gitkeep", "/.env", "/assets/.x", "/a/.b/c", "/.well-known/x"} {
		t.Run("R3/"+target, func(t *testing.T) {
			rec := webGet(e, "GET", target)
			assertWeb404(t, rec)
			if strings.Contains(rec.Body.String(), secret) {
				t.Errorf("入れ物の中身が配られている: %q", rec.Body.String())
			}
		})
	}
	// 「.」を含むだけの名前（app.js など）は、今までどおり配られる
	assertStatus(t, webGet(e, "GET", "/assets/app-ABC123.js"), 200)
}

// ---------------------------------------------------------------------------
// R4：healthz の途中で相手が切断したら、ERROR を出さず何も書かずに戻る
// ---------------------------------------------------------------------------

func TestWebR4_HealthzClientDisconnect(t *testing.T) {
	buf := lgCapture(t)
	e, _ := newWebEnv(t, webTestFS())
	assertStatus(t, webGet(e, "GET", "/api/healthz"), 200) // 切断しなければ 200（前提）
	buf.Reset()

	ctx, cancel := context.WithCancel(context.Background())
	cancel() // 相手が切断した状態
	req := httptest.NewRequest("GET", "/api/healthz", nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)

	// 切断は DB の不調ではないので、ERROR の行（アクセスログの 5xx もふくむ）を出さない
	rNoErrorLogs(t, buf)
	// 相手はもういないので、何も書かずに戻る（503 の本文を書かない）
	if rec.Body.Len() != 0 {
		t.Errorf("切断されたのに本文を書いている: %q", rec.Body.String())
	}
	if rec.Code >= 500 {
		t.Errorf("切断されたのに状態番号 %d を書いている", rec.Code)
	}
	// 何も書かずに戻ると、アクセスログは 200・INFO になる。DB が詰まっている間に監視が先に切ったことが
	// ログのどこにも出ないと見落とすので、WARN を 1 行だけ残す（レビュー再指摘 3）
	warns := 0
	for _, m := range lgLines(t, buf) {
		if m["level"] == "WARN" {
			if msg, _ := m["msg"].(string); strings.Contains(msg, "healthz") && strings.Contains(msg, "切断") {
				warns++
				if _, ok := m["err"]; !ok {
					t.Errorf("切断の WARN に err がない: %v", m)
				}
				if _, ok := m["request_id"]; !ok {
					t.Errorf("切断の WARN に request_id がない: %v", m)
				}
			}
		}
	}
	if warns != 1 {
		t.Errorf("切断の WARN（healthz・切断を含む）はちょうど 1 行のはず: %d 行", warns)
	}
}

// ---------------------------------------------------------------------------
// R5：末尾の / つきの画面の URL は index.html。/assets/ の下は 404
// ---------------------------------------------------------------------------

func TestWebR5_TrailingSlash(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{"/recipes/12/", "/login/", "/recipes/12//"} {
		t.Run("R5/index "+target, func(t *testing.T) {
			assertIndex(t, webGet(e, "GET", target))
		})
	}
	for _, target := range []string{"/assets/", "/assets//"} {
		t.Run("R5/404 "+target, func(t *testing.T) {
			assertWeb404(t, webGet(e, "GET", target))
		})
	}
}

// ---------------------------------------------------------------------------
// R6：条件つきの要求（If-None-Match・If-Modified-Since・If-Range）でも、いつも 200（全体）
// ---------------------------------------------------------------------------

func TestWebR6_ConditionalRequestsAlways200(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	hdrs := [][]string{
		{"If-None-Match", "*"},
		{"If-Modified-Since", "Mon, 02 Jan 2040 15:04:05 GMT"},
		{"If-Modified-Since", "Mon, 02 Jan 2006 15:04:05 GMT"},
		{"If-Range", "Mon, 02 Jan 2006 15:04:05 GMT"},
		{"If-Range", `"etag-x"`},
		{"If-None-Match", "*", "If-Modified-Since", "Mon, 02 Jan 2040 15:04:05 GMT", "If-Range", `"e"`, "Range", "bytes=0-3"},
	}
	targets := []struct{ target, body, cache string }{
		{"/", webIndexHTML, "no-cache"},
		{"/assets/app-ABC123.js", webJS, webLongCache},
		{"/recipes/1", webIndexHTML, "no-cache"},
	}
	for _, tg := range targets {
		for _, h := range hdrs {
			t.Run("R6/"+tg.target+" "+strings.Join(h, " "), func(t *testing.T) {
				for _, m := range []string{"GET", "HEAD"} {
					rec := e.call(m, tg.target, nil, "", h...)
					assertStatus(t, rec, 200) // 304・206 でない
					if m == "GET" && rec.Body.String() != tg.body {
						t.Errorf("本文が全体ではない: %q", rec.Body.String())
					}
					assertCacheControl(t, rec, tg.cache)
				}
			})
		}
	}
}

// ---------------------------------------------------------------------------
// R7：Content-Type は OS の登録に頼らず、決まった表どおり
// ---------------------------------------------------------------------------

func TestWebR7_ContentTypeTable(t *testing.T) {
	exact := map[string]string{
		"a.js":          "text/javascript; charset=utf-8",
		"a.css":         "text/css; charset=utf-8",
		"a.webmanifest": "application/manifest+json",
		"a.woff2":       "font/woff2",
		"a.map":         "application/json",
		"a.svg":         "image/svg+xml",
		"a.ico":         "image/x-icon",
		"a.unknown":     "application/octet-stream", // 表にない拡張子
	}
	web := rPlainFS()
	for name := range exact {
		web["assets/"+name] = &fstest.MapFile{Data: []byte("x-" + name)}
	}
	web["assets/a.png"] = &fstest.MapFile{Data: []byte(webPNG)}
	web["assets/a.json"] = &fstest.MapFile{Data: []byte(webManifest)}
	e, _ := newWebEnv(t, web)

	for name, want := range exact {
		t.Run("R7/"+name, func(t *testing.T) {
			rec := webGet(e, "GET", "/assets/"+name)
			assertStatus(t, rec, 200)
			if got := rec.Header().Get("Content-Type"); got != want {
				t.Errorf("Content-Type = %q、期待 %q", got, want)
			}
			assertCacheControl(t, rec, webLongCache)
		})
	}
	// png・json は、種類（メディアタイプ）に加えて、決めた表の値と完全に一致することも確かめる
	t.Run("R7/a.png", func(t *testing.T) {
		rec := webGet(e, "GET", "/assets/a.png")
		assertStatus(t, rec, 200)
		assertMediaType(t, rec, "image/png")
		if got := rec.Header().Get("Content-Type"); got != "image/png" {
			t.Errorf("Content-Type = %q、期待 %q", got, "image/png")
		}
	})
	t.Run("R7/a.json", func(t *testing.T) {
		rec := webGet(e, "GET", "/assets/a.json")
		assertStatus(t, rec, 200)
		assertMediaType(t, rec, "application/json")
		if got := rec.Header().Get("Content-Type"); got != "application/json; charset=utf-8" {
			t.Errorf("Content-Type = %q、期待 %q", got, "application/json; charset=utf-8")
		}
	})
}

// ---------------------------------------------------------------------------
// R8：アプリの表（users）がない DB で healthz → 503（unavailable）
// ---------------------------------------------------------------------------

func TestWebR8_HealthzUsersTableMissing(t *testing.T) {
	buf := lgCapture(t)
	e, _ := newWebEnv(t, webTestFS())
	assertStatus(t, webGet(e, "GET", "/api/healthz"), 200) // 表があるうちは 200（前提）

	ctx := context.Background()
	conn, err := e.store.DB().Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// ほかの表から参照されていても消せるように、外部キーの確認を切って消す（この接続だけ）
	if _, err := conn.ExecContext(ctx, "PRAGMA foreign_keys = OFF"); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, "DROP TABLE users"); err != nil {
		t.Fatalf("users を消せない: %v", err)
	}
	_ = conn.Close()

	for _, m := range []string{"GET", "HEAD"} {
		rec := webGet(e, m, "/api/healthz")
		if m == "GET" {
			assertErr(t, rec, 503, "unavailable")
		} else {
			assertStatus(t, rec, 503)
		}
		assertCacheControl(t, rec, "no-store")
	}
	_ = buf
}

// ---------------------------------------------------------------------------
// R9：COOKSHARE_DEV_NO_WEB は文字どおり "1" のときだけ有効。ほかは断る
// ---------------------------------------------------------------------------

func TestWebR9_DevFlagExactOnly(t *testing.T) {
	for _, v := range []string{" 1", "01", "1 ", "true", "yes", "TRUE"} {
		t.Run("R9/印="+strconv.Quote(v), func(t *testing.T) {
			webRefusalRun(t, nil, strPtr(v))
		})
		t.Run("R9/index.html なしの入れ物/印="+strconv.Quote(v), func(t *testing.T) {
			webRefusalRun(t, fstest.MapFS{"assets/app-ABC123.js": {Data: []byte(webJS)}}, strPtr(v))
		})
	}
}

// ---------------------------------------------------------------------------
// R10：本物の埋め込み（backend/web/ が .gitkeep だけ）を、web_default_test.go の書きかえを通さずに判定する
// ---------------------------------------------------------------------------

func TestWebR10_RealEmbedIsNoWeb(t *testing.T) {
	real := mustSubWeb() // 埋め込みそのもの（webFiles は web_default_test.go が書きかえているので使わない）
	if hasWebIndex(real) {
		t.Skip("backend/web/ に本物の index.html が入っている（画面をコピー済み）ので、この確かめは使えない")
	}
	// 埋め込みが空でない（.gitkeep が入っている）＝ all: が効いている
	if _, err := fs.Stat(real, ".gitkeep"); err != nil {
		t.Errorf("埋め込みに .gitkeep がない（go:embed all:web が効いていない疑い）: %v", err)
	}
	// 画面なしと判定され、印なしの realMain は断る（補助が本番の判定を迂回していないことの確認）
	t.Run("R10/印なしは断る", func(t *testing.T) {
		webRefusalRun(t, real, nil)
	})
	// 画面なしのハンドラーとして動く（.gitkeep も配らない）
	t.Run("R10/ハンドラーは画面なし", func(t *testing.T) {
		e, _ := newWebEnv(t, real)
		assertAPI404(t, webGet(e, "GET", "/"))
		assertAPI404(t, webGet(e, "GET", "/.gitkeep"))
	})
}

// ---------------------------------------------------------------------------
// R11：index.html がディレクトリ／空のファイル
// ---------------------------------------------------------------------------

func TestWebR11_IndexIsDirOrEmpty(t *testing.T) {
	dirFS := fstest.MapFS{
		"index.html":      {Mode: fs.ModeDir | 0o755},
		"index.html/x.js": {Data: []byte(webJS)},
		"assets/a.js":     {Data: []byte(webJS)},
	}
	t.Run("R11/ディレクトリ/判定は画面なし", func(t *testing.T) {
		if hasWebIndex(dirFS) {
			t.Error("index.html がディレクトリなのに画面ありと判定している")
		}
	})
	t.Run("R11/ディレクトリ/印なしは断る", func(t *testing.T) {
		webRefusalRun(t, dirFS, nil)
	})
	t.Run("R11/ディレクトリ/ハンドラーは画面なし（500 にならない）", func(t *testing.T) {
		e, _ := newWebEnv(t, dirFS)
		for _, target := range []string{"/", "/recipes/1", "/index.html", "/assets/a.js"} {
			assertAPI404(t, webGet(e, "GET", target))
		}
	})

	emptyFS := fstest.MapFS{"index.html": {Data: []byte{}}}
	t.Run("R11/空のファイル/判定は画面あり", func(t *testing.T) {
		if !hasWebIndex(emptyFS) {
			t.Error("index.html が空のファイルなのに画面なしと判定している（起動を断ってしまう）")
		}
	})
	t.Run("R11/空のファイル/ハンドラーは 200・空の本文", func(t *testing.T) {
		e, _ := newWebEnv(t, emptyFS)
		for _, target := range []string{"/", "/recipes/1", "/index.html"} {
			for _, m := range []string{"GET", "HEAD"} {
				rec := webGet(e, m, target)
				assertStatus(t, rec, 200)
				if rec.Body.Len() != 0 {
					t.Errorf("%s %s の本文が空ではない: %q", m, target, rec.Body.String())
				}
				assertCacheControl(t, rec, "no-cache")
			}
		}
	})
}

// ---------------------------------------------------------------------------
// R12：panic の 500 は no-cache／HEAD の Content-Length／405 の route
// ---------------------------------------------------------------------------

// rPanicFS は、assets/boom.js を読むと panic する入れ物（調べるところ＝Stat までは通る）。
type rPanicFS struct{ fstest.MapFS }

func (p rPanicFS) ReadFile(name string) ([]byte, error) {
	if name == "assets/boom.js" {
		panic(lgPanicVal)
	}
	return p.MapFS.ReadFile(name)
}

func TestWebR12_PanicOnAssetIs500NoCache(t *testing.T) {
	buf := lgCapture(t)
	base := rPlainFS()
	base["assets/boom.js"] = &fstest.MapFile{Data: []byte(webJS)}
	e, _ := newWebEnv(t, rPanicFS{base})

	// /assets/ の成功（長いキャッシュ）を 1 回通したあとの panic（同じハンドラー）。長いキャッシュを引きずらない
	assertCacheControl(t, webGet(e, "GET", "/assets/app-ABC123.js"), webLongCache)
	buf.Reset()
	rec := lgSafe(t, func() *httptest.ResponseRecorder { return webGet(e, "GET", "/assets/boom.js") })
	assertErr(t, rec, 500, "server_error")
	assertCacheControl(t, rec, "no-cache")
	lgNoLeak(t, buf, lgPanicVal)
	acc := lgAccess(lgLines(t, buf))
	if len(acc) != 1 || acc[0]["route"] != "assets" || acc[0]["level"] != "ERROR" {
		t.Errorf("アクセスログが route=assets・ERROR の 1 行ではない: %v", acc)
	}
}

func TestWebR12_HeadContentLengthSameAsGet(t *testing.T) {
	e, _ := newWebEnv(t, webTestFS())
	for _, target := range []string{"/", "/assets/app-ABC123.js", "/assets/app-ABC123.css", "/recipes/1", "/manifest.json", "/icon-192.png"} {
		t.Run("R12/"+target, func(t *testing.T) {
			g := webGet(e, "GET", target)
			h := webGet(e, "HEAD", target)
			assertStatus(t, g, 200)
			assertStatus(t, h, 200)
			want := strconv.Itoa(g.Body.Len())
			if got := g.Header().Get("Content-Length"); got != want {
				t.Errorf("GET の Content-Length = %q、期待 %q", got, want)
			}
			if got := h.Header().Get("Content-Length"); got != want {
				t.Errorf("HEAD の Content-Length = %q、GET と同じ %q のはず", got, want)
			}
			if h.Body.Len() != 0 {
				t.Errorf("HEAD に本文がある: %q", h.Body.String())
			}
		})
	}
}

func TestWebR12_Method405Route(t *testing.T) {
	buf := lgCapture(t)
	e, _ := newWebEnv(t, webTestFS())
	cases := []struct{ method, target, route string }{
		{"PUT", "/assets/x.js", "assets"},
		{"POST", "/assets/app-ABC123.js", "assets"},
		{"POST", "/", "web"},
		{"DELETE", "/login", "web"},
	}
	for _, c := range cases {
		t.Run("R12/"+c.method+" "+c.target, func(t *testing.T) {
			rec, line := lgDo(t, e, buf, c.method, c.target, nil, "")
			assertStatus(t, rec, http.StatusMethodNotAllowed)
			lgCheckAccess(t, line, c.method, 405)
			if line["route"] != c.route {
				t.Errorf("route = %v、期待 %q", line["route"], c.route)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// R1（上限）：待ちが healthzTimeout を超えたら 503（unavailable・no-store）
// ---------------------------------------------------------------------------

func TestWebR1_HealthzTimeoutIs503AfterWait(t *testing.T) {
	buf := lgCapture(t)
	e, path := newWebEnv(t, webTestFS())

	// 上限を短くする（ハンドラーを呼ぶ goroutine を作る前に書きかえ、テストの最後に戻す）
	old := healthzTimeout
	healthzTimeout = 200 * time.Millisecond
	t.Cleanup(func() { healthzTimeout = old })

	// 外の接続が BEGIN IMMEDIATE を持つ（R1 と同じ書き方）。healthz が待たされる間、手放さない
	other, err := sql.Open("sqlite", fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	other.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = other.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn, err := other.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		t.Fatalf("書き込みの予約を取れない: %v", err)
	}
	released := false
	release := func() {
		if released {
			return
		}
		released = true
		_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		_ = conn.Close()
	}
	t.Cleanup(release)

	// 登録が DB の接続（1 本）を取って、ロックの空きを待つ。そのあいだ healthz は接続を取れない
	regDone := make(chan *httptest.ResponseRecorder, 1)
	go func() { regDone <- e.register(defaultReg(1)) }()
	deadline := time.Now().Add(3 * time.Second)
	for e.store.DB().Stats().InUse == 0 {
		if time.Now().After(deadline) {
			t.Fatal("登録が DB の接続を取らない（テストの前提が作れない）")
		}
		time.Sleep(time.Millisecond)
	}

	for _, m := range []string{"GET", "HEAD"} {
		hzDone := make(chan *httptest.ResponseRecorder, 1)
		go func() { hzDone <- webGet(e, m, "/api/healthz") }()
		select {
		case rec := <-hzDone:
			if m == "GET" {
				assertErr(t, rec, 503, "unavailable")
			} else {
				assertStatus(t, rec, 503)
			}
			assertCacheControl(t, rec, "no-store")
		case <-time.After(10 * time.Second):
			t.Fatalf("%s healthz が 10 秒たっても返らない（上限が効いていない）", m)
		}
	}

	// 予約を手放せば、待っていた登録は通る（偽の失敗を残さない）
	release()
	select {
	case rec := <-regDone:
		assertStatus(t, rec, 201)
	case <-time.After(15 * time.Second):
		t.Fatal("登録が 15 秒たっても返らない")
	}
	_ = buf
}
