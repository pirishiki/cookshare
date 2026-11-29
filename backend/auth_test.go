package main

// 登録（R）・ログイン（L）・札（T）・ログアウト（O）・取り直し（RF）の API テスト。
// 本物の通信はせず、NewHandler の返す http.Handler を直接呼ぶ。

import (
	"fmt"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"
)

// emailOfLen は、総文字数がちょうど n の（形は正しい）メールアドレス。
func emailOfLen(n int) string {
	suffix := "@example.com"
	return rep("a", n-len(suffix)) + suffix
}

// regCase は、登録の 1 行ぶんの場面。over で defaultReg の一部を差しかえる。
type regCase struct {
	name   string
	over   map[string]any
	status int    // 201 か 400
	field  string // 400 のときの欄
	msg    string // 400 のときの文言（空なら「何か入っている」だけ確かめる）
	check  func(t *testing.T, e *testEnv, rec *httptest.ResponseRecorder)
}

// runRegCases は、表の行を 1 行ずつ t.Run で確かめる。
// 全体で 1 つの DB を共有し、行ごとにメールもユーザー名もちがう基本形を使うので、行どうしは重ならない。
func runRegCases(t *testing.T, cases []regCase) {
	e := newTestEnv(t)
	created := 0
	for i, c := range cases {
		if c.status == 201 {
			created++
		}
		n := i + 1
		t.Run(c.name, func(t *testing.T) {
			rec := e.register(withOver(defaultReg(n), c.over))
			if c.status == 201 {
				okMap(t, rec, 201)
				if c.check != nil {
					c.check(t, e, rec)
				}
				return
			}
			assertFieldErr(t, rec, c.field, c.msg)
		})
	}
	// 失敗した行ではユーザーが 1 人も作られていないこと
	if got := e.count(t, "SELECT COUNT(*) FROM users"); got != created {
		t.Errorf("users の件数 = %d、期待 %d（成功した行の数）", got, created)
	}
}

// ---------------------------------------------------------------------------
// R: 登録
// ---------------------------------------------------------------------------

func TestR01_Register_OK(t *testing.T) {
	e := newTestEnv(t)
	body := defaultReg(1)
	rec := e.register(body)
	m := okMap(t, rec, 201)

	if len(m) != 1 {
		t.Errorf("返事のキーは user だけのはず: %v", m)
	}
	user, ok := m["user"].(map[string]any)
	if !ok {
		t.Fatalf("返事に user がない: %v", m)
	}
	// ユーザーのキーは決まったものだけ（余計な情報を返さない）
	wantKeys := []string{"id", "username", "displayName", "email", "createdAt"}
	if len(user) != len(wantKeys) {
		t.Errorf("user のキー = %v、期待 %v", user, wantKeys)
	}
	for _, k := range wantKeys {
		if _, ok := user[k]; !ok {
			t.Errorf("user に %q がない", k)
		}
	}
	if asInt(user["id"]) <= 0 {
		t.Errorf("user.id = %v", user["id"])
	}
	if user["username"] != body["username"] || user["displayName"] != body["displayName"] {
		t.Errorf("user の内容がちがう: %v", user)
	}
	assertISOUTC(t, user["createdAt"], "user.createdAt")

	// 札・パスワード・ハッシュが返事のどこにも出ていない
	lower := strings.ToLower(rec.Body.String())
	for _, bad := range []string{"token", "password", "hash", "$2a$", "$2b$"} {
		if strings.Contains(lower, bad) {
			t.Errorf("返事に %q が入っている: %s", bad, rec.Body.String())
		}
	}

	// DB のパスワードは入れた文字列ではなく、ハッシュ（bcrypt）
	hashed := e.queryString(t, "SELECT password_hash FROM users WHERE id = ?", asInt(user["id"]))
	if hashed == body["password"] || strings.Contains(hashed, body["password"].(string)) {
		t.Errorf("DB にパスワードがそのまま入っている")
	}
	if !strings.HasPrefix(hashed, "$2") {
		t.Errorf("password_hash が bcrypt の形ではない: %q", hashed)
	}
	// 登録しただけではログインしていない：リフレッシュトークンは作られない
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens"); got != 0 {
		t.Errorf("登録でリフレッシュトークンができた: %d 行", got)
	}
	// メールは小文字で保存
	if got := e.queryString(t, "SELECT email FROM users WHERE id = ?", asInt(user["id"])); got != "user1@example.com" {
		t.Errorf("email = %q", got)
	}
}

func TestR02_DuplicateEmail(t *testing.T) {
	e := newTestEnv(t)
	okMap(t, e.register(defaultReg(1)), 201)
	// 大文字・小文字だけのちがいも同じ人として 409
	for i, email := range []string{"user1@example.com", "USER1@EXAMPLE.COM", "User1@Example.Com"} {
		t.Run(email, func(t *testing.T) {
			body := withOver(defaultReg(100+i), map[string]any{"email": email})
			fields := assertErr(t, e.register(body), 409, "conflict")
			if fields["email"] != msgEmailDup {
				t.Errorf("fields.email = %q、期待 %q", fields["email"], msgEmailDup)
			}
		})
	}
	if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 1 {
		t.Errorf("users = %d 件、期待 1", got)
	}
}

func TestR03_DuplicateUsername(t *testing.T) {
	e := newTestEnv(t)
	okMap(t, e.register(defaultReg(1)), 201)
	for i, name := range []string{"user_1", "USER_1", "User_1"} {
		t.Run(name, func(t *testing.T) {
			body := withOver(defaultReg(100+i), map[string]any{"username": name})
			fields := assertErr(t, e.register(body), 409, "conflict")
			if fields["username"] != msgUserDup {
				t.Errorf("fields.username = %q、期待 %q", fields["username"], msgUserDup)
			}
		})
	}
	if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 1 {
		t.Errorf("users = %d 件、期待 1", got)
	}
}

