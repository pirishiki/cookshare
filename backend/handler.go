package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"hash/fnv"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"
)

// エラーの返事に入れる、人が読む日本語の文
const (
	textInvalid      = "入力内容に誤りがあります"
	textReadFail     = "送られてきた内容を読み取れませんでした"
	textNotFound     = "見つかりません"
	textForbidden    = "自分のレシピだけ変更できます"
	textMethod       = "この操作はできません"
	textUnsupported  = "送られてきた形式に対応していません"
	textServer       = "サーバーでエラーが起きました"
	textRelogin      = "もう一度ログインしてください"
	textBadCred      = "メールアドレスまたはパスワードが正しくありません"
	textTooMany      = "しばらく待ってから試してください"
	textRefreshEmpty = "リフレッシュトークンを入力してください"
)

// 本文の上限は道ごとに持つ（巨大な本文でメモリを使い切られないように）。
//   - maxBodyBytes：ほとんどの道は 64KB まで
//   - maxCreateBodyBytes：レシピの投稿（POST /api/recipes）だけ 128KB まで。アレンジでは親の材料・手順の写し（parentCopy）が付き、
//     材料・手順が上限いっぱいの親では、自分の入力と写しで 64KB を超えて、正しい入力が 400 になるため（docs/api-design-arrange.md 3 節）
const (
	maxBodyBytes       = 1 << 16
	maxCreateBodyBytes = 1 << 17
)

// App は、全部の道に共通する持ち物
type App struct {
	store  *Store
	clock  Clock
	secret []byte // 札の署名の鍵

	// ログインの「ロックの確認→パスワードの照合→失敗の記録」を、同じメールでは 1 本ずつ順番にするための鍵。
	// メールごとに鍵を作ると、でたらめなメールで鍵が増え続けるので、決まった数の鍵をメールの値で割りふる。
	// 鍵は「容量 1 の入れ物」：入れられたら鍵を持っている。待つ間に相手が切断したら、待つのをやめられる
	// （sync.Mutex は待ちをやめられない）
	loginMu [loginMuCount]chan struct{}

	// レシピの投稿で、同じ人・同じ番号札（Idempotency-Key）の処理を 1 本ずつ順番にするための鍵。
	// 作りは loginMu と同じ（決まった数の鍵を、人と番号札の値で割りふる）
	idemMu [idemMuCount]chan struct{}

	// テスト用の合図：番号札の鍵がふさがっていて、待ちに入るときに呼ばれる（本番では nil）
	idemWaitHook func()

	// テスト用の差しこみ口：投稿（op＝"create"）・編集（"edit"）・削除（"delete"）・登録（"register"。上限の前確認と bcrypt のあと）の
	// トランザクションを始める直前に呼ばれる（本番では nil）。
	// 同時に動いたときの先後（投稿が先か、親の削除・編集が先か）を、時間ではなく順番で固定して確かめるために使う
	beforeTxHook func(op string)

	// テスト用の合図：ログインの鍵がふさがっていて、待ちに入るときに呼ばれる（本番では nil）。
	// 「待ちに入った」を、時間の長さ（sleep）で当てずに、合図で知るために使う
	loginWaitHook func()

	// ログの出力先。NewHandler（newApp）が呼ばれた時点の slog.Default()
	log *slog.Logger

	// 画面のファイルの入れ物（index.html・assets/ を直下に持つ）。nil は画面なし（NewHandler）。
	// NewHandlerWithWeb が、index.html があるときだけ入れる
	web fs.FS

	// 写真の置き場（photo_store.go）。newApp が環境変数から作る。nil は置き場なし（写真を付ける道は 502）
	photos PhotoStore
	// 写真の番号札ごとの鍵（photos.go）
	photoLocks photoKeyLocks
}

const (
	loginMuCount = 64
	idemMuCount  = 64
)

// runBeforeTxHook は、テスト用の差しこみ口（beforeTxHook）があれば呼ぶ（本番では何もしない）
func (a *App) runBeforeTxHook(op string) {
	if a.beforeTxHook != nil {
		a.beforeTxHook(op)
	}
}

