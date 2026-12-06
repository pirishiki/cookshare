package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"runtime/debug"
	"sort"
	"strings"
	"time"
)

// 構造化ログ（log/slog）。決まりは docs/scenarios-logging.md。
//   - 標準出力に JSON 1 行 = 1 件で出す（アプリ自身はファイルに保存しない）
//   - 1 回のリクエストにつき、終わったときにアクセスログ（msg="request"）を必ず 1 行出す
//   - 同じリクエストの中の行（DB の不調・panic・書き出しの失敗）には、同じ request_id を付ける
//   - 本文・クエリ文字列・Authorization ヘッダー・メール・パスワードは出さない

// logOutput は、ログの出力先。本番は標準出力。テストで差しかえられるように変数にしてある
var logOutput io.Writer = os.Stdout

// setupLogging は、w に JSON 1 行 = 1 件で書く slog を作り、全体の既定（slog.Default）にする。
// slog.SetDefault は標準の log パッケージの出力先も同じ handler に向けるので、
// net/http などが log で出す行も JSON になり、標準エラーには出ない
func setupLogging(w io.Writer) {
	setupLoggingLevel(w, slog.LevelInfo)
}

// setupLoggingLevel は、setupLogging と同じ形で、出す重さの下限（level）も決める。
// 下限より軽い行は、handler が捨てる（呼ぶ側で「出すかどうか」を書き分けない）
func setupLoggingLevel(w io.Writer, level slog.Level) {
	slog.SetDefault(slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{Level: level})))
}

const (
	envLogLevel   = "COOKSHARE_LOG_LEVEL" // 出す重さの下限を決める環境変数（決まりは docs/scenarios-logging.md の 2.9 節）
	refusedLogMsg = "refused"             // 断った理由の行の msg（ほかの行には使わない）
	logLevelDebug = "debug"               // 読める値と、起動の行の log_level に出す名前
	logLevelInfo  = "info"
)

// parseLogLevel は、環境変数の値を読む純粋な関数。読めるのは debug・info・空の 3 つだけ（大文字と小文字は区別しない）。
// 前後の空白は取らない（" debug" は読めない値）。取ると、「どの値なら効くか」が設計書とずれていく。
// warn・error を受けないのは、INFO のアクセスログが消えると、見張りが動いていた証拠（/api/healthz の行）も消えるため。
// 読めない値を INFO に倒さず ok=false で返すのは、DEBUG にしたつもりで行が出ない（設定が黙って使われない）のを防ぐため
func parseLogLevel(s string) (level slog.Level, name string, ok bool) {
	// 小文字にするのは、英字の A〜Z だけ。strings.ToLower は使わない：
	// Unicode の決まりで「İ」（U+0130）が「i」になり、"İnfo" が info として読めてしまう（設計書の「読める値は 3 つだけ」とずれる）
	lower := strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' {
			return r + ('a' - 'A')
		}
		return r
	}, s)
	switch lower {
	case "", logLevelInfo:
		return slog.LevelInfo, logLevelInfo, true
	case logLevelDebug:
		return slog.LevelDebug, logLevelDebug, true
	}
	return slog.LevelInfo, "", false
}

// refusalOf は、400 番台の返事に渡す値から、断った理由（code と、項目の名前）を取り出す。
// 取り出せるのは、エラーの返事の 3 つの型だけ。ほかの値（ただの map など）は ok=false
// （writeJSON が ERROR の行にして、作りのまちがいを知らせる）。
// 名前は昇順に並べる（map は順番が毎回変わるので、そのまま出すと同じ断りでも行がちがって見える）。
// 取り出すのは名前だけ：fields の値（理由の文）・detail・409 の返事に入るレシピの中身は、ここで捨てる
func refusalOf(v any) (code string, names []string, ok bool) {
	switch b := v.(type) {
	case errorBody:
		for k := range b.Fields {
			names = append(names, k)
		}
		sort.Strings(names)
		return b.Code, names, true
	case conflictBody:
		return b.Code, nil, true
	case parentConflictBody:
		return b.Code, nil, true
	}
	return "", nil, false
}

const (
	accessLogMsg  = "request"   // アクセスログの msg（ほかの行には使わない）
	routeUnmatch  = "unmatched" // どの道にも当てはまらないときの route
	routeHealthz  = "healthz"   // /api/healthz の route
	routeWeb      = "web"       // 画面の道（/・画面の URL・/favicon.ico など。画面ありのときだけ）
	routeAssets   = "assets"    // /assets の下（画面ありのときだけ）
	maxLogPathLen = 200         // path は 200 文字（rune の数）まで
)

