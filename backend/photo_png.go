package main

// 写真の受け取りの検査の PNG の分（決まりの本体は docs/photo-design.md の 3 節の「残す部分の表」）。
// 残すのは pngRules の行だけ。行ごとに「中身の形（長さ）」「最大の個数」「IDAT より前か」を持つ。表にないチャンクは落とす
// （eXIf・tEXt・iTXt・zTXt・tIME・sPLT・hIST・独自の補助チャンクなど）。
// 表の行の違反は 400（黙って落とすと、色・透明・動きが知らないうちに変わるため）。

import (
	"encoding/binary"
	"hash/crc32"
)

var pngSignature = []byte("\x89PNG\r\n\x1a\n")

// pngState は、先頭から順にたどる間に覚えておくこと
type pngState struct {
	w, h             uint32
	depth, colorType byte
	paletteEntries   int  // 残す PLTE（色の型 3）の色の数
	sawIDAT          bool // 画像のデータが 1 つ以上あった
	idatEnded        bool // IDAT のあとに、残すほかのチャンクが来た（このあとの IDAT は続きでない）
	frames, fcTLs    uint32
	animated         bool   // acTL があった
	nextSeq          uint32 // fcTL・fdAT で共通の連番
	frameOpen        bool   // IDAT のあとの fcTL があった（fdAT を置ける）
	frameHasData     bool
}

// pngRule は、残すチャンクの表の 1 行。max＝0 は個数を決めない（IDAT・fdAT。fcTL は acTL のコマ数が上限）
type pngRule struct {
	max        int
	beforeIDAT bool
	check      func(s *pngState, data []byte) photoVerdict
}

// pngLength は、色の型で長さが決まるチャンクの検査（表にない色の型は 400）
func pngLength(byColorType map[byte]int) func(*pngState, []byte) photoVerdict {
	return func(s *pngState, data []byte) photoVerdict {
		if n, ok := byColorType[s.colorType]; !ok || len(data) != n {
			return partBad
		}
		return partKeep
	}
}

// pngFixed は、長さがいつも同じチャンクの検査
func pngFixed(n int) func(*pngState, []byte) photoVerdict {
	return pngLength(map[byte]int{0: n, 2: n, 3: n, 4: n, 6: n})
}

// pngDepths は、色の型ごとに使える深さ
var pngDepths = map[byte][]byte{0: {1, 2, 4, 8, 16}, 2: {8, 16}, 3: {1, 2, 4, 8}, 4: {8, 16}, 6: {8, 16}}

// pngRules は、残す（書き出す）チャンクの表。**ここにないチャンクは落とす**
var pngRules = map[string]pngRule{
	"IHDR": {max: 1, beforeIDAT: true, check: pngCheckIHDR},
	"PLTE": {max: 1, beforeIDAT: true, check: pngCheckPLTE},
	"tRNS": {max: 1, beforeIDAT: true, check: pngCheckTRNS},
	"gAMA": {max: 1, beforeIDAT: true, check: pngFixed(4)},
	"cHRM": {max: 1, beforeIDAT: true, check: pngFixed(32)},
	"sRGB": {max: 1, beforeIDAT: true, check: pngFixed(1)},
	"cICP": {max: 1, beforeIDAT: true, check: pngFixed(4)},
	"mDCV": {max: 1, beforeIDAT: true, check: pngFixed(24)}, // 明るい色（HDR）の補助情報。cICP と一緒に使う
	"cLLI": {max: 1, beforeIDAT: true, check: pngFixed(8)},
	"pHYs": {max: 1, beforeIDAT: true, check: pngFixed(9)},
	"sBIT": {max: 1, beforeIDAT: true, check: pngLength(map[byte]int{0: 1, 2: 3, 3: 3, 4: 2, 6: 4})},
	"bKGD": {max: 1, beforeIDAT: true, check: pngLength(map[byte]int{0: 2, 2: 6, 3: 1, 4: 2, 6: 6})},
	"iCCP": {max: 1, beforeIDAT: true, check: pngCheckICCP},
	"IDAT": {check: pngCheckIDAT},
	"IEND": {max: 1, check: pngCheckIEND},
	"acTL": {max: 1, beforeIDAT: true, check: pngCheckACTL},
	"fcTL": {check: pngCheckFCTL},
	"fdAT": {check: pngCheckFDAT},
}

func pngCheckIHDR(s *pngState, d []byte) photoVerdict {
	if len(d) != 13 || d[10] != 0 || d[11] != 0 || d[12] > 1 {
		return partBad
	}
	s.w, s.h = binary.BigEndian.Uint32(d[0:]), binary.BigEndian.Uint32(d[4:])
	s.depth, s.colorType = d[8], d[9]
	for _, ok := range pngDepths[s.colorType] {
		if s.depth == ok {
			return partKeep
		}
	}
	return partBad
}

// pngCheckPLTE：色の型 3 は必須のパレット（色の数は深さで表せる数まで）。型 0・4 には付けられない。
// 型 2・6 の推奨パレットは表示に要らないので落とす（中身が自由なため）
func pngCheckPLTE(s *pngState, d []byte) photoVerdict {
	switch s.colorType {
	case 2, 6:
		return partDrop
	case 3:
		n := len(d) / 3
		if len(d)%3 != 0 || n < 1 || n > 1<<s.depth {
			return partBad
		}
		s.paletteEntries = n
		return partKeep
	}
	return partBad
}