// idemSlot は、その人・その番号札の担当の鍵を返す
func (a *App) idemSlot(userID int64, key string) chan struct{} {
	h := fnv.New32a()
	_, _ = h.Write([]byte(strconv.FormatInt(userID, 10) + "\x00" + key))
	return a.idemMu[h.Sum32()%idemMuCount]
}

// loginSlot は、そのメール（小文字にしたもの）の担当の鍵を返す
func (a *App) loginSlot(email string) chan struct{} {
	h := fnv.New32a()
	_, _ = h.Write([]byte(email))
	return a.loginMu[h.Sum32()%loginMuCount]
}

// acquireSlot は、番号札の鍵を取る。ふさがっていたら待つ（待っている間に相手が切断したら、false を返す）
func (a *App) acquireSlot(r *http.Request, slot chan struct{}) bool {
	select {
	case slot <- struct{}{}:
		return true
	default:
	}
	if a.idemWaitHook != nil {
		a.idemWaitHook()
	}
	select {
	case slot <- struct{}{}:
		return true
	case <-r.Context().Done():
		return false
	}
}

// NewHandler は、アプリ全体（全部の道）を返す
func NewHandler(store *Store, clock Clock, jwtSecret string) http.Handler {
	a := newApp(store, clock, jwtSecret)
	// serve をアクセスログのミドルウェアで包む（request_id を作り、終わったときに必ず 1 行出す）
	return withAccessLog(a.log, a.serve)
}

// newApp は、写真の置き場を環境変数（COOKSHARE_PHOTO_DIR・COOKSHARE_PHOTO_BUCKET と COOKSHARE_PHOTO_REGION）から作って、
// App を作る（テストの呼び方。本番の起動は realMain が 1 回だけ読んで newAppWithPhotos に渡す）。
// 設定のまちがいは、本番では realMain が起動の前に止める。ここに来たときは置き場なしにして ERROR を残す（写真を付ける道は 502）
func newApp(store *Store, clock Clock, jwtSecret string) *App {
	ps, err := photoStoreFromEnv()
	if err != nil {
		slog.Default().Error("写真の置き場の設定がまちがっています", "err", err)
	}
	return newAppWithPhotos(store, clock, jwtSecret, ps)
}

// newAppWithPhotos は、App を作って、ログインの鍵を用意する（テストが鍵を直接触れるように分けてある）。置き場（nil なら置き場なし）は呼び出し側が渡す
func newAppWithPhotos(store *Store, clock Clock, jwtSecret string, ps PhotoStore) *App {
	a := &App{store: store, clock: clock, secret: []byte(jwtSecret), log: slog.Default(), photos: ps}
	for i := range a.loginMu {
		a.loginMu[i] = make(chan struct{}, 1)
	}
	for i := range a.idemMu {
		a.idemMu[i] = make(chan struct{}, 1)
	}
	return a
}

