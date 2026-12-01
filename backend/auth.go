package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
)

const (
	accessTTL     = 15 * time.Minute   // アクセストークンの有効期間
	refreshTTL    = 7 * 24 * time.Hour // リフレッシュトークンの有効期間
	lockThreshold = 5                  // この回数だけ続けて失敗すると、ロックされる
	lockDuration  = time.Minute        // ロックの長さ
	// 1 人が持てるリフレッシュトークン（ログインの札）の数。超えたら古い順に消す（ログインのたびに行が増え続けないように。
	// 4-1 の見直しの F5。11 台目の端末でログインすると、いちばん古い端末がログアウトされる）
	maxRefreshTokensPerUser = 10
	maxPasswordLen          = 72 // bcrypt が見るのは 72 バイトまで
)

// maxLoginAttemptRows は、ログインの失敗の記録（login_attempts）の全体の行の上限。登録されていないメールも数えるので、
// でたらめなメールで行が増え続けないように、超えたらロック中でない古い行から消す（4-1 の見直しの F5。1 行は約 100 バイト）。
// テストで小さくするので変数
var maxLoginAttemptRows = 10000

// bcryptCost は、パスワードのハッシュの重さ。大きいほど、総当たりに強く、遅い。
// テストでは、時間を短くするために小さくする（kill_test.go の TestMain）
var bcryptCost = bcrypt.DefaultCost

// ---------------------------------------------------------------------------
// ユーザーの形
// ---------------------------------------------------------------------------

type userJSON struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
	Email       string `json:"email"`
	CreatedAt   string `json:"createdAt"`
}

// ---------------------------------------------------------------------------
// 登録
// ---------------------------------------------------------------------------

type registerRequest struct {
	Email       string `json:"email"`
	Password    string `json:"password"`
	Username    string `json:"username"`
	DisplayName string `json:"displayName"`
}

// typeErrorText は、欄が文字でないときに出す理由
var typeErrorText = map[string]string{
	"email":       textEmailBad,
	"password":    "パスワードは文字で入力してください",
	"username":    textUserFormat,
	"displayName": "表示名は文字で入力してください",
}

func (a *App) register(w http.ResponseWriter, r *http.Request) {
	vals, badType, ok := readStringFields(w, r, "email", "password", "username", "displayName")
	if !ok {
		return
	}
	in := registerRequest{
		Email: vals["email"], Password: vals["password"], Username: vals["username"], DisplayName: vals["displayName"],
	}

	// 全部の欄を確かめて、まちがっている欄をまとめて返す
	fields := map[string]string{}
	email, msg := validateEmail(in.Email)
	if msg != "" {
		fields["email"] = msg
	}
	if msg := validatePassword(in.Password); msg != "" {
		fields["password"] = msg
	}
	username, msg := validateUsername(in.Username)
	if msg != "" {
		fields["username"] = msg
	}
	displayName, msg := validateDisplayName(in.DisplayName)
	if msg != "" {
		fields["displayName"] = msg
	}
	// 欄が文字でない（数・配列など）ときは、その欄の理由にする（中身の確認より先に出す）
	for key := range badType {
		fields[key] = typeErrorText[key]
	}
	if len(fields) > 0 {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, fields)
		return
	}
	email = strings.ToLower(email) // メールは、大文字・小文字を同じとみなす

	// 上限の前確認（docs/api-design-limits.md の「順番（本体）」）：L1 → L4。bcrypt は遅く CPU を使うので、
	// 上限を超えているときは、パスワードの処理をさせずに断る。重なり（409）より先なので、満杯・混雑のときは 429 が出る。
	// これは目安。正しい判定は、下のトランザクションの中でもう一度行う（同時の登録が 2 本とも、ここを通ることがある）
	if hit, err := checkSignupLimits(a.store.db, a.clock.Now()); err != nil {
		serverError(w, "上限の確認に失敗", err)
		return
	} else if hit != nil {
		writeLimit(w, "POST /api/auth/register", 0, hit)
		return
	}

	// パスワードをハッシュ（元に戻せない形）にする。遅い処理なので、DB の外で先にやる
	bcryptCalls.Add(1)
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcryptCost)
	if err != nil {
		serverError(w, "パスワードのハッシュに失敗", err)
		return
	}

	// 先に重なりを調べて、メールとユーザー名の両方の理由を一度に返す
	dup, err := a.findDuplicates(email, username)
	if err != nil {
		serverError(w, "重なりの確認に失敗", err)
		return
	}
	if len(dup) > 0 {
		writeError(w, http.StatusConflict, "conflict", "使えないものがあります", dup)
		return
	}

	a.runBeforeTxHook("register")
	id, now, hit, err := a.insertUser(email, string(hash), username, displayName)
	if err == nil && hit != nil {
		// 前確認のあとに、同時の登録が先に入って上限に達した（トランザクションの中で数えて分かった）
		writeLimit(w, "POST /api/auth/register", 0, hit)
		return
	}
	if err != nil {
		// 調べたあとに、同時に先に入れられた場合。DB のユニーク制約が断る（500 にしない）。
		// insertUser はトランザクションを閉じて戻るので、ここで db を使っても止まらない
		if isUniqueViolation(err, "users.") {
			// どの欄が重なったかは、DB のエラーの文が教えてくれる。ただし SQLite は最初に断った 1 つしか言わないので、
			// メールとユーザー名が両方重なっているときのために、もう一度調べて足す。
			// 調べるのに失敗しても、エラーの文から決めた欄は返せる（まちがった欄は返さない）
			fields := uniqueFieldsFromError(err)
			if dup, derr := a.findDuplicates(email, username); derr == nil {
				for k, v := range dup {
					fields[k] = v
				}
			}
			writeError(w, http.StatusConflict, "conflict", "使えないものがあります", fields)
			return
		}
		serverError(w, "ユーザーの保存に失敗", err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"user": userJSON{
		ID: id, Username: username, DisplayName: displayName, Email: email, CreatedAt: formatTS(now),
	}})
}

