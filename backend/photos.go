package main

// 第 3 段階 3-5「写真」（サーバー）。決まりの本体は docs/photo-design.md（2〜4 節・9 節の P11〜P15）と
// docs/api-design-stage3.md（1 節・8 節「上限」・9 節・12 節）。番号札は docs/api-design-arrange.md と同じ期限。
//   - 付ける・替える PUT /api/recipes/{id}/photo（multipart・欄 file の 1 つ・番号札つき・作者だけ）：201（初めて）／200（替えた・同じ札の 2 回目）
//   - 消す DELETE /api/recipes/{id}/photo（作者だけ・204。写真がなくても 204）
//   - 判定の順（P12）：読めない番号 404 → 札 401 → レシピがない 404 → 他人 403 → メソッド 405 → 番号札の形 400 →
//     番号札が済み 200（別のレシピの札なら 409。P24）→ 大きさ 413 → 欄 400 → 形式 415 → 壊れた・縦横 400 → 上限 429 → 置く（失敗 502）→ DB（失敗 500）
//   - 保存の順番（P5）：置き場に先に置き、DB の行は後。DB が失敗したら、今置いた物を消す。替えたら、古いキーの物を消す
// 上限の数と文言は、このファイルの上にだけ置く（数と文言の本体は api-design-stage3.md の 8 節。backend/photos_docs_test.go が突き合わせる）

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// 上限（P9・P11。テストが小さい値に差しかえられるよう package 変数）
var (
	maxPhotosPerHour   = 20               // 1 人が 1 時間に付けられる・替えられる回数（保存できた分だけ write_log の kind=photo で数える。消しても減らない）
	maxPhotosPerUser   = 200              // 1 人の写真の枚数（photos の user_id の行数）
	maxPhotoTotalBytes = int64(2) << 30   // 全体の合計の大きさ（photos.bytes の合計。2 GiB）
	photoMaxFileBytes  = int64(2) << 20   // 1 枚のファイルの大きさ（2 MB。D1）
	photoBodySlack     = int64(64) << 10  // 本文の上限は、ファイル + この余裕（multipart の枠の分。D1）
	photoPutTimeout    = 20 * time.Second // 置き場に置く時間切れ
	photoDeleteTimeout = 10 * time.Second // 置き場の物を消す時間切れ

	// 写真の PUT だけ、サーバー全体の時間切れ（読み取り 15 秒・書き出し 30 秒。main.go の newServer）を延ばす。
	// 2 MB を約 1 Mbps で送ると約 16 秒かかり、既定の読み取り 15 秒では本文の途中で切れる。
	// 置き場に置く 20 秒を足すと、既定の書き出し 30 秒より長くなる
	photoReadTimeout = 60 * time.Second // 本文（2 MB）を読み終えるまで
	photoWriteMargin = 10 * time.Second // 置いたあとの DB・返事の余裕。書き出しの期限 ＝ 読み取り ＋ 置き場 ＋ この余裕
)

const (
	writeKindPhoto = "photo"
	routePhoto     = "/api/recipes/{id}/photo" // アクセスログ・上限のログの道の名前

	textPhotoRate        = "短い間に、たくさんの写真が付けられました。1 時間に付けられる写真は 20 回までです。しばらくしてから、もう一度付けてください"
	textPhotoCollection  = "1 人が付けられる写真は 200 枚までです。いらない写真を消してから、もう一度付けてください"
	textPhotoStorageFull = "いま、写真の置き場がいっぱいで、新しい写真を付けられません。運営が対応するまで、しばらくお待ちください"
	textPhotoFormat      = "JPEG・PNG・WebP の写真だけ付けられます"
	textPhotoSaveFail    = "写真を保存できませんでした"
	textPhotoNoFile      = "写真を 1 枚選んでください"
	textPhotoTwoFiles    = "写真は 1 枚だけ送ってください"
	textPhotoEmpty       = "写真のファイルが空です"
	textPhotoReadFail    = "写真を最後まで受け取れませんでした"
	textPhotoNoKey       = "番号札を付けてください"
)