// serve は、道（URL）とメソッドを見て、担当の関数に振り分ける。
// 標準の振り分け表（ServeMux）は 404・405 を英語の文で返すので、返事の形をそろえるため自分で振り分ける
func (a *App) serve(w http.ResponseWriter, r *http.Request) {
	// 想定外の失敗（panic）が起きても、プロセスを止めず、決まった形の 500 を返す。
	// アクセスログのミドルウェア（withAccessLog）を通っているときは、ここでは受け止めない
	// （recover を呼ばずに戻るので、panic はそのまま withAccessLog へ上がる）。
	// エラーの行・500 の JSON・書き出し後の接続の切断は、withAccessLog が 1 か所でまとめて行う（エラーの行を二重にしない）。
	// テストが a.serve を直接呼んだとき（ミドルウェアなし）だけ、ここでエラーの行を出して 500 の JSON を返す
	defer func() {
		if _, viaAccessLog := w.(*logWriter); viaAccessLog {
			return
		}
		if rec := recover(); rec != nil {
			logPanic(reqLogger(w), rec)
			writeError(w, http.StatusInternalServerError, "server_error", textServer, nil)
		}
	}()

	path := r.URL.Path
	// キャッシュの決まり（docs/scenarios-web.md の W16）。状態番号を書き出す前に、道で先に決めておく
	// （成功・エラー・panic の 500 のどれでも同じ値が付くように）：
	//   - API の道は no-store（札・個人の中身を、ブラウザにも CloudFront にも残させない）
	//   - それ以外（画面・画面側の 404・405）は no-cache。/assets/ の成功だけ、serveWeb が長いキャッシュに上書きする
	if isAPIPath(path) {
		w.Header().Set("Cache-Control", cacheNoStore)
	} else {
		w.Header().Set("Cache-Control", cacheNoCache)
	}
	switch {
	case path == "/api/healthz":
		// 生きているかの確認。画面の有無によらず出る（A1）。札は要らない
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", textMethod, nil)
			return
		}
		a.healthz(w, r)
	case path == "/api/auth/register":
		a.only(w, r, http.MethodPost, a.register)
	case path == "/api/auth/login":
		a.only(w, r, http.MethodPost, a.login)
	case path == "/api/auth/refresh":
		a.only(w, r, http.MethodPost, a.refresh)
	case path == "/api/auth/logout":
		a.only(w, r, http.MethodPost, a.logout)
	case path == "/api/auth/me":
		a.only(w, r, http.MethodGet, a.me)
	case path == "/api/recipes":
		switch r.Method {
		case http.MethodGet:
			a.listRecipes(w, r)
		case http.MethodPost:
			a.createRecipe(w, r)
		default:
			w.Header().Set("Allow", "GET, POST")
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", textMethod, nil)
		}
	case path == "/api/me/received":
		// 届いたこと（自分のレシピに付いた、ほかの人の good の記録。tips.go）
		a.only(w, r, http.MethodGet, a.listReceived)
	case path == "/api/me/stories":
		// 物語（自分の失敗 → リベンジ版 → 成功。revenge.go）
		a.only(w, r, http.MethodGet, a.listStories)
	case path == "/api/me/revenge-waiting":
		// リベンジ待ち（自分の失敗のうち、まだリベンジ版の成功になっていないもの。mine.go）
		a.only(w, r, http.MethodGet, a.listRevengeWaiting)
	case path == "/api/me/staples":
		// 自分の定番（mine.go）
		a.only(w, r, http.MethodGet, func(w http.ResponseWriter, r *http.Request) { a.listMarked(w, r, markStaple) })
	case path == "/api/me/wants":
		// 自分の作りたい（mine.go）
		a.only(w, r, http.MethodGet, func(w http.ResponseWriter, r *http.Request) { a.listMarked(w, r, markWant) })
	case path == "/api/me/favorites":
		// 自分のお気に入り（形は定番・作りたいと同じ。mine.go）
		a.only(w, r, http.MethodGet, func(w http.ResponseWriter, r *http.Request) { a.listMarked(w, r, markFavorite) })
	case strings.HasPrefix(path, "/api/users/"):
		// フォロー（3-6。follow.go）：/api/users/{id}・/follow・/followers・/following。ない道・読めない番号は、メソッドと札のあるなしによらず 404（F3）
		a.handleUserRoute(w, r)
	case strings.HasPrefix(path, "/api/comments/"):
		// コメントを消す：DELETE /api/comments/{id}（social.go）。ほかの下の道・読めない番号は、メソッドによらず 404
		a.handleCommentRoute(w, r)
	case strings.HasPrefix(path, "/api/tips/"):
		// なるほど：/api/tips/{id}/thanks（PUT・DELETE。tips.go）。ほかの下の道・読めない番号は、メソッドによらず 404
		a.handleTipsRoute(w, r)
	case strings.HasPrefix(path, "/api/cooks/"):
		// コツ（本人の記録だけ）：/api/cooks/{id}/tip。PUT＝あとから付ける・置きかえる（cooks.go）、DELETE＝消す（tips.go）
		if id, ok := cookTipID(path); ok {
			if id == 0 {
				writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
				return
			}
			switch r.Method {
			case http.MethodPut:
				a.putCookTip(w, r, id)
			case http.MethodDelete:
				a.deleteCookTip(w, r, id)
			default:
				methodNotAllowed(w, "PUT, DELETE")
			}
			return
		}
		// もう気にしない：/api/cooks/{id}/dismiss（PUT・DELETE。mine.go）。札の確認が番号の形より先（5 節の「判定の順」）
		if id, ok := cookDismissID(path); ok {
			a.handleDismissRoute(w, r, id)
			return
		}
		// 記録の削除（本人だけ）。番号として読めなければ、メソッドによらず 404
		if _, ok := cookItemID(path); !ok {
			writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
			return
		}
		a.only(w, r, http.MethodDelete, a.deleteCook)
	case strings.HasPrefix(path, "/api/recipes/"):
		// 写真：/api/recipes/{id}/photo（PUT・DELETE。photos.go）。読めない番号は、メソッドと札のあるなしによらず 404（P12）
		if id, ok := recipePhotoID(path); ok {
			a.handlePhotoRoute(w, r, id)
			return
		}
		// 作ってみた：/api/recipes/{id}/cooks（POST）・/cooks/mine（GET）
		if id, mine, ok := cookRoute(path); ok {
			a.handleCookRoute(w, r, id, mine)
			return
		}
		// みんなのコツの一覧：/api/recipes/{id}/tips（GET だけ。札なしでも読める。tips.go）。番号として読めなければ、メソッドによらず 404
		if id, ok := recipeTipsID(path); ok {
			if id == 0 {
				writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
				return
			}
			a.only(w, r, http.MethodGet, func(w http.ResponseWriter, r *http.Request) { a.listTips(w, r, id) })
			return
		}
		// コメント：/api/recipes/{id}/comments（GET は札なしでも読める・POST。social.go）。番号として読めなければ、メソッドによらず 404
		if id, ok := recipeCommentsID(path); ok {
			a.handleRecipeCommentsRoute(w, r, id)
			return
		}
		// 定番・作りたい・お気に入り：/api/recipes/{id}/staple・want・favorite（PUT・DELETE。mine.go）。札の確認が番号の形より先（番号として読めなくても、ここで受ける）
		if k, id, ok := recipeMarkRoute(path); ok {
			a.handleMarkRoute(w, r, k, id)
			return
		}
		// 差分 /api/recipes/{id}/diff・家系図 /api/recipes/{id}/family（GET だけ。札は不要）。
		// 番号として読めなければ、ほかの道と同じく 404。diff・family 以外の下の道（5/extra など）は、このあとの番号の確認で 404 になる
		if id, sub, ok := recipeSubPath(path); ok {
			if id == 0 {
				writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
				return
			}
			if r.Method != http.MethodGet {
				w.Header().Set("Allow", http.MethodGet)
				writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", textMethod, nil)
				return
			}
			if sub == "diff" {
				a.getRecipeDiff(w, id)
			} else {
				a.getRecipeFamily(w, id)
			}
			return
		}
		// 番号として読めないものは、メソッドと札のあるなしによらず「ない道」として 404（札の確認より先）。
		// 番号のときだけ、GET・PUT・DELETE 以外が 405
		if _, ok := parseRecipeID(strings.TrimPrefix(path, "/api/recipes/")); !ok {
			writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
			return
		}
		switch r.Method {
		case http.MethodGet:
			a.getRecipe(w, r)
		case http.MethodPut:
			a.updateRecipe(w, r)
		case http.MethodDelete:
			a.deleteRecipe(w, r)
		default:
			w.Header().Set("Allow", "GET, PUT, DELETE")
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", textMethod, nil)
		}
	case a.web != nil && !isAPIPath(path):
		// 画面の道。/api ちょうど・/api/ で始まる道は、ここに来ない（API の 404 を横取りしない。A5・A6）
		a.serveWeb(w, r)
	default:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
	}
}