// insertUser は、上限の確認（L1 → L4）と users への INSERT を、1 つのトランザクションで行う。
// 数えてから入れるまでの間に、別の登録が入らない（接続が 1 本なので、同時の登録はここで順番になる）。
// 中では tx だけを使う（db を使うと、接続の順番待ちで止まる）。
// 上限で断るときは hit を返し、何も書かない。INSERT の失敗（ユニーク制約など）は err でそのまま返す
// （戻るときにトランザクションは閉じるので、呼ぶ側は db で重なりを調べ直せる）。
// 作成日時は、上限の確認と同じ時刻（トランザクションの中で 1 回だけ読む）
func (a *App) insertUser(email, hash, username, displayName string) (id int64, now time.Time, hit *limitHit, err error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, time.Time{}, nil, err
	}
	defer tx.Rollback() // コミットしたあとは何も起きない。途中で失敗したら、全部なかったことになる

	now = a.clock.Now()
	if hit, err := checkSignupLimits(tx, now); err != nil || hit != nil {
		return 0, now, hit, err
	}
	res, err := tx.Exec(
		`INSERT INTO users (email, password_hash, username, username_lower, display_name, created_at)
		 VALUES (?, ?, ?, ?, ?, ?)`,
		email, hash, username, strings.ToLower(username), displayName, formatTS(now))
	if err != nil {
		return 0, now, nil, err
	}
	if id, err = res.LastInsertId(); err != nil {
		return 0, now, nil, err
	}
	if err := tx.Commit(); err != nil {
		return 0, now, nil, err
	}
	return id, now, nil, nil
}

// uniqueFieldsFromError は、users 表のユニーク制約に断られたエラーから、重なった欄の理由を作る。
// エラーの文は「UNIQUE constraint failed: users.email」のように列の名前を含む。
// どちらの列も読み取れなければ、メールの重なりとして返す（登録が重なるのはメールが同じ 2 回目の登録が多いため）
func uniqueFieldsFromError(err error) map[string]string {
	msg := err.Error()
	fields := map[string]string{}
	if strings.Contains(msg, "users.email") {
		fields["email"] = textEmailDup
	}
	if strings.Contains(msg, "users.username_lower") {
		fields["username"] = textUserDup
	}
	if len(fields) == 0 {
		fields["email"] = textEmailDup
	}
	return fields
}

