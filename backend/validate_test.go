package main

// 入力の確認（純粋な関数）の単体テスト。DB も時計も使わない。
// 境目（ちょうどの長さと 1 つ超えた長さ）を 1 行ずつ確かめる。

import (
	"strings"
	"testing"
)

func TestValidateEmail(t *testing.T) {
	// 総文字数がちょうど n のメール（形は正しい）を作る
	emailOfLen := func(n int) string {
		suffix := "@example.com"
		return rep("a", n-len(suffix)) + suffix
	}
	cases := []struct {
		name     string
		in       string
		wantNorm string // msg が空のときだけ確かめる
		wantMsg  string
	}{
		{"正しい形", "a@example.com", "a@example.com", ""},
		{"大文字は変えない（前後の空白だけ取る）", "Alice@Example.COM", "Alice@Example.COM", ""},
		{"前後の半角空白は取って通る", "  a@example.com  ", "a@example.com", ""},
		{"前後の全角スペースも取って通る", "　a@example.com　", "a@example.com", ""},
		{"前後の全角スペース・改行・タブ・半角の混在", " 　\n\ta@example.com\t\n　 ", "a@example.com", ""},
		{"前後の改行・タブは取って通る", "\n\ta@example.com\r\n", "a@example.com", ""},
		{"255 文字ちょうどは通る", emailOfLen(255), emailOfLen(255), ""},
		{"256 文字はだめ", emailOfLen(256), "", msgEmailBad},
		{"空", "", "", msgEmailEmpty},
		{"空白だけ", "   ", "", msgEmailEmpty},
		{"@ がない", "example.com", "", msgEmailBad},
		{"@ が 2 つ", "a@@example.com", "", msgEmailBad},
		{"@ が 2 か所に分かれている", "a@b@example.com", "", msgEmailBad},
		{"@ の前が空", "@example.com", "", msgEmailBad},
		{"@ の後ろが空", "a@", "", msgEmailBad},
		{"後ろに . がない", "a@example", "", msgEmailBad},
		{"中に半角スペース", "a b@example.com", "", msgEmailBad},
		{"中に全角スペース", "a　b@example.com", "", msgEmailBad},
		{"中に改行", "a\nb@example.com", "", msgEmailBad},
		{"中にタブ", "a\tb@example.com", "", msgEmailBad},
		{"中に改行なしスペース U+00A0", "a b@example.com", "", msgEmailBad},
		{"中に見えない字 U+FEFF", "a\xEF\xBB\xBFb@example.com", "", msgEmailBad},
		{"@ の後ろの中に空白", "a@exa mple.com", "", msgEmailBad},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			norm, msg := validateEmail(c.in)
			if msg != c.wantMsg {
				t.Fatalf("msg = %q、期待 %q", msg, c.wantMsg)
			}
			if c.wantMsg == "" && norm != c.wantNorm {
				t.Errorf("normalized = %q、期待 %q", norm, c.wantNorm)
			}
		})
	}
}

func TestValidatePassword(t *testing.T) {
	cases := []struct {
		name    string
		in      string
		wantMsg string
	}{
		{"8 文字（英字と数字）は通る", "abcdefg1", ""},
		{"7 文字はだめ", "abcdef1", msgPwShort},
		{"英字だけ", "abcdefgh", msgPwKind},
		{"数字だけ", "12345678", msgPwKind},
		{"72 バイトちょうどは通る", rep("a", 71) + "1", ""},
		{"73 バイトはだめ", rep("a", 72) + "1", msgPwBytes},
		{"日本語 8 文字（英字と数字を含む）は通る：文字数はコードポイント", "あいうえおかa1", ""},
		{"日本語 7 文字はだめ：バイト数でなく文字数で数える", "あいうえおa1", msgPwShort},
		{"日本語 72 バイトちょうどは通る", rep("あ", 23) + "a1b", ""},
		{"日本語 74 バイトはだめ", rep("あ", 24) + "a1", msgPwBytes},
		{"絵文字 8 文字は文字数として通る（英字と数字つき）", rep("😀", 6) + "a1", ""},
		{"全角の英数字は英字・数字に数えない", "ＡＢＣＤＥＦＧＨ１", msgPwKind},
		{"半角の英字 + 全角の数字はだめ", "abcdefg１", msgPwKind},
		{"全角の英字 + 半角の数字はだめ", "ＡＢＣＤＥＦＧ1", msgPwKind},
		{"ひらがなだけ 8 文字はだめ", "あいうえおかきく", msgPwKind},
		{"欠点が重なる：7 文字 + 英字だけ → 「8 文字」が先", "abcdefg", msgPwShort},
		{"欠点が重なる：73 バイト + 英字だけ → 「英字と数字」が先", rep("a", 73), msgPwKind},
		{"記号つきは通る", "abc!@#1x", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if msg := validatePassword(c.in); msg != c.wantMsg {
				t.Errorf("msg = %q、期待 %q", msg, c.wantMsg)
			}
		})
	}
	t.Run("空は何かの文言が返る", func(t *testing.T) {
		if msg := validatePassword(""); msg == "" {
			t.Error("空のパスワードが通ってしまった")
		}
	})
}

