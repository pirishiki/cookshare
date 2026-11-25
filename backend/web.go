package main

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"
)

// 画面（Vue のビルド結果）を配る・生きているかの確認（/api/healthz）。決まりは docs/scenarios-web.md。
//   - 画面のファイルは、ビルドのとき frontend/dist を backend/web/ にコピーして、実行ファイルに埋め込む
//     （scripts/build-linux.sh）。backend/web/ の中身は Git に入れない（.gitkeep だけ）
//   - /api（ちょうど）と /api/ で始まる道は API だけが受け持つ。画面のための道が API の 404 を横取りしない
//   - http.FileServer・http.ServeMux・http.ServeContent は使わない。勝手な転送（3xx）や道の整形、
//     Range・条件つき要求への答え（206・304・416）をさせないため

// embeddedWeb は、backend/web/ の中身。all: を付けるのは、.gitkeep のように「.」で始まる名前も入れるため
// （付けないと、web/ の中が .gitkeep だけのとき「埋め込むものがない」でビルドが失敗する）。
// 入れたあとで配らないようにするのは badWebPath（「.」で始まる要素は 404）
//
//go:embed all:web
var embeddedWeb embed.FS

// webFiles は、realMain が読む画面のファイルの入れ物（index.html・assets/ を直下に持つ）。
// 本番は埋め込んだもの。テストは書きかえる。nil・index.html なしは「画面なし」
var webFiles fs.FS = mustSubWeb()

// mustSubWeb は、埋め込んだ入れ物から web/ の下だけを取り出す（道の先頭に web/ を付けずに読めるように）
func mustSubWeb() fs.FS {
	sub, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		// "web" は決まった正しい名前なので、ここには来ない（来たらビルドの作りが壊れている）
		panic(err)
	}
	return sub
}

const (
	cacheNoStore  = "no-store"                            // API の返事（札や個人の中身を、どこにも残させない）
	cacheNoCache  = "no-cache"                            // 画面の返事・画面側の 404・405（毎回、新しい版か確かめさせる）
	cacheImmortal = "public, max-age=31536000, immutable" // /assets/ の成功だけ（ファイル名に中身の印が付くので、変わらない）

	textUnavail = "データベースを使えません"
)

// healthzTimeout は、healthz の読み取りを待つ最長の時間。
// DB の接続は 1 本なので、本物の要求が接続を使っているあいだ healthz は待たされる。
// 本物の要求が待てる上限（busy_timeout の 5 秒）より長くしておけば、本物の要求が通せるあいだは healthz も成功する
// （短いと、アプリは正常なのに偽の 503 を返す）。止まった DB でいつまでも待たせない上限でもある。
// テストが短い値に書きかえられるよう、定数ではなく変数にしている
var healthzTimeout = 8 * time.Second

// webContentTypes は、拡張子（小文字）→ Content-Type の決まった表（docs/scenarios-web.md の R7）。
// OS の登録（mime.TypeByExtension）に頼ると、環境によって値がゆれるので、ここで固定する
var webContentTypes = map[string]string{
	".html":        "text/html; charset=utf-8",
	".js":          "text/javascript; charset=utf-8",
	".mjs":         "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".json":        "application/json; charset=utf-8",
	".webmanifest": "application/manifest+json",
	".map":         "application/json",
	".svg":         "image/svg+xml",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".jpeg":        "image/jpeg",
	".webp":        "image/webp",
	".gif":         "image/gif",
	".ico":         "image/x-icon",
	".woff2":       "font/woff2",
	".woff":        "font/woff",
	".txt":         "text/plain; charset=utf-8",
}

// isAPIPath は、API の道（/api ちょうど・/api/ で始まる）かを調べる。/apixyz は API ではない（画面の道）
func isAPIPath(p string) bool {
	return p == "/api" || strings.HasPrefix(p, "/api/")
}

// isAssetsPath は、/assets（ちょうど）と /assets/ の下かを調べる。ここは、ファイルがなければ必ず 404
func isAssetsPath(p string) bool {
	return p == "/assets" || strings.HasPrefix(p, "/assets/")
}

// hasWebIndex は、入れ物に index.html（ふつうのファイル）があるかを調べる。なければ「画面なし」
func hasWebIndex(fsys fs.FS) bool {
	if fsys == nil {
		return false
	}
	info, err := fs.Stat(fsys, "index.html")
	return err == nil && info.Mode().IsRegular()
}

// NewHandlerWithWeb は、画面のファイル（web）も配るアプリ全体を返す。
// web が nil・index.html がないときは、NewHandler と同じ（画面なし）
func NewHandlerWithWeb(store *Store, clock Clock, jwtSecret string, web fs.FS) http.Handler {
	ps, err := photoStoreFromEnv()
	if err != nil {
		slog.Default().Error("写真の置き場の設定がまちがっています", "err", err)
	}
	return newHandlerWithWebPhotos(store, clock, jwtSecret, web, ps)
}

// newHandlerWithWebPhotos は、NewHandlerWithWeb の置き場を呼び出し側が渡す版（本番の起動は、環境変数を 1 回だけ読んで渡す）
func newHandlerWithWebPhotos(store *Store, clock Clock, jwtSecret string, web fs.FS, ps PhotoStore) http.Handler {
	a := newAppWithPhotos(store, clock, jwtSecret, ps)
	if hasWebIndex(web) {
		a.web = web
	}
	// 画面があるときだけ、画面の道の route を web・assets にする（画面なしのときは、今までどおり unmatched）
	route := routeOf
	if a.web != nil {
		route = webRouteOf
	}
	return withAccessLogRoute(a.log, a.serve, route)
}

