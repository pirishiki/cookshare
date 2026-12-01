package main

// R3 のレビュー：ブラウザ（Chrome 158）が回転して表示するのに、判定をすり抜けた 2 通りの書き方。
// ①JPEG の見出し `Exif\0` の 6 バイト目が 0 でない ②最初の一覧の位置が 8 未満（見出しと重なる）

import (
	"encoding/binary"
	"testing"
	"time"
)

// phSubIFD は、最初の一覧に「下の一覧（0x8769）への指し先」を pointers 個並べ、最後の 1 個だけが
// 向き ori を持つ下の一覧を指す TIFF（ほかは範囲の外を指す）
func phSubIFD(pointers int, ori uint16) []byte {
	le := binary.LittleEndian
	sub := 8 + 2 + 12*pointers + 4
	b := append([]byte("II"), 42, 0, 8, 0, 0, 0)
	b = le.AppendUint16(b, uint16(pointers))
	for i := 0; i < pointers; i++ {
		target := uint32(0xFFFFFF00)
		if i == pointers-1 {
			target = uint32(sub)
		}
		b = le.AppendUint16(b, 0x8769)
		b = le.AppendUint16(b, 4)
		b = le.AppendUint32(b, 1)
		b = le.AppendUint32(b, target)
	}
	b = le.AppendUint32(b, 0)
	b = le.AppendUint16(b, 1)
	b = le.AppendUint16(b, 0x0112)
	b = le.AppendUint16(b, 3)
	b = le.AppendUint32(b, 1)
	b = le.AppendUint32(b, uint32(ori))
	return le.AppendUint32(b, 0)
}

// 下の一覧を指す項目だけが非常に多くても、すぐに終わる（たどる数に上限がある）
func TestPhotoOrientation_ManySubIFDPointersIsFast(t *testing.T) {
	const n = 65535
	le := binary.LittleEndian
	b := append([]byte("II"), 42, 0, 8, 0, 0, 0)
	b = le.AppendUint16(b, n)
	for i := 0; i < n; i++ { // 全部が最初の一覧（65535 項目）を指す
		b = le.AppendUint16(b, 0x8769)
		b = le.AppendUint16(b, 4)
		b = le.AppendUint32(b, 1)
		b = le.AppendUint32(b, 8)
	}
	start := time.Now()
	if exifRotated(b) {
		t.Error("向きがないのに回転と読んだ")
	}
	if d := time.Since(start); d > time.Second {
		t.Errorf("時間がかかりすぎます：%v", d)
	}
}

// phLowIFD は、最初の一覧を位置 ifd（8 未満）に置き、at バイト目に「向き 6」の項目を書いた TIFF
func phLowIFD(ifd uint32, at int) []byte {
	b := make([]byte, 80)
	copy(b, "II")
	binary.LittleEndian.PutUint16(b[2:], 42)
	binary.LittleEndian.PutUint32(b[4:], ifd)
	binary.LittleEndian.PutUint16(b[at:], 0x0112)
	binary.LittleEndian.PutUint16(b[at+2:], 3)
	binary.LittleEndian.PutUint32(b[at+4:], 1)
	binary.LittleEndian.PutUint16(b[at+8:], 6)
	return b
}

func TestPhotoOrientation_Review3(t *testing.T) {
	jpg := phJPEG(16, 8)
	app1 := func(head string, tiff []byte) []byte {
		return phJPEGWith(jpg, phSeg(0xE1, phCat([]byte(head), tiff)))
	}
	phRunTable(t, []phTableCase{
		phBad("JPEG", "見出しの 6 バイト目が FF", app1("Exif\x00\xff", phOri("II", 6))),
		phBad("JPEG", "見出しの 6 バイト目が 01", app1("Exif\x00\x01", phOri("MM", 6))),
		phBad("JPEG", "一覧の位置が 4", app1("Exif\x00\x00", phLowIFD(4, 18))),
		phBad("JPEG", "一覧の位置が 2", app1("Exif\x00\x00", phLowIFD(2, 16))),
		phBad("PNG", "一覧の位置が 4", phPNGInsertAfterIHDR(phPNGReal(16, 8), phChunk{"eXIf", phLowIFD(4, 18)})),
		phBad("JPEG", "下の一覧にだけ回転の向き", app1("Exif\x00\x00", phSubIFD(1, 6))),
		phBad("JPEG", "2 個目の指し先の下の一覧に回転の向き", app1("Exif\x00\x00", phSubIFD(2, 8))),
		phDrops("JPEG", "下の一覧の向きが 1", app1("Exif\x00\x00", phSubIFD(1, 1)), jpg),
		// ある の対：6 バイト目が FF でも、向きが 1 なら通る（EXIF は落ちる）
		phDrops("JPEG", "見出しの 6 バイト目が FF・向き 1", app1("Exif\x00\xff", phOri("II", 1)), jpg),
	})
}
