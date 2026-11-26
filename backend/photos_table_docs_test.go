package main

// docs/photo-design.md の「残す部分の表」と、コードの表（jpegRules・pngRules・webpRules）が、同じ行・同じ最大の個数であることを確かめる。

import (
	"fmt"
	"os"
	"slices"
	"sort"
	"strings"
	"testing"
)

// phDocTableRows は、設計書の表の行を「形式 部分 最大の個数」の形で取り出す（純粋な関数）
func phDocTableRows(doc string) []string {
	var out []string
	for _, line := range strings.Split(doc, "\n") {
		cells := strings.Split(strings.TrimSpace(line), "|")
		if len(cells) < 6 {
			continue
		}
		format := strings.TrimSpace(cells[1])
		if format != "JPEG" && format != "PNG" && format != "WebP" {
			continue
		}
		out = append(out, fmt.Sprintf("%s %s %s", format, strings.Trim(strings.TrimSpace(cells[2]), "`"), strings.TrimSpace(cells[3])))
	}
	sort.Strings(out)
	return out
}

func phCodeTableRows() []string {
	max := func(n int) string {
		if n == 0 {
			return "—"
		}
		return fmt.Sprint(n)
	}
	rows := map[string]bool{}
	for _, r := range jpegRules {
		rows["JPEG "+r.name+" "+max(r.max)] = true
	}
	for name, r := range pngRules {
		rows["PNG "+name+" "+max(r.max)] = true
	}
	for name, r := range webpRules {
		rows["WebP "+strings.TrimSpace(name)+" "+max(r.max)] = true
	}
	var out []string
	for r := range rows {
		out = append(out, r)
	}
	sort.Strings(out)
	return out
}

func TestPhotoDocs_KeptPartsTableMatchesCode(t *testing.T) {
	b, err := os.ReadFile("../docs/photo-design.md")
	if err != nil {
		t.Fatal(err)
	}
	doc, code := phDocTableRows(string(b)), phCodeTableRows()
	for _, r := range code {
		if !slices.Contains(doc, r) {
			t.Errorf("コードにあって設計書の表にない（または個数がちがう）：%s", r)
		}
	}
	for _, r := range doc {
		if !slices.Contains(code, r) {
			t.Errorf("設計書の表にあってコードにない（または個数がちがう）：%s", r)
		}
	}
	if len(doc) != len(code) {
		t.Errorf("行の数：設計書 %d、コード %d", len(doc), len(code))
	}
}

// 取り出す部品の悪い例の表：表の行でないものは拾わず、個数のちがいは別の行になる
func TestPhotoDocs_TableRowParser(t *testing.T) {
	for _, c := range []struct {
		name, in string
		want     []string
	}{
		{"表の行", "| JPEG | `DQT` | 8 | 中身 |", []string{"JPEG DQT 8"}},
		{"CRLF", "| PNG | `IDAT` | — | 中身 |\r", []string{"PNG IDAT —"}},
		{"個数がちがえば別の行", "| JPEG | `DQT` | 9 | 中身 |", []string{"JPEG DQT 9"}},
		{"見出しの行は拾わない", "| 形式 | 部分 | 最大の個数 | 中身 |", nil},
		{"ほかの表は拾わない", "| 送るもの | 正しい JPEG |", nil},
		{"本文は拾わない", "JPEG の DQT は 8 個まで", nil},
	} {
		if got := phDocTableRows(c.in); !slices.Equal(got, c.want) {
			t.Errorf("%s：%v、期待 %v", c.name, got, c.want)
		}
	}
}
