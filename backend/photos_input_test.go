package main

// 3-5 写真（サーバー）の落ちるテスト その 1：受け取りの検査と、メタ情報の消去と、判定の順。
// 決まりの本体は docs/photo-design.md の 3 節（受け取りの検査・メタ情報の消去・判定の順）。
// 名前の約束・決めたこと（D1〜D12）は photos_helpers_test.go の先頭。
// 「ない」を確かめる所（断る）には、同じ道具で「ある」の対（通る入力）を付けている。

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"net/http/httptest"
	"strings"
	"testing"
)

// ---------------------------------------------------------------------------
// 1. 大きさ（413）
// ---------------------------------------------------------------------------

func TestPhotos_Size_Boundaries(t *testing.T) {
	e := newPhEnv(t)
	exact := phPadJPEG(phJPEG(32, 32), phMaxFile)
	over := phPadJPEG(phJPEG(32, 32), phMaxFile+1)

	t.Run("ちょうど 2 MB は通る（Content-Length あり）", func(t *testing.T) {
		rec := e.putImg(e.o.access, e.r, nextKey(), exact)
		assertStatus(t, rec, 201)
		phPhoto(t, rec)
		if len(e.objects(t)) != 1 {
			t.Errorf("置き場の物 = %d 個、期待 1", len(e.objects(t)))
		}
	})
	t.Run("ちょうど 2 MB は通る（Content-Length なし）", func(t *testing.T) {
		e := newPhEnv(t)
		rq := phReqOf(phAuto(exact))
		rq.cl = -1
		assertStatus(t, e.raw("PUT", e.r, e.o.access, nextKey(), rq), 201)
	})
	t.Run("+1 バイトは 413（Content-Length あり）", func(t *testing.T) {
		e := newPhEnv(t)
		before := e.state(t)
		rec := e.putImg(e.o.access, e.r, nextKey(), over)
		phAssertErr(t, rec, 413, phCodeTooLarge)
		e.assertSame(t, "413", before)
	})
	t.Run("+1 バイトは 413（Content-Length なし）", func(t *testing.T) {
		e := newPhEnv(t)
		before := e.state(t)
		rq := phReqOf(phAuto(over))
		rq.cl = -1
		phAssertErr(t, e.raw("PUT", e.r, e.o.access, nextKey(), rq), 413, phCodeTooLarge)
		e.assertSame(t, "413", before)
	})
	t.Run("ずっと大きい（3 MB）も 413", func(t *testing.T) {
		e := newPhEnv(t)
		big := phPadJPEG(phJPEG(32, 32), 3*phMaxFile)
		phAssertErr(t, e.putImg(e.o.access, e.r, nextKey(), big), 413, phCodeTooLarge)
	})
	t.Run("Content-Length が巨大なら、本文を 1 バイトも読まずに断る", func(t *testing.T) {
		e := newPhEnv(t)
		before := e.state(t)
		end := &phEndless{}
		rec := e.raw("PUT", e.r, e.o.access, nextKey(), phReq{body: end, ctype: "multipart/form-data; boundary=xx", cl: 1 << 40})
		phAssertErr(t, rec, 413, phCodeTooLarge)
		if n := end.read.Load(); n != 0 {
			t.Errorf("本文を %d バイト読んだ（Content-Length で断るなら 0）", n)
		}
		e.assertSame(t, "413（巨大な Content-Length）", before)
	})
	t.Run("Content-Length がなく終わらない本文は、2 MB 強で読むのをやめる（読み切ってから断らない）", func(t *testing.T) {
		e := newPhEnv(t)
		before := e.state(t)
		head := []byte("--xx\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n\xff\xd8\xff")
		end := &phEndless{prefix: head}
		rec := e.raw("PUT", e.r, e.o.access, nextKey(), phReq{body: end, ctype: "multipart/form-data; boundary=xx", cl: -1})
		phAssertErr(t, rec, 413, phCodeTooLarge)
		if n := end.read.Load(); n > phMaxFile+1<<20 {
			t.Errorf("本文を %d バイト読んだ（2 MB + 1 MB 以内で止めるはず）", n)
		}
		e.assertSame(t, "413（終わらない本文）", before)
	})
	t.Run("413 は形式（415）より先", func(t *testing.T) {
		e := newPhEnv(t)
		gif := append([]byte("GIF89a"), make([]byte, phMaxFile+10)...)
		phAssertErr(t, e.put(e.o.access, e.r, nextKey(), phFile("a.gif", "image/gif", gif)), 413, phCodeTooLarge)
	})
}