// reqState は、1 回のリクエストの間だけ使う、ログの入れ物。
// context と、包んだ ResponseWriter の両方から同じものを指す（ポインタ）ので、
// 途中で書きこんだ user_id が、最後のアクセスログに入る
// （request_id は logger に付けてあるので、別に持たない）
type reqState struct {
	logger *slog.Logger // request_id を付けた logger
	userID int64        // ログイン済みと分かったときだけ 0 以外（利用者番号は 1 から）
}

type reqStateKey struct{}

// stateFrom は、context から入れ物を取り出す（ミドルウェアを通っていなければ nil）
func stateFrom(ctx context.Context) *reqState {
	st, _ := ctx.Value(reqStateKey{}).(*reqState)
	return st
}

// setLogUser は、札の確認が成功したときに、利用者番号を入れ物に書く（アクセスログの user_id になる）
func setLogUser(r *http.Request, userID int64) {
	if st := stateFrom(r.Context()); st != nil {
		st.userID = userID
	}
}

// stageErr は、失敗した段の名前を付ける（500 のログで、始める前の失敗か、読んでいる途中の失敗かを分けられるように）。
// err が nil なら nil のまま返す（nil を %w で包むと、nil でないエラーになる）
func stageErr(stage string, err error) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("%s：%w", stage, err)
}

// heldLogs は、DB の接続を持つ関数が「あとで出す ERROR の行」をためる入れ物。接続を持つ関数はログを書かない
// （ログの行き先が詰まると、1 本しかない接続を持ったまま待ち、全部の要求が止まる。決まりは conn_held_static_test.go）。
// 呼び出し元は、読む関数を抜けて（接続が返って）から、成功でも失敗でも flush する。
// **flush は defer でも呼ぶ**（途中で panic すると、すぐ後ろの flush まで来ず、ためた行が消える。conn_held_static_test.go が止める）。
// すぐ後ろの flush も残す（ほかの行との順番を変えないため）。flush は出したあと空にするので、defer の分は 2 回目を出さない
type heldLogs []heldLog

type heldLog struct {
	msg   string
	attrs []any
}

func (l *heldLogs) add(msg string, attrs ...any) {
	*l = append(*l, heldLog{msg: msg, attrs: attrs})
}

// flush はポインタで受ける（値で受けると、`defer logs.flush(w)` が defer を書いた時点の空の一覧を出してしまう）
func (l *heldLogs) flush(w http.ResponseWriter) {
	pending := *l
	*l = nil // 先に空にする（出している途中で panic しても、defer の分が同じ行をもう一度出さない）
	for _, e := range pending {
		reqLogger(w).Error(e.msg, e.attrs...)
	}
}

// reqLogger は、ResponseWriter から、そのリクエストの logger を取り出す。
// serverError・writeJSON は r を受け取らないので、包んだ ResponseWriter のほうから探す。
// ミドルウェアを通っていない（テストが a.serve を直接呼ぶ等）ときは、全体の既定を使う
func reqLogger(w http.ResponseWriter) *slog.Logger {
	if lw, ok := w.(*logWriter); ok {
		return lw.st.logger
	}
	return slog.Default()
}

// logPanic は、受け止めた panic のエラーの行（ERROR）を 1 行出す。
// panic の値そのもの（%v）は出さない。本文の中身や札が入っていることがあるため、種類（型の名前）だけ。
// 呼び出しの道すじ（stack）は関数名・ファイル・行と、引数の生の数値なので出す。
// 生の数値には、文字の引数の「長さ（len）」とポインタがふくまれる（文字の中身は出ない）。
// たとえばパスワードを受け取った関数の行から、パスワードの文字数は分かる。
// ファイルの場所（ビルドした PC のフォルダ名）が出ないように、本番のビルドは -trimpath で行う。
// recover した defer の中で呼ぶこと（まだ巻き戻していないので、stack に panic した場所が入る）
func logPanic(logger *slog.Logger, rec any) {
	logger.Error("想定外の失敗（panic）",
		"panic_type", fmt.Sprintf("%T", rec),
		"stack", string(debug.Stack()))
}

