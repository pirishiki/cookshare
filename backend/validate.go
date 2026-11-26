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

// isInvisibleRune は、見た目に何も出ない字か（空白・空白と同じ字に加えて、書式の字・表示されない字・異体字の選択・点字の空白）。
// 「前後から取る字」(isBlankRune)より広い。前後からは取らないが、「この字だけなら、空と同じ」を判定するために使う。
// （旗の絵文字は、目に見える字を含むので、空にはならない）
func isInvisibleRune(r rune) bool {
	return isBlankRune(r) ||
		unicode.Is(unicode.Cf, r) ||
		unicode.Is(unicode.Other_Default_Ignorable_Code_Point, r) ||
		unicode.Is(unicode.Variation_Selector, r) ||
		r == 0x2800
}

// cleanText は、前後の「空白と同じ字」を取り、残りが見えない字だけなら空にする。
// タイトル・説明・材料・手順・表示名の、前後を整えて空かどうかを決める入口はこれ 1 つ
func cleanText(s string) string {
	t := trimBlank(s)
	if strings.IndexFunc(t, func(r rune) bool { return !isInvisibleRune(r) }) < 0 {
		return ""
	}
	return t
}

// hasUnsafeChars は、DB や画面で困る文字（NUL・UTF-8 として読めない並び）が入っているか
func hasUnsafeChars(s string) bool {
	return !utf8.ValidString(s) || strings.ContainsRune(s, 0)
}

// isBlankRune は、「空白と同じ」と見なす字か。見た目に何も出ない字（幅のない空白・見えない区切りなど）も含める。
// （タイトルや表示名を、見えない字だけで「空ではない」ことにされないため。docs/api-design-minimum.md 2 節）
//
// 書式の字（Unicode の分類 Cf）を全部は含めない。旗の絵文字は末尾が Cf（タグ）の字で終わるので、
// 全部を前後から取ると絵文字が壊れる。取る字は、ここに書いたものだけ
func isBlankRune(r rune) bool {
	if unicode.IsSpace(r) {
		return true
	}
	switch r {
	case 0xFEFF, // 先頭に付く印（BOM）
		0x200B, 0x200C, 0x200D, // 幅のない空白・つなぐ字（ZWJ）
		0x200E, 0x200F, // 向きの印
		0x2060, 0x2061, 0x2062, 0x2063, 0x2064, // 見えない結合・演算の字
		0x00AD,                         // 軟ハイフン
		0x180E,                         // モンゴル語の母音の区切り
		0x115F, 0x1160, 0x3164, 0xFFA0: // ハングルの詰め物（見た目は空白）
		return true
	}
	return false
}

// trimBlank は、前後の「空白と同じ字」を取りのぞく。途中の字は変えない
func trimBlank(s string) string { return strings.TrimFunc(s, isBlankRune) }

// hasForbiddenChars は、どの欄でも使えない字（制御文字・向きを変える字）が入っているか。
// 改行・復帰・タブは、説明や手順の途中で使えるので許す
func hasForbiddenChars(s string) bool {
	for _, r := range s {
		if unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' {
			return true
		}
		// 文字の並ぶ向きを変える字（表示をだます使い方ができる）
		if (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069) {
			return true
		}
	}
	return false
}

// hasBadText は、文字の欄に入れてはいけない字（UTF-8 として読めない・NUL・制御文字・向きを変える字）があるか
func hasBadText(s string) bool { return hasUnsafeChars(s) || hasForbiddenChars(s) }

// validateEmail は、前後の空白を取った形と、まちがいの文言（正しければ空）を返す。
// 小文字にはしない（DB に入れるときに小文字にする）
func validateEmail(raw string) (normalized, msg string) {
	s := trimBlank(raw)
	if s == "" {
		return s, textEmailEmpty
	}
	// 長さは「文字数」で数える（255 文字ちょうどは通り、256 文字は断る）
	if hasUnsafeChars(s) || utf8.RuneCountInString(s) > 255 {
		return s, textEmailBad
	}
	// 中に空白・見えない字・制御文字・向きを変える字があるものは断る（見た目が同じで中身がちがうメールを作らせない）
	for _, r := range s {
		if isInvisibleRune(r) || unicode.IsControl(r) {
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
	s := cleanText(raw)
	if s == "" {
		return s, textNameEmpty
	}
	if hasBadText(s) {
		return s, textBadChars
	}
	// 文字数はコードポイントの数（画面とそろえる）
	if utf8.RuneCountInString(s) > 30 {
		return s, textNameLong
	}
	return s, ""
}