// ---------------------------------------------------------------------------
// 2. 受け取り：欄・形式（400／415）
// ---------------------------------------------------------------------------

func TestPhotos_Input_Rejected(t *testing.T) {
	jpg := phJPEG(16, 16)
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
	heic := append([]byte{0, 0, 0, 0x18}, []byte("ftypheic\x00\x00\x00\x00mif1heic")...)
	gif := append([]byte("GIF89a\x01\x00\x01\x00"), make([]byte, 20)...)
	cases := []struct {
		name   string
		rq     func() phReq
		status int
		code   string
		file   bool   // fields.file が付く
		detail string // 決まった文言（空なら「何か入っている」だけ）
	}{
		{"空のファイル", func() phReq { return phReqOf(phFile("a.jpg", "image/jpeg", nil)) }, 400, phCodeInvalid, true, ""},
		{"file が 0 個（ほかの欄だけ）", func() phReq { return phReqOf(phPart{"note", "", "", []byte("hi")}) }, 400, phCodeInvalid, true, ""},
		{"file が 2 個", func() phReq { return phReqOf(phAuto(jpg), phAuto(jpg)) }, 400, phCodeInvalid, true, ""},
		{"欄の名前が file でない", func() phReq { return phReqOf(phPart{"image", "a.jpg", "image/jpeg", jpg}) }, 400, phCodeInvalid, true, ""},
		{"multipart でない本文", func() phReq {
			return phReq{body: strings.NewReader(`{"file":"x"}`), ctype: "application/json", cl: 12}
		}, 400, phCodeInvalid, true, ""},
		{"GIF89a", func() phReq { return phReqOf(phFile("a.gif", "image/gif", gif)) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"GIF87a", func() phReq { return phReqOf(phFile("a.gif", "image/gif", append([]byte("GIF87a"), gif[6:]...))) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"SVG（名前は .svg）", func() phReq { return phReqOf(phFile("a.svg", "image/svg+xml", svg)) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"SVG（名前を .png・種類を image/png に変えて）", func() phReq { return phReqOf(phFile("a.png", "image/png", svg)) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"SVG（xml の宣言つき）", func() phReq {
			return phReqOf(phFile("a.jpg", "image/jpeg", append([]byte("<?xml version=\"1.0\"?>\n"), svg...)))
		}, 415, phCodeUnsupported, false, phMsgFormat},
		{"HEIC", func() phReq { return phReqOf(phFile("a.heic", "image/heic", heic)) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"HEIC（名前を .jpg に変えて）", func() phReq { return phReqOf(phFile("a.jpg", "image/jpeg", heic)) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"拡張子だけ偽装：GIF を .jpg・image/jpeg で", func() phReq { return phReqOf(phFile("a.jpg", "image/jpeg", gif)) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"PDF", func() phReq { return phReqOf(phFile("a.pdf", "application/pdf", []byte("%PDF-1.4\n"))) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"BMP", func() phReq { return phReqOf(phFile("a.bmp", "image/bmp", []byte("BM\x00\x00\x00\x00\x00\x00"))) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"ただの文字", func() phReq { return phReqOf(phFile("a.jpg", "image/jpeg", []byte("hello, this is not a photo"))) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"1 バイトだけ", func() phReq { return phReqOf(phFile("a.jpg", "image/jpeg", []byte{0xFF})) }, 415, phCodeUnsupported, false, phMsgFormat},
		{"RIFF だが WebP でない（WAVE）", func() phReq {
			return phReqOf(phFile("a.webp", "image/webp", append([]byte("RIFF\x24\x00\x00\x00WAVEfmt "), make([]byte, 28)...)))
		}, 415, phCodeUnsupported, false, phMsgFormat},
		{"RIFF だが WebP でない（AVI）", func() phReq {
			return phReqOf(phFile("a.webp", "image/webp", append([]byte("RIFF\x24\x00\x00\x00AVI LIST"), make([]byte, 28)...)))
		}, 415, phCodeUnsupported, false, phMsgFormat},
	}
	e := newPhEnv(t)
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			before := e.state(t)
			rec := e.raw("PUT", e.r, e.o.access, nextKey(), c.rq())
			fields := phAssertErr(t, rec, c.status, c.code)
			if c.file && fields["file"] == "" {
				t.Errorf("fields.file がない: %s", rec.Body.String())
			}
			if c.detail != "" {
				if got := decodeMap(t, rec)["detail"]; got != c.detail {
					t.Errorf("detail = %v、期待 %q", got, c.detail)
				}
			}
			e.assertSame(t, c.name, before)
		})
	}
}

// 「ある」の対：名前・Content-Type が嘘でも、中身が JPEG／PNG／WebP なら通り、キーの拡張子は中身で決まる
func TestPhotos_Input_ContentDecidesNotNameOrType(t *testing.T) {
	cases := []struct {
		name, fname, ctype, ext, wantType string
		data                              []byte
	}{
		{"JPEG を .gif・image/gif で", "a.gif", "image/gif", "jpg", "image/jpeg", phJPEG(16, 16)},
		{"PNG を .jpg・image/jpeg で", "a.jpg", "image/jpeg", "png", "image/png", phPNGReal(16, 16)},
		{"WebP を .png・種類なしで", "a.png", "", "webp", "image/webp", phWebPBuild(phVP8L(16, 16))},
		{"JPEG を名前なしの種類 octet-stream で", "x", "application/octet-stream", "jpg", "image/jpeg", phJPEG(16, 16)},
		{"WebP（非可逆 VP8）", "a.webp", "image/webp", "webp", "image/webp", phWebPBuild(phVP8(16, 16))},
		{"WebP（拡張 VP8X のみ・メタなし）", "a.webp", "image/webp", "webp", "image/webp", phWebPBuild(phVP8X(0, 16, 16), phVP8L(16, 16))},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			rec := e.put(e.o.access, e.r, nextKey(), phFile(c.fname, c.ctype, c.data))
			assertStatus(t, rec, 201)
			phPhoto(t, rec)
			r, ok := e.row(t, e.r)
			if !ok || !strings.HasSuffix(r.key, "."+c.ext) || r.ctype != c.wantType {
				t.Errorf("行 = %+v、期待 キーの拡張子 .%s・content_type %s", r, c.ext, c.wantType)
			}
		})
	}
}

// ---------------------------------------------------------------------------
// 3. 縦横（ヘッダーだけ読む）・壊れたヘッダー・途中で切れた
// ---------------------------------------------------------------------------

func TestPhotos_Dimensions(t *testing.T) {
	type dim struct {
		name string
		data []byte
		w, h int
		ok   bool
	}
	cases := []dim{
		// 通る（境目の内側）：4096 以下、かつ 1,600 万画素以下（4096×3906＝15,998,976・4000×4000＝16,000,000）
		{"PNG 4096×3906", phFakePNG(4096, 3906), 4096, 3906, true},
		{"PNG 4000×4000（ちょうど 1,600 万画素）", phFakePNG(4000, 4000), 4000, 4000, true},
		{"PNG 4096×1", phFakePNG(4096, 1), 4096, 1, true},
		{"PNG 1×4096", phFakePNG(1, 4096), 1, 4096, true},
		{"PNG 1×1", phFakePNG(1, 1), 1, 1, true},
		{"JPEG 4096×3906", phFakeJPEG(4096, 3906), 4096, 3906, true},
		{"JPEG 4000×4000", phFakeJPEG(4000, 4000), 4000, 4000, true},
		{"WebP（可逆）4096×3906", phWebPBuild(phVP8L(4096, 3906)), 4096, 3906, true},
		{"WebP（非可逆）4000×4000", phWebPBuild(phVP8(4000, 4000)), 4000, 4000, true},
		{"WebP（拡張 VP8X のキャンバス）4000×4000", phWebPBuild(phVP8X(0, 4000, 4000), phVP8L(4000, 4000)), 4000, 4000, true},
		// 断る（境目の外側。どれも小さなファイル）
		{"PNG 4097×1", phFakePNG(4097, 1), 0, 0, false},
		{"PNG 1×4097", phFakePNG(1, 4097), 0, 0, false},
		{"PNG 4000×4001（1,600 万画素を 4000 超える）", phFakePNG(4000, 4001), 0, 0, false},
		{"PNG 4096×4096（画素数が多すぎる）", phFakePNG(4096, 4096), 0, 0, false},
		{"PNG 幅 0", phFakePNG(0, 10), 0, 0, false},
		{"PNG 高さ 0", phFakePNG(10, 0), 0, 0, false},
		{"PNG 巨大（2,147,483,647×2,147,483,647）", phFakePNG(1<<31-1, 1<<31-1), 0, 0, false},
		{"JPEG 4097×10", phFakeJPEG(4097, 10), 0, 0, false},
		{"JPEG 10×4097", phFakeJPEG(10, 4097), 0, 0, false},
		{"JPEG 4096×4096", phFakeJPEG(4096, 4096), 0, 0, false},
		{"JPEG 65535×65535", phFakeJPEG(65535, 65535), 0, 0, false},
		{"WebP（可逆）4097×1", phWebPBuild(phVP8L(4097, 1)), 0, 0, false},
		{"WebP（可逆）16384×16384", phWebPBuild(phVP8L(16384, 16384)), 0, 0, false},
		{"WebP（非可逆）4096×4096", phWebPBuild(phVP8(4096, 4096)), 0, 0, false},
		{"WebP（拡張 VP8X のキャンバス）4097×1", phWebPBuild(phVP8X(0, 4097, 1), phVP8L(4097, 1)), 0, 0, false},
	}
	e := newPhEnv(t)
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if !c.ok && len(c.data) > 200 {
				t.Fatalf("画素数の多すぎる入力は小さなファイルのはず（%d バイト）", len(c.data))
			}
			// 受け取りのたびに、同じレシピを空に戻す（前の通った写真が残らないように）
			assertStatus(t, e.del(e.o.access, e.r), 204)
			before := e.state(t)
			rec := e.putImg(e.o.access, e.r, nextKey(), c.data)
			if !c.ok {
				phAssertFileField(t, rec, c.name)
				e.assertSame(t, c.name, before)
				return
			}
			assertStatus(t, rec, 201)
			_, w, h := phPhoto(t, rec)
			if w != c.w || h != c.h {
				t.Errorf("返事の縦横 = %d×%d、期待 %d×%d", w, h, c.w, c.h)
			}
			if r, ok := e.row(t, e.r); !ok || r.w != c.w || r.h != c.h {
				t.Errorf("photos の縦横 = %+v、期待 %d×%d", r, c.w, c.h)
			}
		})
	}
}

func TestPhotos_BrokenAndTruncated(t *testing.T) {
	realJPEG := phJPEG(64, 64)
	realPNG := phPNGReal(64, 64)
	realWebP := phWebPBuild(phVP8X(0, 32, 32), phVP8L(32, 32))
	cases := []struct {
		name string
		data []byte
	}{
		{"JPEG：先頭の 3 バイトだけ", []byte{0xFF, 0xD8, 0xFF}},
		{"JPEG：セグメントの長さが本物より大きい", []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x7F, 0xFF, 'J', 'F', 'I', 'F'}},
		{"JPEG：SOF がない（SOI・APP0・EOI）", append(append([]byte{0xFF, 0xD8}, phJFIF...), 0xFF, 0xD9)},
		{"JPEG：途中で切れた（半分）", realJPEG[:len(realJPEG)/2]},
		{"JPEG：最後の EOI だけない", realJPEG[:len(realJPEG)-2]},
		{"JPEG：ヘッダーの途中で切れた（SOF の途中）", realJPEG[:bytes.Index(realJPEG, []byte{0xFF, 0xC0})+6]},
		{"PNG：署名だけ", []byte("\x89PNG\r\n\x1a\n")},
		{"PNG：署名のあとがでたらめ", append([]byte("\x89PNG\r\n\x1a\n"), bytes.Repeat([]byte{0xFF}, 40)...)},
		{"PNG：途中で切れた（半分）", realPNG[:len(realPNG)/2]},
		{"PNG：IEND だけない", realPNG[:len(realPNG)-12]},
		{"PNG：IHDR の途中で切れた", realPNG[:8+8+6]},
		{"WebP：RIFF の頭だけ", []byte("RIFF\x04\x00\x00\x00WEBP")},
		{"WebP：画像のチャンクが短すぎる（VP8L が 1 バイト）", phWebPBuild(phChunk{"VP8L", []byte{0x2f}})},
		{"WebP：RIFF の大きさがファイルより大きい（途中で切れた）", realWebP[:len(realWebP)-3]},
		{"WebP：画像のチャンクがない", phWebPBuild(phVP8X(0, 8, 8))},
	}
	e := newPhEnv(t)
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			before := e.state(t)
			key := nextKey()
			phAssertFileField(t, e.putImg(e.o.access, e.r, key, c.data), c.name)
			e.assertSame(t, c.name, before)
			// 断られた番号札は記録されない：同じ札で、直した写真を送り直すと、普通の新しい保存（201）になる
			assertStatus(t, e.putImg(e.o.access, e.r, key, phJPEG(8, 8)), 201)
			assertStatus(t, e.del(e.o.access, e.r), 204)
		})
	}
}