// only は、決まったメソッドのときだけ f を動かし、ほかは 405 を返す
func (a *App) only(w http.ResponseWriter, r *http.Request, method string, f http.HandlerFunc) {
	if r.Method != method {
		w.Header().Set("Allow", method)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", textMethod, nil)
		return
	}
	f(w, r)
}

// errorBody は、エラーの返事の形。fields は、欄ごとの理由があるときだけ入る
type errorBody struct {
	Code   string            `json:"code"`
	Detail string            `json:"detail"`
	Fields map[string]string `json:"fields,omitempty"`
}

func writeError(w http.ResponseWriter, status int, code, detail string, fields map[string]string) {
	writeJSON(w, status, errorBody{Code: code, Detail: detail, Fields: fields})
}

// writeKeyConflict は、同じ番号札（Idempotency-Key）が別のレシピの操作ですでに使われているときの 409。
// 前の返事を返さない（返すと、今のレシピには何も起きていないのに成功に見える）。
// 写真の道（photos.go）と、作ってみたの道（cooks.go）が使う。投稿の道は対象を持たないので使わない（api-design-arrange.md の 3 節）。
// 断った札は何も記録しない（直して、新しい札で送れる）
func writeKeyConflict(w http.ResponseWriter) {
	writeError(w, http.StatusConflict, "conflict", textKeyOtherRecipe, map[string]string{"idempotencyKey": textKeyOtherRecipeField})
}