// findDuplicates は、メール・ユーザー名がすでに使われているかを調べ、使われている欄の理由を返す
// 2 つの問い合わせに分けると、その間に別の登録が入って、片方の重なりしか見えなくなる。
// 1 回の問い合わせなら、同じ時点のデータで両方を調べられる
func (a *App) findDuplicates(email, username string) (map[string]string, error) {
	usernameLower := strings.ToLower(username)
	rows, err := a.store.db.Query(
		"SELECT email = ?, username_lower = ? FROM users WHERE email = ? OR username_lower = ?",
		email, usernameLower, email, usernameLower)
	if err != nil {
		return nil, err
	}
	defer rows.Close() // 接続は 1 本だけ。読み終わったら必ず閉じる
	dup := map[string]string{}
	for rows.Next() {
		var sameEmail, sameUsername bool
		if err := rows.Scan(&sameEmail, &sameUsername); err != nil {
			return nil, err
		}
		if sameEmail {
			dup["email"] = textEmailDup
		}
		if sameUsername {
			dup["username"] = textUserDup
		}
	}
	return dup, rows.Err()
}

// ---------------------------------------------------------------------------
// ログイン
// ---------------------------------------------------------------------------

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

// dummyHash は、「登録されていないメール」のときにも、パスワードの照合と同じだけ時間をかけるためのハッシュ。
// 登録済みかどうかが、返事の速さで分からないようにする
var (
	dummyHash     []byte
	dummyHashOnce sync.Once
)

func getDummyHash() []byte {
	dummyHashOnce.Do(func() {
		dummyHash, _ = bcrypt.GenerateFromPassword([]byte("dummy-password-1"), bcryptCost)
	})
	return dummyHash
}

func (a *App) login(w http.ResponseWriter, r *http.Request) {
	vals, badType, ok := readStringFields(w, r, "email", "password")
	if !ok {
		return
	}
	in := loginRequest{Email: vals["email"], Password: vals["password"]}
	email := trimBlank(in.Email)
	fields := map[string]string{}
	if email == "" {
		fields["email"] = textEmailEmpty
	}
	if in.Password == "" {
		fields["password"] = textPasswordEmpty
	}
	for key := range badType { // 文字でない欄は、その欄の理由にする
		fields[key] = typeErrorText[key]
	}
	if len(fields) > 0 {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, fields)
		return
	}
	// 長すぎる・壊れた文字のメールは、DB に触れずに断る（login_attempts に行も作らない）
	if utf8.RuneCountInString(email) > 255 || hasUnsafeChars(email) {
		writeError(w, http.StatusUnauthorized, "bad_credentials", textBadCred, nil)
		return
	}
	key := strings.ToLower(email) // 失敗の数えも、小文字にして行う

	// 同じメールのログインは、1 本ずつ順番に進める。
	// 順番にしないと、「ロックの確認」を同時にすり抜けた何十本もが、5 回を超えてパスワードを照合できてしまう。
	// 成功時の「失敗の回数を消す」までを守る（別のログインがかけたロックを、消してしまわないため）
	slot := a.loginSlot(key)
	select {
	case slot <- struct{}{}: // すぐ鍵を取れた
	default:
		if a.loginWaitHook != nil {
			a.loginWaitHook() // 鍵がふさがっていて、待ちに入る（テスト用の合図）
		}
		select {
		case slot <- struct{}{}: // 待って鍵を取れた
		case <-r.Context().Done():
			return // 待っている間に相手が切断した。照合（遅い処理）をせずにやめる
		}
	}
	unlock := sync.OnceFunc(func() { <-slot }) // 途中で抜けても、必ず 1 回だけ開ける
	defer unlock()

	// 1. ロック中なら、パスワードを調べずに断る（ロック中の試しは、回数に数えない）
	locked, err := a.isLocked(key)
	if err != nil {
		serverError(w, "ロックの確認に失敗", err)
		return
	}
	if locked {
		writeError(w, http.StatusTooManyRequests, "too_many", textTooMany, nil)
		return
	}

	// 2. パスワードの照合
	userID, ok, err := a.checkPassword(key, in.Password)
	if err != nil {
		serverError(w, "パスワードの照合に失敗", err)
		return
	}
	if !ok {
		if err := a.recordFailure(key); err != nil {
			serverError(w, "失敗の記録に失敗", err)
			return
		}
		writeError(w, http.StatusUnauthorized, "bad_credentials", textBadCred, nil)
		return
	}

	// 3. 成功。失敗の回数を消して、札を 2 本わたす
	if _, err := a.store.db.Exec("DELETE FROM login_attempts WHERE email = ?", key); err != nil {
		serverError(w, "失敗の記録の消去に失敗", err)
		return
	}
	unlock()                   // 回数を消したら、鍵は開ける（札の発行は、順番を待たなくてよい）
	a.runBeforeTxHook("login") // テスト用の差しこみ口（本番では何もしない）
	user, found, err := a.loadUser(userID)
	if err != nil {
		serverError(w, "ユーザーの読み出しに失敗", err)
		return
	}
	if !found {
		// パスワードを確かめたあとに、利用者が（手で）消された：その人はもういないので、メールかパスワードがちがうときと同じ 401（前は 500。G17）
		writeError(w, http.StatusUnauthorized, "bad_credentials", textBadCred, nil)
		return
	}
	refresh, err := newUUID()
	if err != nil {
		serverError(w, "札の発行に失敗", err)
		return
	}
	a.runBeforeTxHook("login-token") // テスト用の差しこみ口（本番では何もしない）
	// 利用者がまだいるときだけ入れる（1 つの文なので、確かめてから入れるまでの間に消えることはない）。
	// 読み直したあとに消された人の行は、外部キーの失敗（500）にせず、入れずに 401（G17）
	sid, inserted, err := a.insertRefreshToken(userID, sha256Hex(refresh))
	if err != nil {
		serverError(w, "リフレッシュトークンの保存に失敗", err)
		return
	}
	if !inserted {
		writeError(w, http.StatusUnauthorized, "bad_credentials", textBadCred, nil)
		return
	}
	// アクセストークンは、入れた行の番号（sid）を入れて作る（札の確認は、この行が取り消されていないかを見る）
	access, err := a.signAccess(userID, sid)
	if err != nil {
		serverError(w, "札の発行に失敗", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"accessToken": access, "refreshToken": refresh, "user": user})
}