// ---------------------------------------------------------------------------
// 4. メタ情報の消去（画像を作り直さず、読み飛ばして書き出す）
// ---------------------------------------------------------------------------

func TestPhotos_Strip_MetadataDroppedImageKept(t *testing.T) {
	jin, jwant := phJPEGWithMeta(phJPEG(48, 40))
	pin, pwant := phPNGWithMeta(phPNGReal(48, 40))
	win, wwant := phWebPWithMeta(48, 40)
	cases := []struct {
		name     string
		in, want []byte
	}{
		{"JPEG（APP1 の EXIF・APP1 の XMP・APP13 を消し、APP0・APP2 の ICC は残す）", jin, jwant},
		{"PNG（eXIf・tEXt・iTXt・zTXt を消し、iCCP・pHYs は残す）", pin, pwant},
		{"WebP（EXIF・XMP を消し、ICCP は残す。VP8X の旗と RIFF の大きさを直す）", win, wwant},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			rec := e.putImg(e.o.access, e.r, nextKey(), c.in)
			assertStatus(t, rec, 201)
			phPhoto(t, rec)
			if strings.Contains(rec.Body.String(), phSentinelPrefix) {
				t.Errorf("返事に位置情報の目印が出ている")
			}
			objs := e.objects(t)
			if len(objs) != 1 {
				t.Fatalf("置き場の物 = %d 個、期待 1", len(objs))
			}
			for _, stored := range objs {
				if bytes.Contains(stored, []byte(phSentinelPrefix)) || bytes.Contains(stored, []byte("GPS35.658581N")) {
					t.Errorf("置き場に保存された物に、位置情報のバイト列が残っている")
				}
				if bytes.Contains(stored, []byte("Exif\x00\x00")) || bytes.Contains(stored, []byte("ns.adobe.com/xap")) || bytes.Contains(stored, []byte("Photoshop 3.0")) {
					t.Errorf("置き場に保存された物に、EXIF・XMP・APP13 のヘッダーが残っている")
				}
				if !bytes.Contains(stored, []byte(phICCKeep)) {
					t.Errorf("ICC（色の情報）が消えている（消すのはメタ情報だけ）")
				}
				if !bytes.Equal(stored, c.want) {
					t.Errorf("書き出しが、「入力からメタ情報だけを取りのぞいたもの」とちがう（画像を作り直していないか。入力 %d バイト・期待 %d バイト・実際 %d バイト）", len(c.in), len(c.want), len(stored))
				}
			}
			if r, ok := e.row(t, e.r); !ok || r.bytes != int64(len(c.want)) {
				t.Errorf("photos.bytes = %+v、期待 保存した大きさ %d", r, len(c.want))
			}
			// DB の中（番号札の記録を含む）にも、位置情報は入らない
			var pj string
			if err := e.store.DB().QueryRow("SELECT photo_json FROM photo_keys").Scan(&pj); err != nil || strings.Contains(pj, phSentinelPrefix) {
				t.Errorf("photo_keys の中身 = %q, %v", pj, err)
			}
		})
	}
}

