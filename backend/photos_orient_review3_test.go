package main

// R3 のレビュー：ブラウザ（Chrome 158）が回転して表示するのに、判定をすり抜けた 2 通りの書き方。
// ①JPEG の見出し `Exif\0` の 6 バイト目が 0 でない ②最初の一覧の位置が 8 未満（見出しと重なる）

import (
	"encoding/binary"
	"testing"
)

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
		// ある の対：6 バイト目が FF でも、向きが 1 なら通る（EXIF は落ちる）
		phDrops("JPEG", "見出しの 6 バイト目が FF・向き 1", app1("Exif\x00\xff", phOri("II", 1)), jpg),
	})
}