// insertRefreshToken は、リフレッシュトークンの行を入れ、その人の札が maxRefreshTokensPerUser 本を超えたら古い順に消す
// （1 つのトランザクション。ログインのたびに行が増え続けないように。4-1 の見直しの F5）。
// 利用者がもういなければ入れずに inserted=false（G17）。返す id は入れた行の番号。返事もログも書かない（接続を持つ関数）
func (a *App) insertRefreshToken(userID int64, tokenHash string) (id int64, inserted bool, err error) {
	tx, err := a.store.db.Begin()
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback() // コミットしたあとは、何も起きない
	// 利用者がまだいるときだけ入れる（確かめてから入れるまでの間に消えることはない）。
	// 読み直したあとに消された人の行は、外部キーの失敗（500）にせず、入れずに 401（G17）
	res, err := tx.Exec(
		`INSERT INTO refresh_tokens (user_id, token_hash, revoked, expires_at)
		 SELECT ?, ?, 0, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)`,
		userID, tokenHash, formatExpiry(a.clock.Now().Add(refreshTTL)), userID)
	if err != nil {
		return 0, false, err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return 0, false, err
	}
	if id, err = res.LastInsertId(); err != nil {
		return 0, false, err
	}
	// 新しい順に上限の本数だけ残す（取り消し済み・期限切れの行も 1 本に数える。番号の大きいほうが新しい）
	if _, err := tx.Exec(
		`DELETE FROM refresh_tokens WHERE user_id = ? AND id NOT IN
		   (SELECT id FROM refresh_tokens WHERE user_id = ? ORDER BY id DESC LIMIT ?)`,
		userID, userID, maxRefreshTokensPerUser); err != nil {
		return 0, false, err
	}
	return id, true, tx.Commit()
}

// isLocked は、そのメールがロック中か調べる（ロックの終わりの時刻ちょうどで、ロックは解ける）
func (a *App) isLocked(email string) (bool, error) {
	var until sql.NullString
	err := a.store.db.QueryRow("SELECT locked_until FROM login_attempts WHERE email = ?", email).Scan(&until)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return lockedAt(until, a.clock.Now()), nil
}

// lockedAt は、locked_until が now より先（まだロック中）かどうか
func lockedAt(until sql.NullString, now time.Time) bool {
	if !until.Valid || until.String == "" {
		return false
	}
	t, err := parseTS(until.String)
	if err != nil {
		return false
	}
	return now.Before(t)
}