// 「ある」の対：メタ情報がなければ、書き出しは入力とバイトまで同じ（作り直さない）。JPEG は画素も同じ
func TestPhotos_Strip_PlainImagesUntouched(t *testing.T) {
	jpg := phJPEG(40, 30)
	for name, data := range map[string][]byte{
		"JPEG":          jpg,
		"PNG":           phPNGReal(40, 30),
		"WebP（可逆）":      phWebPBuild(phVP8L(40, 30)),
		"WebP（VP8X つき）": phWebPBuild(phVP8X(0x20, 40, 30), phChunk{"ICCP", []byte(phICCKeep)}, phVP8L(40, 30)),
	} {
		t.Run(name, func(t *testing.T) {
			e := newPhEnv(t)
			assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), data), 201)
			for _, stored := range e.objects(t) {
				if !bytes.Equal(stored, data) {
					t.Errorf("メタ情報のない画像が書きかえられた（入力 %d バイト・実際 %d バイト）", len(data), len(stored))
				}
			}
		})
	}
	t.Run("JPEG は書き出しても同じ画素", func(t *testing.T) {
		e := newPhEnv(t)
		in, _ := phJPEGWithMeta(jpg)
		assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), in), 201)
		want, _ := jpeg.Decode(bytes.NewReader(jpg))
		for _, stored := range e.objects(t) {
			got, err := jpeg.Decode(bytes.NewReader(stored))
			if err != nil || got.Bounds() != want.Bounds() {
				t.Fatalf("書き出した JPEG を読めない: %v", err)
			}
			if !samePixels(want, got) {
				t.Errorf("書き出しで画素が変わった（作り直している）")
			}
		}
	})
}

