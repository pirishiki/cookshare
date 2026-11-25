package main

// 3-5 写真の上限の「数」と「返事の文言」・置き場の環境変数の名前が、設計書とコードで同じことを確かめる（cooks_docs_test.go と同じ考え方）。
// 数と文言の本体は docs/api-design-stage3.md の 8 節「上限（api-design-limits.md の続き）」、環境変数は docs/photo-design.md の 10 節の P16。

import (
	"fmt"
	"os"
	"strings"
	"testing"
)

func TestPhotoDocs_LimitsMatchCode(t *testing.T) {
	doc := readStage3Design(t)
	for _, want := range []string{
		fmt.Sprintf("1 人が 1 時間に `photo` %d 回", maxPhotosPerHour),
		fmt.Sprintf("1 人の写真 %d 枚", maxPhotosPerUser),
		fmt.Sprintf("全体の合計 %d GiB", maxPhotoTotalBytes>>30),
	} {
		if !strings.Contains(doc, want) {
			t.Errorf("設計書 8 節の表に「%s」がありません（コードの数と食いちがっています）", want)
		}
	}
	for name, row := range map[string]string{
		"photo": "| `photo` | " + textPhotoRate + " |",
		"写真の枚数": "| 写真の枚数 | " + textPhotoCollection + " |",
		"写真の合計": "| 写真の合計 | " + textPhotoStorageFull + " |",
	} {
		if !strings.Contains(doc, row) {
			t.Errorf("設計書 8 節の表に、%s の文言がコードと同じ形でありません：%s", name, row)
		}
	}
	// 文言の中の数も、定数と同じ
	if !strings.Contains(textPhotoRate, fmt.Sprintf("付けられる写真は %d 回までです", maxPhotosPerHour)) {
		t.Errorf("photo の文言の数が maxPhotosPerHour（%d）と食いちがっています", maxPhotosPerHour)
	}
	if !strings.Contains(textPhotoCollection, fmt.Sprintf("写真は %d 枚までです", maxPhotosPerUser)) {
		t.Errorf("写真の枚数の文言の数が maxPhotosPerUser（%d）と食いちがっています", maxPhotosPerUser)
	}
}

func TestPhotoDocs_EnvNamesMatchCode(t *testing.T) {
	b, err := os.ReadFile("../docs/photo-design.md")
	if err != nil {
		t.Fatal(err)
	}
	doc := string(b)
	for _, name := range []string{envPhotoDir, envPhotoBucket, envPhotoRegion} {
		if !strings.Contains(doc, "`"+name+"`") {
			t.Errorf("photo-design.md の 10 節（P16）に、環境変数 %s がありません", name)
		}
	}
	// 形式の 415 の文言（3 節）・置けないときの 502 の文言（4 節）も、コードと同じ
	for _, text := range []string{textPhotoFormat, textPhotoSaveFail} {
		if !strings.Contains(doc, "「"+text+"」") {
			t.Errorf("photo-design.md に、コードと同じ文言「%s」がありません", text)
		}
	}
}
