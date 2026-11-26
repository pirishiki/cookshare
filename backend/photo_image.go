package main

// 写真の受け取りの検査（3-5。決まりの本体は docs/photo-design.md の 3 節「受け取りの検査」「メタ情報の消去」）。
// ここは純粋な関数だけ（HTTP・DB・置き場に触らない）。画像は作り直さず（デコードしない）、
// ヘッダー（縦横）を読み、許可リスト（画像に必要な物だけ）の外のセグメント・チャンクを落としたバイト列を書き出す。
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

// cleanPhoto は、検査を通った写真（許可リストの外のメタ情報を落として書き出したもの）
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

// inspectPhoto は、形式を決め、壊れていないか・縦横を確かめ、許可リストの外のメタ情報を落としたバイト列を返す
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
	if !photoSizeOK(w, h) {
		return cleanPhoto{}, photoBad(textPhotoSize)
	}
	return cleanPhoto{kind: kind, data: out, width: w, height: h}, nil
}

// photoSizeOK は、縦横が範囲の中か（幅・高さが 1 以上 photoMaxSide 以下、かつ 幅×高さが photoMaxPixels 以下）
func photoSizeOK(w, h int) bool {
	return w >= 1 && h >= 1 && w <= photoMaxSide && h <= photoMaxSide && int64(w)*int64(h) <= photoMaxPixels
}

// ---------------------------------------------------------------------------
// JPEG
// ---------------------------------------------------------------------------

// jpegKept は、残す（書き出す）セグメント。**許可リスト**（画像に必要な物だけを通す。P4・P20）：
// APP0（JFIF）・APP2（ICC）・APP14（Adobe の色の印）・DQT・SOF*・DHT・DAC・SOS・DRI・DNL。
// APP0・APP2・APP14 は、マーカーの種類だけでなく**中身の見出し**も見る（APP0 は `JFIF\0`・APP2 は `ICC_PROFILE\0`・APP14 は `Adobe`。
// 見出しがちがう・ない物は落とす：JFXX〔埋め込みサムネイルに位置情報つき JPEG が入りうる〕・MPF など）。
// ほかは全部落とす：APP1（EXIF・XMP）・APP3〜APP13・APP15・COM（コメント）・JPGn など、中に何が入るか分からない物。
// 長さを持たないマーカー（TEM・RST）と EOI は、stripJPEG が先に扱う
// APP0（JFIF）と APP14（Adobe）は、既知の長さだけ通す（許可した物も、既知の長さの後ろの自由な内容を残さない。VP8X の切り詰めと同じ形）：
// APP0 は JFIF 本体の 14 バイト（`JFIF\0`・版 2・単位 1・密度 4・サムネイルの幅 tx と高さ ty）だけを残し、サムネイル（tx×ty）は落として tx・ty を 0 に書き直す。
// APP14 は 12 バイト（`Adobe`・版 2・flags0 2・flags1 2・transform 1）だけを残す。どちらも、それより短い物は落とす。
// APP2（ICC）は長さが決まっていない（プロファイル本体）ので、見出しだけを見る。
// 返す payload が、書き出す中身（書き出すときに長さの 2 バイトを付け直す）
func jpegKept(marker byte, payload []byte) (kept []byte, ok bool) {
	switch marker {
	case 0xE0: // APP0：JFIF だけ（JFXX は落とす。埋め込みサムネイルに、位置情報つきの JPEG が入りうる）
		if len(payload) < jfifBodyLen || !bytes.HasPrefix(payload, []byte("JFIF\x00")) {
			return nil, false
		}
		kept = append([]byte{}, payload[:jfifBodyLen]...)
		kept[jfifBodyLen-2], kept[jfifBodyLen-1] = 0, 0 // サムネイルの幅・高さ（サムネイルは落とすので 0）
		return kept, true
	case 0xE2: // APP2：ICC プロファイルだけ（MPF など、ほかの用途の APP2 は落とす）
		return payload, bytes.HasPrefix(payload, []byte("ICC_PROFILE\x00"))
	case 0xEE: // APP14：Adobe の色の印だけ
		if len(payload) < adobeBodyLen || !bytes.HasPrefix(payload, []byte("Adobe")) {
			return nil, false
		}
		return payload[:adobeBodyLen], true
	case 0xDB, 0xC4, 0xCC, 0xDA, 0xDD, 0xDC: // DQT・DHT・DAC・SOS・DRI・DNL
		return payload, true
	}
	return payload, jpegIsSOF(marker)
}

