package main

// 回転・反転が必要な写真（EXIF の向きが 2〜8）は 400（決まりの本体は docs/photo-design.md の 3 節「向きの情報」）。
// サーバーは EXIF を落とすので、通すと知らせなしに横向きになる。

import (
	"encoding/binary"
	"testing"
)

type phTag struct {
	tag, typ uint16
	value    uint32
}

// phTIFF は、EXIF の本体（TIFF の見出し＋最初の一覧）。order は "II"（小さい順）か "MM"（大きい順）
func phTIFF(order string, tags ...phTag) []byte {
	var bo binary.AppendByteOrder = binary.LittleEndian
	if order == "MM" {
		bo = binary.BigEndian
	}
	out := []byte(order)
	out = bo.AppendUint16(out, 42)
	out = bo.AppendUint32(out, 8)
	out = bo.AppendUint16(out, uint16(len(tags)))
	for _, g := range tags {
		out = bo.AppendUint16(out, g.tag)
		out = bo.AppendUint16(out, g.typ)
		out = bo.AppendUint32(out, 1)
		if g.typ == 3 { // 2 バイトの値は、4 バイトの欄の前に詰める
			out = bo.AppendUint16(out, uint16(g.value))
			out = append(out, 0, 0)
		} else {
			out = bo.AppendUint32(out, g.value)
		}
	}
	return bo.AppendUint32(out, 0)
}

func phOri(order string, v uint32) []byte { return phTIFF(order, phTag{0x0112, 3, v}) }

func phExifAPP1(tiff []byte) []byte {
	return phSeg(0xE1, phCat([]byte("Exif\x00\x00"), tiff))
}

func TestPhotoOrientation(t *testing.T) {
	jpg := phJPEG(16, 8)
	png := phPNGReal(16, 8)
	webpOut := phWebPBuild(phVP8X(0, 12, 8), phVP8L(12, 8))

	withJPEG := func(segs ...[]byte) []byte { return phJPEGWith(jpg, segs...) }
	withPNG := func(tiff []byte) []byte { return phPNGInsertAfterIHDR(png, phChunk{"eXIf", tiff}) }
	pngAfterData := func(tiff []byte) []byte {
		cs := phPNGParse(png)
		last := len(cs) - 1
		return phPNGBuild(append(append(append([]phChunk{}, cs[:last]...), phChunk{"eXIf", tiff}), cs[last]))
	}
	withWebP := func(data []byte) []byte {
		return phWebPBuild(phVP8X(0x08, 12, 8), phVP8L(12, 8), phChunk{"EXIF", data})
	}

	var rotated []phTableCase
	for v := uint32(2); v <= 8; v++ {
		name := "向き " + string(rune('0'+v))
		rotated = append(rotated,
			phBad("JPEG", name, withJPEG(phExifAPP1(phOri("II", v)))),
			phBad("PNG", name, withPNG(phOri("II", v))),
			phBad("WebP", name, withWebP(phOri("II", v))))
	}
	rotated = append(rotated,
		phBad("JPEG", "大きい順", withJPEG(phExifAPP1(phOri("MM", 6)))),
		phBad("JPEG", "値が 4 バイトの型", withJPEG(phExifAPP1(phTIFF("II", phTag{0x0112, 4, 6})))),
		phBad("JPEG", "向きが 2 番目の項目", withJPEG(phExifAPP1(phTIFF("MM", phTag{0x010F, 3, 1}, phTag{0x0112, 3, 8})))),
		phBad("JPEG", "1 つ目は正しい向き・2 つ目の EXIF が回転", withJPEG(phExifAPP1(phOri("II", 1)), phExifAPP1(phOri("II", 6)))),
		phBad("JPEG", "同じ一覧に向きが 2 個（後ろが回転）", withJPEG(phExifAPP1(phTIFF("II", phTag{0x0112, 3, 1}, phTag{0x0112, 3, 3})))),
		phBad("PNG", "画像データのあと", pngAfterData(phOri("MM", 6))),
		phBad("PNG", "Exif の見出しつき", withPNG(phCat([]byte("Exif\x00\x00"), phOri("II", 6)))),
		phBad("WebP", "Exif の見出しつき", withWebP(phCat([]byte("Exif\x00\x00"), phOri("II", 6)))),
		phBad("WebP", "VP8X の旗がなくても", phWebPBuild(phVP8L(12, 8), phChunk{"EXIF", phOri("II", 6)})),
	)
	phRunTable(t, rotated)

	// 通る形：向きが 1・範囲の外の値・向きがない・読めない EXIF。EXIF は落ちる
	pass := []phTableCase{
		phDrops("JPEG", "向き 1", withJPEG(phExifAPP1(phOri("II", 1))), jpg),
		phDrops("JPEG", "向き 0", withJPEG(phExifAPP1(phOri("II", 0))), jpg),
		phDrops("JPEG", "向き 9", withJPEG(phExifAPP1(phOri("MM", 9))), jpg),
		phDrops("JPEG", "向きの項目がない", withJPEG(phExifAPP1(phTIFF("II", phTag{0x010F, 3, 6}))), jpg),
		phDrops("JPEG", "文字の型の向きは読まない", withJPEG(phExifAPP1(phTIFF("II", phTag{0x0112, 2, 6}))), jpg),
		phDrops("JPEG", "Exif でない APP1（XMP）", withJPEG(phSeg(0xE1, phCat([]byte("http://ns.adobe.com/xap/1.0/\x00"), phOri("II", 6)))), jpg),
		phDrops("PNG", "向き 1", withPNG(phOri("II", 1)), png),
		phDrops("WebP", "向き 1", withWebP(phOri("II", 1)), webpOut),
	}
	good := phOri("II", 6)
	badOffset := append([]byte{}, good...)
	binary.LittleEndian.PutUint32(badOffset[4:], 0xFFFFFFF0)
	badMagic := append([]byte{}, good...)
	badMagic[2] = 43
	hugeCount := append([]byte{}, phTIFF("II")...)
	binary.LittleEndian.PutUint16(hugeCount[8:], 0xFFFF)
	for name, tiff := range map[string][]byte{
		"空": nil, "見出しの途中": good[:7], "一覧の数の前で切れる": good[:9], "項目の途中で切れる": good[:19],
		"順の印がおかしい": append([]byte("XX"), good[2:]...), "42 でない": badMagic, "一覧の位置が外": badOffset, "項目の数が大きすぎる": hugeCount,
	} {
		pass = append(pass, phDrops("JPEG", "読めない："+name, withJPEG(phExifAPP1(tiff)), jpg))
	}
	phRunTable(t, pass)
}

// 回転の写真には、理由が分かる文を返す（「壊れています」ではない）
func TestPhotoOrientation_Message(t *testing.T) {
	_, err := inspectPhoto(phJPEGWith(phJPEG(8, 8), phExifAPP1(phOri("II", 6))))
	var bp *photoBadError
	if !asPhotoBad(err, &bp) || bp.msg != textPhotoRotated {
		t.Errorf("err = %v、期待 %q", err, textPhotoRotated)
	}
}