// checkPassword は、メールとパスワードが合うか調べる。合えばユーザーの番号を返す。
// 登録されていないメールも、同じだけ時間をかけて「合わない」を返す
func (a *App) checkPassword(email, password string) (userID int64, ok bool, err error) {
	var hash string
	err = a.store.db.QueryRow("SELECT id, password_hash FROM users WHERE email = ?", email).Scan(&userID, &hash)
	if errors.Is(err, sql.ErrNoRows) {
		_ = bcrypt.CompareHashAndPassword(getDummyHash(), []byte(password))
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	// bcrypt は 72 バイトより先を見ない。登録のときの上限をこえたものは、合わないものとして扱う
	if len(password) > maxPasswordLen {
		_ = bcrypt.CompareHashAndPassword([]byte(hash), []byte("x"))
		return 0, false, nil
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) != nil {
		return 0, false, nil
	}
	return userID, true, nil
}

// recordFailure は、ログインの失敗を 1 つ数える。
// 回数の読み書きは、1 つのトランザクションの中でやる（同時に失敗が重なっても、数がずれない）
func (a *App) recordFailure(email string) error {
	tx, err := a.store.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() // コミットしたあとは、何も起きない

	now := a.clock.Now()
	var count int
	var until sql.NullString
	var updatedAt string
	err = tx.QueryRow("SELECT failed_count, locked_until, updated_at FROM login_attempts WHERE email = ?", email).Scan(&count, &until, &updatedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if errors.Is(err, sql.ErrNoRows) {
		// 新しいメールの行を入れる前に、全体の行が上限なら、ロック中でない古い行（updated_at の古い順）から消す（F5）。
		// ロック中の行は消さない（消すとロックが外れる）。ロック中かは lockedAt と同じ決まり（終わりの時刻ちょうどで外れる）を、
		// 同じ書き方の時刻の文字の比べで行う。消せる行がなければ消さずに入れる（上限を少し超えるが、ロックは守る）
		var rows int
		if err := tx.QueryRow("SELECT COUNT(*) FROM login_attempts").Scan(&rows); err != nil {
			return err
		}
		if over := rows - maxLoginAttemptRows + 1; over > 0 {
			if _, err := tx.Exec(
				`DELETE FROM login_attempts WHERE email IN (
				   SELECT email FROM login_attempts
				    WHERE locked_until IS NULL OR locked_until = '' OR locked_until <= ?
				    ORDER BY updated_at, email LIMIT ?)`,
				formatTS(now), over); err != nil {
				return err
			}
		}
	}
	// 同時に来た別の失敗が先にロックしていたら、数えない（ロックを延ばさない）
	if lockedAt(until, now) {
		return tx.Commit()
	}
	// ロックが明けていたら、0 から数え直す
	if until.Valid && until.String != "" {
		count = 0
	}
	// 最後の失敗から failureMemoryTTL たっていたら、回数は忘れて 0 から数え直す。
	// 古い行を消す掃除（cleanup.go）がまだ走っていなくても、結果が同じになるように、ここでも見る
	if updatedAt != "" && updatedAt <= formatTS(now.Add(-failureMemoryTTL)) {
		count = 0
	}
	count++
	var newUntil sql.NullString
	if count >= lockThreshold {
		// 5 回目の失敗の時刻から 1 分、ロックする
		newUntil = sql.NullString{String: formatExpiry(now.Add(lockDuration)), Valid: true}
	}
	_, err = tx.Exec(
		`INSERT INTO login_attempts (email, failed_count, locked_until, updated_at) VALUES (?, ?, ?, ?)
		 ON CONFLICT(email) DO UPDATE SET failed_count = excluded.failed_count,
		   locked_until = excluded.locked_until, updated_at = excluded.updated_at`,
		email, count, newUntil, formatTS(now))
	if err != nil {
		return err
	}
	return tx.Commit()
}

// ---------------------------------------------------------------------------
// 札（JWT）：標準ライブラリだけで、HS256 の署名を作る・確かめる
// ---------------------------------------------------------------------------

var jwtHeader = base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))

