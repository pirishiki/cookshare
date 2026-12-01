package main

// 写真の受け取りの検査の WebP の分（決まりの本体は docs/photo-design.md の 3 節の「残す部分の表」）。
// 残すのは webpRules の行だけ。行ごとに「最大の個数」と「置ける場所・中身の形」を持つ。表にないチャンクは落とす
// （EXIF・XMP・独自のチャンクなど）。表の行の違反は 400。
// 画像の外で表示が読み飛ばす形（VP8X のない ICCP・VP8L と一緒の ALPH など）は、自由な内容になるので通さない。

import "encoding/binary"

// VP8X の旗（消したチャンクの旗を下ろす）
const (
	webpFlagEXIF     = 0x08
	webpFlagXMP      = 0x04
	webpFlagAnim     = 0x02
	webpFlagICC      = 0x20
	webpFlagReserved = 0xC1
)

const vp8xLen = 10 // VP8X の本体（旗・予約 3 バイト・縦横）

// webpState は、先頭から順にたどる間に覚えておくこと
type webpState struct {
	sawVP8X, sawALPH, animated bool
	iccFlag                    bool   // VP8X の「色の情報あり」の印
	image                      string // 見た画像のチャンク（"VP8 " か "VP8L"。まだなら空）
	canvasW, canvasH           int
	imgW, imgH                 int
}

// webpRule は、残すチャンクの表の 1 行。check は、書き出す中身を返す
type webpRule struct {
	max   int
	check func(s *webpState, pos int, data []byte) (kept []byte, v photoVerdict)
}

// webpRules は、残す（書き出す）チャンクの表。**ここにないチャンクは落とす**。ANIM・ANMF（動く WebP）は、表に入れず 400 にする。
// VP8 と VP8L は、合わせて 1 個（webpCheckImage が見る）
var webpRules = map[string]webpRule{
	"VP8X": {max: 1, check: webpCheckVP8X},
	"ICCP": {max: 1, check: webpCheckICCP},
	"ALPH": {max: 1, check: webpCheckALPH},
	"VP8 ": {max: 1, check: webpCheckImage("VP8 ")},
	"VP8L": {max: 1, check: webpCheckImage("VP8L")},
}

// webpCheckVP8X：先頭のチャンクだけ。10 バイトに切り詰め、予約バイトと予約の旗は 0 にする
func webpCheckVP8X(s *webpState, pos int, d []byte) ([]byte, photoVerdict) {
	if pos != 12 || len(d) < vp8xLen {
		return nil, partBad
	}
	s.sawVP8X = true
	s.iccFlag = d[0]&webpFlagICC != 0
	s.canvasW, s.canvasH = webpLE24(d[4:])+1, webpLE24(d[7:])+1
	s.animated = s.animated || d[0]&webpFlagAnim != 0
	head := append([]byte{}, d[:vp8xLen]...)
	head[0] &^= webpFlagReserved | webpFlagEXIF | webpFlagXMP // EXIF・XMP は落とすので、旗も下ろす
	head[1], head[2], head[3] = 0, 0, 0
	return head, partKeep
}

// webpCheckICCP：VP8X があって色の情報の印が立ち、画像・ALPH より前。書かれた大きさと実際の大きさが同じ
func webpCheckICCP(s *webpState, _ int, d []byte) ([]byte, photoVerdict) {
	if !s.sawVP8X || !s.iccFlag || s.sawALPH || s.image != "" || iccDeclaredSize(d) != int64(len(d)) {
		return nil, partBad
	}
	return d, partKeep
}

// webpCheckALPH：VP8X があり、画像より前（VP8L と一緒の形は webpCheckImage が断る）
func webpCheckALPH(s *webpState, _ int, d []byte) ([]byte, photoVerdict) {
	if !s.sawVP8X || s.image != "" {
		return nil, partBad
	}
	s.sawALPH = true
	return d, partKeep
}

// webpCheckImage：画像は VP8・VP8L 合わせて 1 個。ALPH は VP8 と一緒のときだけ
func webpCheckImage(typ string) func(*webpState, int, []byte) ([]byte, photoVerdict) {
	return func(s *webpState, _ int, d []byte) ([]byte, photoVerdict) {
		w, h, ok := webpImageDims(typ, d)
		if !ok || s.image != "" || (typ == "VP8L" && s.sawALPH) {
			return nil, partBad
		}
		s.image, s.imgW, s.imgH = typ, w, h
		return d, partKeep
	}
}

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

// appendWebPChunk は、チャンク（種類・大きさ・中身・奇数のときの詰め物 0）を書き足す
func appendWebPChunk(dst []byte, typ string, data []byte) []byte {
	dst = append(dst, typ...)
	dst = binary.LittleEndian.AppendUint32(dst, uint32(len(data)))
	dst = append(dst, data...)
	if len(data)%2 == 1 {
		dst = append(dst, 0)
	}
	return dst
}

// stripWebP は、RIFF のチャンクを順にたどり、表（webpRules）の行だけを書き直して書き出す。
// RIFF の大きさ＋8 がファイルの長さと合わなければ「途中で切れた」。画像のチャンク（VP8・VP8L）がなければ壊れている。
// 縦横は、VP8X のキャンバスと中の画像の両方の大きいほうで返す（VP8X だけ小さく書いて、中の画像を大きくする形を通さない）。
// 動かない WebP で、VP8X のキャンバスと中の画像の縦横が食いちがうものは壊れている（400）。
// 書き出しの RIFF の大きさは書き出した長さに直し、詰め物の 1 バイトはいつも 0 にする
func stripWebP(b []byte) (out []byte, w, h int, err error) {
	broken := photoBad(textPhotoBroken)
	if int64(binary.LittleEndian.Uint32(b[4:8]))+8 != int64(len(b)) {
		return nil, 0, 0, broken
	}
	body := make([]byte, 0, len(b))
	body = append(body, "WEBP"...)
	var s webpState
	counts := map[string]int{}
	for p := 12; p < len(b); {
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
		if typ == "ANIM" || typ == "ANMF" {
			return nil, 0, 0, broken // 動く WebP は 400（中身は読まない・書き出さない）
		}
		if typ == "EXIF" && exifRotated(data) { // 落とす前に向きを見る
			return nil, 0, 0, photoBad(textPhotoRotated)
		}
		if rule, listed := webpRules[typ]; listed {
			if counts[typ] == rule.max {
				return nil, 0, 0, broken
			}
			counts[typ]++
			kept, verdict := rule.check(&s, p, data)
			if verdict == partBad {
				return nil, 0, 0, broken
			}
			if verdict == partKeep {
				body = appendWebPChunk(body, typ, kept)
			}
		}
		p = int(end)
	}
	// 画像がない・動く旗が立っている（旗だけを下ろして通す案は取らない：旗と画像がちがう WebP は、表示が壊れうる）
	if s.image == "" || s.animated {
		return nil, 0, 0, broken
	}
	w, h = max(s.canvasW, s.imgW), max(s.canvasH, s.imgH)
	if s.sawVP8X && (s.canvasW != s.imgW || s.canvasH != s.imgH) && photoSizeOK(w, h) {
		return nil, 0, 0, broken // 範囲の中なのに食いちがう（範囲の外なら、縦横の検査が断る）
	}
	out = make([]byte, 0, len(body)+8)
	out = append(out, "RIFF"...)
	out = binary.LittleEndian.AppendUint32(out, uint32(len(body)))
	return append(out, body...), w, h, nil
}
