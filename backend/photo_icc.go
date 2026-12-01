package main

// 色の情報（ICC）の長さの確認（JPEG の APP2・PNG の iCCP・WebP の ICCP で共通。決まりの本体は docs/photo-design.md の 3 節「残す部分の表」）。
// 色の情報は、先頭の 4 バイトに全体の大きさを持つ。実際の大きさと同じでなければ 400（後ろに自由な内容を足せないように）。
// 中身（大きさの中）は見ない。

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"io"
)

// maxICCBytes は、PNG の圧縮された色の情報を開くときの上限（小さなファイルが大きく広がる形を、開き切る前に止める）
const maxICCBytes = 4 << 20

// iccDeclaredSize は、色の情報の先頭に書かれた全体の大きさ（4 バイトに足りなければ -1）
func iccDeclaredSize(head []byte) int64 {
	if len(head) < 4 {
		return -1
	}
	return int64(binary.BigEndian.Uint32(head))
}

// pngCheckICCP：「名前（1〜79 バイト）・0・圧縮の方式 0・zlib」。開いた中身が、書かれた大きさちょうどで、
// zlib の後ろにバイトがないこと
func pngCheckICCP(_ *pngState, d []byte) photoVerdict {
	end := bytes.IndexByte(d, 0)
	if end < 1 || end > 79 || end+2 > len(d) || d[end+1] != 0 {
		return partBad
	}
	rest := bytes.NewReader(d[end+2:]) // 1 バイトずつ読めるので、zlib は自分の終わりより先を読まない
	z, err := zlib.NewReader(rest)
	if err != nil {
		return partBad
	}
	profile, err := io.ReadAll(io.LimitReader(z, maxICCBytes+1))
	if err != nil || len(profile) > maxICCBytes || rest.Len() != 0 || iccDeclaredSize(profile) != int64(len(profile)) {
		return partBad
	}
	return partKeep
}