const (
	textKeyOtherRecipe      = "この番号札は、別のレシピの操作ですでに使われています。もう一度、やり直してください"
	textKeyOtherRecipeField = "番号札が別のレシピで使われています"
)

// writeJSON は、状態番号と JSON をまとめて返す
func writeJSON(w http.ResponseWriter, status int, v any) {
	// 400 番台（断り）は、書き出す前に、断った理由の行を 1 行出す（docs/scenarios-logging.md の 2.9 節）。
	// 道ごとに書かず、ここ 1 か所に置く：400 番台の返事は全部ここを通るので、書きもれる道ができない
	// （ここを通らない出口は debug_log_static_test.go の DG17 が止める）。
	// 書き出しより前に出すのは、相手が切れて書き出しに失敗しても、断ると決めたことは残すため
	if status >= 400 && status < 500 {
		if code, names, ok := refusalOf(v); !ok {
			// code を答えられない値＝作りのまちがい。下限が INFO の本番でも見つかるように ERROR にする。返事はそのまま返す
			reqLogger(w).Error("400 番台の返事に、code を答えられない値が渡されました", "refused_without_code", true, "status", status)
		} else {
			// 下限が INFO（既定）のときは、handler がこの行を捨てる。出すのは名前だけ（値・文言は refusalOf が捨てている）
			attrs := []any{"status", status, "code", code}
			if len(names) > 0 {
				attrs = append(attrs, "fields", names) // 返事に fields がないときは、項目ごと付けない
			}
			reqLogger(w).Debug(refusedLogMsg, attrs...)
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	// 書き出しに失敗する（相手が先に切断した等）ことがあるので、ログに残す
	if err := json.NewEncoder(w).Encode(v); err != nil {
		reqLogger(w).Warn("返事の書き出しに失敗", "status", status, "err", err)
	}
}

// serverError は、想定外の失敗（DB の不調など）を記録して 500 を返す。
// 札を確かめている途中の失敗も 500 にする（401 にすると、画面が札を捨ててしまうため）。
// err には送られた値は入らない（DB には値を「?」の引数で渡しているので、DB のエラー文に値は載らない）
func serverError(w http.ResponseWriter, what string, err error) {
	// 呼ぶ人が途中で消えた（札の確認のあと、保存のトランザクションの中で見つけた。checkCaller）は、DB の失敗ではないので 500 にしない。
	// 札の人がいないのと同じ 401 にする（docs/api-design-stage3.md の 7 節の F8 と、分かれ道 G7）。
	// 書く道の関数は、この合図をエラーとして返し、呼び出し元はいつもどおり serverError に渡す（道ごとに書き分けると、書き忘れが出るため）
	if errors.Is(err, errCallerGone) {
		reqLogger(w).Info("呼ぶ人が途中で消えた", "what", what)
		writeError(w, http.StatusUnauthorized, "unauthorized", textRelogin, nil)
		return
	}
	reqLogger(w).Error(what, "err", err) // JSON の handler は error を Error() の文字で出す（nil でも落ちない）
	writeError(w, http.StatusInternalServerError, "server_error", textServer, nil)
}

// errCallerGone は、札の確認のあと、保存のトランザクションの中で、呼ぶ人がもういなかったことの合図（serverError が 401 にする）
var errCallerGone = errors.New("呼ぶ人が途中で消えた")

// checkCaller は、書く道のトランザクションの最初に、呼ぶ人がまだいるかを確かめる。いなければ errCallerGone を返す。
// トランザクションの中で確かめるので、確かめてから書くまでの間に消えることはない（接続は 1 本。消すのも同じ接続で順番になる）。
// 先に確かめないと、その人の番号を付けた行が外部キーの失敗（500）になるか、持ち物が一緒に消えて 404 になる（F8・G7）
func checkCaller(q queryer, userID int64) error {
	var one int
	err := q.QueryRow("SELECT 1 FROM users WHERE id = ?", userID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return errCallerGone
	}
	return err
}

// readBody は、本文をまるごと読む（64KB まで）。
// 形式（Content-Type）がちがえば 415、大きすぎる・読めなければ 400 を返して false にする
func readBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	body, pe := readBodyPending(w, r)
	if pe != nil {
		writeError(w, pe.status, pe.code, pe.detail, nil)
		return nil, false
	}
	return body, true
}

// pendingError は、本文を読めなかった理由（まだ返事に書き出していないもの）
type pendingError struct {
	status       int
	code, detail string
}

// readBodyPending は、本文を読む（64KB まで）。読めなければ、返事を書き出さずに、理由を返す。
// 呼ぶ側が、ほかの確認（番号札など）をすませてから、返すかどうかを決めるため
func readBodyPending(w http.ResponseWriter, r *http.Request) ([]byte, *pendingError) {
	return readBodyPendingMax(w, r, maxBodyBytes)
}

// readBodyPendingMax は、readBodyPending と同じことを、上限 limit バイトで行う（道ごとに上限がちがうため）
func readBodyPendingMax(w http.ResponseWriter, r *http.Request, limit int64) ([]byte, *pendingError) {
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mt != "application/json" {
		return nil, &pendingError{http.StatusUnsupportedMediaType, "unsupported_media_type", textUnsupported}
	}
	// 包む前の（net/http の本物の）ResponseWriter を渡す。上限を超えたとき、net/http が
	// 返事に Connection: close を付けて、残りの本文を読まずに接続を閉じるようにするため（unwrapWriter を参照）
	r.Body = http.MaxBytesReader(unwrapWriter(w), r.Body, limit)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, &pendingError{http.StatusBadRequest, "invalid", textReadFail}
	}
	return body, nil
}