// photoJSON は、返事の photo（{url, width, height}）。url は「/」＋キー（キーが photos/<hex>.<ext> なので /photos/<hex>.<ext>）
type photoJSON struct {
	URL    string `json:"url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

func photoOf(key string, w, h int) *photoJSON { return &photoJSON{URL: "/" + key, Width: w, Height: h} }

// recipePhotoID は、/api/recipes/{id}/photo の道か調べる。この形でなければ ok=false。
// 形は合うが番号として読めないときは id=0（メソッドと札のあるなしによらず 404 にするため ok=true で返す。P12）
func recipePhotoID(path string) (id int64, ok bool) {
	rest, found := strings.CutPrefix(path, "/api/recipes/")
	if !found {
		return 0, false
	}
	idPart, hit := strings.CutSuffix(rest, "/photo")
	if !hit {
		return 0, false
	}
	n, valid := parseRecipeID(idPart)
	if !valid {
		return 0, true
	}
	return n, true
}

// handlePhotoRoute は、写真の道を判定の順（P12）に振り分ける
func (a *App) handlePhotoRoute(w http.ResponseWriter, r *http.Request, id int64) {
	if r.Method == http.MethodPut {
		// 札を確かめる前に、時間切れを延ばす。通ったあとに延ばすと、断る返事（401・403・404）の読み捨てが
		// 全体の 15 秒で切れ、遅い回線では返事が届かない。延ばすのは、このアプリが署名した札がある要求だけ
		if a.signedByUs(r) {
			extendPhotoDeadlines(w)
		}
		// どの返事で抜けても、返事が送り出される前に、読み残した本文を読み捨てる（読んだ量は、合計で数える）
		body := &countedBody{ReadCloser: r.Body}
		r.Body = body
		defer drainPhotoBody(r.ContentLength, body, reqLogger(w))
	}
	if id == 0 {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	a.runBeforeTxHook("photo-precheck") // テスト用の差しこみ口（本番では何もしない）
	owner, found, err := recipeOwner(a.store.db, id)
	if err == nil && (!found || owner != user.ID) {
		err = checkCaller(a.store.db, user.ID) // 呼ぶ人が消えた（自分のレシピも消えた）なら、404・403 でなく 401（F4・G7）
	}
	if err != nil {
		serverError(w, "レシピの持ち主の確認に失敗", err) // errCallerGone なら serverError が 401 にする
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil)
		return
	}
	if owner != user.ID {
		writeError(w, http.StatusForbidden, "forbidden", textForbidden, nil)
		return
	}
	switch r.Method {
	case http.MethodPut:
		a.putPhoto(w, r, user.ID, id)
	case http.MethodDelete:
		a.deletePhoto(w, user.ID, id)
	default:
		methodNotAllowed(w, "PUT, DELETE")
	}
}

// drainPhotoBody は、写真の PUT の読み残した本文を読み捨てる（決まりの本体は docs/photo-design.md の 3 節「早い返事」）。
// 読み残したまま接続を閉じると、まだ送っている途中のブラウザは返事を読めず「通信切れ」になる
// （札切れ・作者でない・削除済み・保存済みの送り直しが、全部「結果が分からない」になり、何度送り直しても同じになる）。
// 読むのは、受け取りの検査が読んだ分と合わせて、本文の上限まで。大きすぎると分かっている本文は読まない（画面は 2 MB を超える写真を送らない）。
// 時間は、接続の読み取りの時間切れで打ち切られる。
// この関数は返事を書いたあとに動く：返事が小さい間は、まだ送り出されていないので、本文を読める
func drainPhotoBody(contentLength int64, body *countedBody, logger *slog.Logger) {
	limit := photoMaxFileBytes + photoBodySlack
	if body.ReadCloser == nil || contentLength > limit {
		return
	}
	if _, err := io.Copy(io.Discard, io.LimitReader(body, max(0, limit-body.n))); err != nil {
		// 読めなくても、返事は変えない。ただし、相手に返事が届かなかったおそれがあるので、ログに残す
		// （アクセスログは INFO で状態番号だけが出るため、この行がないと分からない）
		logger.Warn("写真の読み残しを読み捨てられない（返事が届いていないおそれ）", "err", err)
	}
}

// countedBody は、本文を何バイト読んだかを数える（上限まで読んで断ったあとに、もう一度上限まで読まないため）
type countedBody struct {
	io.ReadCloser
	n int64
}

func (c *countedBody) Read(p []byte) (int, error) {
	n, err := c.ReadCloser.Read(p)
	c.n += int64(n)
	return n, err
}

// ---------------------------------------------------------------------------
// 番号札ごとの鍵
// ---------------------------------------------------------------------------

// photoKeyLocks は、同じ人・同じ番号札の写真の要求を 1 本ずつ順番にする鍵（置き場に置いてから DB に書くまで持つ）。
// 投稿の idemSlot（決まった数の鍵に割りふる）は使わない：置いている間は時間がかかり、別の札が同じ鍵に当たると待たされるうえ、
// 「替えている間に別の替え」のように、同じ鍵に当たった 2 つの要求が互いを待つと止まるため。札ごとに鍵を作り、使い終わったら消す（増え続けない）
type photoKeyLocks struct {
	mu    sync.Mutex
	locks map[string]*photoKeyLock
}

type photoKeyLock struct {
	ch    chan struct{} // 容量 1 の入れ物：入れられたら鍵を持っている
	users int           // この鍵を待っている・持っている要求の数（0 になったら map から消す）
}

// acquire は、その札の鍵を取る。待っている間に相手が切断したら false（鍵は持たない）。
// 取れたら、返した release を必ず呼ぶ
func (l *photoKeyLocks) acquire(ctx context.Context, name string) (release func(), ok bool) {
	l.mu.Lock()
	if l.locks == nil {
		l.locks = map[string]*photoKeyLock{}
	}
	k := l.locks[name]
	if k == nil {
		k = &photoKeyLock{ch: make(chan struct{}, 1)}
		l.locks[name] = k
	}
	k.users++
	l.mu.Unlock()

	done := func() {
		l.mu.Lock()
		k.users--
		if k.users == 0 {
			delete(l.locks, name)
		}
		l.mu.Unlock()
	}
	release = func() { <-k.ch; done() }
	// 空いていれば、すぐ取る（相手が切断済みでも、空いている鍵は取れる。acquireSlot と同じ形）
	select {
	case k.ch <- struct{}{}:
		return release, true
	default:
	}
	select {
	case k.ch <- struct{}{}:
		return release, true
	case <-ctx.Done():
		done()
		return nil, false
	}
}

// size は、いま鍵の表にある札の数（テストが「使い終わったら消える」を確かめる）
func (l *photoKeyLocks) size() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.locks)
}

// ---------------------------------------------------------------------------
// 付ける・替える（PUT）
// ---------------------------------------------------------------------------

// photoInputError は、受け取りの検査で断る理由（まだ返事に書き出していないもの）
type photoInputError struct {
	status       int
	code, detail string
	field        string // fields.file に入れる文（空なら fields を付けない）
}

func (e *photoInputError) write(w http.ResponseWriter) {
	var fields map[string]string
	if e.field != "" {
		fields = map[string]string{"file": e.field}
	}
	writeError(w, e.status, e.code, e.detail, fields)
}

func photoFileError(msg string) *photoInputError {
	return &photoInputError{http.StatusBadRequest, "invalid", textInvalid, msg}
}

func photoTooLarge() *photoInputError {
	return &photoInputError{status: http.StatusRequestEntityTooLarge, code: "payload_too_large", detail: photoSizeText()}
}

// readPhotoFile は、multipart の本文から、欄 file の 1 つだけを読む（2 MB を超えたら、そこで読むのをやめて 413）。
// 本文の上限は、ファイル + photoBodySlack。Content-Length がそれより大きければ、1 バイトも読まずに 413
func readPhotoFile(w http.ResponseWriter, r *http.Request) ([]byte, *photoInputError) {
	limit := photoMaxFileBytes + photoBodySlack
	if r.ContentLength > limit {
		return nil, photoTooLarge()
	}
	mt, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mt != "multipart/form-data" || params["boundary"] == "" {
		return nil, photoFileError(textPhotoNoFile)
	}
	// 包む前の ResponseWriter を渡す（上限を超えたとき、net/http が残りを読まずに接続を閉じるように。readBodyPendingMax と同じ）
	body := http.MaxBytesReader(unwrapWriter(w), r.Body, limit)
	mr := multipart.NewReader(body, params["boundary"])
	var file []byte
	files := 0
	for {
		// NextRawPart：送られた中身をそのまま読む（quoted-printable などを勝手に解かない）
		part, err := mr.NextRawPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, photoReadError(err)
		}
		if part.FormName() != "file" {
			continue // ほかの欄は読み飛ばす（大きさは本文の上限で守る）
		}
		files++
		if files > 1 {
			return nil, photoFileError(textPhotoTwoFiles)
		}
		b, err := io.ReadAll(io.LimitReader(part, photoMaxFileBytes+1))
		if err != nil {
			return nil, photoReadError(err)
		}
		if int64(len(b)) > photoMaxFileBytes {
			return nil, photoTooLarge() // 2 MB + 1 バイト目で、読むのをやめる
		}
		file = b
	}
	if files == 0 {
		return nil, photoFileError(textPhotoNoFile)
	}
	if len(file) == 0 {
		return nil, photoFileError(textPhotoEmpty)
	}
	return file, nil
}

// photoReadError は、本文の読み取りの失敗を分ける：上限を超えた（413）・それ以外（途中で切れた・枠が壊れた＝400）
func photoReadError(err error) *photoInputError {
	var tooBig *http.MaxBytesError
	if errors.As(err, &tooBig) {
		return photoTooLarge()
	}
	return photoFileError(textPhotoReadFail)
}

// checkPhotoInput は、読んだファイルの形式・中身・縦横を確かめ、許可リストの外のメタ情報を落としたものを返す
func checkPhotoInput(file []byte) (cleanPhoto, *photoInputError) {
	clean, err := inspectPhoto(file)
	var bad *photoBadError
	switch {
	case errors.Is(err, errPhotoUnsupported):
		return cleanPhoto{}, &photoInputError{status: http.StatusUnsupportedMediaType, code: "unsupported_media_type", detail: textPhotoFormat}
	case errors.As(err, &bad):
		return cleanPhoto{}, photoFileError(bad.msg)
	case err != nil:
		return cleanPhoto{}, photoFileError(textPhotoBroken)
	}
	return clean, nil
}

// newPhotoKey は、置き場のキー（photos/<ランダム 128 ビットの 16 進>.<拡張子>）。利用者の入力は入れない
func newPhotoKey(ext string) (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return photoKeyPrefix + hex.EncodeToString(b[:]) + "." + ext, nil
}

// extendPhotoDeadlines は、この要求の読み取りと書き出しの時間切れを延ばす（署名の正しい札がある写真の PUT だけ。呼ぶのは handlePhotoRoute）。
// 本物のサーバーの接続でないとき（テストの記録用の ResponseWriter など）は、延ばせないだけで何も起きない
func extendPhotoDeadlines(w http.ResponseWriter) {
	setPhotoDeadline(w, "読み取り", http.NewResponseController(w).SetReadDeadline, photoReadTimeout)
	extendPhotoWriteDeadline(w)
}

// extendPhotoWriteDeadline は、書き出しの期限を「今から、読み取り ＋ 置き場 ＋ 余裕」にする。
// あとで呼ぶほど期限は後ろになる（前より短くならない）
func extendPhotoWriteDeadline(w http.ResponseWriter) {
	setPhotoDeadline(w, "書き出し", http.NewResponseController(w).SetWriteDeadline, photoReadTimeout+photoPutTimeout+photoWriteMargin)
}

func setPhotoDeadline(w http.ResponseWriter, what string, set func(time.Time) error, d time.Duration) {
	// 接続の期限は本物の時刻（アプリの clock は、日時の記録用）
	if err := set(time.Now().Add(d)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		reqLogger(w).Warn("写真の要求の時間切れを延ばせない", "what", what, "err", err)
	}
}

func (a *App) putPhoto(w http.ResponseWriter, r *http.Request, userID, recipeID int64) {
	key, keyMsg := readIdempotencyKey(r)
	if keyMsg == "" && key == "" {
		keyMsg = textPhotoNoKey // 写真の道は番号札が要る（D2。2 枚にしないため）
	}
	if keyMsg != "" {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"idempotencyKey": keyMsg})
		return
	}
	// 番号札が済んでいれば、本文を見ずに最初の返事（D2）。鍵なしでまず見る（済んでいる送り直しを、ほかの要求の後ろで待たせない）
	if !a.replayPhotoIfDone(w, userID, recipeID, key) {
		return
	}
	// 本文を読み、検査する（鍵を持つ前。遅い相手に鍵を持たせたままにしない）。まちがいは、鍵の中で番号札を見たあとに返す
	file, inErr := readPhotoFile(w, r)
	var clean cleanPhoto
	if inErr == nil {
		clean, inErr = checkPhotoInput(file)
	}
	release, ok := a.photoLocks.acquire(r.Context(), userKeyName(userID, key))
	if !ok {
		return // 待っている間に相手が切断した。何も保存しない
	}
	defer release()
	// 順番が来たところで、書き出しの期限を数え直す。このあとの置き場への保存・古い写真の削除・DB は、
	// 読み取りや順番待ちに時間を使ったあとだと最初の期限を超え、保存できたのに返事が届かなくなる
	extendPhotoWriteDeadline(w)
	if !a.replayPhotoIfDone(w, userID, recipeID, key) {
		return
	}
	if inErr != nil {
		inErr.write(w) // 断った番号札は記録しない（直して、同じ札で送れる）
		return
	}

	// 上限の前確認（置き場に置く前。断る要求のために置き場を使わない）。決めるのは DB のトランザクションの中の確認
	if hit, err := checkPhotoLimits(a.store.db, userID, recipeID, int64(len(clean.data)), a.clock.Now()); err != nil {
		serverError(w, "写真の上限の確認に失敗", err)
		return
	} else if hit != nil {
		writeLimit(w, "PUT "+routePhoto, userID, hit)
		return
	}
	if a.photos == nil {
		reqLogger(w).Error("写真の置き場が設定されていないため、写真を保存できない", "env", envPhotoDir+"・"+envPhotoBucket)
		writeError(w, http.StatusBadGateway, "bad_gateway", textPhotoSaveFail, nil)
		return
	}
	objKey, err := newPhotoKey(clean.kind.ext)
	if err != nil {
		serverError(w, "写真のキーを作れない", err)
		return
	}
	putCtx, cancel := context.WithTimeout(r.Context(), photoPutTimeout)
	err = a.photos.Put(putCtx, objKey, clean.data, clean.kind.contentType)
	cancel()
	if err != nil {
		// 置き場の失敗。DB は変えない・番号札も記録しない（同じ札で、もう一度押せる。D9）
		reqLogger(w).Error(photoPutFailedMessage, "err", err)
		writeError(w, http.StatusBadGateway, "bad_gateway", textPhotoSaveFail, nil)
		// 途中まで置かれた物が残っていれば、掃除が 24 時間後に消す
		return
	}
	a.runBeforeTxHook("photo")
	res, err := a.savePhotoRow(userID, recipeID, key, objKey, clean)
	if err != nil || res.noRecipe || res.limit != nil || res.replay != nil || res.keyConflict {
		// 行を作らなかった：今置いた物を消す（消せなければ孤児として残り、掃除が消す）
		a.removeObject(w, r, objKey, "DB に書かなかった写真")
	}
	switch {
	case err != nil:
		serverError(w, "写真の保存に失敗", err) // DB の失敗（D8）：番号札も記録していない
		return
	case res.noRecipe:
		writeError(w, http.StatusNotFound, "not_found", textNotFound, nil) // 送っている間にレシピが消えた（D8）
		return
	case res.limit != nil:
		writeLimit(w, "PUT "+routePhoto, userID, res.limit)
		return
	case res.replay != nil:
		writePhotoReplay(w, res.replay)
		return
	case res.keyConflict:
		writeKeyConflict(w)
		return
	}
	// 替えたとき：DB が新しいキーになったあとで、古いキーの物を消す（消せなければ孤児→掃除。返事は成功のまま）
	if res.oldKey != "" && res.oldKey != objKey {
		a.removeObject(w, r, res.oldKey, "替える前の写真")
	}
	status := http.StatusCreated
	if res.replaced {
		status = http.StatusOK
	}
	writeJSON(w, status, map[string]any{"photo": res.photo})
}

// userKeyName は、番号札の鍵の名前（同じ人・同じ札で 1 つ）。人の番号は数字だけなので、最初の NUL までが人の番号
// （区切りがないと、人 1 の札「2x」と人 12 の札「x」が同じ名前になる。idemSlot と同じ形）
func userKeyName(userID int64, key string) string {
	return strconv.FormatInt(userID, 10) + "\x00" + key
}

// removeObject は、置き場の物を消す。要求の相手が切断していても消す（切断で後始末をやめない）。失敗は WARN（孤児は掃除が消す）
func (a *App) removeObject(w http.ResponseWriter, r *http.Request, key, what string) {
	if a.photos == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), photoDeleteTimeout)
	defer cancel()
	if err := a.photos.Delete(ctx, key); err != nil {
		reqLogger(w).Warn("置き場の写真を消せない（孤児として残り、掃除が消す）", "what", what, "err", err)
	}
}

// replayPhotoIfDone は、その番号札の写真がすでに済んでいれば、最初の返事を 200 で返す（返事を書いたら false）。
// 札の行が別のレシピのものなら、前の返事を返さず 409（writeKeyConflict）
func (a *App) replayPhotoIfDone(w http.ResponseWriter, userID, recipeID int64, key string) (notDone bool) {
	raw, rowRecipe, found, err := findPhotoKey(a.store.db, userID, key)
	if err != nil {
		serverError(w, "写真の番号札の確認に失敗", err)
		return false
	}
	if found && rowRecipe != recipeID {
		writeKeyConflict(w)
		return false
	}
	if found {
		writePhotoReplay(w, raw)
		return false
	}
	return true
}

// findPhotoKey は、番号札の記録（最初の返事の photo と、そのレシピの番号）を読む。
// 読めない記録（手で壊した行）は err（500。黙って新しい保存にしない）
func findPhotoKey(q queryer, userID int64, key string) (raw json.RawMessage, recipeID int64, found bool, err error) {
	var s string
	err = q.QueryRow("SELECT photo_json, recipe_id FROM photo_keys WHERE user_id = ? AND key = ?", userID, key).Scan(&s, &recipeID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, false, nil
	}
	if err != nil {
		return nil, 0, false, err
	}
	var p photoJSON
	if err := json.Unmarshal([]byte(s), &p); err != nil {
		return nil, 0, false, err
	}
	return json.RawMessage(s), recipeID, true, nil
}

func writePhotoReplay(w http.ResponseWriter, raw json.RawMessage) {
	writeJSON(w, http.StatusOK, map[string]any{"photo": raw})
}

// photoSaveResult は、DB の保存（savePhotoRow）の結果
type photoSaveResult struct {
	photo    *photoJSON
	replaced bool   // すでに写真があった（200）
	oldKey   string // 替える前のキー（あとで置き場から消す）
	noRecipe bool   // 送っている間にレシピが消えた
	limit    *limitHit
	replay   json.RawMessage // 同じ番号札が先に済んでいた（鍵で守っているので普通は起きない）
	// 同じ番号札が、別のレシピで先に使われていた（鍵で守っているので普通は起きない。起きたら前の返事を返さず 409）
	keyConflict bool
}

// savePhotoRow は、1 つのトランザクションで、レシピがまだあるか・上限を確かめ、photos の行を作る／キーを替え、
// 番号札（photo_keys）と速さの記録（write_log の photo）を足す。途中で失敗したら全部なかったことになる。
// 古いキーは、このトランザクションの中で読む（替えている間に別の替えが入っても、その別の替えの物を「古い物」として消す）
func (a *App) savePhotoRow(userID, recipeID int64, key, objKey string, c cleanPhoto) (photoSaveResult, error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return photoSaveResult{}, err
	}
	defer tx.Rollback()
	// 置き場に置いたあと、行を書く前に作者が消えたら 401（呼び出し元が、今置いた物を消してから serverError に渡す。F8・G7）
	if err := checkCaller(tx, userID); err != nil {
		return photoSaveResult{}, err
	}

	if raw, rowRecipe, found, err := findPhotoKey(tx, userID, key); err != nil {
		return photoSaveResult{}, err
	} else if found && rowRecipe != recipeID {
		return photoSaveResult{keyConflict: true}, nil
	} else if found {
		return photoSaveResult{replay: raw}, nil
	}
	if _, found, err := recipeOwner(tx, recipeID); err != nil {
		return photoSaveResult{}, err
	} else if !found {
		return photoSaveResult{noRecipe: true}, nil
	}
	nowT := a.clock.Now()
	if hit, err := checkPhotoLimits(tx, userID, recipeID, int64(len(c.data)), nowT); err != nil || hit != nil {
		return photoSaveResult{limit: hit}, err
	}
	var oldKey string
	err = tx.QueryRow("SELECT key FROM photos WHERE recipe_id = ?", recipeID).Scan(&oldKey)
	replaced := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return photoSaveResult{}, err
	}
	now := formatTS(nowT)
	if replaced {
		_, err = tx.Exec(`UPDATE photos SET key = ?, bytes = ?, width = ?, height = ?, content_type = ?, created_at = ? WHERE recipe_id = ?`,
			objKey, len(c.data), c.width, c.height, c.kind.contentType, now, recipeID)
	} else {
		_, err = tx.Exec(`INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			userID, recipeID, objKey, len(c.data), c.width, c.height, c.kind.contentType, now)
	}
	if err != nil {
		return photoSaveResult{}, err
	}
	photo := photoOf(objKey, c.width, c.height)
	pj, err := json.Marshal(photo)
	if err != nil {
		return photoSaveResult{}, err
	}
	if _, err := tx.Exec("INSERT INTO photo_keys (key, user_id, recipe_id, photo_json, created_at) VALUES (?, ?, ?, ?, ?)",
		key, userID, recipeID, string(pj), now); err != nil {
		return photoSaveResult{}, err
	}
	// 速さの上限の記録。保存できたときだけ、同じトランザクションで 1 行（断った・番号札の 2 回目は数えない。D5）
	if _, err := tx.Exec("INSERT INTO write_log (user_id, kind, created_at) VALUES (?, ?, ?)", userID, writeKindPhoto, now); err != nil {
		return photoSaveResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return photoSaveResult{}, err
	}
	return photoSaveResult{photo: photo, replaced: replaced, oldKey: oldKey}, nil
}

