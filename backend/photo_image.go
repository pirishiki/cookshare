package main

// 写真の受け取りの検査（3-5。決まりの本体は docs/photo-design.md の 3 節「受け取りの検査」「メタ情報の消去」）。
// ここは純粋な関数だけ（HTTP・DB・置き場に触らない）。画像は作り直さず（デコードしない）、
// ヘッダー（縦横）を読み、メタ情報のセグメント・チャンクを読み飛ばしたバイト列を書き出す。
//   - 形式は先頭のバイトで決める（拡張子・Content-Type は見ない）。どれでもなければ photoUnsupported（415）
//   - 壊れた・途中で切れた・画像のデータがない・縦横が範囲の外は photoBad（400 fields.file）

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
)

// 縦横の上限（P3）。幅・高さが 1 以上 photoMaxSide 以下、かつ 幅×高さ が photoMaxPixels 以下
const (
	photoMaxSide   = 4096
	photoMaxPixels = 16000000
)

// 検査の文言（fields.file に入れる。画面は帯に出す）
const (
	textPhotoBroken = "写真のファイルが壊れているか、途中で切れています"
	textPhotoSize   = "写真の縦・横は 4096 ピクセルまで、全体で 1,600 万画素までにしてください"
)

// photoKind は、受け取った写真の形式（キーの拡張子と、置き場に付ける Content-Type）
type photoKind struct {
	ext, contentType string
}

var (
	kindJPEG = photoKind{"jpg", "image/jpeg"}
	kindPNG  = photoKind{"png", "image/png"}
	kindWebP = photoKind{"webp", "image/webp"}
)

// errPhotoUnsupported は、JPEG・PNG・WebP のどれでもない（415）
var errPhotoUnsupported = errors.New("JPEG・PNG・WebP でない")

// photoBadError は、形式は分かったが中身が使えない（400 fields.file）。msg は画面に出す文
type photoBadError struct{ msg string }

func (e *photoBadError) Error() string { return e.msg }

func photoBad(msg string) error { return &photoBadError{msg} }

// cleanPhoto は、検査を通った写真（メタ情報を読み飛ばして書き出したもの）
type cleanPhoto struct {
	kind   photoKind
	data   []byte
	width  int
	height int
}

