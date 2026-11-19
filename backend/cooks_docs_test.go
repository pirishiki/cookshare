package main

// 第 3 段階の上限の「数」と「返事の文言」が、設計書（docs/api-design-stage3.md の 8 節）とコードで同じことを確かめる。
// limits_docs_test.go と同じ考え方：決まりの数・文言を設計書とコードが別々に持つので、片方だけ直して食いちがうのを、機械で止める。
// 設計書の書き方（「`cook` 30 件・`tip` 20 件」など）を変えるときは、このテストも直す。

import (
	"fmt"
	"os"
	"strings"
	"testing"
)

func readStage3Design(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../docs/api-design-stage3.md")
	if err != nil {
		t.Fatalf("設計書を読めません：%v", err)
	}
	return strings.ReplaceAll(string(b), "\r", "")
}

func TestStage3Docs_WriteRateMatchesCode(t *testing.T) {
	doc := readStage3Design(t)
	if want := fmt.Sprintf("`cook` %d 件・`tip` %d 件", maxCooksPerHour, maxTipsPerHour); !strings.Contains(doc, want) {
		t.Errorf("設計書 8 節の表に「%s」がありません（コードの定数と設計書の数が食いちがっています）", want)
	}
	for name, text := range map[string]string{"cook": textCookRate, "tip": textTipRate} {
		if !strings.Contains(doc, "| "+text+" |") {
			t.Errorf("設計書 8 節の表に、%s の文言がコードと同じ形でありません：%s", name, text)
		}
	}
	if !strings.Contains(textCookRate, fmt.Sprintf("記録できるのは %d 件までです", maxCooksPerHour)) {
		t.Errorf("cook の文言の数が、maxCooksPerHour（%d）と食いちがっています", maxCooksPerHour)
	}
	if !strings.Contains(textTipRate, fmt.Sprintf("書けるコツは %d 件までです", maxTipsPerHour)) {
		t.Errorf("tip の文言の数が、maxTipsPerHour（%d）と食いちがっています", maxTipsPerHour)
	}
}

// 画面が先に止めるときの文言（frontend/src/validate.ts の COOK_MSG）と、偽のサーバーの文言（frontend/src/testing/fakeApi.ts の MSG）が、
// 本物のサーバーの文言・数と同じ（3-1 の画面の PR で足した。チェックリスト B3「画面とサーバーで規則が同じか」を機械にする）。
// 画面で先に止めても、サーバーが断っても、同じ欄に同じ文が出る。数（500・200）を片方だけ直すと、ここで止まる
func TestStage3_ScreenMessagesMatchServer(t *testing.T) {
	read := func(p string) string {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatalf("%s を読めません：%v", p, err)
		}
		return string(b)
	}
	validateTS := read("../frontend/src/validate.ts")
	fakeTS := read("../frontend/src/testing/fakeApi.ts")
	noteLong := fmt.Sprintf("メモは%d文字以内で入力してください", maxCookNoteRunes)
	tipLong := fmt.Sprintf("コツは%d文字以内で入力してください", maxTipRunes)
	for name, want := range map[string]string{"メモの長さ": noteLong, "コツの長さ": tipLong, "コツの空": textTipEmpty, "使えない字": textBadChars} {
		if !strings.Contains(validateTS, "'"+want+"'") && name != "使えない字" {
			t.Errorf("validate.ts の COOK_MSG に、サーバーと同じ「%s」の文言がありません：%s", name, want)
		}
		if !strings.Contains(fakeTS, "'"+want+"'") {
			t.Errorf("fakeApi.ts の MSG に、サーバーと同じ「%s」の文言がありません：%s", name, want)
		}
	}
	// PUT の body が文字でないとき（レビュー指摘 11）：偽のサーバーも本物と同じ文言
	if !strings.Contains(fakeTS, "'"+textTipShape+"'") {
		t.Errorf("fakeApi.ts に、本物と同じ「%s」がありません", textTipShape)
	}
	// 記録の 404 の文言（レビュー指摘 7）：画面の cookText.ts の COOK_GONE と同じ
	if !strings.Contains(read("../frontend/src/cookText.ts"), "COOK_GONE = '"+textCookGone+"'") {
		t.Errorf("cookText.ts の COOK_GONE が、サーバーの textCookGone とちがいます：%s", textCookGone)
	}
	// 使えない字の文言は validate.ts の MSG.forbidden（COOK_MSG.forbidden はそれを指す）
	if !strings.Contains(validateTS, "forbidden: '"+textBadChars+"'") {
		t.Errorf("validate.ts の MSG.forbidden が、サーバーの textBadChars とちがいます：%s", textBadChars)
	}
	if want := fmt.Sprintf("COOK_LIMITS = { note: %d, tip: %d }", maxCookNoteRunes, maxTipRunes); !strings.Contains(validateTS, want) {
		t.Errorf("validate.ts に「%s」がありません（画面とサーバーの文字数の上限が食いちがっています）", want)
	}
	// PUT /api/cooks/{id}/tip の空の文言は、設計書 4 節の決まりにも書いてある
	if !strings.Contains(readStage3Design(t), "「"+textTipEmpty+"」") {
		t.Errorf("設計書 4 節（あとからのコツの決まり）に、空のときの文言「%s」がありません", textTipEmpty)
	}
}

// 文字数の上限（note 500・tip 200）も、設計書 3 節の表とコードで同じ
func TestStage3Docs_TextLimitsMatchCode(t *testing.T) {
	doc := readStage3Design(t)
	for _, want := range []string{
		fmt.Sprintf("本人だけのメモ、%d 字まで", maxCookNoteRunes),
		fmt.Sprintf("公開のコツ、%d 字まで", maxTipRunes),
		fmt.Sprintf("（新しい順・%d 件まで）", maxCooksMine),
	} {
		if !strings.Contains(doc, want) {
			t.Errorf("設計書 3 節に「%s」がありません（コードの定数と設計書の数が食いちがっています）", want)
		}
	}
}