type accessClaims struct {
	Sub string `json:"sub"`
	Jti string `json:"jti"`
	// Sid は、この札を作ったログインの札（refresh_tokens の行）の番号。札の確認は、その行が取り消されていないかを見る
	// （ログアウト・全員ログアウト・上限で消えた行から作った札は 401。ログアウトで行を増やさない。4-1 の見直しの F5）
	Sid int64 `json:"sid"`
	Iat int64 `json:"iat"`
	Exp int64 `json:"exp"`
}

func (a *App) sign(signing string) string {
	mac := hmac.New(sha256.New, a.secret)
	mac.Write([]byte(signing))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// signAccess は、アクセストークンを作る。sub はユーザーの番号を文字にしたもの、sid は作ったログインの札の行の番号
func (a *App) signAccess(userID, sid int64) (string, error) {
	jti, err := newUUID()
	if err != nil {
		return "", err
	}
	now := a.clock.Now()
	claims, err := json.Marshal(accessClaims{
		Sub: strconv.FormatInt(userID, 10), Jti: jti, Sid: sid, Iat: now.Unix(), Exp: ceilSecond(now.Add(accessTTL)).Unix(),
	})
	if err != nil {
		return "", err
	}
	signing := jwtHeader + "." + base64.RawURLEncoding.EncodeToString(claims)
	return signing + "." + a.sign(signing), nil
}

// verifyAccess は、札の形・署名・アルゴリズム・期限を確かめる（取り消されていないかは、別に確かめる）。
// だめなら ok=false。時計のずれの許しはなく、期限ちょうどで切れる
func (a *App) verifyAccess(token string) (userID, sid int64, ok bool) {
	userID, sid, exp, ok := a.parseSignedAccess(token)
	if !ok || a.clock.Now().Unix() >= exp {
		return 0, 0, false
	}
	return userID, sid, true
}

// signedByUs は、要求にこのアプリが署名した札が付いているかを返す。期限・ログアウト・持ち主は見ない。
// 本人の確認には使わない（それは authenticate）。使うのは、写真の PUT の時間切れを延ばすかの判断だけ
func (a *App) signedByUs(r *http.Request) bool {
	tok, ok := bearerToken(r)
	if !ok {
		return false
	}
	_, _, _, ok = a.parseSignedAccess(tok)
	return ok
}

// parseSignedAccess は、札の形・署名・アルゴリズムを確かめて中身を返す。**期限は見ない**（ログインの判定には verifyAccess を使う）。
// sid（作ったログインの札の行の番号）のない札・0 以下の札は、正しくない札（sid を入れる前の古い形。画面は取り直して続けられる）
func (a *App) parseSignedAccess(token string) (userID, sid, exp int64, ok bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return 0, 0, 0, false
	}
	// ヘッダーが HS256 かを確かめる（alg=none や HS384 は断る）
	rawHeader, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return 0, 0, 0, false
	}
	var header struct {
		Alg string `json:"alg"`
	}
	if json.Unmarshal(rawHeader, &header) != nil || header.Alg != "HS256" {
		return 0, 0, 0, false
	}
	// 署名は、時間で差が出ない比較（hmac.Equal）で確かめる。
	// 読むときは Strict（厳しく）にする：32 バイトの署名は 43 字になり、最後の 1 字の下 2 ビットは使われない。
	// ふつうの読み方だと、そこだけちがう別の文字（最後が A と B など）も同じ署名として通ってしまうので、断る
	// （ヘッダーと中身は、文字のまま署名に入っているので、1 字でもちがえば署名が合わない）
	sig, err := base64.RawURLEncoding.Strict().DecodeString(parts[2])
	if err != nil {
		return 0, 0, 0, false
	}
	mac := hmac.New(sha256.New, a.secret)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if !hmac.Equal(sig, mac.Sum(nil)) {
		return 0, 0, 0, false
	}
	rawClaims, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return 0, 0, 0, false
	}
	var claims struct {
		Sub string `json:"sub"`
		Jti string `json:"jti"`
		Sid int64  `json:"sid"`
		Exp *int64 `json:"exp"`
	}
	if json.Unmarshal(rawClaims, &claims) != nil || claims.Exp == nil || claims.Jti == "" || claims.Sid <= 0 {
		return 0, 0, 0, false
	}
	id, err := strconv.ParseInt(claims.Sub, 10, 64)
	if err != nil || id <= 0 {
		return 0, 0, 0, false
	}
	return id, claims.Sid, *claims.Exp, true
}