// tryWriteServerError は、書き出し前の panic のあとで 500 の JSON を返す。
// 書き出しそのものが panic する（壊れた接続の包みなど）こともあるので、ここで受け止めて false を返す
// （受け止めないと、アクセスログの行を出す前に 2 回目の panic が外へ漏れ、その値が net/http の行に出てしまう）
func tryWriteServerError(lw *logWriter) (ok bool) {
	defer func() {
		if recover() != nil {
			ok = false
		}
	}()
	// /assets/ の成功のために付けた長いキャッシュ（1 年・immutable）が残ったまま 500 を返すと、
	// CloudFront やブラウザがエラーの返事を 1 年持ち続けることがある。画面の返事と同じ no-cache に戻す
	if lw.Header().Get("Cache-Control") == cacheImmortal {
		lw.Header().Set("Cache-Control", cacheNoCache)
	}
	writeError(lw, http.StatusInternalServerError, "server_error", textServer, nil)
	return true
}

// unwrapWriter は、包んだ ResponseWriter を、いちばん内側（net/http の本物）までほどく。
// http.MaxBytesReader は、本物の ResponseWriter にだけある（外から名前を呼べない）しるしを見て、
// 上限を超えたときに「返事のあと接続を閉じる（Connection: close）」を付ける。
// 包んだまま渡すと、そのしるしが見えず、接続が閉じられなくなる（ログを入れる前の動きが変わる）ので、ほどいて渡す
func unwrapWriter(w http.ResponseWriter) http.ResponseWriter {
	for {
		u, ok := w.(interface{ Unwrap() http.ResponseWriter })
		if !ok {
			return w
		}
		w = u.Unwrap()
	}
}

// logMethod は、ログに出すメソッド。決まったメソッド以外は "OTHER" にする。
// メソッドはトークンに使える字なら長さの上限がなく（ヘッダー全体の上限 1MB まで）、
// そのまま出すと 1 行が巨大になる・集計の種類が無限に増えるため
func logMethod(m string) string {
	switch m {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete,
		http.MethodHead, http.MethodOptions, http.MethodPatch:
		return m
	}
	return "OTHER"
}