// sniffPhoto は、先頭のバイトで形式を決める（どれでもなければ ok=false）
func sniffPhoto(b []byte) (photoKind, bool) {
	switch {
	case len(b) >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF:
		return kindJPEG, true
	case bytes.HasPrefix(b, pngSignature):
		return kindPNG, true
	case len(b) >= 12 && string(b[0:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		return kindWebP, true
	}
	return photoKind{}, false
}

// inspectPhoto は、形式を決め、壊れていないか・縦横を確かめ、メタ情報を読み飛ばしたバイト列を返す
func inspectPhoto(b []byte) (cleanPhoto, error) {
	kind, ok := sniffPhoto(b)
	if !ok {
		return cleanPhoto{}, errPhotoUnsupported
	}
	var out []byte
	var w, h int
	var err error
	switch kind {
	case kindJPEG:
		out, w, h, err = stripJPEG(b)
	case kindPNG:
		out, w, h, err = stripPNG(b)
	default:
		out, w, h, err = stripWebP(b)
	}
	if err != nil {
		return cleanPhoto{}, err
	}
	// 縦横（画素数の多すぎる「画像爆弾」を、デコードせずに断る）。掛け算は int64 で（桁あふれしない）
	if w < 1 || h < 1 || w > photoMaxSide || h > photoMaxSide || int64(w)*int64(h) > photoMaxPixels {
		return cleanPhoto{}, photoBad(textPhotoSize)
	}
	return cleanPhoto{kind: kind, data: out, width: w, height: h}, nil
}

// ---------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------

// jpegDropped は、読み飛ばす（保存しない）セグメント：APP1（EXIF・XMP）と APP13（Photoshop の IPTC）。
// APP0（JFIF）・APP2（ICC）・COM などは残す（D11。消すのは設計書にある物だけ）
func jpegDropped(marker byte) bool { return marker == 0xE1 || marker == 0xED }

// jpegIsSOF は、縦横を持つ SOF のマーカーか（C0〜CF のうち、DHT〔C4〕・JPG〔C8〕・DAC〔CC〕を除く）
func jpegIsSOF(m byte) bool { return m >= 0xC0 && m <= 0xCF && m != 0xC4 && m != 0xC8 && m != 0xCC }

// stripJPEG は、JPEG のセグメントを先頭から順にたどり、読み飛ばすセグメントを除いて書き出す。
// 圧縮されたデータ（SOS のあと）は、次のマーカーまでそのまま写す。EOI（FFD9）で終わらなければ「途中で切れた」。
// EOI のあとに続くバイトは書き出さない（画像の外に隠れた情報を残さない）
func stripJPEG(b []byte) (out []byte, w, h int, err error) {
	broken := photoBad(textPhotoBroken)
	out = make([]byte, 0, len(b))
	out = append(out, b[0], b[1]) // SOI
	p := 2
	sawSOF, sawSOS := false, false
	for {
		if p >= len(b) || b[p] != 0xFF {
			return nil, 0, 0, broken // マーカーのはずの所が、マーカーでない・ファイルの終わり（EOI がない）
		}
		start := p
		for p < len(b) && b[p] == 0xFF { // 詰め物の FF は、マーカーの前に何個あってもよい
			p++
		}
		if p >= len(b) {
			return nil, 0, 0, broken
		}
		m := b[p]
		p++
		switch {
		case m == 0xD9: // EOI
			if !sawSOF || !sawSOS {
				return nil, 0, 0, broken // 縦横（SOF）・画像のデータ（SOS）がない
			}
			return append(out, b[start:p]...), w, h, nil
		case m == 0x00:
			return nil, 0, 0, broken
		case m == 0x01 || (m >= 0xD0 && m <= 0xD7): // 長さを持たないマーカー（TEM・RST）
			out = append(out, b[start:p]...)
			continue
		}
		if p+2 > len(b) {
			return nil, 0, 0, broken
		}
		n := int(binary.BigEndian.Uint16(b[p:]))
		if n < 2 || p+n > len(b) {
			return nil, 0, 0, broken // 長さが本物より大きい・ヘッダーの途中で切れた
		}
		seg := b[start : p+n]
		if jpegIsSOF(m) && !sawSOF {
			if n < 7 {
				return nil, 0, 0, broken
			}
			h = int(binary.BigEndian.Uint16(b[p+3:]))
			w = int(binary.BigEndian.Uint16(b[p+5:]))
			sawSOF = true
		}
		p += n
		if !jpegDropped(m) {
			out = append(out, seg...)
		}
		if m != 0xDA {
			continue
		}
		// SOS：画像のデータ。次のマーカー（FF のあとが 00・RST・FF でないもの）の前までを、そのまま写す
		if !sawSOF {
			return nil, 0, 0, broken
		}
		sawSOS = true
		q := p
		for {
			i := bytes.IndexByte(b[q:], 0xFF)
			if i < 0 || q+i+1 >= len(b) {
				return nil, 0, 0, broken // データの途中で切れた（EOI がない）
			}
			q += i
			nb := b[q+1]
			if nb == 0x00 || (nb >= 0xD0 && nb <= 0xD7) {
				q += 2 // データの中の FF（00 で逃がしたもの）・区切り（RST）
				continue
			}
			if nb == 0xFF {
				q++ // 詰め物
				continue
			}
			break
		}
		out = append(out, b[p:q]...)
		p = q
	}
}

// ---------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------

var pngSignature = []byte("\x89PNG\r\n\x1a\n")

// pngDropped は、読み飛ばすチャンク（位置情報・文字の情報）。iCCP（ICC）・pHYs などは残す（D11）
var pngDropped = map[string]bool{"eXIf": true, "tEXt": true, "iTXt": true, "zTXt": true}

// stripPNG は、PNG のチャンクを順にたどり、読み飛ばすチャンクを除いて書き出す。
// 先頭は IHDR（13 バイト）、画像のデータ（IDAT）が 1 つ以上、IEND で終わる。チャンクの CRC が合わなければ壊れている。
// IEND のあとに続くバイトは書き出さない
func stripPNG(b []byte) (out []byte, w, h int, err error) {
	broken := photoBad(textPhotoBroken)
	out = make([]byte, 0, len(b))
	out = append(out, pngSignature...)
	p := len(pngSignature)
	first, sawIDAT := true, false
	for {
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
		if first {
			if typ != "IHDR" || n != 13 {
				return nil, 0, 0, broken
			}
			// PNG の縦横は 31 ビットまで。int に入れる前に上限で切る（32 ビットの環境でも桁あふれしない）
			ww, hh := binary.BigEndian.Uint32(data[0:]), binary.BigEndian.Uint32(data[4:])
			w, h = clampSide(ww), clampSide(hh)
			first = false
		}
		if typ == "IDAT" {
			sawIDAT = true
		}
		if !pngDropped[typ] {
			out = append(out, b[p:end]...)
		}
		p = int(end)
		if typ == "IEND" {
			if !sawIDAT {
				return nil, 0, 0, broken
			}
			return out, w, h, nil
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

// ---------------------------------------------------------------------------
// WebP
// ---------------------------------------------------------------------------

// webpDropped は、読み飛ばすチャンク（EXIF・XMP）。ICCP などは残す
var webpDropped = map[string]bool{"EXIF": true, "XMP ": true}

// VP8X の旗（D4：消したチャンクの旗を下ろす）
const (
	webpFlagEXIF = 0x08
	webpFlagXMP  = 0x04
)

// stripWebP は、RIFF のチャンクを順にたどり、EXIF・XMP を除いて書き出す（D3・D4）。
// RIFF の大きさ＋8 がファイルの長さと合わなければ「途中で切れた」。画像のチャンク（VP8・VP8L）がなければ壊れている。
// 縦横は、VP8X があればそのキャンバス、なければ画像のチャンクから読む。書き出しの RIFF の大きさは書き出した長さに直す
func stripWebP(b []byte) (out []byte, w, h int, err error) {
	broken := photoBad(textPhotoBroken)
	if int64(binary.LittleEndian.Uint32(b[4:8]))+8 != int64(len(b)) {
		return nil, 0, 0, broken
	}
	body := make([]byte, 0, len(b))
	body = append(body, "WEBP"...)
	p := 12
	vp8xAt := -1 // 書き出しの中の、VP8X の旗の位置（旗を下ろすため）
	sawImage, sawVP8X := false, false
	for p < len(b) {
		if p+8 > len(b) {
			return nil, 0, 0, broken
		}
		typ := string(b[p : p+4])
		n := int64(binary.LittleEndian.Uint32(b[p+4:]))
		end := int64(p) + 8 + n + n%2 // 奇数の長さのチャンクは、1 バイトの詰め物が付く
		if end > int64(len(b)) {
			return nil, 0, 0, broken
		}
		data := b[p+8 : p+8+int(n)]
		switch typ {
		case "VP8X":
			if p != 12 || len(data) < 10 {
				return nil, 0, 0, broken // VP8X は先頭のチャンクだけ
			}
			w = int(uint32(data[4])|uint32(data[5])<<8|uint32(data[6])<<16) + 1
			h = int(uint32(data[7])|uint32(data[8])<<8|uint32(data[9])<<16) + 1
			sawVP8X = true
			vp8xAt = len(body) + 8 // 「WEBP」のあとの、このチャンクの中身の先頭
		case "VP8 ":
			// フレームの印 3 バイト・開始符号 9D 01 2A・幅と高さ（下位 14 ビット）
			if len(data) < 10 || data[3] != 0x9D || data[4] != 0x01 || data[5] != 0x2A {
				return nil, 0, 0, broken
			}
			if !sawImage && !sawVP8X {
				w = int(binary.LittleEndian.Uint16(data[6:]) & 0x3FFF)
				h = int(binary.LittleEndian.Uint16(data[8:]) & 0x3FFF)
			}
			sawImage = true
		case "VP8L":
			// 印 0x2F・幅−1 と 高さ−1（14 ビットずつ）
			if len(data) < 5 || data[0] != 0x2F {
				return nil, 0, 0, broken
			}
			if !sawImage && !sawVP8X {
				bits := binary.LittleEndian.Uint32(data[1:])
				w = int(bits&0x3FFF) + 1
				h = int((bits>>14)&0x3FFF) + 1
			}
			sawImage = true
		}
		if !webpDropped[typ] {
			body = append(body, b[p:int(end)]...)
		}
		p = int(end)
	}
	if !sawImage {
		return nil, 0, 0, broken
	}
	if vp8xAt >= 0 {
		body[vp8xAt] &^= webpFlagEXIF | webpFlagXMP
	}
	out = make([]byte, 0, len(body)+8)
	out = append(out, "RIFF"...)
	out = binary.LittleEndian.AppendUint32(out, uint32(len(body)))
	return append(out, body...), w, h, nil
}

// photoSizeText は、413 の文（数は photoMaxFileBytes から作る）
func photoSizeText() string {
	return fmt.Sprintf("写真は %d MB までです。小さくしてから、もう一度選んでください", photoMaxFileBytes>>20)
}