func TestR04_EmailRules(t *testing.T) {
	runRegCases(t, []regCase{
		{name: "未入力（キーなし）", over: map[string]any{"email": omit{}}, status: 400, field: "email", msg: msgEmailEmpty},
		{name: "空文字", over: map[string]any{"email": ""}, status: 400, field: "email", msg: msgEmailEmpty},
		{name: "空白だけ", over: map[string]any{"email": "   "}, status: 400, field: "email", msg: msgEmailEmpty},
		{name: "形がだめ（@ なし）", over: map[string]any{"email": "abc.example.com"}, status: 400, field: "email", msg: msgEmailBad},
		{name: "形がだめ（. なし）", over: map[string]any{"email": "abc@example"}, status: 400, field: "email", msg: msgEmailBad},
		{name: "256 字", over: map[string]any{"email": emailOfLen(256)}, status: 400, field: "email", msg: msgEmailBad},
		{name: "中に半角スペース", over: map[string]any{"email": "a b@example.com"}, status: 400, field: "email", msg: msgEmailBad},
		{name: "中に全角スペース", over: map[string]any{"email": "a　b@example.com"}, status: 400, field: "email", msg: msgEmailBad},
		{name: "中に改行", over: map[string]any{"email": "a\nb@example.com"}, status: 400, field: "email", msg: msgEmailBad},
		{name: "中に改行なしスペース", over: map[string]any{"email": "a b@example.com"}, status: 400, field: "email", msg: msgEmailBad},
		{name: "中に U+FEFF", over: map[string]any{"email": "a\xEF\xBB\xBFb@example.com"}, status: 400, field: "email", msg: msgEmailBad},
		{name: "文字でない（数）", over: map[string]any{"email": 123}, status: 400, field: "email"},
		{name: "255 字ちょうどは通る", over: map[string]any{"email": emailOfLen(255)}, status: 201},
		{
			name: "前後の空白は取って通る", over: map[string]any{"email": "  \ttrim@example.com \n"}, status: 201,
			check: func(t *testing.T, e *testEnv, rec *httptest.ResponseRecorder) {
				// 保存されるのは空白を取った形
				if got := e.count(t, "SELECT COUNT(*) FROM users WHERE email = ?", "trim@example.com"); got != 1 {
					t.Errorf("空白を取った形で保存されていない")
				}
			},
		},
	})
}

func TestR05_PasswordRules(t *testing.T) {
	runRegCases(t, []regCase{
		{name: "未入力（キーなし）", over: map[string]any{"password": omit{}}, status: 400, field: "password"},
		{name: "空文字", over: map[string]any{"password": ""}, status: 400, field: "password"},
		{name: "7 字", over: map[string]any{"password": "abcdef1"}, status: 400, field: "password", msg: msgPwShort},
		{name: "英字だけ", over: map[string]any{"password": "abcdefgh"}, status: 400, field: "password", msg: msgPwKind},
		{name: "数字だけ", over: map[string]any{"password": "12345678"}, status: 400, field: "password", msg: msgPwKind},
		{name: "73 バイト", over: map[string]any{"password": rep("a", 72) + "1"}, status: 400, field: "password", msg: msgPwBytes},
		{name: "重なる：7 字で英字だけ → 8 文字が先", over: map[string]any{"password": "abcdefg"}, status: 400, field: "password", msg: msgPwShort},
		{name: "重なる：73 バイトで英字だけ → 英字と数字が先", over: map[string]any{"password": rep("a", 73)}, status: 400, field: "password", msg: msgPwKind},
		{name: "日本語 7 字（バイトは多い）は 8 文字に足りない", over: map[string]any{"password": "あいうえおa1"}, status: 400, field: "password", msg: msgPwShort},
		{name: "日本語 74 バイト", over: map[string]any{"password": rep("あ", 24) + "a1"}, status: 400, field: "password", msg: msgPwBytes},
		{name: "全角の英数字だけ", over: map[string]any{"password": "ＡＢＣＤＥＦＧＨ１"}, status: 400, field: "password", msg: msgPwKind},
		{name: "ちょうど 8 字は通る", over: map[string]any{"password": "abcdefg1"}, status: 201},
		{name: "72 バイトちょうどは通る", over: map[string]any{"password": rep("a", 71) + "1"}, status: 201},
		{name: "日本語 8 字（英字と数字つき）は通る", over: map[string]any{"password": "あいうえおかa1"}, status: 201},
		{name: "日本語 72 バイトちょうどは通る", over: map[string]any{"password": rep("あ", 23) + "a1b"}, status: 201},
	})
}

func TestR06_UsernameRules(t *testing.T) {
	runRegCases(t, []regCase{
		{name: "未入力（キーなし）", over: map[string]any{"username": omit{}}, status: 400, field: "username"},
		{name: "1 字", over: map[string]any{"username": "a"}, status: 400, field: "username", msg: msgUserFormat},
		{name: "31 字", over: map[string]any{"username": rep("a", 31)}, status: 400, field: "username", msg: msgUserFormat},
		{name: "a-b", over: map[string]any{"username": "a-b"}, status: 400, field: "username", msg: msgUserFormat},
		{name: "日本語", over: map[string]any{"username": "たろう"}, status: 400, field: "username", msg: msgUserFormat},
		{name: "me", over: map[string]any{"username": "me"}, status: 400, field: "username", msg: msgUserReserved},
		{name: "SEARCH（大文字でも予約）", over: map[string]any{"username": "SEARCH"}, status: 400, field: "username", msg: msgUserReserved},
		{name: "2 字は通る", over: map[string]any{"username": "ab"}, status: 201},
		{name: "30 字は通る", over: map[string]any{"username": rep("b", 30)}, status: 201},
		{name: "_ を含むものは通る", over: map[string]any{"username": "a_b_9"}, status: 201},
	})
}

