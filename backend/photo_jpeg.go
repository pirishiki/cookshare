package main

// 写真の受け取りの検査の JPEG の分（決まりの本体は docs/photo-design.md の 3 節の「残す部分の表」）。
// 残すのは jpegRules の行だけ。行ごとに「中身の形（長さ）」と「最大の個数」を持つ。表にないセグメントは落とす。
// 扱いは 3 つ：残す・黙って落とす（見た目に影響しない余分）・400（表示に関わる部分の違反）。

import (
	"bytes"
	"encoding/binary"
)

// photoVerdict は、1 つのセグメント・チャンクの扱い
type photoVerdict int

const (
	partKeep photoVerdict = iota // 残す（返す中身を書き出す）
	partDrop                     // 黙って落とす
	partBad                      // 400
)

// jpegRule は、残すセグメントの表の 1 行。
// name が同じ行は個数をまとめて数える（SOF の C0〜C2）。overDrop＝最大の個数を超えた分を、400 でなく落とす
type jpegRule struct {
	name     string
	max      int
	overDrop bool
	check    func(payload []byte) (kept []byte, v photoVerdict)
}

const (
	jfifBodyLen  = 14 // APP0 の JFIF 本体
	adobeBodyLen = 12 // APP14 の Adobe
	iccHeadLen   = 14 // APP2 の見出し `ICC_PROFILE\0`（12）＋番号（1）＋全部の個数（1）
)

var jpegSOFRule = jpegRule{name: "SOF", max: 1, check: jpegCheckSOF}

// jpegRules は、残す（書き出す）セグメントの表。**ここにないマーカーは落とす**
// （APP1〔EXIF・XMP〕・APP3〜APP13・APP15・COM・JPGn・DAC・DNL など）。SOF は C0・C1・C2 だけ（ほかの SOF は 400）。
// 最大の個数は、ふつうの JPEG（プログレッシブで 10 回ほどに分けた形）より十分に大きく、自由な内容を何個でも足せない数
var jpegRules = map[byte]jpegRule{
	0xE0: {name: "APP0", max: 1, overDrop: true, check: jpegCheckJFIF},
	0xE2: {name: "APP2", max: 255, check: jpegCheckICC}, // 番号の重なり・そろいは jpegICC が見る
	0xEE: {name: "APP14", max: 1, overDrop: true, check: jpegCheckAdobe},
	0xDB: {name: "DQT", max: 8, check: jpegCheckDQT},
	0xC4: {name: "DHT", max: 64, check: jpegCheckDHT},
	0xC0: jpegSOFRule,
	0xC1: jpegSOFRule,
	0xC2: jpegSOFRule,
	0xDA: {name: "SOS", max: 64, check: jpegCheckSOS},
	0xDD: {name: "DRI", max: 64, check: jpegCheckDRI},
}

// jpegCheckJFIF：`JFIF\0` の本体 14 バイトだけを残し、サムネイル（位置情報つきの画像が入りうる）は落として幅・高さを 0 に書き直す。
// JFXX など見出しのちがう物・14 バイトより短い物は落とす
func jpegCheckJFIF(p []byte) ([]byte, photoVerdict) {
	if len(p) < jfifBodyLen || !bytes.HasPrefix(p, []byte("JFIF\x00")) {
		return nil, partDrop
	}
	kept := append([]byte{}, p[:jfifBodyLen]...)
	kept[jfifBodyLen-2], kept[jfifBodyLen-1] = 0, 0
	return kept, partKeep
}

// jpegCheckAdobe：`Adobe` の 12 バイトだけを残す。見出しがちがう・短い物は落とす
func jpegCheckAdobe(p []byte) ([]byte, photoVerdict) {
	if len(p) < adobeBodyLen || !bytes.HasPrefix(p, []byte("Adobe")) {
		return nil, partDrop
	}
	return p[:adobeBodyLen], partKeep
}

// jpegCheckICC：ICC プロファイル（MPF など、ほかの用途の APP2 は落とす）。ここは見出しだけを見る（番号と大きさは jpegICC）
func jpegCheckICC(p []byte) ([]byte, photoVerdict) {
	if len(p) < iccHeadLen || !bytes.HasPrefix(p, []byte("ICC_PROFILE\x00")) {
		return nil, partDrop
	}
	return p, partKeep
}

// jpegCheckDQT：量子化表の並びとして、最後の 1 バイトまで読み切れること（後ろに自由な内容を残さない）。
// 1 セグメントに同じ番号の表は 1 回だけ（くり返しで内容を増やせない）
func jpegCheckDQT(p []byte) ([]byte, photoVerdict) {
	if len(p) == 0 {
		return nil, partBad
	}
	var seen [4]bool
	for i := 0; i < len(p); {
		precision, id := p[i]>>4, p[i]&0x0F
		if precision > 1 || id > 3 || seen[id] {
			return nil, partBad
		}
		seen[id] = true
		i += 1 + 64*(int(precision)+1)
		if i > len(p) {
			return nil, partBad
		}
	}
	return p, partKeep
}