// hasBrokenText は、本文に「Go の JSON が黙って U+FFFD（�）に置きかえてしまう字」があるかを調べる。
// - UTF-8 として読めない並び（U+D800 を UTF-8 で書いた ED A0 80 など）
// - 対になっていないサロゲートの \u エスケープ（\ud800 だけ、\ud800a、\udc00 だけ、など）
// 置きかえられると、入れた字とちがう字で保存される（パスワードなら、別の字を入れても同じパスワードになる）ので、
// 置きかえる前に断る。画面でも防ぐが、画面を通らない送り方（curl など）はここで防ぐ
func hasBrokenText(body []byte) bool {
	if !utf8.Valid(body) {
		return true
	}
	for i := 0; i < len(body); i++ {
		if body[i] != '\\' {
			continue
		}
		if i+1 >= len(body) {
			break
		}
		if body[i+1] != 'u' {
			i++ // \\ や \" など。バックスラッシュとその次の 1 字で 1 組（\\ud800 は「\」と「ud800」という字で、エスケープではない）
			continue
		}
		r, ok := hex4(body, i+2)
		if !ok {
			continue // 形のおかしい JSON は、あとの読み取りで断られる
		}
		switch {
		case r >= 0xDC00 && r <= 0xDFFF:
			return true // 下位だけ
		case r >= 0xD800 && r <= 0xDBFF:
			// 上位のすぐあとに、下位の \u が続いていれば対になっている
			if i+7 < len(body) && body[i+6] == '\\' && body[i+7] == 'u' {
				if lo, ok := hex4(body, i+8); ok && lo >= 0xDC00 && lo <= 0xDFFF {
					i += 11
					continue
				}
			}
			return true
		}
		i += 5
	}
	return false
}

