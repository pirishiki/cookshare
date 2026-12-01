package main

// 写真の受け取りの検査（3-5。決まりの本体は docs/photo-design.md の 3 節「受け取りの検査」「メタ情報の消去」）。
// ここは純粋な関数だけ（HTTP・DB・置き場に触らない）。画像は作り直さず（デコードしない）、
// ヘッダー（縦横）を読み、許可リスト（画像に必要な物だけ）の外のセグメント・チャンクを落としたバイト列を書き出す。
//   - 形式は先頭のバイトで決める（拡張子・Content-Type は見ない）。どれでもなければ photoUnsupported（415）
//   - 壊れた・途中で切れた・画像のデータがない・縦横が範囲の外は photoBad（400 fields.file）

import (
	"bytes"
	"errors"
	"fmt"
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

// photoSizeText は、413 の文（数は photoMaxFileBytes から作る）
func photoSizeText() string {
	return fmt.Sprintf("写真は %d MB までです。小さくしてから、もう一度選んでください", photoMaxFileBytes>>20)
}