// photoTotalSQL は、写真の合計の大きさ（写真の表の行を全部足す。保存した数を足し引きしない＝チェックリストの B1。
// 速さと限界は docs/requirements.md の 6 節「全部を読む問い合わせ」。計画は big_queries_test.go が確かめる）
const photoTotalSQL = "SELECT COALESCE(SUM(bytes), 0) FROM photos"

// checkPhotoLimits は、写真の上限を「全体の合計の大きさ → 1 人の枚数 → 1 時間の回数」の順に確かめる
// （待っても人の力で直らないものを先に言う。8 節の「L1 → 持てる数 → 速さ」と同じ考え方）。
//   - 合計は、替えるなら古い写真の分を引いた「保存したあとの合計」で数え、2 GiB ちょうどまでは通す（P11・P15）
//   - 枚数は、新しく付けるときだけ（替えるのは枚数が増えない）
//   - 回数は、保存できた分（write_log の photo）。替えるのも 1 回

func checkPhotoLimits(q queryer, userID, recipeID, newBytes int64, now time.Time) (*limitHit, error) {
	var oldBytes sql.NullInt64
	err := q.QueryRow("SELECT bytes FROM photos WHERE recipe_id = ?", recipeID).Scan(&oldBytes)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	hasOld := err == nil
	var total int64
	if err := q.QueryRow(photoTotalSQL).Scan(&total); err != nil {
		return nil, err
	}
	after := total - oldBytes.Int64 + newBytes
	if after > maxPhotoTotalBytes {
		return &limitHit{code: limitStorageFull, detail: textPhotoStorageFull, used: total, max: maxPhotoTotalBytes,
			logMsg: "写真の置き場の合計が上限に達したため断った"}, nil
	}
	if !hasOld {
		var n int64
		if err := q.QueryRow("SELECT COUNT(*) FROM photos WHERE user_id = ?", userID).Scan(&n); err != nil {
			return nil, err
		}
		if n >= int64(maxPhotosPerUser) {
			return &limitHit{code: limitCollection, detail: textPhotoCollection}, nil
		}
	}
	return checkWriteRate(q, userID, writeKindPhoto, maxPhotosPerHour, now, textPhotoRate)
}