func TestR07_DisplayNameRules(t *testing.T) {
	runRegCases(t, []regCase{
		{name: "未入力（キーなし）", over: map[string]any{"displayName": omit{}}, status: 400, field: "displayName", msg: msgNameEmpty},
		{name: "空白だけ（半角・全角・改行）", over: map[string]any{"displayName": " 　\n"}, status: 400, field: "displayName", msg: msgNameEmpty},
		{name: "31 字", over: map[string]any{"displayName": rep("あ", 31)}, status: 400, field: "displayName", msg: msgNameLong},
		{name: "絵文字 31 個（コードポイントで数える）", over: map[string]any{"displayName": rep("😀", 31)}, status: 400, field: "displayName", msg: msgNameLong},
		{name: "30 字ちょうどは通る", over: map[string]any{"displayName": rep("あ", 30)}, status: 201},
		{name: "絵文字 30 個は通る", over: map[string]any{"displayName": rep("😀", 30)}, status: 201},
		{
			// 前後の空白を取ると 30 字ちょうど。通って、取った形で保存・返却される
			name: "前後の空白は取って保存", over: map[string]any{"displayName": "　 " + rep("あ", 30) + " \n"}, status: 201,
			check: func(t *testing.T, e *testEnv, rec *httptest.ResponseRecorder) {
				want := rep("あ", 30)
				m := decodeMap(t, rec)
				if got := dig(m, "user", "displayName"); got != want {
					t.Errorf("返事の displayName = %q、期待 %q", got, want)
				}
				// 同じ DB に、前の行で同じ表示名のユーザーがいるので、このユーザーの行を番号で調べる
				id := asInt(dig(m, "user", "id"))
				if got := e.queryString(t, "SELECT display_name FROM users WHERE id = ?", id); got != want {
					t.Errorf("DB に空白を取った形で保存されていない")
				}
			},
		},
	})
}

func TestR08_MultipleFieldErrors(t *testing.T) {
	e := newTestEnv(t)
	body := map[string]any{"email": "bad", "password": "a", "username": "a-b", "displayName": "  "}
	fields := assertErr(t, e.register(body), 400, "invalid")
	for _, k := range []string{"email", "password", "username", "displayName"} {
		if fields[k] == "" {
			t.Errorf("fields.%s がない。fields=%v", k, fields)
		}
	}
	if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 0 {
		t.Errorf("users = %d 件、期待 0", got)
	}
}

func TestR09_ConcurrentSameUsername(t *testing.T) {
	e := newTestEnv(t)
	// 2 人が同時に（メールはちがう・ユーザー名は同じ。大文字・小文字をちがえる）を何ラウンドか。
	// 調べたあとに同時に先に入れられても 500 にならず 409 になること（DB のユニーク制約で守る）を確かめる。
	for round := 0; round < 8; round++ {
		name := "race_" + strings.Repeat("x", round)
		recs := runConcurrent(2, func(i int) *httptest.ResponseRecorder {
			body := defaultReg(round*10 + i + 1)
			if i == 0 {
				body["username"] = name
			} else {
				body["username"] = strings.ToUpper(name)
			}
			return e.register(body)
		})
		got201, got409 := 0, 0
		for _, rec := range recs {
			switch rec.Code {
			case 201:
				got201++
			case 409:
				got409++
				assertErr(t, rec, 409, "conflict")
			default:
				t.Errorf("round %d: 状態番号 %d（201 か 409 のはず）本文: %s", round, rec.Code, rec.Body.String())
			}
		}
		if got201 != 1 || got409 != 1 {
			t.Errorf("round %d: 201 が %d 件、409 が %d 件（1 件ずつのはず）", round, got201, got409)
		}
		if got := e.count(t, "SELECT COUNT(*) FROM users WHERE username_lower = ?", strings.ToLower(name)); got != 1 {
			t.Errorf("round %d: そのユーザー名のユーザーが %d 人", round, got)
		}
	}
	t.Run("10 人が同時に同じユーザー名", func(t *testing.T) {
		recs := runConcurrent(10, func(i int) *httptest.ResponseRecorder {
			return e.register(withOver(defaultReg(500+i), map[string]any{"username": "crowd_name"}))
		})
		assertOneCreatedRestConflict(t, recs)
		if got := e.count(t, "SELECT COUNT(*) FROM users WHERE username_lower = ?", "crowd_name"); got != 1 {
			t.Errorf("ユーザーが %d 人", got)
		}
	})
}

// assertOneCreatedRestConflict は、201 がちょうど 1 つ、残りは全部 409（500 なし）であることを確かめる。
func assertOneCreatedRestConflict(t *testing.T, recs []*httptest.ResponseRecorder) {
	t.Helper()
	created := 0
	for _, rec := range recs {
		switch rec.Code {
		case 201:
			created++
		case 409:
			assertErr(t, rec, 409, "conflict")
		default:
			t.Errorf("状態番号 %d（201 か 409 のはず）本文: %s", rec.Code, rec.Body.String())
		}
	}
	if created != 1 {
		t.Errorf("201 が %d 件、期待 1", created)
	}
}