// bearerToken は、Authorization ヘッダーから札を取り出す。なければ ok=false
func bearerToken(r *http.Request) (string, bool) {
	h := r.Header.Get("Authorization")
	const prefix = "Bearer "
	if len(h) <= len(prefix) || !strings.EqualFold(h[:len(prefix)], prefix) {
		return "", false
	}
	return strings.TrimSpace(h[len(prefix):]), true
}

// authenticate は、札が正しいログイン中のユーザーを返す。札の確認の本体はここ 1 か所
// （requireUser と、詳細の「見ている人」の確認〔cooks.go の detailViewer〕が、同じ決まりを通る。確かめを足すときの足し忘れを防ぐ）。
//   - ok=false：札がない・正しくない（期限切れ・ログアウト済み・持ち主がいない）
//   - err：札を確かめている途中の DB の失敗（401 にすると、画面が札を捨てて黙ってログアウトするので、呼ぶ側は 500 にする）
func (a *App) authenticate(r *http.Request) (userJSON, bool, error) {
	tok, ok := bearerToken(r)
	if !ok || tok == "" {
		return userJSON{}, false, nil
	}
	id, sid, ok := a.verifyAccess(tok)
	if !ok {
		return userJSON{}, false, nil
	}
	// 作ったログインの札（refresh_tokens の行）が、まだあって取り消されていないか。
	// ログアウト・全員ログアウト（戻し）・上限で消えた行から作った札は、ここで 401（4-1 の見直しの F5。
	// 行の持ち主も比べる：ほかの人の行の番号を入れた札は、署名が正しくても通さない）
	var revoked int
	err := a.store.db.QueryRow("SELECT revoked FROM refresh_tokens WHERE id = ? AND user_id = ?", sid, id).Scan(&revoked)
	if errors.Is(err, sql.ErrNoRows) {
		return userJSON{}, false, nil
	}
	if err != nil {
		return userJSON{}, false, err
	}
	if revoked != 0 {
		return userJSON{}, false, nil
	}
	// 札の持ち主がいなくなっていないか
	user, found, err := a.loadUser(id)
	if err != nil || !found {
		return userJSON{}, false, err
	}
	return user, true, nil
}

// requireUser は、札が正しいログイン中のユーザーを返す。だめなら、返事を書いて ok=false。
// 札を確かめている途中で DB が失敗したときは、401 でなく 500（画面が札を捨てないように）
func (a *App) requireUser(w http.ResponseWriter, r *http.Request) (userJSON, bool) {
	user, ok, err := a.authenticate(r)
	if err != nil {
		serverError(w, "札の確認に失敗", err)
		return userJSON{}, false
	}
	if !ok {
		writeError(w, http.StatusUnauthorized, "unauthorized", textRelogin, nil)
		return userJSON{}, false
	}
	// 札の確認が通ったここでだけ、アクセスログの user_id を書く（ログの層で札を読み直さない。メールは書かない）
	setLogUser(r, user.ID)
	return user, true
}