// ---------------------------------------------------------------------------
// 消す（DELETE）
// ---------------------------------------------------------------------------

// deletePhoto は、DB の行を先に消し、そのあと置き場の物を消す（P13・D7）。置き場の削除に失敗しても 204（孤児→掃除）。
// 番号札は要らず、付いていても見ない。上限でも断らない
func (a *App) deletePhoto(w http.ResponseWriter, userID, recipeID int64) {
	key, err := a.removePhotoRow(userID, recipeID)
	if err != nil {
		serverError(w, "写真の削除に失敗", err)
		return
	}
	if key != "" && a.photos != nil {
		ctx, cancel := context.WithTimeout(context.Background(), photoDeleteTimeout)
		if err := a.photos.Delete(ctx, key); err != nil {
			reqLogger(w).Warn("置き場の写真を消せない（孤児として残り、掃除が消す）", "what", "消した写真", "user_id", userID, "err", err)
		}
		cancel()
	}
	w.WriteHeader(http.StatusNoContent)
}

// removePhotoRow は、レシピの写真の行を消し、そのキーを返す（行がなければ ""）。読むのと消すのは同じトランザクション。
// userID は呼ぶ人（作者。呼ぶ人が途中で消えたかを確かめる＝F8・G14）
func (a *App) removePhotoRow(userID, recipeID int64) (string, error) {
	a.runBeforeTxHook("photo-delete") // テスト用の差しこみ口（本番では何もしない）
	tx, err := a.store.db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if err := checkCaller(tx, userID); err != nil { // 消えた人の写真の行は一緒に消えていて黙った 204 になるので、先に 401（F8・G14）
		return "", err
	}
	var key string
	err = tx.QueryRow("SELECT key FROM photos WHERE recipe_id = ?", recipeID).Scan(&key)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if _, err := tx.Exec("DELETE FROM photos WHERE recipe_id = ?", recipeID); err != nil {
		return "", err
	}
	return key, tx.Commit()
}