// badWebPath は、画面の道として受け付けない形かを調べる（入れ物の外を読ませない・転送のもとを作らない・隠しファイルを配らない）。
// fs.ValidPath も見るが、それより前に、ここで次を断る：
//   - バックスラッシュ（Windows の区切り。\.. で外へ出る形を作らせない）
//   - NUL（ファイル名の途中で切れる扱いの OS がある）
//   - 先頭の //（//evil.com は、転送に使われると別のサイトへ飛ぶ道になる）
//   - 「.」で始まる要素（「..」＝ひとつ上へ戻る、.gitkeep・.env のような隠しファイル）
func badWebPath(p string) bool {
	if strings.ContainsAny(p, "\\\x00") || strings.HasPrefix(p, "//") {
		return true
	}
	for _, seg := range strings.Split(p, "/") {
		if strings.HasPrefix(seg, ".") {
			return true
		}
	}
	return false
}

// webContentType は、拡張子から Content-Type を決める。決まった表（webContentTypes）だけを見て、
// 表にない拡張子は application/octet-stream
func webContentType(name string) string {
	if ct, ok := webContentTypes[strings.ToLower(path.Ext(name))]; ok {
		return ct
	}
	return "application/octet-stream"
}

// serveWeb は、画面の道（/api 以外）を受け持つ。a.web が nil でないときだけ呼ばれる。
// Cache-Control は serve の入口で no-cache にしてある（/assets/ の成功だけ、ここで長いキャッシュに上書きする）
func (a *App) serveWeb(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", textMethod, nil)
		return
	}
	p := r.URL.Path // ? 以降（クエリ）は見ない
	if badWebPath(p) {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	assets := isAssetsPath(p)
	// 拡張子のない画面の道（/recipes/12/ など）は、末尾の / を（複数でも）取ってから扱う。
	// /assets の下は取らない（/assets/・/assets// は、ファイルではないので 404 のまま）
	if !assets && len(p) > 1 && strings.HasSuffix(p, "/") {
		p = strings.TrimRight(p, "/")
		if path.Ext(p) != "" {
			// /favicon.ico/ のような「拡張子つき＋末尾 /」はファイルの名前ではない
			writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
			return
		}
	}
	name := strings.TrimPrefix(p, "/")
	if name == "" {
		name = "index.html"
	}
	// fs.ValidPath は、空の要素（a//b）・「.」の要素・末尾の /（/assets/）を断る
	if !fs.ValidPath(name) {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}

	// 振り分けの決まり：
	//   1. 入れ物にふつうのファイルとしてあれば、それを返す
	//   2. /assets の下は、なければ必ず 404（古い版の JS の場所に HTML を返すと、画面が壊れるため）
	//   3. 拡張子つき（/favicon.ico・/robots.txt など）で、ないものは 404
	//   4. それ以外（拡張子なし＝画面の URL。/recipes/12 など）は index.html（履歴モード）
	info, err := fs.Stat(a.web, name)
	switch {
	case err == nil && info.Mode().IsRegular():
		// 1. あるファイル
	case err != nil && !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, fs.ErrInvalid):
		serverError(w, "画面のファイルを調べられません", err)
		return
	case assets || path.Ext(name) != "":
		// 2・3（ディレクトリ /assets もここ。ファイルの一覧は出さない）
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	default:
		name = "index.html" // 4
	}

	data, err := fs.ReadFile(a.web, name)
	if err != nil {
		// 調べたあとで読めない（入れ物が壊れている）。埋め込みでは起きないが、黙って空を返さない
		serverError(w, "画面のファイルを読めません", err)
		return
	}
	// 自分で返す（http.ServeContent は Range・If-Range・If-None-Match・If-Modified-Since に答えて
	// 206・304・416 を出し、416 のときは Cache-Control を消してしまう）。
	// これらのヘッダーは見ない：いつも 200 で全体を返す。Accept-Ranges も付けない
	h := w.Header()
	h.Set("Content-Type", webContentType(name))
	h.Set("Content-Length", strconv.Itoa(len(data)))
	if assets {
		h.Set("Cache-Control", cacheImmortal)
	}
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return // HEAD は状態番号とヘッダー（GET と同じ Content-Length）だけ。本文なし
	}
	_, _ = w.Write(data)
}

// healthz は、生きているかの確認（GET・HEAD）。札は要らない。
// DB のアプリの表を 1 件読むだけ（書き込まない・トランザクションを開かない）。読めれば 200、読めなければ 503
func (a *App) healthz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), healthzTimeout)
	defer cancel()
	status := http.StatusOK
	var body any = map[string]string{"status": "ok"}
	if err := a.store.CheckReadable(ctx); err != nil {
		// 相手が先に切断したときは、DB の不調ではなく、返事を読む相手ももういない。
		// 何も書かずに戻る（ERROR のログも 503 も出さない。acquireSlot の切断と同じ扱い）。
		// 時間切れ（DeadlineExceeded）はここに入らず、下で 503 になる
		if errors.Is(r.Context().Err(), context.Canceled) {
			// 何も書かずに戻ると、アクセスログは 200・INFO になる。DB が詰まっている間に、監視（curl -m など）が
			// 先に切ったことがログのどこにも出ないと見落とすので、WARN を 1 行だけ残す（ERROR ではない）
			reqLogger(w).Warn("healthz：待っている間に相手が切断しました", "err", err)
			return
		}
		// 理由（DB のエラー文）は返事に出さず、ログにだけ残す
		reqLogger(w).Error("healthz：データベースを読めません", "err", err)
		status = http.StatusServiceUnavailable
		body = errorBody{Code: "unavailable", Detail: textUnavail}
	}
	if r.Method == http.MethodHead {
		// HEAD は状態番号とヘッダーだけ（本文なし）
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(status)
		return
	}
	writeJSON(w, status, body)
}