// jpegCheckDHT：ハフマン表の並びとして読み切れること。1 つの表は「種類と番号 1 バイト＋個数 16 バイト＋記号（個数の合計。256 まで）」
func jpegCheckDHT(p []byte) ([]byte, photoVerdict) {
	if len(p) == 0 {
		return nil, partBad
	}
	var seen [2][4]bool
	for i := 0; i < len(p); {
		class, id := p[i]>>4, p[i]&0x0F
		if class > 1 || id > 3 || seen[class][id] || i+17 > len(p) {
			return nil, partBad
		}
		seen[class][id] = true
		symbols := 0
		for _, n := range p[i+1 : i+17] {
			symbols += int(n)
		}
		i += 17 + symbols
		if symbols > 256 || i > len(p) {
			return nil, partBad
		}
	}
	return p, partKeep
}

// jpegCheckSOF：精度 8・成分は 1・3・4 個・長さは成分の数で決まる。間引きの値は 1〜4、量子化表の番号は 0〜3
func jpegCheckSOF(p []byte) ([]byte, photoVerdict) {
	if len(p) < 6 || p[0] != 8 {
		return nil, partBad
	}
	n := int(p[5])
	if (n != 1 && n != 3 && n != 4) || len(p) != 6+3*n {
		return nil, partBad
	}
	var ids [256]bool
	for i := 6; i < len(p); i += 3 {
		if ids[p[i]] {
			return nil, partBad
		}
		ids[p[i]] = true
		hs, vs := p[i+1]>>4, p[i+1]&0x0F
		if hs < 1 || hs > 4 || vs < 1 || vs > 4 || p[i+2] > 3 {
			return nil, partBad
		}
	}
	return p, partKeep
}

// jpegCheckSOS：成分は 1〜4 個・長さは成分の数で決まる。成分は重ならず、表の番号は 0〜3。
// 最後の 3 バイトは仕様の範囲（開始と終わりの位置 0〜63・前と今の精度 0〜13）。SOF との突き合わせは jpegScanMatches
func jpegCheckSOS(p []byte) ([]byte, photoVerdict) {
	if len(p) < 1 || p[0] < 1 || p[0] > 4 || len(p) != 4+2*int(p[0]) {
		return nil, partBad
	}
	var ids [256]bool
	for i := 1; i < len(p)-3; i += 2 {
		if ids[p[i]] || p[i+1]>>4 > 3 || p[i+1]&0x0F > 3 {
			return nil, partBad
		}
		ids[p[i]] = true
	}
	tail := p[len(p)-3:]
	if tail[0] > 63 || tail[1] > 63 || tail[2]>>4 > 13 || tail[2]&0x0F > 13 {
		return nil, partBad
	}
	return p, partKeep
}

// jpegScanMatches は、部品どうしの決まり：SOS の成分が、全部 SOF にあること。
// 成分は SOS の中で重ならないので、これで「SOF より多い」形も止まる。sof・sos は、形の検査を通った中身
func jpegScanMatches(sof, sos []byte) bool {
	var declared [256]bool
	for i := 6; i < len(sof); i += 3 {
		declared[sof[i]] = true
	}
	for i := 1; i < len(sos)-3; i += 2 {
		if !declared[sos[i]] {
			return false
		}
	}
	return true
}

func jpegCheckDRI(p []byte) ([]byte, photoVerdict) {
	if len(p) != 2 {
		return nil, partBad
	}
	return p, partKeep
}

// jpegIsSOF は、SOF のマーカーか（C0〜CF のうち、DHT〔C4〕・JPG〔C8〕・DAC〔CC〕を除く）
func jpegIsSOF(m byte) bool { return m >= 0xC0 && m <= 0xCF && m != 0xC4 && m != 0xC8 && m != 0xCC }

// jpegICC は、分割した ICC の番号が 1〜全部の個数まで 1 つずつそろい、
// 全部をつないだ大きさが、1 番目に書かれた大きさと同じことを確かめる入れ物
type jpegICC struct {
	declared, size int64
	count          int
	seen           [256]bool
	n              int
}

func (c *jpegICC) add(payload []byte) bool {
	seq, count := int(payload[12]), int(payload[13])
	if count == 0 || seq < 1 || seq > count || (c.count != 0 && c.count != count) || c.seen[seq] {
		return false
	}
	c.count, c.seen[seq] = count, true
	c.n++
	body := payload[iccHeadLen:]
	c.size += int64(len(body))
	if seq == 1 {
		c.declared = iccDeclaredSize(body)
	}
	return true
}

// complete は、ICC がないか、番号がそろって大きさも合うか
func (c *jpegICC) complete() bool { return c.n == c.count && (c.n == 0 || c.size == c.declared) }