const (
	jfifBodyLen  = 14 // APP0 の JFIF 本体
	adobeBodyLen = 12 // APP14 の Adobe
)

// jpegIsSOF は、縦横を持つ SOF のマーカーか（C0〜CF のうち、DHT〔C4〕・JPG〔C8〕・DAC〔CC〕を除く）
func jpegIsSOF(m byte) bool { return m >= 0xC0 && m <= 0xCF && m != 0xC4 && m != 0xC8 && m != 0xCC }

// stripJPEG は、JPEG のセグメントを先頭から順にたどり、許可リスト（jpegKept）の外のセグメントを除いて書き出す。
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
		if kept, ok := jpegKept(m, seg[len(seg)-n+2:]); ok { // 長さの 2 バイトのあとの中身（見出しと長さを見る）
			out = append(out, seg[:len(seg)-n]...) // 詰め物の FF とマーカー
			out = binary.BigEndian.AppendUint16(out, uint16(len(kept)+2))
			out = append(out, kept...)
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

// pngKept は、残す（書き出す）チャンク。**許可リスト**（画像に必要な物だけを通す。P4・P20）：
// IHDR・PLTE・IDAT・IEND・tRNS・gAMA・cHRM・sRGB・iCCP・pHYs・sBIT・bKGD・hIST・cICP（色の情報）・
// acTL・fcTL・fdAT（動く PNG の画像のデータ。落とすと動きが黙って消える）。
// ほかは全部落とす：eXIf・tEXt・iTXt・zTXt・tIME・独自の補助チャンクなど、中に何が入るか分からない物
var pngKept = map[string]bool{
	"IHDR": true, "PLTE": true, "IDAT": true, "IEND": true, "tRNS": true, "gAMA": true, "cHRM": true, "sRGB": true, "iCCP": true,
	"pHYs": true, "sBIT": true, "bKGD": true, "hIST": true, "cICP": true, "acTL": true, "fcTL": true, "fdAT": true,
}

// stripPNG は、PNG のチャンクを順にたどり、許可リスト（pngKept）の外のチャンクを除いて書き出す。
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
		if pngKept[typ] {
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

// webpKept は、残す（書き出す）チャンク。**許可リスト**（画像に必要な物だけを通す。P4・P20）：
// VP8X・VP8・VP8L・ALPH・ICCP・ANIM。ほかは全部落とす：EXIF・XMP・独自のチャンクなど、中に何が入るか分からない物。
// VP8X は 10 バイトに切り詰め、予約を 0 にして書く（stripWebP）。ANIM・ANMF（動く WebP）が付いた WebP は、そもそも 400 なので、書き出しに出ない
var webpKept = map[string]bool{"VP8X": true, "VP8 ": true, "VP8L": true, "ALPH": true, "ICCP": true, "ANIM": true}

// VP8X の旗（D4：消したチャンクの旗を下ろす）
const (
	webpFlagEXIF = 0x08
	webpFlagXMP  = 0x04
	webpFlagAnim = 0x02
)

// webpImageDims は、画像のチャンク（VP8・VP8L）の中身から縦横を読む（印がおかしい・短いときは ok=false）
func webpImageDims(typ string, data []byte) (w, h int, ok bool) {
	switch typ {
	case "VP8 ":
		// フレームの印 3 バイト・開始符号 9D 01 2A・幅と高さ（下位 14 ビット）
		if len(data) < 10 || data[3] != 0x9D || data[4] != 0x01 || data[5] != 0x2A {
			return 0, 0, false
		}
		return int(binary.LittleEndian.Uint16(data[6:]) & 0x3FFF), int(binary.LittleEndian.Uint16(data[8:]) & 0x3FFF), true
	case "VP8L":
		// 印 0x2F・幅−1 と 高さ−1（14 ビットずつ）
		if len(data) < 5 || data[0] != 0x2F {
			return 0, 0, false
		}
		bits := binary.LittleEndian.Uint32(data[1:])
		return int(bits&0x3FFF) + 1, int((bits>>14)&0x3FFF) + 1, true
	}
	return 0, 0, false
}

// webpLE24 は、3 バイトの小さい順の数
func webpLE24(b []byte) int { return int(uint32(b[0]) | uint32(b[1])<<8 | uint32(b[2])<<16) }

// appendWebPChunk は、チャンク（種類・大きさ・中身・奇数のときの詰め物）を書き足す
func appendWebPChunk(dst []byte, typ string, data []byte) []byte {
	dst = append(dst, typ...)
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(data)))
	dst = append(dst, data...)
	if len(data)%2 == 1 {
		dst = append(dst, 0)
	}
	return dst
}

