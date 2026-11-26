package main

// 写真の「残す部分の表」の JPEG の行の事例（決まりの本体は docs/photo-design.md の 3 節）。
// 行ごとに、通る形・長さのちがい・最大個数ちょうどと +1 を並べる。
// 扱いは 3 つ：そのまま残す（keep）・黙って落とす（見た目に影響しない余分）・400（表示に関わる部分の違反）。

import (
	"bytes"
	"testing"
)

// phTableCase は表の 1 事例。bad＝400。bad でなければ、書き出しは want（nil なら入力と同じ）
type phTableCase struct {
	row, name string
	in        []byte
	bad       bool
	want      []byte
}

func phKeep(row, name string, in []byte) phTableCase {
	return phTableCase{row: row, name: name, in: in}
}
func phDrops(row, name string, in, want []byte) phTableCase {
	return phTableCase{row: row, name: name, in: in, want: want}
}
func phBad(row, name string, in []byte) phTableCase {
	return phTableCase{row: row, name: name, in: in, bad: true}
}

func phRunTable(t *testing.T, cases []phTableCase) {
	t.Helper()
	for _, c := range cases {
		t.Run(c.row+"/"+c.name, func(t *testing.T) {
			got, err := inspectPhoto(c.in)
			if c.bad {
				var bp *photoBadError
				if !asPhotoBad(err, &bp) {
					t.Errorf("err = %v、期待 400（photoBadError）", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("通るはずが err = %v", err)
			}
			want := c.want
			if want == nil {
				want = c.in
			}
			if !bytes.Equal(got.data, want) {
				t.Errorf("書き出し %d バイト、期待 %d バイト", len(got.data), len(want))
			}
		})
	}
}

// phCat は、バイト列をつなぐ（元のスライスは書きかえない）
func phCat(parts ...[]byte) []byte {
	var out []byte
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

func phRepeat(b []byte, n int) []byte { return bytes.Repeat(b, n) }

var (
	phSOI = []byte{0xFF, 0xD8}
	phEOI = []byte{0xFF, 0xD9}
)

// phSOFSeg は、成分 nf 個の SOF（8×8）
func phSOFSeg(marker, precision byte, nf int) []byte {
	p := []byte{precision, 0, 8, 0, 8, byte(nf)}
	for i := 0; i < nf; i++ {
		p = append(p, byte(i+1), 0x11, 0)
	}
	return phSeg(marker, p)
}

// phSOSSeg は、成分 ns 個の SOS の見出し
func phSOSSeg(ns int) []byte {
	p := []byte{byte(ns)}
	for i := 0; i < ns; i++ {
		p = append(p, byte(i+1), 0)
	}
	return phSeg(0xDA, append(p, 0, 63, 0))
}

var phScanData = []byte{0x12, 0x34}

// phScan は、成分 1 個のスキャン（見出し＋データ）
func phScan() []byte { return phCat(phSOSSeg(1), phScanData) }

// phJ は、SOI・pre・SOF0・スキャン 1 つ・EOI の小さな JPEG
func phJ(pre ...[]byte) []byte {
	return phCat(phSOI, phCat(pre...), phSOFSeg(0xC0, 8, 1), phScan(), phEOI)
}

// phJFrame は、SOF とスキャンの並びを自由に指定する
func phJFrame(parts ...[]byte) []byte { return phCat(phSOI, phCat(parts...), phEOI) }

// phQT は、量子化表 1 つ分（pq＝0 は 64 バイト、1 は 128 バイト）
func phQT(pq, id byte) []byte {
	return append([]byte{pq<<4 | id}, make([]byte, 64*(int(pq&1)+1))...)
}

// phHT は、ハフマン表 1 つ分（記号 n 個）
func phHT(tc, th byte, n int) []byte {
	counts := make([]byte, 16)
	left := n
	for i := 15; i >= 0 && left > 0; i-- {
		c := min(left, 255)
		counts[i] = byte(c)
		left -= c
	}
	return phCat([]byte{tc<<4 | th}, counts, make([]byte, n))
}

// phICCPart は、分割した ICC の 1 つ（seq 番目／全部で count 個）
func phICCPart(seq, count byte) []byte {
	return phSeg(0xE2, phCat([]byte("ICC_PROFILE\x00"), []byte{seq, count}, []byte(phICCKeep)))
}

func TestPhotoTable_JPEG(t *testing.T) { phRunTable(t, phJPEGCases()) }

func phJPEGCases() []phTableCase {
	jfif := phJFIF
	adobe := phSeg(0xEE, []byte("Adobe\x00\x64\x00\x00\x00\x00\x01"))
	dqt := phSeg(0xDB, phQT(0, 0))
	dht := phSeg(0xC4, phHT(0, 0, 2))
	dri := phSeg(0xDD, []byte{0, 4})
	sof := phSOFSeg(0xC0, 8, 1)

	cases := []phTableCase{
		// APP0・APP14：各 1 個。2 個目からは落とす
		phKeep("APP0", "1 個", phJ(jfif)),
		phDrops("APP0", "2 個目は落とす", phJ(jfif, jfif), phJ(jfif)),
		phKeep("APP14", "1 個", phJ(adobe)),
		phDrops("APP14", "2 個目は落とす", phJ(adobe, adobe), phJ(adobe)),

		// APP2（ICC）：番号 1..count が 1 つずつ、そろっていること
		phKeep("APP2", "1/1", phJ(phICCPart(1, 1))),
		phKeep("APP2", "分割 2 個", phJ(phICCPart(1, 2), phICCPart(2, 2))),
		phKeep("APP2", "分割 3 個・順が逆", phJ(phICCPart(3, 3), phICCPart(2, 3), phICCPart(1, 3))),
		phDrops("APP2", "番号の欄がない（13 バイト）は落とす", phJ(phSeg(0xE2, []byte("ICC_PROFILE\x00\x01"))), phJ()),
		phBad("APP2", "番号 0", phJ(phICCPart(0, 1))),
		phBad("APP2", "番号が count より大きい", phJ(phICCPart(2, 1))),
		phBad("APP2", "count 0", phJ(phICCPart(1, 0))),
		phBad("APP2", "同じ番号が 2 個", phJ(phICCPart(1, 2), phICCPart(1, 2), phICCPart(2, 2))),
		phBad("APP2", "count がそろわない", phJ(phICCPart(1, 2), phICCPart(2, 3))),
		phBad("APP2", "1 つ足りない", phJ(phICCPart(1, 2))),

		// DQT：中身を表として読み切る。1 セグメントに同じ表の番号は 1 回。8 セグメントまで
		phKeep("DQT", "表 1 つ", phJ(dqt)),
		phKeep("DQT", "表 4 つ（8 ビットと 16 ビット）", phJ(phSeg(0xDB, phCat(phQT(0, 0), phQT(1, 1), phQT(0, 2), phQT(1, 3))))),
		phKeep("DQT", "8 セグメント", phJ(phRepeat(dqt, 8))),
		phBad("DQT", "9 セグメント", phJ(phRepeat(dqt, 9))),
		phBad("DQT", "1 セグメントに同じ番号が 2 回", phJ(phSeg(0xDB, phCat(phQT(0, 0), phQT(0, 0))))),
		phBad("DQT", "後ろに余分な 1 バイト", phJ(phSeg(0xDB, phCat(phQT(0, 0), []byte{0x01})))),
		phBad("DQT", "1 バイト足りない", phJ(phSeg(0xDB, phQT(0, 0)[:64]))),
		phBad("DQT", "精度 2", phJ(phSeg(0xDB, phCat([]byte{0x20}, make([]byte, 64))))),
		phBad("DQT", "番号 4", phJ(phSeg(0xDB, phQT(0, 4)))),
		phBad("DQT", "空", phJ(phSeg(0xDB, nil))),

		// DHT：同じく読み切る。64 セグメントまで
		phKeep("DHT", "表 1 つ", phJ(dht)),
		phKeep("DHT", "表 8 つ", phJ(phSeg(0xC4, phCat(phHT(0, 0, 1), phHT(0, 1, 1), phHT(0, 2, 1), phHT(0, 3, 1), phHT(1, 0, 1), phHT(1, 1, 1), phHT(1, 2, 1), phHT(1, 3, 256))))),
		phKeep("DHT", "64 セグメント", phJ(phRepeat(dht, 64))),
		phBad("DHT", "65 セグメント", phJ(phRepeat(dht, 65))),
		phBad("DHT", "1 セグメントに同じ表が 2 回", phJ(phSeg(0xC4, phCat(phHT(0, 0, 1), phHT(0, 0, 1))))),
		phBad("DHT", "後ろに余分な 1 バイト", phJ(phSeg(0xC4, phCat(phHT(0, 0, 2), []byte{0x01})))),
		phBad("DHT", "記号が 1 つ足りない", phJ(phSeg(0xC4, phHT(0, 0, 2)[:18]))),
		phBad("DHT", "記号が 257 個", phJ(phSeg(0xC4, phHT(0, 0, 257)))),
		phBad("DHT", "種類 2", phJ(phSeg(0xC4, phHT(2, 0, 1)))),
		phBad("DHT", "番号 4", phJ(phSeg(0xC4, phHT(0, 4, 1)))),
		phBad("DHT", "空", phJ(phSeg(0xC4, nil))),

		// DRI：2 バイト。64 個まで
		phKeep("DRI", "2 バイト", phJ(dri)),
		phKeep("DRI", "64 個", phJ(phRepeat(dri, 64))),
		phBad("DRI", "65 個", phJ(phRepeat(dri, 65))),
		phBad("DRI", "3 バイト", phJ(phSeg(0xDD, []byte{0, 4, 9}))),
		phBad("DRI", "1 バイト", phJ(phSeg(0xDD, []byte{4}))),

		// SOF：C0・C1・C2 だけ（ブラウザが表示する形）。1 個だけ。長さは成分の数で決まる
		phKeep("SOF", "C1", phJFrame(phSOFSeg(0xC1, 8, 1), phScan())),
		phKeep("SOF", "C2（プログレッシブ）", phJFrame(phSOFSeg(0xC2, 8, 1), phScan())),
		phKeep("SOF", "成分 3", phJFrame(phSOFSeg(0xC0, 8, 3), phScan())),
		phKeep("SOF", "成分 4", phJFrame(phSOFSeg(0xC0, 8, 4), phScan())),
		phBad("SOF", "成分 2", phJFrame(phSOFSeg(0xC0, 8, 2), phScan())),
		phBad("SOF", "精度 12", phJFrame(phSOFSeg(0xC1, 12, 1), phScan())),
		phBad("SOF", "長さが +1", phJFrame(phSeg(0xC0, phCat(sof[4:], []byte{9})), phScan())),
		phBad("SOF", "長さが -1", phJFrame(phSeg(0xC0, sof[4:len(sof)-1]), phScan())),
		phBad("SOF", "2 個目", phJ(sof)),
		phBad("SOF", "間引きの値 0", phJFrame(phSeg(0xC0, []byte{8, 0, 8, 0, 8, 1, 1, 0x01, 0}), phScan())),
		phBad("SOF", "間引きの値 5", phJFrame(phSeg(0xC0, []byte{8, 0, 8, 0, 8, 1, 1, 0x15, 0}), phScan())),
		phBad("SOF", "量子化表の番号 4", phJFrame(phSeg(0xC0, []byte{8, 0, 8, 0, 8, 1, 1, 0x11, 4}), phScan())),

		// SOS：長さは成分の数で決まる。64 個まで
		phKeep("SOS", "成分 3", phJFrame(phSOFSeg(0xC0, 8, 3), phSOSSeg(3), phScanData)),
		phKeep("SOS", "64 スキャン", phJFrame(sof, phRepeat(phScan(), 64))),
		phBad("SOS", "65 スキャン", phJFrame(sof, phRepeat(phScan(), 65))),
		phBad("SOS", "成分 0", phJFrame(sof, phSOSSeg(0), phScanData)),
		phBad("SOS", "成分 5", phJFrame(sof, phSOSSeg(5), phScanData)),
		phBad("SOS", "長さが +1", phJFrame(sof, phSeg(0xDA, []byte{1, 1, 0, 0, 63, 0, 9}), phScanData)),
		phBad("SOS", "長さが -1", phJFrame(sof, phSeg(0xDA, []byte{1, 1, 0, 0, 63}), phScanData)),

		// 表にない物・表示に要らない物は落とす
		phDrops("DAC", "落とす", phJ(phSeg(0xCC, phSentinel("DAC"))), phJ()),
		phDrops("DNL", "落とす", phJ(phSeg(0xDC, []byte{0, 8})), phJ()),
		phDrops("TEM", "落とす", phJ([]byte{0xFF, 0x01}), phJ()),
		phDrops("RST", "スキャンの外は落とす", phJ([]byte{0xFF, 0xD0}), phJ()),
		phKeep("RST", "スキャンの中は残す", phJFrame(sof, phSOSSeg(1), []byte{0x12, 0xFF, 0xD0, 0x34, 0xFF, 0x00, 0x56})),

		// 詰め物の FF は 1 個にそろえる（個数に情報を持たせない）
		phDrops("詰め物", "セグメントの前", phJ([]byte{0xFF, 0xFF}, jfif), phJ(jfif)),
		phDrops("詰め物", "EOI の前（スキャンのあと）", phCat(phSOI, sof, phScan(), []byte{0xFF, 0xFF}, phEOI), phJ()),
		phDrops("詰め物", "スキャンの中の RST の前",
			phJFrame(sof, phSOSSeg(1), []byte{0x12, 0xFF, 0xFF, 0xFF, 0xD0, 0x34}),
			phJFrame(sof, phSOSSeg(1), []byte{0x12, 0xFF, 0xD0, 0x34})),
	}
	// SOF の C0〜C2 以外（ブラウザが表示しない形）
	for _, m := range []byte{0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF} {
		cases = append(cases, phBad("SOF", "marker "+string("0123456789ABCDEF"[m>>4])+string("0123456789ABCDEF"[m&15]), phJFrame(phSOFSeg(m, 8, 1), phScan())))
	}
	return cases
}