// newRequestID は、暗号用の乱数 8 バイトを 16 進 16 文字にする。
// クライアントの X-Request-Id は信用しない（偽の id で別のリクエストの行に紛れこませられるため）
func newRequestID() string {
	var b [8]byte
	// Go 1.24 からの crypto/rand.Read は失敗しない（失敗したらプロセスが止まる）ので、err は見ない
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// logWriter は、返事の状態番号を覚えるために ResponseWriter を包んだもの
type logWriter struct {
	http.ResponseWriter
	st     *reqState
	status int  // 最初に書き出した状態番号
	wrote  bool // 状態番号を書き出したか
}

func (lw *logWriter) WriteHeader(code int) {
	// 1xx（途中の知らせ）は最後の状態番号ではないので、覚えずにそのまま渡す
	if code < 200 {
		lw.ResponseWriter.WriteHeader(code)
		return
	}
	// 2 回目以降は渡さない（panic の前に書き出しが始まっていた場合など。
	// 渡しても無視され、net/http が「superfluous」の行を出すだけなので）
	if lw.wrote {
		return
	}
	lw.status, lw.wrote = code, true
	lw.ResponseWriter.WriteHeader(code)
}

func (lw *logWriter) Write(p []byte) (int, error) {
	if !lw.wrote {
		lw.WriteHeader(http.StatusOK) // 状態番号を書かずに本文を書いたら 200（net/http と同じ）
	}
	return lw.ResponseWriter.Write(p)
}

// Unwrap は、http.ResponseController が、包む前の ResponseWriter（Flush など）にたどり着けるようにする
func (lw *logWriter) Unwrap() http.ResponseWriter { return lw.ResponseWriter }

// withAccessLog は、next の前後でアクセスログを出すミドルウェア。
// logger は NewHandler が呼ばれた時点の slog.Default()。
// next の panic は、ここで受け止める（契約。docs/scenarios-logging.md の 2.8 節）：
//   - エラーの行（ERROR・同じ request_id）を 1 行出す。panic の値は出さない（種類と stack だけ）
//   - 書き出し前なら 500 の JSON を返して、ふつうに戻る（外へ漏らさない）
//   - 書き出し後なら 500 の JSON を足さず、行を出したあと http.ErrAbortHandler を投げて接続ごと切る
//   - next 自身が ErrAbortHandler を投げた（わざと切る）ときは panic として扱わない：
//     書き出し前でも 500 を書かず、stack つきのエラー行も出さず、アクセスログは WARN・aborted:true で、そのまま切る
//
// ErrAbortHandler 以外の panic では、アクセスログは ERROR・panic:true
func withAccessLog(logger *slog.Logger, next http.HandlerFunc) http.Handler {
	return withAccessLogRoute(logger, next, routeOf)
}

// withAccessLogRoute は、withAccessLog の中身。route の決め方（route）だけを差しかえられる
// （画面ありのときは webRouteOf。画面なしのときは routeOf で、今までどおり）
func withAccessLogRoute(logger *slog.Logger, next http.HandlerFunc, route func(string) string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 時間は本物の時計で測る（アプリの Clock はテストで差しかえられ、止まっていたり panic したりする）
		// duration_ms は、この handler が呼ばれてから終わるまで。
		// ヘッダーを読む時間（handler の前）と、net/http が handler のあとで行う最後の書き出し（flush）は含まない
		start := time.Now()
		id := newRequestID()
		st := &reqState{logger: logger.With("request_id", id)}
		// ヘッダーは状態番号を書き出す前に入れる必要があるので、最初に入れる（成功・失敗・404 のどれでも付く）
		w.Header().Set("X-Request-Id", id)
		lw := &logWriter{ResponseWriter: w, st: st}
		r = r.WithContext(context.WithValue(r.Context(), reqStateKey{}, st))

		// defer なので、panic が外まで漏れても・相手が切断しても、必ず 1 行出す
		defer func() {
			rec := recover()
			// next 自身がわざと接続を切った（ErrAbortHandler そのもの）ときは、panic ではなく「意図した中断」として扱う
			aborted := rec == http.ErrAbortHandler
			panicked := rec != nil && !aborted
			abort := aborted // true なら、行を出したあと ErrAbortHandler を投げて接続ごと切る
			if panicked {
				// エラーの行は、500 を書くより前に出す（書き出しで止まっても、行は残る）
				logPanic(st.logger, rec)
				switch {
				case lw.wrote:
					// 状態番号（200 など）をもう書き出し始めていたら、500 に変えられない。
					// ここで 500 の本文を書くと「200 なのに中身はエラーの JSON」（しかも前の本文の続き）になり、
					// 画面が成功と取りちがえるので、書かずに接続ごと切る（相手には失敗として届く）
					abort = true
				default:
					// まだ何も書き出していないので、決まった形の 500 を返せる。書き出しに失敗したら、切る
					abort = !tryWriteServerError(lw)
				}
			}
			status := lw.status
			// 相手が先に切断して、handler が何も書かずに戻った（鍵の待ち・healthz の待ちで諦めた）。
			// net/http は 200 を書くことになるが、相手はもういないので、何も送っていない＝0 と記録する。
			// 200・INFO のままだと、保存していないのに成功に見える（X13。4-1 の見直しのサーバーの F1）。
			// ここで呼ぶ defer は ServeHTTP から戻る前なので、r.Context() が終わっているのは相手の切断のときだけ
			clientGone := !lw.wrote && !panicked && !aborted && r.Context().Err() != nil
			if !lw.wrote {
				// 何も書き出さずに終わったら、net/http は 200 を返す。panic で切るときは 500 扱い
				status = http.StatusOK
				if aborted || clientGone {
					// わざと切った・相手が切断したときは、相手に何も送っていない（200 と書くと事実とちがう）ので 0
					status = 0
				}
				if panicked {
					status = http.StatusInternalServerError
				}
			}
			level := slog.LevelInfo
			if status >= 500 || panicked {
				level = slog.LevelError
			} else if aborted || clientGone {
				// わざとの中断・相手の切断は ERROR ではなく WARN（panic ではないが、普通の完了でもない）
				level = slog.LevelWarn
			}
			attrs := []slog.Attr{
				slog.String("method", logMethod(r.Method)),
				slog.String("path", cutRunes(r.URL.Path, maxLogPathLen)),
				slog.String("route", route(r.URL.Path)),
				slog.Int("status", status),
				slog.Int64("duration_ms", time.Since(start).Milliseconds()),
			}
			if st.userID != 0 {
				attrs = append(attrs, slog.Int64("user_id", st.userID))
			}
			if panicked {
				attrs = append(attrs, slog.Bool("panic", true))
			}
			if aborted {
				attrs = append(attrs, slog.Bool("aborted", true))
			}
			if clientGone {
				attrs = append(attrs, slog.Bool("client_gone", true))
			}
			st.logger.LogAttrs(context.Background(), level, accessLogMsg, attrs...)
			if abort {
				// 行を出したあと、http.ErrAbortHandler にして上へ投げ直す（接続は切られる）。
				// 元の値のまま投げると、net/http が「http: panic serving」の行を、panic の値（本文の中身や札が
				// 入っていることがある）と相手の IP つきで出してしまう。ErrAbortHandler なら net/http は何も出さない
				panic(http.ErrAbortHandler)
			}
		}()
		next(lw, r)
	})
}