// ---------------------------------------------------------------------------
// 掃除（孤児）
// ---------------------------------------------------------------------------

const (
	photoOrphanAge   = 24 * time.Hour  // 作ってからこれだけたった孤児だけを消す（置いている途中の物を消さない）
	photoRestoreWait = 24 * time.Hour  // 戻した直後のこの間は、何も消さない
	photoListTimeout = 5 * time.Minute // 置き場の一覧を読む時間切れ（全部のページで）
	restoreMarker    = ".restore-done" // 戻しの印（scripts/restore.sh の MARKER。DB と同じフォルダ）
	// 掃除の歯止めを 1 回だけ外す印（人が調べて置く。DB と同じフォルダ。docs/photo-design.md の 4 節「掃除の歯止め」）
	photoSweepAllowMarker = ".photo-sweep-allow"
)

// sweepPhotos は、置き場の photos/ のうち、DB の photos.key にない物（孤児）で、作ってから 24 時間以上たった物を消す。
// 戻しの印（.restore-done）が 24 時間より新しい（・読めない）あいだは、何も消さない（D10）。結果は 1 行のログ。
// 置いている最中の物（行がまだない）は「できたて」なので、24 時間の条件で消さない（D10・P5）。
// 消す前に、DB が指しているのに置き場にない写真を数えて知らせる（戻した直後で消さない回も数える。消された写真は 7 日は戻せる）
func sweepPhotos(ctx context.Context, store *Store, photos PhotoStore, clock Clock) {
	now := clock.Now()
	// 一覧より前に DB のキーを読む。一覧の前からあって、あとでもまだ指している物だけを「足りない」と数える
	// （一覧の間に付いた写真・消えた写真を、まちがえて数えないため）
	before, err := photoKeysInDB(store)
	if err != nil {
		abortSweep(ctx, "DB の写真のキーを読めない", err)
		return
	}
	listCtx, cancel := context.WithTimeout(ctx, photoListTimeout)
	objs, err := photos.List(listCtx)
	cancel()
	if err != nil {
		abortSweep(ctx, "置き場の一覧を読めない", err)
		return
	}
	referenced, err := photoKeysInDB(store)
	if err != nil {
		abortSweep(ctx, "DB の写真のキーを読めない", err)
		return
	}
	warnMissingPhotos(before, referenced, objs)
	if wait, at, err := restoreWaiting(store, now); err != nil {
		abortSweep(ctx, "戻しの印を読めない", err)
		return
	} else if wait && at.After(now) {
		// 印が時計より新しい（時計が戻った・印の時刻がおかしい）：消さないのは安全側なので同じ。ただ、時計が印に追いつくまで
		// 毎回黙って止まるので、「やめた」の WARN にしてアラーム（photo_sweep_aborted）で知らせる（2026-12-01、4-1 のインフラの小さい S4。
		// 直し方は docs/photo-design.md の 4 節の「掃除」の箇条）
		abortSweep(ctx, "戻しの印が時計より新しい", fmt.Errorf("restored_at=%s now=%s", formatTS(at), formatTS(now)))
		return
	} else if wait {
		slog.Info("写真の掃除（戻した直後なので、何も消さない）", "deleted", 0, "failed", 0, "restored_at", formatTS(at))
		return
	}
	// 掃除の歯止め（4-1 の見直しの M2。決まりの本体は docs/photo-design.md の 4 節「掃除の歯止め」）：
	// 空の DB・古い版から始めると、DB にない写真（新しい写真の全部）を一度に消してしまう。候補が多すぎるときは消さずに知らせる。
	// 人が調べて印（.photo-sweep-allow）を置いたときだけ、この 1 回は歯止めを外す
	allow, allowPath, err := sweepAllowed(store)
	if err != nil {
		abortSweep(ctx, "掃除の歯止めの印を読めない", err)
		return
	}
	candidates := 0
	for _, o := range objs {
		if !referenced[o.key] && now.Sub(o.modified) >= photoOrphanAge {
			candidates++
		}
	}
	if !allow && tooManyOrphans(candidates, len(referenced), len(objs)) {
		abortSweep(ctx, fmt.Sprintf("消す孤児が多すぎる（候補 %d 個・置き場の %d 個のうち・DB の写真 %d 枚）。調べて消してよければ、DB と同じフォルダに %s を置く（docs/photo-design.md の 4 節）",
			candidates, len(objs), len(referenced), photoSweepAllowMarker), nil)
		return
	}
	// 消す前の版の確かめ（4-1 の見直しの R4。決まりの本体は docs/photo-design.md の 4 節「掃除の前の版の確かめ」）：
	// 「消された写真は 7 日は戻せる」は、置き場のバージョン管理が Enabled である前提。消す候補があるときだけ見る（ない回は S3 に問い合わせない）
	if candidates > 0 {
		vctx, vcancel := context.WithTimeout(ctx, photoDeleteTimeout)
		st, err := versioningOf(vctx, photos)
		vcancel()
		switch {
		case err != nil:
			abortSweep(ctx, "置き場のバージョン管理を読めない（消すと戻せないかもしれない）", err)
			return
		case st == versioningOff:
			abortSweep(ctx, "置き場のバージョン管理が Enabled でない（消すと戻せない。docs/photo-design.md の 4 節）", nil)
			return
		}
	}
	deleted, failed := 0, 0
	var lastErr, interrupted error
	for _, o := range objs {
		if referenced[o.key] || now.Sub(o.modified) < photoOrphanAge {
			continue // DB が指している・まだ若い（時計より新しい物も若い側）
		}
		dctx, dcancel := context.WithTimeout(ctx, photoDeleteTimeout)
		err := photos.Delete(dctx, o.key)
		dcancel()
		if err != nil {
			// サーバーを止める合図の打ち切りは故障ではないので数えず、残りも呼ばない。合図が出ていても、原因が打ち切りでなければ故障
			if ctx.Err() != nil && errors.Is(err, context.Canceled) {
				interrupted = err
				break
			}
			failed++
			lastErr = err
			continue
		}
		deleted++
	}
	// 打ち切りより前の本物の失敗は、打ち切られた回でも知らせる（先に見る）
	if failed > 0 {
		slog.Warn(photoDeleteFailedMessage, "deleted", deleted, "failed", failed, "err", lastErr)
		return
	}
	if interrupted != nil {
		slog.Info(photoSweepInterruptedMessage, "deleted", deleted, "failed", 0, "reason", "孤児を消せない", "err", interrupted)
		return
	}
	// 歯止めを外したのは 1 回だけ：全部消し終えたら印を消す（消せない物・打ち切りがあった回は残し、次の回にまた消す。上の return で抜ける）
	if allow {
		if err := os.Remove(allowPath); err != nil && !errors.Is(err, fs.ErrNotExist) {
			slog.Warn("写真の掃除の歯止めの印を消せない（次の回も歯止めを外したまま消す）", "err", err)
		}
	}
	slog.Info("写真の掃除", "deleted", deleted, "failed", failed)
}

