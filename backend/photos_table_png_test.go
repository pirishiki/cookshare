package main

// 写真の「残す部分の表」の PNG の行の事例（決まりの本体は docs/photo-design.md の 3 節）。

import (
	"encoding/binary"
	"fmt"
	"strings"
	"testing"
)

func phC(typ string, n int) phChunk { return phChunk{typ, make([]byte, n)} }

func phIHDR(depth, colorType, compression, filter, interlace byte) phChunk {
	d := make([]byte, 13)
	binary.BigEndian.PutUint32(d[0:], 8)
	binary.BigEndian.PutUint32(d[4:], 8)
	copy(d[8:], []byte{depth, colorType, compression, filter, interlace})
	return phChunk{"IHDR", d}
}

var (
	phIDAT = phChunk{"IDAT", []byte{0x78, 0x9c, 0x03, 0, 0, 0, 0, 1}}
	phIEND = phChunk{"IEND", nil}
)

// phP は、色の型 ct（深さ 8）の小さな PNG。型 3 は、pre にパレットがなければ 4 色のパレットは足さない（事例で指定する）
func phP(ct byte, pre ...phChunk) []byte {
	cs := append([]phChunk{phIHDR(8, ct, 0, 0, 0)}, pre...)
	return phPNGBuild(append(cs, phIDAT, phIEND))
}

// phPB は、IHDR（深さ 8・RGB）のあとのチャンクを全部指定する
func phPB(rest ...phChunk) []byte {
	return phPNGBuild(append([]phChunk{phIHDR(8, 2, 0, 0, 0)}, rest...))
}

func phACTL(frames uint32) phChunk {
	d := make([]byte, 8)
	binary.BigEndian.PutUint32(d, frames)
	return phChunk{"acTL", d}
}

// phFCTLAt は、連番 seq・大きさ w×h・位置 (x,y) の fcTL
func phFCTLAt(seq, w, h, x, y uint32, dispose, blend byte) phChunk {
	d := make([]byte, 26)
	for i, v := range []uint32{seq, w, h, x, y} {
		binary.BigEndian.PutUint32(d[i*4:], v)
	}
	d[24], d[25] = dispose, blend
	return phChunk{"fcTL", d}
}

func phFCTL(seq uint32) phChunk { return phFCTLAt(seq, 8, 8, 0, 0, 0, 0) }

func phFDAT(seq uint32, extra int) phChunk {
	d := make([]byte, 4+extra)
	binary.BigEndian.PutUint32(d, seq)
	return phChunk{"fdAT", d}
}

// maxICCBytesForTest は、設計書の「PNG の色の情報は 4 MiB まで」
const maxICCBytesForTest = 4 << 20

func phICCPNG(name string, method byte, stream []byte) phChunk {
	return phChunk{"iCCP", phCat([]byte(name), []byte{0, method}, stream)}
}

func phC2ICC() phChunk { return phChunk{"iCCP", phPNGICCData()} }

func TestPhotoTable_PNG(t *testing.T) { phRunTable(t, phPNGCases()) }

