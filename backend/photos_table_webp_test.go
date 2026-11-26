package main

// 写真の「残す部分の表」の WebP の行の事例（決まりの本体は docs/photo-design.md の 3 節）。

import (
	"bytes"
	"testing"
)

// phWebPDirtyPad は、種類 typ のチャンク（長さが奇数）の詰め物の 1 バイトを 'A' にする
func phWebPDirtyPad(b []byte, c phChunk) []byte {
	chunk := phWebPChunkBytes(c)
	i := bytes.Index(b, chunk)
	if i < 0 || len(c.data)%2 == 0 {
		panic("phWebPDirtyPad: 奇数の長さのチャンクがない")
	}
	out := append([]byte{}, b...)
	out[i+len(chunk)-1] = 'A'
	return out
}

func TestPhotoTable_WebP(t *testing.T) { phRunTable(t, phWebPCases()) }

func phWebPCases() []phTableCase {
	const iccFlag, alphaFlag = 0x20, 0x10
	x := func(flags byte) phChunk { return phVP8X(flags, 12, 12) }
	icc := phChunk{"ICCP", phICC()} // 25 バイト＝奇数の長さ
	alph := phChunk{"ALPH", []byte{0, 1, 2}}
	lossy, lossless := phVP8(12, 12), phVP8L(12, 12)
	oddVP8 := phChunk{"VP8 ", append(append([]byte{}, lossy.data...), 7)}
	oddVP8L := phChunk{"VP8L", append(append([]byte{}, lossless.data...), 7, 7)}
	if len(oddVP8L.data)%2 == 0 {
		oddVP8L.data = append(oddVP8L.data, 7)
	}
	long := x(0)
	long.data = append(long.data, 9)

	cases := []phTableCase{
		phKeep("VP8X", "10 バイト", phWebPBuild(x(0), lossless)),
		phDrops("VP8X", "11 バイト目は落とす", phWebPBuild(long, lossless), phWebPBuild(x(0), lossless)),
		phBad("VP8X", "9 バイト", phWebPBuild(phChunk{"VP8X", x(0).data[:9]}, lossless)),
		phBad("VP8X", "2 個", phWebPBuild(x(0), x(0), lossless)),
		phBad("VP8X", "先頭でない", phWebPBuild(lossless, x(0))),

		phKeep("VP8L", "VP8X なし", phWebPBuild(lossless)),
		phBad("VP8L", "2 個", phWebPBuild(lossless, lossless)),
		phKeep("VP8 ", "VP8X なし", phWebPBuild(lossy)),
		phBad("VP8 ", "2 個", phWebPBuild(lossy, lossy)),
		phBad("VP8 ", "VP8 と VP8L の両方", phWebPBuild(lossy, lossless)),

		phKeep("ICCP", "VP8X があり、画像より前", phWebPBuild(x(iccFlag), icc, lossless)),
		phBad("ICCP", "VP8X がない（表示で読み飛ばされ、自由な内容になる）", phWebPBuild(icc, lossless)),
		phBad("ICCP", "後ろに余分な 1 バイト", phWebPBuild(x(iccFlag), phChunk{"ICCP", append(phICC(), 7)}, lossless)),
		phBad("ICCP", "1 バイト足りない", phWebPBuild(x(iccFlag), phChunk{"ICCP", phICC()[:24]}, lossless)),
		phBad("ICCP", "大きさの欄もない", phWebPBuild(x(iccFlag), phChunk{"ICCP", []byte{0, 0}}, lossless)),
		phBad("ICCP", "VP8X に色の情報の印がない（表示で読み飛ばされうる）", phWebPBuild(x(0), icc, lossless)),
		phBad("ICCP", "画像のあと", phWebPBuild(x(iccFlag), lossless, icc)),
		phBad("ICCP", "2 個", phWebPBuild(x(iccFlag), icc, icc, lossless)),

		phKeep("ALPH", "VP8X があり、VP8 の前", phWebPBuild(x(alphaFlag), alph, lossy)),
		phBad("ALPH", "VP8X がない", phWebPBuild(alph, lossy)),
		phBad("ALPH", "VP8L と一緒（表示で読み飛ばされる）", phWebPBuild(x(alphaFlag), alph, lossless)),
		phBad("ALPH", "VP8 のあと", phWebPBuild(x(alphaFlag), lossy, alph)),
		phBad("ALPH", "2 個", phWebPBuild(x(alphaFlag), alph, alph, lossy)),
		phBad("ALPH", "画像がない", phWebPBuild(x(alphaFlag), alph)),

		phBad("ANIM", "あれば 400", phWebPBuild(x(0), phChunk{"ANIM", make([]byte, 6)}, lossless)),
		phBad("ANMF", "あれば 400", phWebPBuild(x(0), lossless, phChunk{"ANMF", make([]byte, 30)})),
		phDrops("表にない", "独自のチャンク", phWebPBuild(x(0), phChunk{"ZZZZ", phSentinel("Z")}, lossless), phWebPBuild(x(0), lossless)),
	}
	// 奇数の長さのチャンクの詰め物の 1 バイトは、いつも 0 で書き出す（中身を隠せる 1 バイトを残さない）
	for _, c := range []struct {
		row    string
		chunk  phChunk
		chunks []phChunk
	}{
		{"ICCP", icc, []phChunk{x(iccFlag), icc, lossless}},
		{"ALPH", alph, []phChunk{x(alphaFlag), alph, lossy}},
		{"VP8 ", oddVP8, []phChunk{oddVP8}},
		{"VP8L", oddVP8L, []phChunk{oddVP8L}},
	} {
		clean := phWebPBuild(c.chunks...)
		cases = append(cases, phDrops(c.row, "詰め物は 0 にする", phWebPDirtyPad(clean, c.chunk), clean))
	}
	return cases
}