// 掃除の歯止めの数（docs/photo-design.md の 4 節「掃除の歯止め」）
const (
	photoSweepGuardMin     = 10 // 候補がこの数より少なければ、割合が大きくても止めない（ふつうの付け替え・削除）
	photoSweepGuardPercent = 20 // 候補が置き場の全部のこの割合（%）を超えたら止める
)

// tooManyOrphans は、消す候補が多すぎるか。DB の写真が 0 枚なのに候補がある（空の DB から始めた）か、
// 候補が photoSweepGuardMin 個以上で、置き場の全部の photoSweepGuardPercent% を超えるとき
func tooManyOrphans(candidates, referenced, total int) bool {
	if candidates == 0 {
		return false
	}
	if referenced == 0 {
		return true
	}
	return candidates >= photoSweepGuardMin && candidates*100 > total*photoSweepGuardPercent
}

// sweepAllowed は、歯止めを外す印（DB と同じフォルダの .photo-sweep-allow）があるか。メモリの DB（テスト）は印なし
func sweepAllowed(store *Store) (allow bool, path string, err error) {
	dir, err := dbDirOf(store)
	if err != nil || dir == "" {
		return false, "", err
	}
	path = filepath.Join(dir, photoSweepAllowMarker)
	info, err := statFile(path)
	if err != nil {
		return false, "", err
	}
	return info != nil, path, nil
}