func phPNGCases() []phTableCase {
	plte := func(n int) phChunk { return phC("PLTE", n*3) }
	var cases []phTableCase

	// IHDR：色の型と深さの組・圧縮 0・フィルタ 0・インターレース 0 か 1
	depths := map[byte][]byte{0: {1, 2, 4, 8, 16}, 2: {8, 16}, 3: {1, 2, 4, 8}, 4: {8, 16}, 6: {8, 16}}
	for _, ct := range []byte{0, 2, 3, 4, 6} {
		for _, d := range depths[ct] {
			cs := []phChunk{phIHDR(d, ct, 0, 0, 0)}
			if ct == 3 {
				cs = append(cs, plte(1))
			}
			cases = append(cases, phKeep("IHDR", fmt.Sprintf("色の型 %d・深さ %d", ct, d), phPNGBuild(append(cs, phIDAT, phIEND))))
		}
	}
	ihdrOnly := func(h phChunk) []byte { return phPNGBuild([]phChunk{h, phIDAT, phIEND}) }
	long := phIHDR(8, 2, 0, 0, 0)
	long.data = append(long.data, 0)
	cases = append(cases,
		phKeep("IHDR", "インターレース 1", ihdrOnly(phIHDR(8, 2, 0, 0, 1))),
		phBad("IHDR", "色の型 1", ihdrOnly(phIHDR(8, 1, 0, 0, 0))),
		phBad("IHDR", "色の型 5", ihdrOnly(phIHDR(8, 5, 0, 0, 0))),
		phBad("IHDR", "グレーの深さ 3", ihdrOnly(phIHDR(3, 0, 0, 0, 0))),
		phBad("IHDR", "RGB の深さ 4", ihdrOnly(phIHDR(4, 2, 0, 0, 0))),
		phBad("IHDR", "パレットの深さ 16", ihdrOnly(phIHDR(16, 3, 0, 0, 0))),
		phBad("IHDR", "圧縮 1", ihdrOnly(phIHDR(8, 2, 1, 0, 0))),
		phBad("IHDR", "フィルタ 1", ihdrOnly(phIHDR(8, 2, 0, 1, 0))),
		phBad("IHDR", "インターレース 2", ihdrOnly(phIHDR(8, 2, 0, 0, 2))),
		phBad("IHDR", "14 バイト", ihdrOnly(long)),
		phBad("IHDR", "2 個目", phP(2, phIHDR(8, 2, 0, 0, 0))),

		// PLTE：型 3 は必須。型 0・4 は付けられない。型 2・6 の推奨パレットは表示に要らないので落とす
		phKeep("PLTE", "型 3・1 色", phP(3, plte(1))),
		phKeep("PLTE", "型 3・256 色", phP(3, plte(256))),
		phBad("PLTE", "型 3・257 色", phP(3, plte(257))),
		phKeep("PLTE", "型 3・深さ 1 で 2 色", phPNGBuild([]phChunk{phIHDR(1, 3, 0, 0, 0), plte(2), phIDAT, phIEND})),
		phBad("PLTE", "型 3・深さ 1 で 3 色", phPNGBuild([]phChunk{phIHDR(1, 3, 0, 0, 0), plte(3), phIDAT, phIEND})),
		phBad("PLTE", "3 の倍数でない", phP(3, phC("PLTE", 4))),
		phBad("PLTE", "空", phP(3, phC("PLTE", 0))),
		phBad("PLTE", "型 3 なのにない", phP(3)),
		phBad("PLTE", "2 個", phP(3, plte(1), plte(1))),
		phBad("PLTE", "型 3 で IDAT のあと", phPNGBuild([]phChunk{phIHDR(8, 3, 0, 0, 0), phIDAT, plte(1), phIEND})),
		phBad("PLTE", "型 0", phP(0, plte(1))),
		phBad("PLTE", "型 4", phP(4, plte(1))),
		phDrops("PLTE", "型 2 の推奨パレットは落とす", phP(2, plte(5)), phP(2)),
		phDrops("PLTE", "型 6 の推奨パレットは落とす", phP(6, plte(5)), phP(6)),
		phDrops("hIST", "落とす", phP(3, plte(2), phC("hIST", 4)), phP(3, plte(2))),

		// tRNS：長さは色の型で決まる
		phKeep("tRNS", "型 0・2 バイト", phP(0, phC("tRNS", 2))),
		phBad("tRNS", "型 0・3 バイト", phP(0, phC("tRNS", 3))),
		phBad("tRNS", "型 0・1 バイト", phP(0, phC("tRNS", 1))),
		phKeep("tRNS", "型 2・6 バイト", phP(2, phC("tRNS", 6))),
		phBad("tRNS", "型 2・7 バイト", phP(2, phC("tRNS", 7))),
		phKeep("tRNS", "型 3・1 バイト", phP(3, plte(4), phC("tRNS", 1))),
		phKeep("tRNS", "型 3・色の数ちょうど", phP(3, plte(4), phC("tRNS", 4))),
		phBad("tRNS", "型 3・色の数より多い", phP(3, plte(4), phC("tRNS", 5))),
		phBad("tRNS", "型 3・空", phP(3, plte(4), phC("tRNS", 0))),
		phBad("tRNS", "型 3・PLTE より前", phP(3, phC("tRNS", 1), plte(4))),
		phBad("tRNS", "型 4", phP(4, phC("tRNS", 2))),
		phBad("tRNS", "型 6", phP(6, phC("tRNS", 6))),
		phBad("tRNS", "2 個", phP(2, phC("tRNS", 6), phC("tRNS", 6))),
		phBad("tRNS", "IDAT のあと", phPB(phIDAT, phC("tRNS", 6), phIEND)),

		// iCCP：長さは決まらない。1 個・IDAT より前
		phKeep("iCCP", "1 個", phP(2, phICCPNG("icc", 0, phZlib(phICC())))),
		phKeep("iCCP", "名前が 79 バイト", phP(2, phICCPNG(strings.Repeat("n", 79), 0, phZlib(phICC())))),
		phBad("iCCP", "名前が 80 バイト", phP(2, phICCPNG(strings.Repeat("n", 80), 0, phZlib(phICC())))),
		phBad("iCCP", "名前が空", phP(2, phICCPNG("", 0, phZlib(phICC())))),
		phBad("iCCP", "名前の終わりがない", phP(2, phChunk{"iCCP", []byte("iccprofile")})),
		phBad("iCCP", "圧縮の方式 1", phP(2, phICCPNG("icc", 1, phZlib(phICC())))),
		phBad("iCCP", "zlib でない", phP(2, phICCPNG("icc", 0, phICC()))),
		phBad("iCCP", "zlib の後ろに余分な 1 バイト", phP(2, phICCPNG("icc", 0, append(phZlib(phICC()), 7)))),
		phBad("iCCP", "色の情報の後ろに余分な 1 バイト", phP(2, phICCPNG("icc", 0, phZlib(append(phICC(), 7))))),
		phBad("iCCP", "1 バイト足りない", phP(2, phICCPNG("icc", 0, phZlib(phICC()[:24])))),
		phBad("iCCP", "大きさが上限を超える", phP(2, phICCPNG("icc", 0, phZlib(phICCOf(maxICCBytesForTest+1, make([]byte, maxICCBytesForTest-3)))))),
		phBad("iCCP", "2 個", phP(2, phC2ICC(), phC2ICC())),
		phBad("iCCP", "IDAT のあと", phPB(phIDAT, phC2ICC(), phIEND)),

		// IDAT・IEND
		phKeep("IDAT", "続けて 3 個", phPB(phIDAT, phIDAT, phIDAT, phIEND)),
		phDrops("IDAT", "間の落とすチャンクは消えて続く", phPB(phIDAT, phC("tEXt", 5), phIDAT, phIEND), phPB(phIDAT, phIDAT, phIEND)),
		phBad("IDAT", "間に残すチャンク", phPB(phACTL(1), phIDAT, phFCTL(0), phIDAT, phIEND)),
		// ほかの検査（コマに fdAT がない）で先に止まらない形。「IDAT は続けて」だけで 400 になる
		phBad("IDAT", "コマのあとに IDAT が戻る", phPB(phACTL(1), phIDAT, phFCTL(0), phFDAT(1, 1), phIDAT, phIEND)),
		phBad("IEND", "中身がある", phPB(phIDAT, phC("IEND", 1))),

		// 動く PNG
		phKeep("acTL", "1 コマ目が IDAT", phPB(phACTL(2), phFCTL(0), phIDAT, phFCTL(1), phFDAT(2, 4), phFDAT(3, 4), phIEND)),
		phKeep("acTL", "IDAT はコマに数えない", phPB(phACTL(1), phIDAT, phFCTL(0), phFDAT(1, 1), phIEND)),
		phBad("acTL", "7 バイト", phPB(phC("acTL", 7), phIDAT, phIEND)),
		phBad("acTL", "9 バイト", phPB(phChunk{"acTL", append(phACTL(1).data, 0)}, phFCTL(0), phIDAT, phIEND)),
		phBad("acTL", "2 個", phPB(phACTL(1), phACTL(1), phFCTL(0), phIDAT, phIEND)),
		phBad("acTL", "IDAT のあと", phPB(phIDAT, phACTL(1), phFCTL(0), phFDAT(1, 1), phIEND)),
		phBad("acTL", "コマ数 0", phPB(phACTL(0), phIDAT, phIEND)),
		phBad("acTL", "fcTL がコマ数より少ない", phPB(phACTL(2), phFCTL(0), phIDAT, phIEND)),
		phKeep("fcTL", "コマ数ちょうど（2 コマ）", phPB(phACTL(2), phIDAT, phFCTL(0), phFDAT(1, 1), phFCTL(2), phFDAT(3, 1), phIEND)),
		phKeep("fdAT", "1 コマに 2 個（データ 1 バイト）", phPB(phACTL(1), phIDAT, phFCTL(0), phFDAT(1, 1), phFDAT(2, 1), phIEND)),
		phBad("fcTL", "コマ数より多い", phPB(phACTL(1), phFCTL(0), phIDAT, phFCTL(1), phFDAT(2, 1), phIEND)),
		phBad("fcTL", "acTL がない", phPB(phFCTL(0), phIDAT, phIEND)),
		phBad("fcTL", "25 バイト", phPB(phACTL(1), phChunk{"fcTL", phFCTL(0).data[:25]}, phIDAT, phIEND)),
		phBad("fcTL", "27 バイト", phPB(phACTL(1), phChunk{"fcTL", append(phFCTL(0).data, 0)}, phIDAT, phIEND)),
		phBad("fcTL", "IDAT の前に 2 個", phPB(phACTL(2), phFCTL(0), phFCTL(1), phIDAT, phIEND)),
		phBad("fcTL", "あとに fdAT がない", phPB(phACTL(1), phIDAT, phFCTL(0), phIEND)),
		phBad("fcTL", "次の fcTL の前に fdAT がない", phPB(phACTL(2), phIDAT, phFCTL(0), phFCTL(1), phFDAT(2, 1), phIEND)),
		phBad("fcTL", "連番が 1 から", phPB(phACTL(1), phFCTL(1), phIDAT, phIEND)),
		phBad("fcTL", "幅 0", phPB(phACTL(1), phFCTLAt(0, 0, 8, 0, 0, 0, 0), phIDAT, phIEND)),
		phBad("fcTL", "画像からはみ出す", phPB(phACTL(1), phIDAT, phFCTLAt(0, 8, 8, 1, 0, 0, 0), phFDAT(1, 1), phIEND)),
		// IDAT の前の fcTL（1 コマ目が IDAT）は、画像全体と同じ大きさ（はみ出せないので、位置は 0 になる）
		phBad("fcTL", "1 コマ目の幅が画像より小さい", phPB(phACTL(1), phFCTLAt(0, 7, 8, 0, 0, 0, 0), phIDAT, phIEND)),
		phBad("fcTL", "1 コマ目の高さが画像より小さい", phPB(phACTL(1), phFCTLAt(0, 8, 7, 0, 0, 0, 0), phIDAT, phIEND)),
		phKeep("fcTL", "2 コマ目は画像の一部でよい", phPB(phACTL(1), phIDAT, phFCTLAt(0, 4, 4, 2, 2, 0, 0), phFDAT(1, 1), phIEND)),
		phBad("fcTL", "消し方 3", phPB(phACTL(1), phFCTLAt(0, 8, 8, 0, 0, 3, 0), phIDAT, phIEND)),
		phBad("fcTL", "重ね方 2", phPB(phACTL(1), phFCTLAt(0, 8, 8, 0, 0, 0, 2), phIDAT, phIEND)),
		phBad("fdAT", "acTL がない", phPB(phIDAT, phFDAT(0, 1), phIEND)),
		phBad("fdAT", "データがない（4 バイト）", phPB(phACTL(1), phIDAT, phFCTL(0), phFDAT(1, 0), phIEND)),
		phBad("fdAT", "IDAT の前", phPB(phACTL(1), phFCTL(0), phFDAT(1, 1), phIDAT, phIEND)),
		phBad("fdAT", "IDAT のあとの fcTL がない", phPB(phACTL(1), phFCTL(0), phIDAT, phFDAT(1, 1), phIEND)),
		phBad("fdAT", "連番が飛ぶ", phPB(phACTL(1), phIDAT, phFCTL(0), phFDAT(2, 1), phIEND)),
	)

	// 長さが決まっている補助チャンク：ちょうど・+1・-1・2 個・IDAT のあと
	fixed := []struct {
		typ string
		ct  byte
		n   int
	}{{"gAMA", 2, 4}, {"cHRM", 2, 32}, {"sRGB", 2, 1}, {"cICP", 2, 4}, {"pHYs", 2, 9}, {"mDCV", 2, 24}, {"cLLI", 2, 8},
		{"sBIT", 0, 1}, {"sBIT", 2, 3}, {"sBIT", 3, 3}, {"sBIT", 4, 2}, {"sBIT", 6, 4},
		{"bKGD", 0, 2}, {"bKGD", 2, 6}, {"bKGD", 3, 1}, {"bKGD", 4, 2}, {"bKGD", 6, 6}}
	for _, f := range fixed {
		with := func(cs ...phChunk) []byte {
			if f.ct == 3 {
				cs = append([]phChunk{plte(4)}, cs...)
			}
			return phP(f.ct, cs...)
		}
		name := fmt.Sprintf("型 %d・", f.ct)
		after := []phChunk{phIHDR(8, f.ct, 0, 0, 0)}
		if f.ct == 3 {
			after = append(after, plte(4))
		}
		cases = append(cases,
			phKeep(f.typ, name+"ちょうど", with(phC(f.typ, f.n))),
			phBad(f.typ, name+"長さ +1", with(phC(f.typ, f.n+1))),
			phBad(f.typ, name+"長さ -1", with(phC(f.typ, f.n-1))),
			phBad(f.typ, name+"2 個", with(phC(f.typ, f.n), phC(f.typ, f.n))),
			phBad(f.typ, name+"IDAT のあと", phPNGBuild(append(after, phIDAT, phC(f.typ, f.n), phIEND))),
		)
	}
	return cases
}