func TestR10_SameRegistrationTwice(t *testing.T) {
	t.Run("順番に 2 回", func(t *testing.T) {
		e := newTestEnv(t)
		body := defaultReg(1)
		okMap(t, e.register(body), 201)
		assertErr(t, e.register(body), 409, "conflict")
		if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 1 {
			t.Errorf("users = %d 件、期待 1", got)
		}
	})
	t.Run("同時に 10 回（2 回押しの極端な形）", func(t *testing.T) {
		e := newTestEnv(t)
		body := defaultReg(1)
		recs := runConcurrent(10, func(i int) *httptest.ResponseRecorder { return e.register(body) })
		assertOneCreatedRestConflict(t, recs)
		if got := e.count(t, "SELECT COUNT(*) FROM users"); got != 1 {
			t.Errorf("users = %d 件、期待 1", got)
		}
	})
}

// ---------------------------------------------------------------------------
// L: ログイン
// ---------------------------------------------------------------------------

func TestL01_Login_OK(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1) // 登録 + 1 回目のログイン
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", s.id); got != 1 {
		t.Errorf("1 回目のログインのあと refresh_tokens = %d 行、期待 1", got)
	}
	// メールの大文字・小文字を変えても通る
	for _, email := range []string{s.email, "USER1@EXAMPLE.COM", "User1@Example.com"} {
		t.Run(email, func(t *testing.T) {
			m := okMap(t, e.login(email, s.password), 200)
			for _, k := range []string{"accessToken", "refreshToken", "user"} {
				if _, ok := m[k]; !ok {
					t.Errorf("返事に %q がない", k)
				}
			}
			if at, _ := m["accessToken"].(string); strings.Count(at, ".") != 2 {
				t.Errorf("accessToken が JWT の形ではない: %v", m["accessToken"])
			}
			if got := asInt(dig(m, "user", "id")); got != s.id {
				t.Errorf("user.id = %d、期待 %d", got, s.id)
			}
			if dig(m, "user", "username") != s.username {
				t.Errorf("user.username = %v", dig(m, "user", "username"))
			}
			lower := strings.ToLower(dig2String(m["user"]))
			if strings.Contains(lower, "password") || strings.Contains(lower, "hash") {
				t.Errorf("user にパスワード・ハッシュが入っている: %s", lower)
			}
		})
	}
	// 4 回ログインした（signup の 1 回 + 上の 3 回）ので、リフレッシュトークンは 4 行
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", s.id); got != 4 {
		t.Errorf("refresh_tokens = %d 行、期待 4", got)
	}
}

// dig2String は、値を JSON の文字にする（中に特定の語が入っていないか調べる用）。
func dig2String(v any) string { return string(mustJSON(v)) }

func TestL02_BadCredentials(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	cases := []struct {
		name, email, password string
	}{
		{"メールがちがう", "nobody@example.com", s.password},
		{"パスワードがちがう", s.email, "wrongpass1"},
		{"どちらもちがう", "nobody@example.com", "wrongpass1"},
		{"メールが 256 字（データベースに触れず 401）", emailOfLen(256), s.password},
	}
	details := map[string]bool{}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec := e.login(c.email, c.password)
			assertErr(t, rec, 401, "bad_credentials")
			d := decodeMap(t, rec)["detail"].(string)
			details[d] = true
			if d != msgBadCred {
				t.Errorf("detail = %q、期待 %q", d, msgBadCred)
			}
			if f := decodeMap(t, rec)["fields"]; f != nil {
				t.Errorf("どちらがちがうかを fields で教えてはいけない: %v", f)
			}
		})
	}
	if len(details) != 1 {
		t.Errorf("ケースごとに文言がちがう（どちらがちがうか分かってしまう）: %v", details)
	}
}

func TestL03_EmptyFields(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	cases := []struct {
		name   string
		body   map[string]any
		fields []string
	}{
		{"メールが空", map[string]any{"email": "", "password": s.password}, []string{"email"}},
		{"パスワードが空", map[string]any{"email": s.email, "password": ""}, []string{"password"}},
		{"両方空", map[string]any{"email": "", "password": ""}, []string{"email", "password"}},
		{"キーなし", map[string]any{}, []string{"email", "password"}},
		{"メールが空白だけ", map[string]any{"email": "   ", "password": s.password}, []string{"email"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			rec := e.call("POST", "/api/auth/login", c.body, "")
			fields := assertErr(t, rec, 400, "invalid")
			for _, f := range c.fields {
				if fields[f] == "" {
					t.Errorf("fields.%s がない。fields=%v", f, fields)
				}
			}
		})
	}
}

// failLogin は、まちがったパスワードで n 回ログインして、どれも 401 であることを確かめる。
func failLogin(t *testing.T, e *testEnv, email string, n int) {
	t.Helper()
	for i := 1; i <= n; i++ {
		assertErr(t, e.login(email, "wrongpass1"), 401, "bad_credentials")
	}
}

func TestL04_FiveFailuresLock(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	failLogin(t, e, s.email, 5)
	// 6 回目は、正しいパスワードでも 429
	assertErr(t, e.login(s.email, s.password), 429, "too_many")
	// ロック中にリフレッシュトークンが増えていない（signup のログインの 1 行だけ）
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", s.id); got != 1 {
		t.Errorf("ロック中にリフレッシュトークンができた: %d 行", got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM login_attempts WHERE email = ? AND locked_until IS NOT NULL", s.email); got != 1 {
		t.Errorf("login_attempts にロックの行がない")
	}
}

func TestL04_FourFailuresThenSuccessResets(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	failLogin(t, e, s.email, 4)
	okMap(t, e.login(s.email, s.password), 200) // 成功で回数は 0 に戻る
	failLogin(t, e, s.email, 5)                 // 戻っていれば、また 5 回まで 401
	assertErr(t, e.login(s.email, s.password), 429, "too_many")
}