// dbDirOf は、DB のファイルがあるフォルダ（戻しの印・歯止めの印の場所）。メモリの DB（テスト）は ""
func dbDirOf(store *Store) (string, error) {
	var file string
	if err := store.db.QueryRow("SELECT file FROM pragma_database_list WHERE name = 'main'").Scan(&file); err != nil {
		return "", err
	}
	if file == "" {
		return "", nil
	}
	return filepath.Dir(file), nil
}

// photoSweepAbortedMessage は、掃除を途中でやめた知らせの文。infra/app/monitor.tf のフィルターがこの文を数え、1 回でアラームが鳴る
// （読めないのが続くと、孤児が残るうえに「写真が置き場にない」も数えられず、黙ったままになる）。
// 変えるなら両方。TestPhotos_SweepAborted_AlarmFilterMatchesMessage が突き合わせる。掃除を途中でやめる所は、必ず abortSweep を通す
const photoSweepAbortedMessage = "写真の掃除をやめた"

// photoDeleteFailedMessage は、孤児を消せなかった回の知らせの文。infra/app/monitor.tf のフィルターがこの文を数え、1 回でアラームが鳴る
// （消せないのが続くと、利用者が消した・替えた写真が残り、URL を知っていれば読める）。
// 変えるなら両方。TestPhotos_SweepDelete_AlarmFilterMatchesMessage が突き合わせる
const photoDeleteFailedMessage = "写真の掃除で、消せない孤児があった"