// routeOf は、道を集計しやすい型にする（レシピの番号は {id}）。serve の振り分けと同じ決まりで判定する
func routeOf(path string) string {
	switch path {
	case "/api/auth/register", "/api/auth/login", "/api/auth/refresh", "/api/auth/logout", "/api/auth/me", "/api/recipes", "/api/me/received", "/api/me/stories",
		"/api/me/revenge-waiting", "/api/me/staples", "/api/me/wants", "/api/me/favorites":
		return path
	}
	if name := userRouteName(path); name != "" {
		return name // /api/users/{id}・/follow・/followers・/following（3-6）
	}
	if id, ok := recipeCommentsID(path); ok && id != 0 {
		return routeRecipeComments
	}
	if _, ok := commentItemID(path); ok {
		return routeComment
	}
	if id, ok := recipePhotoID(path); ok && id != 0 {
		return routePhoto // /api/recipes/{id}/photo
	}
	if k, id, ok := recipeMarkRoute(path); ok && id != 0 {
		return k.route // /api/recipes/{id}/staple・want・favorite
	}
	if id, ok := cookDismissID(path); ok && id != 0 {
		return "/api/cooks/{id}/dismiss"
	}
	if id, ok := tipThanksID(path); ok && id != 0 {
		return "/api/tips/{id}/thanks"
	}
	if id, ok := recipeTipsID(path); ok && id != 0 {
		return "/api/recipes/{id}/tips"
	}
	if id, ok := cookTipID(path); ok && id != 0 {
		return "/api/cooks/{id}/tip"
	}
	if id, ok := cookItemID(path); ok && id != 0 {
		return "/api/cooks/{id}"
	}
	if rest, ok := strings.CutPrefix(path, "/api/recipes/"); ok {
		if id, mine, ok := cookRoute(path); ok && id != 0 {
			if mine {
				return "/api/recipes/{id}/cooks/mine"
			}
			return "/api/recipes/{id}/cooks"
		}
		if _, ok := parseRecipeID(rest); ok {
			return "/api/recipes/{id}"
		}
		// 差分・家系図の道（serve と同じ決まり：/diff・/family の前が番号として読めるときだけ）
		if id, sub, ok := recipeSubPath(path); ok && id != 0 {
			return "/api/recipes/{id}/" + sub
		}
	}
	if path == "/api/healthz" {
		return routeHealthz // 画面の有無によらず出る道（A1）
	}
	// 番号として読めないレシピの道（/api/recipes/abc）も、存在しない道も、ここ
	return routeUnmatch
}

// webRouteOf は、画面ありのときの route。API の道（/api ちょうど・/api/ で始まる）は routeOf と同じ。
// それ以外は、/assets の下なら assets、ほかは全部 web（200・404・405 のどれでも。docs/scenarios-web.md の A2）。
// 画面の道は数が限られない（でたらめな道も来る）ので、道ごとの値にせず、この 2 つにまとめる
func webRouteOf(path string) string {
	if isAPIPath(path) {
		return routeOf(path)
	}
	if isAssetsPath(path) {
		return routeAssets
	}
	return routeWeb
}

// cutRunes は、s を先頭から max 文字（rune の数）までにする。文字の途中では切らない。
// UTF-8 として壊れた並びは 1 バイトを 1 文字と数える（range の決まり。JSON にするとき U+FFFD になる）
func cutRunes(s string, max int) string {
	n := 0
	for i := range s {
		if n == max {
			return s[:i]
		}
		n++
	}
	return s
}