func TestL04_FailuresCountedCaseInsensitive(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	// 大文字・小文字をまぜて 5 回失敗しても、同じメールとして数える
	for _, email := range []string{s.email, "USER1@EXAMPLE.COM", "User1@example.com", s.email, "uSeR1@eXaMpLe.CoM"} {
		assertErr(t, e.login(email, "wrongpass1"), 401, "bad_credentials")
	}
	assertErr(t, e.login(s.email, s.password), 429, "too_many")
	if got := e.count(t, "SELECT COUNT(*) FROM login_attempts"); got != 1 {
		t.Errorf("login_attempts = %d 行、期待 1（小文字にして数える）", got)
	}
}

func TestL04_ConcurrentFailures(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	// 20 個がいっせいに失敗する。500 が 1 つも出ず、あとでロックされていること
	recs := runConcurrent(20, func(i int) *httptest.ResponseRecorder { return e.login(s.email, "wrongpass1") })
	for _, rec := range recs {
		if rec.Code != 401 && rec.Code != 429 {
			t.Errorf("状態番号 %d（401 か 429 のはず）本文: %s", rec.Code, rec.Body.String())
		}
	}
	assertErr(t, e.login(s.email, s.password), 429, "too_many")
	if got := e.count(t, "SELECT COUNT(*) FROM login_attempts WHERE email = ?", s.email); got != 1 {
		t.Errorf("login_attempts = %d 行、期待 1", got)
	}
}

// lockUser は、s を 5 回失敗させてロックし、5 回目の失敗の時刻から数える時計の状態にする。
func lockUser(t *testing.T, e *testEnv, s session) {
	t.Helper()
	failLogin(t, e, s.email, 5)
}

func TestL05_UnlockAfterOneMinute(t *testing.T) {
	// 1 つの環境で 1 回だけ確かめる（途中のロック中の試しが期限に影響する作りでも、結果が混ざらないように）
	t.Run("59 秒ではまだ 429", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		lockUser(t, e, s)
		e.clock.Advance(59 * time.Second)
		assertErr(t, e.login(s.email, s.password), 429, "too_many")
	})
	t.Run("1 分ちょうどで通る", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		lockUser(t, e, s)
		e.clock.Advance(time.Minute)
		okMap(t, e.login(s.email, s.password), 200)
	})
	t.Run("ロック中に何度試しても、ロックは延びない（5 回目の失敗から 1 分で通る）", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		lockUser(t, e, s)
		// 正しいパスワードでも、まちがったパスワードでも、ロック中は 429（回数に数えない）
		for i := 0; i < 5; i++ {
			e.clock.Advance(10 * time.Second)
			assertErr(t, e.login(s.email, s.password), 429, "too_many")
			assertErr(t, e.login(s.email, "wrongpass1"), 429, "too_many")
		}
		// 5 回目の失敗から 50 秒たった。あと 10 秒で 1 分
		e.clock.Advance(10 * time.Second)
		okMap(t, e.login(s.email, s.password), 200)
	})
	t.Run("ロック中の試しは回数に数えない（明けたあと、5 回失敗してはじめてロック）", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		lockUser(t, e, s)
		for i := 0; i < 10; i++ {
			assertErr(t, e.login(s.email, "wrongpass1"), 429, "too_many")
		}
		e.clock.Advance(time.Minute)
		failLogin(t, e, s.email, 5)
		assertErr(t, e.login(s.email, s.password), 429, "too_many")
	})
	t.Run("1 分たったあと、回数は 0 から数え直す（また 5 回失敗してはじめてロック）", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		lockUser(t, e, s)
		e.clock.Advance(61 * time.Second)
		failLogin(t, e, s.email, 5) // 数え直しなら、5 回とも 401
		assertErr(t, e.login(s.email, s.password), 429, "too_many")
	})
	t.Run("ロックの数えはメールごと（別のメールは影響を受けない）", func(t *testing.T) {
		e := newTestEnv(t)
		s1 := e.signup(t, 1)
		s2 := e.signup(t, 2)
		lockUser(t, e, s1)
		okMap(t, e.login(s2.email, s2.password), 200)
	})
}

func TestL06_UnknownEmailAlsoLocks(t *testing.T) {
	e := newTestEnv(t)
	e.signup(t, 1)
	ghost := "ghost@example.com"
	failLogin(t, e, ghost, 5)
	// 6 回目は 429。登録済みかどうかが、待たされるかどうかで分かってしまわないように
	assertErr(t, e.login(ghost, "password1"), 429, "too_many")
}

func TestL07_RefreshTokensDiffer(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	a := okMap(t, e.login(s.email, s.password), 200)
	b := okMap(t, e.login(s.email, s.password), 200)
	if a["refreshToken"] == b["refreshToken"] || a["refreshToken"] == s.refresh || b["refreshToken"] == s.refresh {
		t.Errorf("リフレッシュトークンが重なっている")
	}
	if a["accessToken"] == b["accessToken"] {
		t.Errorf("アクセストークンが同じ（jti が札ごとにちがうはず）")
	}
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", s.id); got != 3 {
		t.Errorf("refresh_tokens = %d 行、期待 3", got)
	}
	// リフレッシュトークンは UUID バージョン 4
	uuidV4 := regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	for _, tok := range []string{s.refresh, a["refreshToken"].(string), b["refreshToken"].(string)} {
		if !uuidV4.MatchString(strings.ToLower(tok)) {
			t.Errorf("リフレッシュトークンが UUID v4 の形ではない: %q", tok)
		}
	}
}

// ---------------------------------------------------------------------------
// T: 札
// ---------------------------------------------------------------------------

