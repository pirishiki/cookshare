package main

// 写真の向きの情報（EXIF の Orientation。決まりの本体は docs/photo-design.md の 3 節「向きの情報」）。
// サーバーは EXIF を落とすので、回転・反転が必要な向き（2〜8）の写真を通すと、知らせなしに横向きになる。そのため断る。
// 読めない EXIF は落とすだけにする。「読めない」の範囲は、ブラウザより広くしない（2026-11-26：Chrome が読む 2 つの書き方がすり抜けた）。

import (
	"bytes"
	"encoding/binary"
)

const textPhotoRotated = "この写真には、回転して表示する情報が付いています。向きを直して保存した写真を選んでください"

const exifOrientationTag = 0x0112

// exifRotated は、EXIF の本体（TIFF。前に `Exif\0\0` が付いていてもよい）の最初の一覧に、
// 回転・反転が必要な向き（2〜8）があるか。範囲の外を読まず、読めない所があれば、そこで終える
func exifRotated(data []byte) bool {
	data = bytes.TrimPrefix(data, []byte("Exif\x00\x00"))
	if len(data) < 8 {
		return false
	}
	var bo binary.ByteOrder
	switch string(data[:2]) {
	case "II":
		bo = binary.LittleEndian
	case "MM":
		bo = binary.BigEndian
	default:
		return false
	}
	if bo.Uint16(data[2:]) != 42 {
		return false
	}
	ifd := int64(bo.Uint32(data[4:]))
	// 位置が 8 未満（見出しと重なる）でも、ブラウザは読む。位置は符号なしの値から作るので、負にはならない
	if ifd+2 > int64(len(data)) {
		return false
	}
	count := int(bo.Uint16(data[ifd:]))
	for i := 0; i < count; i++ {
		p := ifd + 2 + int64(i)*12
		if p+12 > int64(len(data)) {
			return false
		}
		if bo.Uint16(data[p:]) != exifOrientationTag {
			continue
		}
		var v uint32
		switch bo.Uint16(data[p+2:]) {
		case 3: // 2 バイトの整数
			v = uint32(bo.Uint16(data[p+8:]))
		case 4: // 4 バイトの整数
			v = bo.Uint32(data[p+8:])
		}
		if v >= 2 && v <= 8 {
			return true
		}
	}
	return false
}
