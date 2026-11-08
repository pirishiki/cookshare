package main

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// 欄ごとの文言（SNS の機能定義書 4 節と同じ）。
// テストの側にも同じ文が別の名前で書いてあり、食いちがえばテストが落ちる
const (
	textEmailEmpty    = "メールアドレスを入力してください"
	textEmailBad      = "正しいメールアドレスを入力してください"
	textEmailDup      = "このメールアドレスは既に登録されています"
	textPasswordEmpty = "パスワードを入力してください"
	textPwShort       = "パスワードは8文字以上で入力してください"
	textPwKind        = "パスワードは英字と数字を含めて入力してください"
	textPwBytes       = "パスワードは 72 バイト以内にしてください"
	textUserFormat    = "ユーザー名は半角英数字と _ で 2〜30 文字にしてください"
	textUserDup       = "このユーザー名は既に使用されています"
	textUserReserved  = "このユーザー名は使えません"
	textNameEmpty     = "表示名を入れてください"
	textNameLong      = "表示名は30文字以内で入力してください"
	textBadChars      = "使えない文字がふくまれています"
)

// trimEmailSpace は、前後の空白（半角・全角スペース・改行・タブ）を取りのぞく
func trimEmailSpace(s string) string {
	return strings.TrimFunc(s, func(r rune) bool {
		return r == ' ' || r == '　' || r == '\n' || r == '\r' || r == '\t'
	})
}

// hasUnsafeChars は、DB や画面で困る文字（NUL・UTF-8 として読めない並び）が入っているか
func hasUnsafeChars(s string) bool {
	return !utf8.ValidString(s) || strings.ContainsRune(s, 0)
}

// validateEmail は、前後の空白を取った形と、まちがいの文言（正しければ空）を返す。
// 小文字にはしない（DB に入れるときに小文字にする）
func validateEmail(raw string) (normalized, msg string) {
	s := trimEmailSpace(raw)
	if s == "" {
		return s, textEmailEmpty
	}
	// 長さは「文字数」で数える（255 文字ちょうどは通り、256 文字は断る）
	if hasUnsafeChars(s) || utf8.RuneCountInString(s) > 255 {
		return s, textEmailBad
	}
	// 中に空白・見えない字（U+FEFF）・制御文字があるものは断る
	for _, r := range s {
		if unicode.IsSpace(r) || unicode.IsControl(r) || r == '\uFEFF' {
			return s, textEmailBad
		}
	}
	// @ はちょうど 1 つで、前後が空でなく、後ろに . をふくむ（. で始まる・終わるものは断る）
	at := strings.IndexByte(s, '@')
	if at <= 0 || strings.Count(s, "@") != 1 {
		return s, textEmailBad
	}
	domain := s[at+1:]
	if domain == "" || !strings.Contains(domain, ".") || domain[0] == '.' || domain[len(domain)-1] == '.' {
		return s, textEmailBad
	}
	return s, ""
}

// validatePassword は、まちがいの文言（正しければ空）を返す。
// 欠点が重なったときは「8 文字」→「英字と数字」→「72 バイト」の順で、最初の 1 つだけ返す
func validatePassword(pw string) (msg string) {
	// 「8 文字」はコードポイントの数で数える（画面とそろえる）
	if utf8.RuneCountInString(pw) < 8 {
		return textPwShort
	}
	// 英字は半角の A〜Z・a〜z、数字は半角の 0〜9（全角は、含めてよいが数えない）
	hasLetter, hasDigit := false, false
	for _, r := range pw {
		switch {
		case (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z'):
			hasLetter = true
		case r >= '0' && r <= '9':
			hasDigit = true
		}
	}
	if !hasLetter || !hasDigit {
		return textPwKind
	}
	// bcrypt は 72 バイトより先を見ない。バイトの数で数える
	if len(pw) > 72 {
		return textPwBytes
	}
	return ""
}

// validateUsername は、半角英数字と _ の 2〜30 文字だけを通す。前後の空白は取らない（空白は形のまちがい）。
// 大文字・小文字は同じとみなすので、予約語（me・search）の判定も小文字にして行う
func validateUsername(raw string) (normalized, msg string) {
	n := len(raw)
	if n < 2 || n > 30 {
		return raw, textUserFormat
	}
	for i := 0; i < n; i++ {
		c := raw[i]
		ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_'
		if !ok {
			return raw, textUserFormat
		}
	}
	switch strings.ToLower(raw) {
	case "me", "search":
		return raw, textUserReserved
	}
	return raw, ""
}

// validateDisplayName は、前後の空白（全角スペース・改行もふくむ）を取った形と、まちがいの文言を返す
func validateDisplayName(raw string) (trimmed, msg string) {
	s := strings.TrimFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' })
	if s == "" {
		return s, textNameEmpty
	}
	if hasUnsafeChars(s) {
		return s, textBadChars
	}
	// 文字数はコードポイントの数（画面とそろえる）
	if utf8.RuneCountInString(s) > 30 {
		return s, textNameLong
	}
	return s, ""
}