func TestT01_NoToken(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	cases := []struct {
		name   string
		method string
		path   string
		body   any
		hdr    []string
	}{
		{"me・札なし", "GET", "/api/auth/me", nil, nil},
		{"レシピ投稿・札なし", "POST", "/api/recipes", validRecipe(), nil},
		{"me・Bearer の中身が空", "GET", "/api/auth/me", nil, []string{"Authorization", "Bearer "}},
		{"me・Bearer だけ", "GET", "/api/auth/me", nil, []string{"Authorization", "Bearer"}},
		{"me・Basic 方式", "GET", "/api/auth/me", nil, []string{"Authorization", "Basic dXNlcjpwYXNz"}},
		{"me・Bearer の前の語がちがう", "GET", "/api/auth/me", nil, []string{"Authorization", "Token " + s.access}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			assertErr(t, e.call(c.method, c.path, c.body, "", c.hdr...), 401, "unauthorized")
		})
	}
	if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 0 {
		t.Errorf("札なしの投稿でレシピが保存された: %d 件", got)
	}
}

func TestT02_AccessTokenExpiry(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	e.assertMeOK(t, s.access, s.id)
	// 14 分 59 秒までは通る
	e.clock.Advance(14*time.Minute + 59*time.Second)
	e.assertMeOK(t, s.access, s.id)
	// 15 分ちょうど（時計のずれの許しはなし）は 401
	e.clock.Advance(time.Second)
	e.assertUnauthorized(t, s.access)
	// さらに進めても 401 のまま
	e.clock.Advance(time.Hour)
	e.assertUnauthorized(t, s.access)
}

func TestT02_ExpiredStillRefreshable(t *testing.T) {
	// アクセストークンが切れても、リフレッシュトークン（7 日）で取り直せば、また通る
	e := newTestEnv(t)
	s := e.signup(t, 1)
	e.clock.Advance(20 * time.Minute)
	e.assertUnauthorized(t, s.access)
	m := okMap(t, e.refresh(s.refresh), 200)
	e.assertMeOK(t, m["accessToken"].(string), s.id)
}

func TestT03_BadTokens(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	other := e.signup(t, 2)
	hdr, claims, sig := jwtParts(t, s.access)

	// 土台の確認：本物の中身を、正しい鍵で自分で署名し直した札は通る（このテストの札づくりが正しい証拠）
	t.Run("対照：正しい鍵で作り直した札は通る", func(t *testing.T) {
		e.assertMeOK(t, signJWT("HS256", testJWTSecret, hdr, claims), s.id)
	})

	parts := strings.Split(s.access, ".")
	// 中身の sub を別人にして、署名は元のまま（書きかえ）
	forgedClaims := withOver(claims, map[string]any{"sub": fmt.Sprint(other.id)})
	tamperedPayload := parts[0] + "." + b64url(mustJSON(forgedClaims)) + "." + sig
	// 署名の最後の 1 字を変える
	last := parts[2][len(parts[2])-1]
	flip := byte('A')
	if last == 'A' {
		flip = 'B'
	}
	tamperedSig := parts[0] + "." + parts[1] + "." + parts[2][:len(parts[2])-1] + string(flip)

	// 署名（32 バイト）は 43 字で、最後の 1 字の下 2 ビットは使われない。
	// その下 2 ビットだけをちがう字（字の表の番号を 1 ビット目だけ反転）に決まって変える。
	// 厳しく読まない実装だと元の署名と同じバイトに読めて通ってしまうので、毎回 401 になることで確かめる
	const b64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
	lastIdx := strings.IndexByte(b64Alphabet, last)
	if lastIdx < 0 {
		t.Fatalf("署名の最後の字 %q が base64url の字でない", last)
	}
	unusedBitsChar := b64Alphabet[lastIdx^1]
	unusedBitsSig := parts[0] + "." + parts[1] + "." + parts[2][:len(parts[2])-1] + string(unusedBitsChar)

	cases := []struct{ name, token string }{
		{"署名の最後の字の使われない下 2 ビットだけ変えた", unusedBitsSig},
		{"書きかえた中身（署名は元のまま）", tamperedPayload},
		{"署名を 1 字変えた", tamperedSig},
		{"別の鍵で署名した HS256", signJWT("HS256", "another-secret-another-secret-0000", hdr, claims)},
		{"alg=none（署名の部分が空）", signJWT("none", "", hdr, claims)},
		{"alg=none（署名の部分ごとなし）", strings.TrimSuffix(signJWT("none", "", hdr, claims), ".")},
		{"HS384（鍵は正しい）", signJWT("HS384", testJWTSecret, hdr, claims)},
		{"存在しない人の札（鍵は正しい）", signJWT("HS256", testJWTSecret, hdr, withOver(claims, map[string]any{"sub": "99999"}))},
		{"札の形でない文字", "this-is-not-a-token"},
		{"点が 2 つあるが中身は base64 でない", "abc.def.ghi"},
		{"点が 1 つだけ", "aaa.bbb"},
		{"点が 4 つ", parts[0] + "." + parts[1] + "." + parts[2] + ".extra"},
		{"点だけ", ".."},
		{"とても長い文字", rep("a", 10000)},
		{"ヘッダーが JSON でない", b64url([]byte("not json")) + "." + parts[1] + "." + parts[2]},
		{"中身が JSON でない", parts[0] + "." + b64url([]byte("not json")) + "." + parts[2]},
		{"中身が空のオブジェクト", signJWT("HS256", testJWTSecret, hdr, map[string]any{})},
		{"exp がない", signJWT("HS256", testJWTSecret, hdr, withOver(claims, map[string]any{"exp": omit{}}))},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e.assertUnauthorized(t, c.token)
		})
	}

	// 札の細工は、レシピ投稿のような「要る API」でも 401（保存されない）
	t.Run("書きかえた札で投稿しても 401 で保存されない", func(t *testing.T) {
		assertErr(t, e.postRecipe(tamperedPayload, validRecipe(), ""), 401, "unauthorized")
		if got := e.count(t, "SELECT COUNT(*) FROM recipes"); got != 0 {
			t.Errorf("レシピが %d 件保存された", got)
		}
	})
	// 書きかえた札で、他人（other）として入れてはいけない（念のため本人の札はまだ通る）
	e.assertMeOK(t, s.access, s.id)
	e.assertMeOK(t, other.access, other.id)
}

