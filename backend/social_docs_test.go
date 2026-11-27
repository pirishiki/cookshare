package main

// 3-4 の上限の数と文言が、設計書（docs/api-design-stage3.md の 6 節・8 節）とコードで同じことを確かめる（cooks_docs_test.go と同じ考え方）

import (
	"fmt"
	"strings"
	"testing"
)

func TestSocialDocs_LimitsMatchCode(t *testing.T) {
	doc := readStage3Design(t)
	for _, want := range []string{
		fmt.Sprintf("`comment` %d 件", maxCommentsPerHour),
		"| お気に入り 1,000・作りたい 200・定番 200・フォロー 500 |",
		"| 1 つのレシピのコメント | 1,000 件まで |",
		fmt.Sprintf("1〜%d 字", maxCommentRunes),
		"| `comment` | " + textCommentRate + " |",
		"| お気に入り | " + textFavoriteLimit + " |",
		"| 1 つのレシピのコメント | " + textCommentLimit + " |",
		"| " + textCommentEmpty + " |",
		"| " + textCommentShape + " |",
		"| " + textCommentLong + " |",
		"| " + textCommentOther + " |",
		"| " + textCommentGone + " |",
	} {
		if !strings.Contains(doc, want) {
			t.Errorf("設計書に「%s」がありません（コードと設計書が食いちがっています）", want)
		}
	}
	if maxFavoritesPerUser != 1000 || maxCommentsPerRecipe != 1000 {
		t.Errorf("上限の数 = お気に入り %d・コメント %d、設計書は 1,000", maxFavoritesPerUser, maxCommentsPerRecipe)
	}
	if !strings.Contains(textCommentRate, fmt.Sprintf("書けるコメントは %d 件までです", maxCommentsPerHour)) {
		t.Errorf("速さの文言の数が、maxCommentsPerHour（%d）と食いちがっています", maxCommentsPerHour)
	}
	if !strings.Contains(textCommentLong, fmt.Sprintf("%d文字以内", maxCommentRunes)) {
		t.Errorf("長さの文言の数が、maxCommentRunes（%d）と食いちがっています", maxCommentRunes)
	}
}