// hex4 は、body の at から 4 桁の 16 進数を読む
func hex4(body []byte, at int) (rune, bool) {
	if at+4 > len(body) {
		return 0, false
	}
	v, err := strconv.ParseUint(string(body[at:at+4]), 16, 32)
	if err != nil {
		return 0, false
	}
	return rune(v), true
}

// decodeStrict は、JSON を dst に読む。JSON のあとに余計なものが続いていたら、失敗にする。
// 黙って別の字に置きかえられてしまう字（hasBrokenText）がふくまれていても失敗にする
func decodeStrict(body []byte, dst any) bool {
	if hasBrokenText(body) {
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	if err := dec.Decode(dst); err != nil {
		return false
	}
	_, err := dec.Token()
	return errors.Is(err, io.EOF)
}

// readJSON は、本文を JSON として dst に読む。読めたら true。
// 形式がちがえば 415、壊れていれば 400 を返して false にする
func readJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	body, ok := readBody(w, r)
	if !ok {
		return false
	}
	if !decodeStrict(body, dst) {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return false
	}
	return true
}

// readStringFields は、本文（JSON のオブジェクト）から、文字の欄を読む。
// 欄が文字でない（数・配列など）ときは、その欄の名前を badType に入れる（呼ぶ側が、欄ごとの理由にする）。
// 本体がオブジェクトでない・壊れているときは、400 を返して ok=false
func readStringFields(w http.ResponseWriter, r *http.Request, keys ...string) (vals map[string]string, badType map[string]bool, ok bool) {
	body, ok := readBody(w, r)
	if !ok {
		return nil, nil, false
	}
	var obj map[string]json.RawMessage
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 || trimmed[0] != '{' || !decodeStrict(body, &obj) {
		writeError(w, http.StatusBadRequest, "invalid", textReadFail, nil)
		return nil, nil, false
	}
	vals = map[string]string{}
	badType = map[string]bool{}
	for _, k := range keys {
		raw, present := obj[k]
		if !present || string(bytes.TrimSpace(raw)) == "null" {
			continue // 書いていない欄は、空の文字として確かめる
		}
		var s string
		if err := json.Unmarshal(raw, &s); err != nil {
			badType[k] = true
			continue
		}
		vals[k] = s
	}
	return vals, badType, true
}

// queryValue は、URL の ? のあとから、名前が name の値を取り出す（このアプリが読む値だけ見る）。
// 見つからなければ found=false。値が UTF-8 として読めないとき（%FF・%zz など）は ok=false
func queryValue(rawQuery, name string) (value string, found, ok bool) {
	for _, pair := range strings.Split(rawQuery, "&") {
		if pair == "" {
			continue
		}
		k, v, _ := strings.Cut(pair, "=")
		key, err := url.QueryUnescape(k)
		if err != nil || key != name {
			continue // 読まない値は、壊れていても無視する
		}
		val, err := url.QueryUnescape(v)
		if err != nil || !utf8.ValidString(val) {
			return "", true, false
		}
		return val, true, true
	}
	return "", false, true
}