func TestT03_ForgedExpiredWithRightKey(t *testing.T) {
	// 鍵が正しく HS256 でも、exp が過ぎていれば（発行から 15 分をこえていれば）401
	e := newTestEnv(t)
	s := e.signup(t, 1)
	hdr, claims, _ := jwtParts(t, s.access)
	now := e.clock.Now().Unix()
	t.Run("exp が 1 秒前", func(t *testing.T) {
		e.assertUnauthorized(t, signJWT("HS256", testJWTSecret, hdr, withOver(claims, map[string]any{"exp": now - 1})))
	})
	t.Run("exp がちょうど今", func(t *testing.T) {
		e.assertUnauthorized(t, signJWT("HS256", testJWTSecret, hdr, withOver(claims, map[string]any{"exp": now})))
	})
	t.Run("exp が 1 秒先なら通る", func(t *testing.T) {
		e.assertMeOK(t, signJWT("HS256", testJWTSecret, hdr, withOver(claims, map[string]any{"exp": now + 1})), s.id)
	})
}

func TestT04_DBFailureWhileVerifyingIs500(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	// 札は正しい。確かめている途中で DB が使えなくなった（閉じた）
	if err := e.store.DB().Close(); err != nil {
		t.Fatalf("DB を閉じられない: %v", err)
	}
	// 401 にすると画面が札を捨ててしまう。サーバーの不調は 500
	assertErr(t, e.me(s.access), 500, "server_error")
}

func TestT05_TokenOwnerDeleted(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	e.assertMeOK(t, s.access, s.id)
	// 持ち主をユーザーの表から消す（外部キーがあっても消せるよう、先に子の行を消す）
	e.exec(t, "DELETE FROM refresh_tokens WHERE user_id = ?", s.id)
	e.exec(t, "DELETE FROM users WHERE id = ?", s.id)
	assertErr(t, e.me(s.access), 401, "unauthorized")
	assertErr(t, e.postRecipe(s.access, validRecipe(), ""), 401, "unauthorized")
}

// ---------------------------------------------------------------------------
// O: ログアウト
// ---------------------------------------------------------------------------

func TestO01_Logout(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	_, claims, _ := jwtParts(t, s.access)
	jti, _ := claims["jti"].(string)
	if jti == "" {
		t.Fatalf("アクセストークンに jti がない: %v", claims)
	}

	rec := e.logout(s.access, s.refresh)
	assertStatus(t, rec, 204)
	if rec.Body.Len() != 0 {
		t.Errorf("204 なのに本文がある: %q", rec.Body.String())
	}
	// 同じアクセストークンは 401
	e.assertUnauthorized(t, s.access)
	// 同じリフレッシュトークンでの取り直しも 401
	assertErr(t, e.refresh(s.refresh), 401, "unauthorized")
	// DB：ログアウトで行は作らない（アクセストークンは、作ったログインの札の行を取り消して使えなくする。4-1 の見直しの F5）。
	// リフレッシュトークンは使えない状態
	if got := e.count(t, "SELECT COUNT(*) FROM revoked_tokens"); got != 0 {
		t.Errorf("revoked_tokens に %d 行できた（ログアウトで行を作らない）", got)
	}
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE token_hash = ? AND revoked = 0", sha256hex(s.refresh)); got != 0 {
		t.Errorf("ログアウトしたのにリフレッシュトークンが revoked=0 のまま")
	}
}

func TestO01_LogoutVariants(t *testing.T) {
	e := newTestEnv(t)
	t.Run("アクセストークンなしでも、リフレッシュトークンは使えなくなる", func(t *testing.T) {
		s := e.signup(t, 1)
		assertStatus(t, e.logout("", s.refresh), 204)
		assertErr(t, e.refresh(s.refresh), 401, "unauthorized")
	})
	t.Run("知らないリフレッシュトークンでも 204", func(t *testing.T) {
		assertStatus(t, e.logout("", "11111111-2222-4333-8444-555555555555"), 204)
	})
	t.Run("期限切れの札でも 204", func(t *testing.T) {
		s := e.signup(t, 2)
		e.clock.Advance(8 * 24 * time.Hour)
		assertStatus(t, e.logout(s.access, s.refresh), 204)
	})
	t.Run("リフレッシュトークンの欄がない・空は 400", func(t *testing.T) {
		s := e.signup(t, 3)
		assertErr(t, e.call("POST", "/api/auth/logout", map[string]any{}, s.access), 400, "invalid")
		assertErr(t, e.call("POST", "/api/auth/logout", map[string]any{"refreshToken": ""}, s.access), 400, "invalid")
		// 400 のときは何も使えなくならない
		e.assertMeOK(t, s.access, s.id)
	})
}

func TestO02_LogoutTwice(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	assertStatus(t, e.logout(s.access, s.refresh), 204)
	// 2 回目：アクセストークンはもう使えないが、ログアウトは 204 のまま
	assertStatus(t, e.logout(s.access, s.refresh), 204)
	assertStatus(t, e.logout("", s.refresh), 204)
}

func TestO03_OtherSessionSurvives(t *testing.T) {
	e := newTestEnv(t)
	a := e.signup(t, 1)
	b := e.loginSession(t, a) // 同じ人の別のログイン
	if a.refresh == b.refresh || a.access == b.access {
		t.Fatalf("2 回のログインで札が同じ")
	}
	assertStatus(t, e.logout(a.access, a.refresh), 204)
	e.assertUnauthorized(t, a.access)
	// 別のログインで作った札は生きている
	e.assertMeOK(t, b.access, b.id)
	okMap(t, e.refresh(b.refresh), 200)
	// 別の人も影響を受けない
	c := e.signup(t, 2)
	assertStatus(t, e.logout(b.access, b.refresh), 204)
	e.assertMeOK(t, c.access, c.id)
}