// samePixels は、2 つの画像の全部の画素が同じかを見る（範囲が同じ前提）
func samePixels(a, b image.Image) bool {
	r := a.Bounds()
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			ar, ag, ab, aa := a.At(x, y).RGBA()
			br, bg, bb, ba := b.At(x, y).RGBA()
			if ar != br || ag != bg || ab != bb || aa != ba {
				return false
			}
		}
	}
	return true
}

// 部品の確認（今も通る）：samePixels は、同じ画素を「同じ」、ちがう画素を「ちがう」と言う
func TestPhotosFixtures_SamePixels(t *testing.T) {
	a, _ := jpeg.Decode(bytes.NewReader(phJPEG(16, 16)))
	b, _ := jpeg.Decode(bytes.NewReader(phJPEG(16, 16)))
	c, _ := jpeg.Decode(bytes.NewReader(phTinyJPEG16()))
	if !samePixels(a, b) {
		t.Errorf("同じ JPEG なのにちがうと言った")
	}
	if samePixels(a, c) {
		t.Errorf("ちがう JPEG なのに同じと言った")
	}
}

func phTinyJPEG16() []byte {
	var buf bytes.Buffer
	_ = jpeg.Encode(&buf, phNoise(16, 16, 99), &jpeg.Options{Quality: 80})
	return buf.Bytes()
}