func pngCheckTRNS(s *pngState, d []byte) photoVerdict {
	if s.colorType == 3 {
		if len(d) < 1 || len(d) > s.paletteEntries { // PLTE より前なら色の数が 0 なので 400
			return partBad
		}
		return partKeep
	}
	return pngLength(map[byte]int{0: 2, 2: 6})(s, d)
}

func pngCheckIDAT(s *pngState, _ []byte) photoVerdict {
	if s.idatEnded || (s.colorType == 3 && s.paletteEntries == 0) {
		return partBad
	}
	s.sawIDAT = true
	return partKeep
}

// pngCheckIEND：中身は空。画像のデータがあり、動く PNG はコマの数がそろい、最後のコマにデータがあること
func pngCheckIEND(s *pngState, d []byte) photoVerdict {
	if len(d) != 0 || !s.sawIDAT || s.fcTLs != s.frames || (s.frameOpen && !s.frameHasData) {
		return partBad
	}
	return partKeep
}

func pngCheckACTL(s *pngState, d []byte) photoVerdict {
	if len(d) != 8 || binary.BigEndian.Uint32(d) == 0 {
		return partBad
	}
	s.animated, s.frames = true, binary.BigEndian.Uint32(d)
	return partKeep
}

// pngCheckFCTL：26 バイト・acTL のあと・コマ数まで・連番。IDAT の前は 1 個だけで画像全体の大きさ。コマは画像の中に収まる
func pngCheckFCTL(s *pngState, d []byte) photoVerdict {
	if len(d) != 26 || !s.animated || s.fcTLs >= s.frames || binary.BigEndian.Uint32(d) != s.nextSeq {
		return partBad
	}
	fw, fh := uint64(binary.BigEndian.Uint32(d[4:])), uint64(binary.BigEndian.Uint32(d[8:]))
	x, y := uint64(binary.BigEndian.Uint32(d[12:])), uint64(binary.BigEndian.Uint32(d[16:]))
	if fw == 0 || fh == 0 || x+fw > uint64(s.w) || y+fh > uint64(s.h) || d[24] > 2 || d[25] > 1 {
		return partBad
	}
	if s.sawIDAT {
		if s.frameOpen && !s.frameHasData {
			return partBad
		}
		s.frameOpen, s.frameHasData = true, false
	} else if s.fcTLs > 0 || fw != uint64(s.w) || fh != uint64(s.h) {
		return partBad // IDAT の前は 1 個だけで、画像全体の大きさ（はみ出せないので、位置は 0）
	}
	s.fcTLs++
	s.nextSeq++
	return partKeep
}

// pngCheckFDAT：IDAT のあとの fcTL のあとにだけ置ける（それ以外の fdAT は表示で読み飛ばされ、自由な内容になる）。連番＋データ 1 バイト以上
func pngCheckFDAT(s *pngState, d []byte) photoVerdict {
	if len(d) < 5 || !s.frameOpen || binary.BigEndian.Uint32(d) != s.nextSeq {
		return partBad
	}
	s.frameHasData = true
	s.nextSeq++
	return partKeep
}

// stripPNG は、PNG のチャンクを順にたどり、表（pngRules）の行だけを書き出す。
// 先頭は IHDR、画像のデータ（IDAT）が続けて 1 つ以上、IEND で終わる。チャンクの CRC が合わなければ壊れている。
// IEND のあとに続くバイトは書き出さない
func stripPNG(b []byte) (out []byte, w, h int, err error) {
	broken := photoBad(textPhotoBroken)
	out = make([]byte, 0, len(b))
	out = append(out, pngSignature...)
	p := len(pngSignature)
	var s pngState
	counts := map[string]int{}
	for first := true; ; first = false {
		if p+8 > len(b) {
			return nil, 0, 0, broken // IEND の前で終わった
		}
		n := int64(binary.BigEndian.Uint32(b[p:]))
		typ := string(b[p+4 : p+8])
		end := int64(p) + 12 + n
		if n > 0x7FFFFFFF || end > int64(len(b)) {
			return nil, 0, 0, broken
		}
		data := b[p+8 : p+8+int(n)]
		if crc32.ChecksumIEEE(b[p+4:p+8+int(n)]) != binary.BigEndian.Uint32(b[p+8+int(n):]) {
			return nil, 0, 0, broken
		}
		if first && typ != "IHDR" {
			return nil, 0, 0, broken
		}
		if typ == "eXIf" && exifRotated(data) { // 落とす前に向きを見る
			return nil, 0, 0, photoBad(textPhotoRotated)
		}
		if rule, listed := pngRules[typ]; listed {
			if rule.beforeIDAT && s.sawIDAT {
				return nil, 0, 0, broken
			}
			verdict := rule.check(&s, data)
			if verdict == partBad {
				return nil, 0, 0, broken
			}
			if verdict == partKeep {
				if rule.max > 0 && counts[typ] == rule.max {
					return nil, 0, 0, broken
				}
				counts[typ]++
				if s.sawIDAT && typ != "IDAT" {
					s.idatEnded = true
				}
				out = append(out, b[p:end]...)
			}
		}
		p = int(end)
		if typ == "IEND" {
			// PNG の縦横は 31 ビットまで。int に入れる前に上限で切る（32 ビットの環境でも桁あふれしない）
			return out, clampSide(s.w), clampSide(s.h), nil
		}
	}
}

// clampSide は、縦横の値を int にする。上限より大きい値は「上限 + 1」にそろえる（範囲の外とだけ分かればよい）
func clampSide(v uint32) int {
	if v > photoMaxSide {
		return photoMaxSide + 1
	}
	return int(v)
}
