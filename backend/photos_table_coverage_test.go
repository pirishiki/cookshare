package main

// 「残す部分の表」（jpegRules・pngRules・webpRules）の全部の行に、事例があることを機械で確かめる。
// 行を足して事例を足し忘れると落ちる。確かめる部品（phMissing）は純粋な関数で、悪い例の表でも確かめる。

import (
	"encoding/binary"
	"fmt"
	"slices"
	"sort"
	"strings"
	"testing"
)

// phRowSpec は、表の 1 行。max＝個数の上限（0 は決めない）
type phRowSpec struct {
	name string
	max  int
}

// phMissing は、事例が足りない所を返す。1 行ごとに「通る事例」「違反の事例（400 か、書き出しが入力とちがう）」が要る。
// max がある行は、その部品がちょうど max 個で通る事例と、max+1 個で止まる（400 か落とす）事例も要る
func phMissing(rows []phRowSpec, cases []phTableCase, count func([]byte) map[string]int) []string {
	var out []string
	for _, r := range rows {
		var keep, violate, atMax, overMax bool
		for _, c := range cases {
			if c.row != r.name {
				continue
			}
			stopped := c.bad || c.want != nil
			keep = keep || !stopped
			violate = violate || stopped
			n := count(c.in)[r.name]
			atMax = atMax || (!stopped && n == r.max)
			overMax = overMax || (stopped && n == r.max+1)
		}
		for _, m := range []struct {
			ok   bool
			what string
		}{{keep, "通る"}, {violate, "違反"}, {r.max == 0 || atMax, "上限ちょうど"}, {r.max == 0 || overMax, "上限+1"}} {
			if !m.ok {
				out = append(out, r.name+"："+m.what)
			}
		}
	}
	sort.Strings(out)
	return out
}

// phCountJPEG は、事例の入力の中のセグメントを、表の行の名前ごとに数える
func phCountJPEG(b []byte) map[string]int {
	n := map[string]int{}
	for p := 2; p+1 < len(b); {
		if b[p] != 0xFF {
			p++ // スキャンのデータ
			continue
		}
		m := b[p+1]
		if m == 0xFF || m == 0x00 || m == 0x01 || (m >= 0xD0 && m <= 0xD9) {
			p++
			continue
		}
		if p+4 > len(b) {
			break
		}
		if r, ok := jpegRules[m]; ok {
			n[r.name]++
		}
		p += 2 + int(binary.BigEndian.Uint16(b[p+2:]))
	}
	return n
}

func phCountPNG(b []byte) map[string]int {
	n := map[string]int{}
	for _, c := range phPNGParse(b) {
		n[c.typ]++
	}
	return n
}

func phCountWebP(b []byte) map[string]int {
	n := map[string]int{}
	for p := 12; p+8 <= len(b); {
		size := int(binary.LittleEndian.Uint32(b[p+4:]))
		n[string(b[p:p+4])]++
		p += 8 + size + size%2
	}
	return n
}

func TestPhotoTable_EveryRowHasCases(t *testing.T) {
	// 例外は、理由を書いて、ここにだけ置く
	exceptions := map[string]string{
		"JPEG APP2：上限ちょうど": "個数は分割の番号のそろいで決まる（255 個の事例は作らず、番号の事例で確かめる）",
		"JPEG APP2：上限+1":   "同上",
		"PNG IEND：上限+1":    "最初の IEND で読むのをやめるので、2 個目は書き出されない（「IEND のあとのバイト」の事例）",
	}

	jpegRows := map[string]int{}
	for _, r := range jpegRules {
		jpegRows[r.name] = r.max
	}
	var png, webp []phRowSpec
	for name, r := range pngRules {
		png = append(png, phRowSpec{name, r.max})
	}
	for name, r := range webpRules {
		webp = append(webp, phRowSpec{name, r.max})
	}
	var jpg []phRowSpec
	for name, m := range jpegRows {
		jpg = append(jpg, phRowSpec{name, m})
	}
	used := map[string]bool{}
	check := func(format string, missing []string) {
		for _, m := range missing {
			key := format + " " + m
			if _, ok := exceptions[key]; ok {
				used[key] = true
				continue
			}
			t.Errorf("事例が足りない：%s", key)
		}
	}
	// IEND の「通る」は、どの通る事例にも IEND があるので、通る事例の 1 つを IEND の行にも数える
	pngCases := phPNGCases()
	pngCases = append(pngCases, phKeep("IEND", "ふつうの PNG", phP(2)))
	check("JPEG", phMissing(jpg, phJPEGCases(), phCountJPEG))
	check("PNG", phMissing(png, pngCases, phCountPNG))
	check("WebP", phMissing(webp, phWebPCases(), phCountWebP))
	for key := range exceptions {
		if !used[key] {
			t.Errorf("使われていない例外：%s（事例がそろったので、例外を消す）", key)
		}
	}
}

// 確かめる部品の悪い例：事例を抜く・上限をずらすと、足りない所が出る
func TestPhotoTable_CoverageCheckerCatchesGaps(t *testing.T) {
	rows := []phRowSpec{{"X", 2}}
	count := func(b []byte) map[string]int { return map[string]int{"X": len(b)} }
	full := []phTableCase{phKeep("X", "2 個", []byte("aa")), phBad("X", "3 個", []byte("aaa"))}
	for _, c := range []struct {
		name  string
		cases []phTableCase
		want  []string
	}{
		{"そろっている", full, nil},
		{"事例がない", nil, []string{"X：上限+1", "X：上限ちょうど", "X：通る", "X：違反"}},
		{"通る事例がない", full[1:], []string{"X：上限ちょうど", "X：通る"}},
		{"違反の事例がない", full[:1], []string{"X：上限+1", "X：違反"}},
		{"上限ちょうどでない", []phTableCase{phKeep("X", "1 個", []byte("a")), full[1]}, []string{"X：上限ちょうど"}},
		{"上限+1 でない", []phTableCase{full[0], phBad("X", "4 個", []byte("aaaa"))}, []string{"X：上限+1"}},
		{"ちがう行の事例は数えない", []phTableCase{phKeep("Y", "2 個", []byte("aa")), phBad("Y", "3 個", []byte("aaa"))}, []string{"X：上限+1", "X：上限ちょうど", "X：通る", "X：違反"}},
	} {
		got := phMissing(rows, c.cases, count)
		sort.Strings(c.want)
		if !slices.Equal(got, c.want) {
			t.Errorf("%s：%s、期待 %s", c.name, fmt.Sprint(got), strings.Join(c.want, " "))
		}
	}
}