// jpegScanData は、SOS のあとの圧縮されたデータを、次のマーカーの前まで写す。詰め物の FF は写さない。
// next は次のマーカーの先頭の位置。EOI まで行かずにファイルが終われば ok=false
func jpegScanData(out, b []byte, p int) (written []byte, next int, ok bool) {
	from, q := p, p
	for {
		i := bytes.IndexByte(b[q:], 0xFF)
		if i < 0 || q+i+1 >= len(b) {
			return nil, 0, false
		}
		q += i
		switch nb := b[q+1]; {
		case nb == 0x00 || (nb >= 0xD0 && nb <= 0xD7):
			q += 2 // データの中の FF（00 で逃がしたもの）・区切り（RST）
		case nb == 0xFF:
			out = append(out, b[from:q]...) // 詰め物の 1 バイトを飛ばす
			q++
			from = q
		default:
			return append(out, b[from:q]...), q, true
		}
	}
}

// stripJPEG は、JPEG のセグメントを先頭から順にたどり、表（jpegRules）の行だけを書き出す。
// EOI（FFD9）で終わらなければ「途中で切れた」。EOI のあとに続くバイトは書き出さない。
// マーカーの前の詰め物の FF は 1 個にそろえ、スキャンの外の TEM・RST は落とす
func stripJPEG(b []byte) (out []byte, w, h int, err error) {
	broken := photoBad(textPhotoBroken)
	out = make([]byte, 0, len(b))
	out = append(out, b[0], b[1]) // SOI
	p := 2
	counts := map[string]int{}
	var icc jpegICC
	var adobeTransform byte
	var frame []byte // SOF の中身（SOS と突き合わせる）
	for {
		if p >= len(b) || b[p] != 0xFF {
			return nil, 0, 0, broken // マーカーのはずの所が、マーカーでない・ファイルの終わり（EOI がない）
		}
		for p < len(b) && b[p] == 0xFF {
			p++
		}
		if p >= len(b) {
			return nil, 0, 0, broken
		}
		m := b[p]
		p++
		switch {
		case m == 0xD9: // EOI
			if counts["SOF"] == 0 || counts["SOS"] == 0 || !icc.complete() {
				return nil, 0, 0, broken // 縦横（SOF）・画像のデータ（SOS）がない・分割した ICC が足りない
			}
			return append(out, 0xFF, m), w, h, nil
		case m == 0x00:
			return nil, 0, 0, broken
		case m == 0x01 || (m >= 0xD0 && m <= 0xD7): // 長さを持たないマーカー（TEM・RST）
			continue
		}
		if p+2 > len(b) {
			return nil, 0, 0, broken
		}
		n := int(binary.BigEndian.Uint16(b[p:]))
		if n < 2 || p+n > len(b) {
			return nil, 0, 0, broken // 長さが本物より大きい・ヘッダーの途中で切れた
		}
		payload := b[p+2 : p+n]
		p += n
		// EXIF（APP1）は表にないので落とすが、落とす前に向きを見る
		// 見出しは「Exif と 0」の 5 バイトまでを見る（6 バイト目が 0 でなくても、ブラウザは向きを読んで回転する）
		if m == 0xE1 && len(payload) >= 6 && string(payload[:5]) == "Exif\x00" && exifRotated(payload[6:]) {
			return nil, 0, 0, photoBad(textPhotoRotated)
		}
		rule, listed := jpegRules[m]
		if !listed {
			if jpegIsSOF(m) {
				return nil, 0, 0, broken // C0〜C2 以外の SOF（ブラウザが表示しない形）
			}
			continue
		}
		kept, verdict := rule.check(payload)
		if verdict == partBad {
			return nil, 0, 0, broken
		}
		if verdict == partDrop {
			continue
		}
		// APP14 の色の指定（transform）は、表示が後ろの値を使うことがある。ちがう値の 2 個目を落とすと色が黙って変わるので 400
		if rule.name == "APP14" {
			if t := kept[adobeBodyLen-1]; counts[rule.name] > 0 && t != adobeTransform {
				return nil, 0, 0, broken
			} else {
				adobeTransform = t
			}
		}
		if counts[rule.name] == rule.max {
			if rule.overDrop {
				continue
			}
			return nil, 0, 0, broken
		}
		counts[rule.name]++
		switch rule.name {
		case "APP2":
			if !icc.add(kept) {
				return nil, 0, 0, broken
			}
		case "SOF":
			frame = kept
			h = int(binary.BigEndian.Uint16(kept[1:]))
			w = int(binary.BigEndian.Uint16(kept[3:]))
		case "SOS":
			if frame == nil || !jpegScanMatches(frame, kept) {
				return nil, 0, 0, broken
			}
		}
		out = append(out, 0xFF, m)
		out = binary.BigEndian.AppendUint16(out, uint16(len(kept)+2))
		out = append(out, kept...)
		if m == 0xDA { // 画像のデータは、次のマーカーの前まで写す
			var ok bool
			if out, p, ok = jpegScanData(out, b, p); !ok {
				return nil, 0, 0, broken
			}
		}
	}
}
