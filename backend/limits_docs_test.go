package main

// 上限の「数」と「返事の文言」が、設計書（docs/api-design-limits.md）とコードで同じことを確かめる。
// 目的：決まりの数・文言を、設計書とコードが別々に持つので、片方だけ直して食いちがう（2026-11-19 の上限の PR で、
// 件数・数の例の食いちがいが再レビューで 5 回続いた）のを、人の目でなく機械で止める。
// 設計書の数の書き方（「**200 件**」など）を変えるときは、このテストも直す（食いちがいの検査なので、書き方に依存してよい）。

import (
	"fmt"
	"os"
	"strings"
	"testing"
)

// 設計書の本体を読む。表の文字は、強調（**）・コード（`）を含めたまま比べる
func readLimitsDesign(t *testing.T) string {
	t.Helper()
	b, err := os.ReadFile("../docs/api-design-limits.md")
	if err != nil {
		t.Fatalf("設計書を読めません：%v", err)
	}
	return strings.ReplaceAll(string(b), "\r", "")
}

// 4 つの数が、設計書 2 節の表と、コードの定数で同じ
func TestLimitsDocs_NumbersMatchCode(t *testing.T) {
	doc := readLimitsDesign(t)
	want := []string{
		fmt.Sprintf("**%d 件**。%d 件在る人の %d 件目を断る", maxRecipesPerUser, maxRecipesPerUser, maxRecipesPerUser+1),
		fmt.Sprintf("**%d 件**。%d 件作った人の %d 件目を断る", maxPostsPerHour, maxPostsPerHour, maxPostsPerHour+1),
		fmt.Sprintf("**%d 人**。%d 人登録済みなら %d 人目を断る", maxSignupsPerHour, maxSignupsPerHour, maxSignupsPerHour+1),
	}
	for _, w := range want {
		if !strings.Contains(doc, w) {
			t.Errorf("設計書 2 節の表に「%s」がありません（コードの定数と設計書の数が食いちがっています）", w)
		}
	}
	// 1 GiB は、コードは 1<<30 で、設計書は「1 GiB（1,073,741,824 バイト）」
	if maxDBBytes != 1073741824 {
		t.Errorf("maxDBBytes が %d です。設計書は 1 GiB（1,073,741,824 バイト）", maxDBBytes)
	}
	if !strings.Contains(doc, "**1 GiB（1,073,741,824 バイト）以上**") {
		t.Errorf("設計書 2 節の表に「1 GiB（1,073,741,824 バイト）以上」がありません")
	}
}

// 4 つの返事の文言（detail）が、設計書 3 節の表と、コードで同じ。数を含む文は、数も定数と同じ
func TestLimitsDocs_MessagesMatchCode(t *testing.T) {
	doc := readLimitsDesign(t)
	for name, text := range map[string]string{
		"storage_full": textStorageFull,
		"recipe_limit": textRecipeLimit,
		"post_rate":    textPostRate,
		"signup_rate":  textSignupRate,
	} {
		if !strings.Contains(doc, "| "+text+" |") {
			t.Errorf("設計書 3 節の表に、%s の文言がコードと同じ形でありません：%s", name, text)
		}
	}
	if !strings.Contains(textRecipeLimit, fmt.Sprintf("%d 件までです", maxRecipesPerUser)) {
		t.Errorf("recipe_limit の文言の数が、maxRecipesPerUser（%d）と食いちがっています", maxRecipesPerUser)
	}
	if !strings.Contains(textPostRate, fmt.Sprintf("1 時間に投稿できるのは %d 件までです", maxPostsPerHour)) {
		t.Errorf("post_rate の文言の数が、maxPostsPerHour（%d）と食いちがっています", maxPostsPerHour)
	}
}