func TestValidateUsername(t *testing.T) {
	cases := []struct {
		name    string
		in      string
		wantMsg string
	}{
		{"2 文字は通る", "ab", ""},
		{"1 文字はだめ", "a", msgUserFormat},
		{"30 文字ちょうどは通る", rep("a", 30), ""},
		{"31 文字はだめ", rep("a", 31), msgUserFormat},
		{"_ は使える", "a_b", ""},
		{"数字だけでも通る", "12", ""},
		{"大文字も使える", "AbC_09", ""},
		{"- は使えない", "a-b", msgUserFormat},
		{"空白を含む", "a b", msgUserFormat},
		{"前の半角空白（取らない：形のまちがい）", " ab", msgUserFormat},
		{"後ろの半角空白（取らない：形のまちがい）", "ab ", msgUserFormat},
		{"前後の全角空白・改行（取らない：形のまちがい）", "　ab\n", msgUserFormat},
		{"空白だけ", "  ", msgUserFormat},
		{"日本語は使えない", "たろう", msgUserFormat},
		{"全角の英数字は使えない", "ａｂ", msgUserFormat},
		{"me は予約", "me", msgUserReserved},
		{"Me は予約（大文字・小文字は同じ）", "Me", msgUserReserved},
		{"SEARCH は予約", "SEARCH", msgUserReserved},
		{"search は予約", "search", msgUserReserved},
		{"me_ は予約ではない", "me_", ""},
		{"mee は予約ではない", "mee", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			norm, msg := validateUsername(c.in)
			if msg != c.wantMsg {
				t.Fatalf("msg = %q、期待 %q", msg, c.wantMsg)
			}
			if c.wantMsg == "" && norm != c.in {
				t.Errorf("normalized = %q、期待 %q（前後に空白がないので変わらない）", norm, c.in)
			}
		})
	}
	t.Run("空は何かの文言が返る", func(t *testing.T) {
		if _, msg := validateUsername(""); msg == "" {
			t.Error("空のユーザー名が通ってしまった")
		}
	})
}

func TestValidateDisplayName(t *testing.T) {
	cases := []struct {
		name        string
		in          string
		wantTrimmed string // msg が空のときだけ確かめる
		wantMsg     string
	}{
		{"1 文字は通る", "あ", "あ", ""},
		{"30 文字ちょうどは通る", rep("あ", 30), rep("あ", 30), ""},
		{"31 文字はだめ", rep("あ", 31), "", msgNameLong},
		{"絵文字 30 個は通る：コードポイントで数える", rep("😀", 30), rep("😀", 30), ""},
		{"絵文字 31 個はだめ", rep("😀", 31), "", msgNameLong},
		{"前後の半角空白は取る", "  たろう  ", "たろう", ""},
		{"前後の全角空白・改行は取る", "　たろう\n", "たろう", ""},
		{"前後の空白を取れば 30 文字なら通る", "  " + rep("あ", 30) + "　", rep("あ", 30), ""},
		{"空白を取っても 31 文字ならだめ", " " + rep("あ", 31) + " ", "", msgNameLong},
		{"中の空白は残して数える", "山田 太郎", "山田 太郎", ""},
		{"空", "", "", msgNameEmpty},
		{"半角空白だけ", "   ", "", msgNameEmpty},
		{"全角空白・改行・タブだけ", "　\n\t", "", msgNameEmpty},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			trimmed, msg := validateDisplayName(c.in)
			if msg != c.wantMsg {
				t.Fatalf("msg = %q、期待 %q", msg, c.wantMsg)
			}
			if c.wantMsg == "" && trimmed != c.wantTrimmed {
				t.Errorf("trimmed = %q、期待 %q", trimmed, c.wantTrimmed)
			}
		})
	}
	// 念のため：戻りの trimmed に、前後の空白が残っていないこと
	t.Run("通った値に前後の空白は残らない", func(t *testing.T) {
		trimmed, msg := validateDisplayName("　 名前 \n")
		if msg != "" || trimmed != strings.TrimSpace(trimmed) {
			t.Errorf("trimmed = %q, msg = %q", trimmed, msg)
		}
	})
}