// ---------------------------------------------------------------------------
// 5. キー・行・返事の形
// ---------------------------------------------------------------------------

func TestPhotos_KeyRowAndReplyShape(t *testing.T) {
	e := newPhEnv(t)
	jpg := phJPEG(30, 20)
	key := nextKey()
	rec := e.put(e.o.access, e.r, key, phFile("../../../etc/passwd-<秘密のお題>.jpg", "image/jpeg", jpg))
	assertStatus(t, rec, 201)
	assertJSONHeader(t, rec)
	url, w, h := phPhoto(t, rec)
	r, ok := e.row(t, e.r)
	if !ok {
		t.Fatalf("photos に行がない")
	}
	if !phKeyRe.MatchString(r.key) || !strings.HasSuffix(r.key, ".jpg") {
		t.Errorf("キー %q が決まりの形（photos/<16 進 32 桁>.jpg）でない", r.key)
	}
	if strings.Contains(r.key, "passwd") || strings.Contains(r.key, "秘密") || strings.Contains(url, "passwd") {
		t.Errorf("利用者の入力（ファイル名）がキー・URL に入っている: %q %q", r.key, url)
	}
	if url != "/"+r.key {
		t.Errorf("url = %q、期待 %q（同じドメインの /<キー>。CloudFront の /photos/* が S3 の photos/ へ配る。設計書の「/photos/<キー>」とは、キーに photos/ が入っている分だけ食いちがう）", url, "/"+r.key)
	}
	if w != 30 || h != 20 || r.w != 30 || r.h != 20 {
		t.Errorf("縦横 返事 %d×%d・行 %d×%d、期待 30×20", w, h, r.w, r.h)
	}
	if r.user != e.o.id || r.recipe != e.r || r.ctype != "image/jpeg" || r.bytes != int64(len(jpg)) {
		t.Errorf("行 = %+v（user %d・recipe %d・content_type image/jpeg・bytes %d のはず）", r, e.o.id, e.r, len(jpg))
	}
	assertISOUTC(t, r.createdAt, "photos.created_at")
	if r.createdAt != formatTS(e.clock.Now()) {
		t.Errorf("created_at = %s、期待 時計の今 %s", r.createdAt, formatTS(e.clock.Now()))
	}
	// 番号札の記録：key は Idempotency-Key・photo_json は返事の photo と同じ
	var uid, rid int64
	var pj string
	if err := e.store.DB().QueryRow("SELECT user_id, recipe_id, photo_json FROM photo_keys WHERE key = ?", key).Scan(&uid, &rid, &pj); err != nil {
		t.Fatalf("photo_keys に番号札の行がない: %v", err)
	}
	var got map[string]any
	if json.Unmarshal([]byte(pj), &got) != nil || got["url"] != url || asInt(got["width"]) != 30 || asInt(got["height"]) != 20 || len(got) != 3 {
		t.Errorf("photo_json = %s、期待 返事の photo と同じ {url,width,height}", pj)
	}
	if uid != e.o.id || rid != e.r {
		t.Errorf("photo_keys の user_id・recipe_id = %d・%d、期待 %d・%d", uid, rid, e.o.id, e.r)
	}
	// ランダム：同じ中身でも、別の物は別のキー
	e.putOK(t, e.o.access, e.r, jpg)
	if r2, _ := e.row(t, e.r); r2.key == r.key {
		t.Errorf("替えたのにキーが同じ（替えると別のキーになるはず）")
	}
	// 置き場の物は、1 つだけ（古いキーは消えた）
	if n := len(e.objects(t)); n != 1 {
		t.Errorf("置き場の物 = %d 個、期待 1（替えたら古いキーを消す）", n)
	}
}