// ---------------------------------------------------------------------------
// RF: 取り直し
// ---------------------------------------------------------------------------

func TestRF01_Refresh(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	e.clock.Advance(time.Minute) // 新しい札は iat がちがうので、前の札と別物になる
	m := okMap(t, e.refresh(s.refresh), 200)
	at, _ := m["accessToken"].(string)
	if at == "" || at == s.access {
		t.Errorf("新しいアクセストークンが返っていない: %v", m["accessToken"])
	}
	e.assertMeOK(t, at, s.id)
	// 取り直しでは入れかえない：同じリフレッシュトークンで何度でも取り直せる
	okMap(t, e.refresh(s.refresh), 200)
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE user_id = ?", s.id); got != 1 {
		t.Errorf("取り直しでリフレッシュトークンの行が増減した: %d 行", got)
	}
	t.Run("欄がない・空は 400（fields.refreshToken）", func(t *testing.T) {
		assertFieldErr(t, e.call("POST", "/api/auth/refresh", map[string]any{}, ""), "refreshToken", "")
		assertFieldErr(t, e.call("POST", "/api/auth/refresh", map[string]any{"refreshToken": ""}, ""), "refreshToken", "")
	})
}

func TestRF02_Refresh7Days(t *testing.T) {
	t.Run("6 日 23 時間 59 分は 200", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		e.clock.Advance(6*24*time.Hour + 23*time.Hour + 59*time.Minute)
		okMap(t, e.refresh(s.refresh), 200)
	})
	t.Run("7 日ちょうどは 401", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		e.clock.Advance(7 * 24 * time.Hour)
		rec := e.refresh(s.refresh)
		assertErr(t, rec, 401, "unauthorized")
		if d := decodeMap(t, rec)["detail"]; d != msgRelogin {
			t.Errorf("detail = %v、期待 %q", d, msgRelogin)
		}
	})
	t.Run("7 日と 1 秒は 401", func(t *testing.T) {
		e := newTestEnv(t)
		s := e.signup(t, 1)
		e.clock.Advance(7*24*time.Hour + time.Second)
		assertErr(t, e.refresh(s.refresh), 401, "unauthorized")
	})
}

func TestRF03_BadRefreshTokens(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	cases := []struct{ name, token string }{
		{"知らない UUID", "11111111-2222-4333-8444-555555555555"},
		{"形がおかしい（UUID でない）", "not-a-uuid"},
		{"アクセストークンを入れる", s.access},
		{"元の文字ではなく、そのハッシュを入れる", sha256hex(s.refresh)},
		{"途中で切れている", s.refresh[:len(s.refresh)-1]},
		{"前後に空白", " " + s.refresh + " "},
		{"とても長い文字", rep("a", 10000)},
		{"日本語", "リフレッシュ"},
		{"SQL のような文字", "' OR '1'='1"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			assertErr(t, e.refresh(c.token), 401, "unauthorized")
		})
	}
	t.Run("文字でない値", func(t *testing.T) {
		// 数や配列は「使えない札」：401（api-design-minimum.md の refresh の行。範囲外の数 1e999 もふくむ。500 にしない）
		for _, v := range []any{123, []string{"a"}, map[string]any{"a": 1}, true} {
			assertErr(t, e.call("POST", "/api/auth/refresh", map[string]any{"refreshToken": v}, ""), 401, "unauthorized")
		}
		assertErr(t, e.call("POST", "/api/auth/refresh", `{"refreshToken":1e999}`, ""), 401, "unauthorized")
	})
	// 本物は影響を受けていない
	okMap(t, e.refresh(s.refresh), 200)
}

func TestRF04_RefreshTokenStoredAsHashOnly(t *testing.T) {
	e := newTestEnv(t)
	s := e.signup(t, 1)
	// 元の文字列は DB のどこにもない（token_hash に入っていない）
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE token_hash = ?", s.refresh); got != 0 {
		t.Errorf("DB に元のリフレッシュトークンが入っている")
	}
	// SHA-256 の 16 進 64 文字が入っている
	hashed := e.queryString(t, "SELECT token_hash FROM refresh_tokens WHERE user_id = ?", s.id)
	if len(hashed) != 64 || !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(hashed) {
		t.Errorf("token_hash が 16 進 64 文字ではない: %q", hashed)
	}
	if hashed != sha256hex(s.refresh) {
		t.Errorf("token_hash が元の文字の SHA-256 と一致しない")
	}
	// 行のどの列にも、元の文字列が（部分としても）入っていない
	rows, err := e.store.DB().Query("SELECT * FROM refresh_tokens")
	if err != nil {
		t.Fatalf("refresh_tokens を読めない: %v", err)
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatal(err)
		}
		for i, v := range vals {
			var str string
			switch x := v.(type) {
			case string:
				str = x
			case []byte:
				str = string(x)
			}
			if strings.Contains(str, s.refresh) {
				t.Errorf("列 %s に元のリフレッシュトークンが入っている", cols[i])
			}
		}
	}
	// 新しく作った札を、ログインの返事の中で受け取れているのに、DB には元の文字がないこと（2 回目も）
	s2 := e.loginSession(t, s)
	if got := e.count(t, "SELECT COUNT(*) FROM refresh_tokens WHERE token_hash = ?", sha256hex(s2.refresh)); got != 1 {
		t.Errorf("2 回目のログインのハッシュが 1 行ではない: %d", got)
	}
}