// photoPutFailedMessage は、写真を置き場に置けなかった回の文（ERROR）。infra/app/monitor.tf のフィルターがこの文を数え、1 回でアラームが鳴る
// （置けないのが続くと、利用者は写真を付けられないまま 502 を見続ける。docs/photo-design.md の 4 節「置けなかった回の知らせ」）。
// 変えるなら両方。TestPhotos_PutFailed_AlarmFilterMatchesMessage が突き合わせる
const photoPutFailedMessage = "写真を置き場に置けない"

// photoSweepInterruptedMessage は、サーバーを止める合図で打ち切った回の文（アラームは数えない）
const photoSweepInterruptedMessage = "写真の掃除を中断した（サーバーを止める）"

// abortSweep は、掃除を途中でやめた 1 行を出す。サーバーを止める合図（ctx の終わり）が先なら、故障ではないので、
// アラームが数えない文にする（新しい版を出すたびに鳴らさない）。掃除の中の時間切れ（一覧の 5 分）は ctx が生きているので知らせる
func abortSweep(ctx context.Context, reason string, err error) {
	// 合図が出ていても、原因が打ち切りでない失敗（DB・戻しの印が読めない）は故障なので知らせる
	if ctx.Err() != nil && errors.Is(err, context.Canceled) {
		slog.Info(photoSweepInterruptedMessage, "deleted", 0, "failed", 0, "reason", reason, "err", err)
		return
	}
	slog.Warn(photoSweepAbortedMessage, "deleted", 0, "failed", 0, "reason", reason, "err", err)
}

// photoMissingMessage は、足りない写真の知らせの文。infra/app/monitor.tf のフィルターがこの文を数える
// （変えるなら両方。TestPhotos_Missing_AlarmFilterMatchesMessage が突き合わせる）
const photoMissingMessage = "DB にある写真が置き場にありません"

// warnMissingPhotos は、一覧の前と後の両方で DB が指しているのに、一覧にない写真を数えて 1 行の WARN にする。
// キーは写真の URL になるので、ログには数だけを書く。戻し方は docs/infrastructure.md の 4.7
func warnMissingPhotos(before, after map[string]bool, objs []photoObject) {
	listed := make(map[string]bool, len(objs))
	for _, o := range objs {
		listed[o.key] = true
	}
	missing := 0
	for k := range before {
		if after[k] && !listed[k] {
			missing++
		}
	}
	if missing > 0 {
		slog.Warn(photoMissingMessage, "missing", missing)
	}
}

// restoreWaiting は、戻しの印が 24 時間より新しいか（時計より新しい印も「新しい」側＝消さない）。印がなければ false
func restoreWaiting(store *Store, now time.Time) (wait bool, at time.Time, err error) {
	dir, err := dbDirOf(store)
	if err != nil {
		return false, time.Time{}, err
	}
	if dir == "" {
		return false, time.Time{}, nil // メモリの DB（テスト）。戻しはない
	}
	info, err := statMarker(filepath.Join(dir, restoreMarker))
	if err != nil {
		return false, time.Time{}, err
	}
	if info == nil {
		return false, time.Time{}, nil
	}
	at = info.ModTime()
	return now.Sub(at) < photoRestoreWait, at, nil
}

// statMarker は、戻しの印を読む関数（テストが「読めない」を作るために差しかえる。本番は statFile）
var statMarker = statFile

// statFile は、ファイルの情報を読む。ないときは (nil, nil)。ほかの失敗（読めない）は err（「ない」と「読めない」を分ける）
func statFile(p string) (fs.FileInfo, error) {
	info, err := os.Stat(p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return info, err
}

// photoKeysInDB は、DB の photos が指しているキーの全部
func photoKeysInDB(store *Store) (map[string]bool, error) {
	rows, err := store.db.Query("SELECT key FROM photos")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var k string
		if err := rows.Scan(&k); err != nil {
			return nil, err
		}
		out[k] = true
	}
	return out, rows.Err()
}
