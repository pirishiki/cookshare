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