// stripWebP は、RIFF のチャンクを順にたどり、許可リスト（webpKept）の外を除いて書き出す（D3・D4。P4・P20）。
// RIFF の大きさ＋8 がファイルの長さと合わなければ「途中で切れた」。画像のチャンク（VP8・VP8L）がなければ壊れている。
// 縦横は、VP8X のキャンバスと、中の画像（VP8・VP8L）の両方の大きいほうで返す（VP8X だけ小さく書いて、中の画像を大きくする形を通さない）。
// 動かない WebP で、VP8X のキャンバスと中の画像の縦横が食いちがうものは壊れている（400）。
// 書き出しの RIFF の大きさは書き出した長さに直す
func stripWebP(b []byte) (out []byte, w, h int, err error) {
	broken := photoBad(textPhotoBroken)
	if int64(binary.LittleEndian.Uint32(b[4:8]))+8 != int64(len(b)) {
		return nil, 0, 0, broken
	}
	body := make([]byte, 0, len(b))
	body = append(body, "WEBP"...)
	p := 12
	vp8xAt := -1 // 書き出しの中の、VP8X の旗の位置（旗を下ろすため）
	sawImage, sawVP8X, animated := false, false, false
	// 画像（VP8・VP8L 合わせて）・ALPH・ICCP は 1 個だけ（2 個以上は 400。2 個目に自由な内容を持たせない。許可した物も既知の形だけ通す）。
	// VP8X は先頭にだけ置けるので、2 個目は上の「先頭のチャンクだけ」で 400 になる
	images, alphs, iccs := 0, 0, 0
	canvasW, canvasH, imgW, imgH := 0, 0, 0, 0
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
			canvasW, canvasH = webpLE24(data[4:])+1, webpLE24(data[7:])+1
			animated = data[0]&webpFlagAnim != 0
			sawVP8X = true
			vp8xAt = len(body) + 8 // 「WEBP」のあとの、このチャンクの中身の先頭
			// 10 バイト（旗・予約 3 バイト・縦横）に切り詰めて書き出す。予約バイトと予約の旗（0xC1）は 0 にする
			// （10 バイトより後ろ・予約に入れた自由な内容を残さない）
			head := append([]byte{}, data[:10]...)
			head[0] &^= 0xC1
			head[1], head[2], head[3] = 0, 0, 0
			body = appendWebPChunk(body, typ, head)
			p = int(end)
			continue
		case "VP8 ", "VP8L":
			fw, fh, ok := webpImageDims(typ, data)
			if !ok {
				return nil, 0, 0, broken
			}
			imgW, imgH = max(imgW, fw), max(imgH, fh)
			sawImage = true
			if images++; images > 1 {
				return nil, 0, 0, broken
			}
		case "ALPH": // ALPH だけで画像（VP8）がない形は、画像なしで 400
			if alphs++; alphs > 1 {
				return nil, 0, 0, broken
			}
		case "ICCP":
			if iccs++; iccs > 1 {
				return nil, 0, 0, broken
			}
		case "ANIM":
			animated = true
		case "ANMF":
			// 動く WebP は 400（P20）：最上位に画像があれば animated で、なければ画像なしで、どちらも 400 になる。中身は読まない・書き出さない
			animated = true
		}
		if webpKept[typ] {
			body = append(body, b[p:int(end)]...)
		}
		p = int(end)
	}
	if !sawImage {
		return nil, 0, 0, broken
	}
	// 動く WebP（VP8X の旗・ANIM・ANMF のどれか）で、最上位にも画像がある形は 400（P20「動く WebP は 400」）。旗だけが立つ形も同じ
	// （旗を下ろして通す案は取らない：旗と画像がちがう WebP は、ブラウザで表示が壊れうる）
	if animated && sawImage {
		return nil, 0, 0, broken
	}
	w, h = max(canvasW, imgW), max(canvasH, imgH)
	if sawVP8X && !animated && (canvasW != imgW || canvasH != imgH) && photoSizeOK(w, h) {
		return nil, 0, 0, broken // 範囲の中なのに、キャンバスと中の画像の縦横が食いちがう（範囲の外なら、縦横の検査が断る）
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