func TestPhotos_FirstIs201ReplaceIs200(t *testing.T) {
	e := newPhEnv(t)
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phJPEG(8, 8)), 201)
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phPNGReal(8, 8)), 200)
	if r, _ := e.row(t, e.r); !strings.HasSuffix(r.key, ".png") {
		t.Errorf("替えたあとのキー %q は .png のはず", r.key)
	}
	assertStatus(t, e.del(e.o.access, e.r), 204)
	assertStatus(t, e.putImg(e.o.access, e.r, nextKey(), phJPEG(8, 8)), 201) // 消したあとの付け直しは「初めて」
}

// ---------------------------------------------------------------------------
// 6. 判定の順（札 401 → 番号の形・存在 404／他人 403 → メソッド 405 → 番号札 → 検査 → 上限 → 保存。本体は photo-design.md の P12）
// ---------------------------------------------------------------------------

func TestPhotos_Order_AuthThenIdThenMethod(t *testing.T) {
	e := newPhEnv(t)
	good := func() phReq { return phReqOf(phAuto(phJPEG(8, 8))) }
	// 他人 x のレシピ（o から見た他人）
	rx := e.newRecipe(t, e.x)
	expired := phExpired(t, e.o.access)

	t.Run("札がなければ 401（レシピがなくても・他人のレシピでも・本文が壊れていても）。ただし読めない番号は札より先に 404（P12）", func(t *testing.T) {
		for _, target := range []string{phURL(e.r), "/api/recipes/abc/photo", "/api/recipes/0/photo", "/api/recipes/-1/photo", "/api/recipes/99999999999999999999/photo", "/api/recipes/999999/photo", phURL(rx)} {
			for _, m := range []string{"PUT", "DELETE", "GET", "POST", "PATCH"} {
				rq := good()
				if m == "PUT" && strings.Contains(target, "abc") {
					rq = phReq{body: strings.NewReader("junk"), ctype: "text/plain", cl: 4}
				}
				rec := e.rawTo(m, target, "", nextKey(), rq)
				if strings.Contains(target, "abc") || strings.Contains(target, "/0/") || strings.Contains(target, "/-1/") || strings.Contains(target, "999999999999999") {
					phAssertErr(t, rec, 404, "not_found") // 読めない番号：メソッドと札のあるなしによらず 404
				} else {
					phAssertErr(t, rec, 401, "unauthorized")
				}
			}
		}
	})
	t.Run("壊れた札・期限切れの札も 401", func(t *testing.T) {
		for _, tok := range []string{"garbage", expired, e.o.access + "x"} {
			phAssertErr(t, e.raw("PUT", e.r, tok, nextKey(), good()), 401, "unauthorized")
			phAssertErr(t, e.raw("DELETE", e.r, tok, "", phReq{}), 401, "unauthorized")
		}
	})
	t.Run("番号として読めない id は、札があれば 404（メソッドによらず）", func(t *testing.T) {
		for _, id := range []string{"abc", "0", "-1", "+1", "1e3", "99999999999999999999", "01x", "%20"} {
			for _, m := range []string{"PUT", "DELETE", "GET", "POST", "PATCH"} {
				phAssertErr(t, e.rawTo(m, "/api/recipes/"+id+"/photo", e.o.access, nextKey(), good()), 404, "not_found")
			}
		}
	})
	t.Run("ないレシピは 404（メソッドの確認より先）", func(t *testing.T) {
		for _, m := range []string{"PUT", "DELETE", "GET", "POST", "PATCH"} {
			phAssertErr(t, e.raw(m, 999999, e.o.access, nextKey(), good()), 404, "not_found")
		}
	})
	t.Run("他人のレシピは 403（404 にしない・メソッドの確認・受け取りの検査より先）", func(t *testing.T) {
		for _, m := range []string{"PUT", "DELETE", "GET", "POST", "PATCH"} {
			phAssertErr(t, e.raw(m, rx, e.o.access, nextKey(), good()), 403, "forbidden")
		}
		// 壊れた中身・巨大な Content-Length でも 403（検査に進まない・本文を読まない）
		gif := phReqOf(phFile("a.gif", "image/gif", []byte("GIF89a....")))
		phAssertErr(t, e.raw("PUT", rx, e.o.access, nextKey(), gif), 403, "forbidden")
		end := &phEndless{}
		phAssertErr(t, e.raw("PUT", rx, e.o.access, nextKey(), phReq{body: end, ctype: "multipart/form-data; boundary=xx", cl: 1 << 40}), 403, "forbidden")
		if end.read.Load() != 0 {
			t.Errorf("他人のレシピなのに本文を読んだ（%d バイト）", end.read.Load())
		}
		if e.photoRows(t) != 0 || len(e.objects(t)) != 0 {
			t.Errorf("403 なのに何かが保存された")
		}
	})
	t.Run("自分のレシピで PUT・DELETE 以外は 405（Allow: PUT, DELETE）", func(t *testing.T) {
		for _, m := range []string{"GET", "POST", "PATCH", "HEAD", "OPTIONS"} {
			rec := e.raw(m, e.r, e.o.access, nextKey(), good())
			phAssertErr(t, rec, 405, "method_not_allowed")
			if got := rec.Header().Get("Allow"); got != "PUT, DELETE" {
				t.Errorf("%s：Allow = %q、期待 %q", m, got, "PUT, DELETE")
			}
		}
	})
	t.Run("番号札がない・おかしい PUT は 400 fields.idempotencyKey（DELETE は番号札なしで通る）", func(t *testing.T) {
		for name, key := range map[string]string{"なし": "", "長すぎる": strings.Repeat("k", 256), "制御文字": "k\x01k"} {
			rq := good()
			req := httptest.NewRequest("PUT", phURL(e.r), rq.body)
			req.Header.Set("Content-Type", rq.ctype)
			req.Header.Set("Authorization", "Bearer "+e.o.access)
			if key != "" {
				req.Header.Set("Idempotency-Key", key)
			}
			req.ContentLength = rq.cl
			rec := httptest.NewRecorder()
			e.h.ServeHTTP(rec, req)
			f := phAssertErr(t, rec, 400, phCodeInvalid)
			if f["idempotencyKey"] == "" {
				t.Errorf("番号札が%s：fields.idempotencyKey がない: %s", name, rec.Body.String())
			}
		}
		assertStatus(t, e.del(e.o.access, e.r), 204)
	})
	t.Run("検査（413・415・400）は上限（429）より先、上限は保存より先", func(t *testing.T) {
		e := newPhEnv(t)
		for i := 0; i < 20; i++ {
			rid := e.newRecipe(t, e.o)
			assertStatus(t, e.putImg(e.o.access, rid, nextKey(), phTinyJPEG()), 201)
		}
		before := e.state(t)
		phAssertErr(t, e.put(e.o.access, e.r, nextKey(), phFile("a.gif", "image/gif", []byte("GIF89a....."))), 415, phCodeUnsupported)
		phAssertFileField(t, e.put(e.o.access, e.r, nextKey(), phFile("a.jpg", "image/jpeg", nil)), "空")
		phAssertErr(t, e.putImg(e.o.access, e.r, nextKey(), phPadJPEG(phJPEG(8, 8), phMaxFile+1)), 413, phCodeTooLarge)
		phAssertRate(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), phCodeWriteRate, true)
		e.assertSame(t, "429 までの断り", before)
	})
}

// ---------------------------------------------------------------------------
// 7. 受け取りの検査の返事の読みやすさ（detail は日本語・JSON）
// ---------------------------------------------------------------------------

func TestPhotos_ErrorBodiesAreJapaneseJSON(t *testing.T) {
	e := newPhEnv(t)
	for name, rec := range map[string]*httptest.ResponseRecorder{
		"413": e.putImg(e.o.access, e.r, nextKey(), phPadJPEG(phJPEG(8, 8), phMaxFile+1)),
		"415": e.put(e.o.access, e.r, nextKey(), phFile("a.gif", "image/gif", []byte("GIF89a....."))),
		"400": e.put(e.o.access, e.r, nextKey(), phFile("a.jpg", "image/jpeg", nil)),
		"403": e.putImg(e.o.access, e.newRecipe(t, e.x), nextKey(), phTinyJPEG()),
	} {
		if fmt.Sprint(rec.Code) != name {
			t.Errorf("%s：状態番号 %d、期待 %s", name, rec.Code, name)
			continue
		}
		assertJSONHeader(t, rec)
		if d, _ := decodeMap(t, rec)["detail"].(string); !hasJapanese(d) {
			t.Errorf("%s：detail が日本語でない: %q", name, d)
		}
	}
}