func (a *App) me(w http.ResponseWriter, r *http.Request) {
	user, ok := a.requireUser(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": user})
}

// loadUser は、番号でユーザーを読む（パスワードのハッシュは読まない）
func (a *App) loadUser(id int64) (userJSON, bool, error) {
	var u userJSON
	err := a.store.db.QueryRow(
		"SELECT id, username, display_name, email, created_at FROM users WHERE id = ?", id).
		Scan(&u.ID, &u.Username, &u.DisplayName, &u.Email, &u.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return userJSON{}, false, nil
	}
	if err != nil {
		return userJSON{}, false, err
	}
	return u, true, nil
}

// ---------------------------------------------------------------------------
// 取り直し・ログアウト
// ---------------------------------------------------------------------------

// refreshRequest の RefreshToken は、文字でない値（数・配列など）も受けて、あとで断る。
// 生の JSON のまま受ける：`any` で読むと、float64 に収まらない数（1e999 など）が本文全体の読み取り失敗（400）になり、
// 「どんな札でも logout は 204」の約束がくずれるため（2026-11-21 にユーザーが A で決定）
type refreshRequest struct {
	RefreshToken json.RawMessage `json:"refreshToken"`
}

// uuidV4 は、リフレッシュトークンの形（UUID バージョン 4）
var uuidV4 = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

// readRefreshToken は、本文からリフレッシュトークンを取り出す。
// 欄がない・空なら 400 を返して false。文字でない値は、形がちがう札として valid=false で返す
func readRefreshToken(w http.ResponseWriter, r *http.Request) (token string, valid, ok bool) {
	var in refreshRequest
	if !readJSON(w, r, &in) {
		return "", false, false
	}
	raw := bytes.TrimSpace(in.RefreshToken)
	if len(raw) == 0 || string(raw) == "null" { // 欄がない・null
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"refreshToken": textRefreshEmpty})
		return "", false, false
	}
	// JSON の文字列のときだけ文字として読む。数（範囲外もふくむ）・配列・オブジェクト・true は、文字でない値
	var s string
	isString := raw[0] == '"' && json.Unmarshal(raw, &s) == nil
	// 空の文字だけが 400。空白だけの文字は「使えない札」として扱う（取り直しは 401、ログアウトは 204）
	if isString && s == "" {
		writeError(w, http.StatusBadRequest, "invalid", textInvalid, map[string]string{"refreshToken": textRefreshEmpty})
		return "", false, false
	}
	if !isString || !uuidV4.MatchString(s) {
		return "", false, true // 形がちがう札は、DB を引かずに「使えない札」として扱う
	}
	return s, true, true
}

func (a *App) refresh(w http.ResponseWriter, r *http.Request) {
	token, valid, ok := readRefreshToken(w, r)
	if !ok {
		return
	}
	unauthorized := func() {
		writeError(w, http.StatusUnauthorized, "unauthorized", textRelogin, nil)
	}
	if !valid {
		unauthorized()
		return
	}
	var sid, userID int64
	var revoked int
	var expires string
	err := a.store.db.QueryRow(
		"SELECT id, user_id, revoked, expires_at FROM refresh_tokens WHERE token_hash = ?", sha256Hex(token)).
		Scan(&sid, &userID, &revoked, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		unauthorized()
		return
	}
	if err != nil {
		serverError(w, "リフレッシュトークンの確認に失敗", err)
		return
	}
	exp, perr := parseTS(expires)
	// 期限ちょうどで切れる（7 日の手前までが 200）
	if revoked != 0 || perr != nil || !a.clock.Now().Before(exp) {
		unauthorized()
		return
	}
	// 持ち主のユーザーがいるか
	_, found, err := a.loadUser(userID)
	if err != nil {
		serverError(w, "ユーザーの確認に失敗", err)
		return
	}
	if !found {
		unauthorized()
		return
	}
	access, err := a.signAccess(userID, sid)
	if err != nil {
		serverError(w, "札の発行に失敗", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"accessToken": access})
}

func (a *App) logout(w http.ResponseWriter, r *http.Request) {
	token, valid, ok := readRefreshToken(w, r)
	if !ok {
		return
	}
	// リフレッシュトークンを使えなくする。知らない札・使えない札でも、エラーにしない（2 回押しでも 204）
	if valid {
		if _, err := a.store.db.Exec("UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ?", sha256Hex(token)); err != nil {
			serverError(w, "リフレッシュトークンの無効化に失敗", err)
			return
		}
	}
	// 有効なアクセストークンがついていれば、それを作ったログインの札（sid の行）も使えなくする。
	// そのログインから作ったアクセストークンは、取り直した分も全部 401 になる（行は増やさない。4-1 の見直しの F5）。
	// 切れている・細工されている札は、ここでは無視して通す
	if tok, has := bearerToken(r); has {
		if userID, sid, valid := a.verifyAccess(tok); valid {
			if _, err := a.store.db.Exec("UPDATE refresh_tokens SET revoked = 1 WHERE id = ? AND user_id = ?", sid, userID); err != nil {
				serverError(w, "アクセストークンの無効化に失敗", err)
				return
			}
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------------------------------------------------------------------------
// 小さな道具
// ---------------------------------------------------------------------------

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// newUUID は、ランダムな UUID（バージョン 4）の文字を作る
func newUUID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("乱数を作れません: %w", err)
	}
	b[6] = (b[6] & 0x0f) | 0x40 // バージョン 4
	b[8] = (b[8] & 0x3f) | 0x80 // 変種
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32], nil
}
