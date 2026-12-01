package main

// 第 3 段階 3-5「写真」（サーバー）の落ちるテストが共通で使う道具。
// 決まりの本体は docs/photo-design.md（1〜4 節・7 節）・docs/api-design-stage3.md の 1 節・8 節・9 節・11 節・12 節。
// 番号札の決まりは docs/api-design-arrange.md、上限の返事の形は docs/api-design-limits.md の 3 節。
//
// ■ 実装が守る名前の一覧（このテストは、まだ無い Go の名前を 1 つも使わない。HTTP・SQL・フォルダ・既存の名前だけで確かめる。
//   理由：まだ無い名前を 1 つでも使うと、package 全体がコンパイルできず、既存のテストまで全部落ちる。
//   ビルドタグ・空の仮の定義は使わない。実装の PR で、下の名前そのものを確かめる短いテストを足す）
//
//   道      PUT・DELETE /api/recipes/{id}/photo（番号の読み分けの関数名は実装が決める。足したら broken_inputs_sweep_test.go の
//           bsRoutes・routeReaderFuncs・routeSuffixCalls に足す）
//   表      photos(id, user_id, recipe_id, key, bytes, width, height, content_type, created_at)（recipe_id は UNIQUE・ON DELETE CASCADE）
//           photo_keys(key, user_id, recipe_id, photo_json, created_at)（key は Idempotency-Key。(user_id, key) で 1 行。期限は idempotencyKeyTTL）
//   置き場  PhotoStore（Put・Delete・List の入れ物）。本物は S3、テストと手元は「フォルダ」。
//           **フォルダ版の選び方（このテストが決めた約束）：環境変数 COOKSHARE_PHOTO_DIR が空でなければ、newApp（NewHandler）と
//           cleanupLoop が、その中身を置き場にする**（キー photos/<32 桁の 16 進>.<jpg|png|webp> は、そのフォルダの下の同じ相対パス。
//           List の「作った時刻」はファイルの更新時刻）。テストの呼び方（newApp・cleanupLoop）は、環境変数を読んで置き場を作る。本番の起動（realMain）は 1 回だけ読んで渡す（レビュー 1 回目の任意 2。photo-design.md の P26）
//   時計    置き場の物の年齢は、App の clock（cleanupLoop に渡す clock）と、ファイルの更新時刻の差で測る
//   掃除    既存の cleanupLoop(ctx, store, clock, interval) が、起動時の 1 回目（と interval ごと）に写真の孤児も消す。
//           間隔は既存の cleanupInterval（1 時間）のまま。1 回につき 1 行のログ（メッセージに「写真の掃除」・属性 deleted・failed）
//           番号札の掃除（photo_keys）は、既存の (*Store).Cleanup(now) が、idempotency_keys と同じ期限で行う
//   戻しの印 DB のファイルと同じフォルダの .restore-done（scripts/restore.sh の MARKER。更新時刻が「戻した時刻」）
//   hook    トランザクションの前の差しこみ口（既存の App.beforeTxHook）に、"photo"（PUT。置き場に置いたあと・DB のトランザクションの前）を足す
//   返事    201／200 は {photo:{url,width,height}} だけ。エラーの code は下の定数（phCode*）。上限の code は write_rate（1 時間 20 回。Retry-After つき）・
//           collection_limit（1 人 200 枚）・storage_full（全体の合計の大きさ）
//
// ■ このテストが決めたこと（設計書にない・あいまいな所。報告の「決めたこと」と同じ。違えば、ここと設計書を一緒に直す）
//   D1  2 MB（2,097,152 バイト）は「ファイル」の大きさ。本文の上限は、ファイル + 枠の分の余裕（64 KiB）。ファイルがちょうど 2 MB は通り、+1 バイトは 413
//   D2  番号札（Idempotency-Key）が済んでいれば、検査・上限より前に 200 で最初の返事を返す（api-design-limits.md の 4 節と同じ）。番号札がない PUT は 400 fields.idempotencyKey
//   D3  JPEG は EOI（FFD9）で終わる・PNG は IEND で終わる・WebP は RIFF の大きさとファイルの長さが合う。合わなければ「途中で切れた」＝400
//   D4  WebP の VP8X の旗は、EXIF（0x08）・XMP（0x04）の旗を下ろして書き出す。RIFF の大きさは書き出した長さに直す
//   D5  上限の数え方：付ける・替える（保存できた分だけ。断った・番号札の 2 回目は数えない）が 1 人 1 時間 20 回。1 人の枚数は photos の user_id の行数。
//       全体の合計は photos.bytes の合計。消す道はどの上限でも断らない
//   D6  判定の順（photo-design.md 9 節の P12）：読めない番号は札より先に 404（メソッド・札のあるなしによらない。既存の /api/recipes/{id} と同じ）
//       → 札 401 → レシピがない 404 → 他人 403 → メソッド 405 → 番号札の形 400 → 番号札が済み（200。別のレシピの札なら 409）→ 検査 → 上限 → 保存
//   D7  DELETE は DB の行を先に消し、そのあと置き場の物を消す。置き場の削除に失敗しても 204（孤児→掃除）
//   D8  レシピが送っている間に消えたら 404 で、置いた物は消す（行も番号札も残さない）。DB の失敗は 500 で、置いた物を消す（番号札も記録しない）
//   D9  置けない（置き場の失敗）は 502 で、DB を変えず、番号札も記録しない（同じ札で送り直せる）
//   D10 掃除は、レシピを消したときの写真も 24 時間たつまで消さない（photo-design.md の P10）。戻しの印が 24 時間より新しいあいだは、何も消さない
//   D11 JPEG の APP0（JFIF）・APP2（ICC）〔どちらも中身の見出しが `JFIF\0`・`ICC_PROFILE\0` のものだけ。R5〕、PNG の iCCP・pHYs、WebP の ICCP は残す。**消し方は許可リスト**（画像に必要な物だけを通し、COM・独自のチャンクを含むほかは落とす）。
//       2026-11-26 のレビュー 1 回目で、「消す物の一覧（COM は残す）」から変えた（photo-design.md の P4・P20）
//   D12 作成・編集の返事のレシピにも photo の欄（なければ null）を付ける（詳細と同じ形の返事だから）
//
// 状態を持つ：はい（番号札・送信中・替える・消す・掃除と書き込みの重なり・人が変わる）。全マスの表は photos_matrix_test.go。

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"io/fs"
	"math/rand"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// ---------------------------------------------------------------------------
// 約束（名前・文言・code）
// ---------------------------------------------------------------------------

const (
	phEnvName = "COOKSHARE_PHOTO_DIR"

	phMaxFile = 2097152 // 2 MB ちょうど（ファイルの大きさ）

	phMsgFormat   = "JPEG・PNG・WebP の写真だけ付けられます"
	phMsgSaveFail = "写真を保存できませんでした"

	phCodeInvalid     = "invalid"
	phCodeUnsupported = "unsupported_media_type"
	phCodeTooLarge    = "payload_too_large"
	phCodeBadGateway  = "bad_gateway"
	phCodeServer      = "server_error"
	phCodeWriteRate   = "write_rate"
	phCodeCollection  = "collection_limit"
	phCodeStorageFull = "storage_full"
)

// phKeyRe は、置き場のキー（photo-design.md 2 節）。利用者の入力は入らない（ランダム 128 ビット＝16 進 32 桁）
var phKeyRe = regexp.MustCompile(`^photos/[0-9a-f]{32}\.(jpg|png|webp)$`)

// 位置情報などの「残ってはいけない目印」。EXIF・XMP・APP13・各チャンクの中に入れて、置き場の物に残らないことを確かめる
const (
	phSentinelPrefix = "SENTINEL-"
	phICCKeep        = "ICCKEEP-profile-bytes" // 残すもの（ICC）の目印。「全部消した」実装を見分ける
)

// ---------------------------------------------------------------------------
// 画像の部品（標準ライブラリだけ。WebP は手で組む）
// ---------------------------------------------------------------------------

func phNoise(w, h int, seed int64) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	rng := rand.New(rand.NewSource(seed))
	for i := 0; i < len(img.Pix); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = byte(rng.Intn(256)), byte(rng.Intn(256)), byte(rng.Intn(256)), 255
	}
	return img
}

// phJPEG は、本物の JPEG（中身は雑音）
func phJPEG(w, h int) []byte {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, phNoise(w, h, 1), &jpeg.Options{Quality: 80}); err != nil {
		panic(err)
	}
	return b.Bytes()
}

// phPNGReal は、本物の PNG（中身は雑音）
func phPNGReal(w, h int) []byte {
	var b bytes.Buffer
	if err := png.Encode(&b, phNoise(w, h, 2)); err != nil {
		panic(err)
	}
	return b.Bytes()
}

// phSeg は、JPEG のセグメント（マーカー FF xx ＋ 長さ 2 バイト ＋ 中身）
func phSeg(marker byte, payload []byte) []byte {
	n := len(payload) + 2
	return append([]byte{0xFF, marker, byte(n >> 8), byte(n)}, payload...)
}

// phJPEGWith は、JPEG の SOI のすぐあとに、segs を順に入れる
func phJPEGWith(base []byte, segs ...[]byte) []byte {
	out := append([]byte{}, base[:2]...)
	for _, s := range segs {
		out = append(out, s...)
	}
	return append(out, base[2:]...)
}

// phPadJPEG は、COM セグメントを足して、JPEG をちょうど target バイトにする
func phPadJPEG(base []byte, target int) []byte {
	need := target - len(base)
	if need < 0 || (need > 0 && need < 4) {
		panic(fmt.Sprintf("phPadJPEG: 足りない/多すぎる長さ %d", need))
	}
	var segs [][]byte
	for need > 0 {
		n := need
		if n > 65537 {
			n = 65537
			if rest := need - n; rest > 0 && rest < 4 {
				n = need - 4 // 余りが 1〜3 バイトにならないよう、最後の 1 つを 4 バイト以上に残す
			}
		}
		segs = append(segs, phSeg(0xFE, make([]byte, n-4)))
		need -= n
	}
	return phJPEGWith(base, segs...)
}

// phChunk は、PNG のチャンク・WebP のチャンク
type phChunk struct {
	typ  string
	data []byte
}

func phPNGParse(b []byte) []phChunk {
	var out []phChunk
	for p := 8; p+8 <= len(b); {
		n := int(binary.BigEndian.Uint32(b[p:]))
		out = append(out, phChunk{string(b[p+4 : p+8]), append([]byte{}, b[p+8:p+8+n]...)})
		p += 12 + n
	}
	return out
}

func phPNGBuild(chunks []phChunk) []byte {
	out := []byte("\x89PNG\r\n\x1a\n")
	for _, c := range chunks {
		var l [4]byte
		binary.BigEndian.PutUint32(l[:], uint32(len(c.data)))
		out = append(out, l[:]...)
		out = append(out, c.typ...)
		out = append(out, c.data...)
		var crc [4]byte
		binary.BigEndian.PutUint32(crc[:], crc32.ChecksumIEEE(append([]byte(c.typ), c.data...)))
		out = append(out, crc[:]...)
	}
	return out
}

// phPNGInsertAfterIHDR は、IHDR のすぐあとに extra を入れた PNG を作る
func phPNGInsertAfterIHDR(base []byte, extra ...phChunk) []byte {
	cs := phPNGParse(base)
	out := append([]phChunk{cs[0]}, extra...)
	return phPNGBuild(append(out, cs[1:]...))
}

// phFakePNG は、縦横だけ決まった小さな PNG（IHDR・空の IDAT・IEND。画像としては描けない。ヘッダーだけ読む検査の確かめ用）
func phFakePNG(w, h uint32) []byte {
	ihdr := make([]byte, 13)
	binary.BigEndian.PutUint32(ihdr[0:], w)
	binary.BigEndian.PutUint32(ihdr[4:], h)
	ihdr[8] = 8 // 8 ビット・グレー
	return phPNGBuild([]phChunk{
		{"IHDR", ihdr},
		{"IDAT", []byte{0x78, 0x9c, 0x03, 0, 0, 0, 0, 1}},
		{"IEND", nil},
	})
}

// phFakeJPEG は、縦横だけ決まった小さな JPEG（SOI・SOF0・SOS・EOI）
func phFakeJPEG(w, h int) []byte {
	sof := []byte{8, byte(h >> 8), byte(h), byte(w >> 8), byte(w), 1, 1, 0x11, 0}
	sos := []byte{1, 1, 0, 0, 63, 0}
	out := []byte{0xFF, 0xD8}
	out = append(out, phSeg(0xC0, sof)...)
	out = append(out, phSeg(0xDA, sos)...)
	return append(out, 0x00, 0x00, 0xFF, 0xD9)
}

func phLE32(n int) []byte {
	b := make([]byte, 4)
	binary.LittleEndian.PutUint32(b, uint32(n))
	return b
}

// phWebPBuild は、RIFF の WebP（チャンクの並びから。大きさは正しく入れる）
func phWebPBuild(chunks ...phChunk) []byte {
	body := []byte("WEBP")
	for _, c := range chunks {
		body = append(body, c.typ...)
		body = append(body, phLE32(len(c.data))...)
		body = append(body, c.data...)
		if len(c.data)%2 == 1 {
			body = append(body, 0)
		}
	}
	return append(append([]byte("RIFF"), phLE32(len(body))...), body...)
}

// phVP8L は、可逆の WebP の画像のチャンク（先頭の縦横の 14 ビットずつだけ本物。残りは詰め物）
func phVP8L(w, h int) phChunk {
	bits := uint32(w-1) | uint32(h-1)<<14
	return phChunk{"VP8L", append(append([]byte{0x2f}, phLE32(int(bits))...), make([]byte, 12)...)}
}

// phVP8 は、非可逆の WebP の画像のチャンク（フレームの印・開始符号・縦横）
func phVP8(w, h int) phChunk {
	d := []byte{0x50, 0x01, 0x00, 0x9d, 0x01, 0x2a, byte(w), byte(w >> 8), byte(h), byte(h >> 8)}
	return phChunk{"VP8 ", append(d, make([]byte, 12)...)}
}

// phVP8X は、拡張の WebP の先頭チャンク（旗・キャンバスの縦横）
func phVP8X(flags byte, w, h int) phChunk {
	d := []byte{flags, 0, 0, 0, byte(w - 1), byte((w - 1) >> 8), byte((w - 1) >> 16), byte(h - 1), byte((h - 1) >> 8), byte((h - 1) >> 16)}
	return phChunk{"VP8X", d}
}

// ---- 位置情報つきの画像（残ってはいけない目印を、消す対象の中に入れる）。plain は、メタ情報なしの同じ画像 ----

func phSentinel(name string) []byte {
	return []byte(phSentinelPrefix + name + "-GPS35.658581N139.745433E")
}

// phExifPayload は、EXIF の APP1 の中身（Exif ヘッダー ＋ 目印）
func phExifPayload() []byte {
	return append([]byte("Exif\x00\x00II*\x00\x08\x00\x00\x00"), phSentinel("APP1-EXIF")...)
}

var phJFIF = phSeg(0xE0, []byte("JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"))

// phICC は、本物の形の色の情報（先頭の 4 バイトが全体の大きさ。25 バイト＝奇数）
func phICC() []byte { return phICCOf(4+len(phICCKeep), []byte(phICCKeep)) }

// phICCOf は、大きさの欄に declared を書いた色の情報
func phICCOf(declared int, body []byte) []byte {
	return append(binary.BigEndian.AppendUint32(nil, uint32(declared)), body...)
}

// phZlib は、圧縮なしの zlib（中の目印がそのまま見える）
func phZlib(data []byte) []byte {
	var b bytes.Buffer
	w, err := zlib.NewWriterLevel(&b, zlib.NoCompression)
	if err != nil {
		panic(err)
	}
	_, _ = w.Write(data)
	_ = w.Close()
	return b.Bytes()
}

// phPNGICCData は、PNG の iCCP の中身（名前 \0 圧縮の方式 0 ＋ zlib の色の情報）
func phPNGICCData() []byte { return append([]byte("icc\x00\x00"), phZlib(phICC())...) }

var phICCSeg = phSeg(0xE2, append([]byte("ICC_PROFILE\x00\x01\x01"), phICC()...))

// phJPEGWithMeta は、メタ情報つきの JPEG と、メタ情報だけを取りのぞいた「あるべき書き出し」（画像は作り直さない）を返す
func phJPEGWithMeta(plain []byte) (in, want []byte) {
	exif := phSeg(0xE1, phExifPayload())
	xmp := phSeg(0xE1, append([]byte("http://ns.adobe.com/xap/1.0/\x00"), phSentinel("APP1-XMP")...))
	ps := phSeg(0xED, append([]byte("Photoshop 3.0\x008BIM"), phSentinel("APP13")...))
	in = phJPEGWith(plain, phJFIF, exif, phICCSeg, xmp, ps)
	want = phJPEGWith(plain, phJFIF, phICCSeg)
	return in, want
}

func phPNGWithMeta(plain []byte) (in, want []byte) {
	icc := phChunk{"iCCP", phPNGICCData()}
	phys := phChunk{"pHYs", []byte{0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1}}
	text := phChunk{"tEXt", append([]byte("Comment\x00"), phSentinel("tEXt")...)}
	exif := phChunk{"eXIf", phSentinel("eXIf")}
	itxt := phChunk{"iTXt", append([]byte("XML:com.adobe.xmp\x00\x00\x00\x00\x00"), phSentinel("iTXt")...)}
	ztxt := phChunk{"zTXt", append([]byte("Software\x00\x00"), phSentinel("zTXt")...)}
	cs := phPNGParse(plain)
	// IHDR のあと・画像データの前後・IEND の前に散らす（置き場所によらず消えること）
	in = phPNGBuild(append(append(append([]phChunk{cs[0], text, icc, phys, exif}, cs[1:len(cs)-1]...), itxt, ztxt), cs[len(cs)-1]))
	want = phPNGBuild(append(append([]phChunk{cs[0], icc, phys}, cs[1:len(cs)-1]...), cs[len(cs)-1]))
	return in, want
}

func phWebPWithMeta(w, h int) (in, want []byte) {
	icc := phChunk{"ICCP", phICC()}
	exif := phChunk{"EXIF", append([]byte("Exif\x00\x00"), phSentinel("EXIF")...)}
	xmp := phChunk{"XMP ", phSentinel("XMP")}
	in = phWebPBuild(phVP8X(0x20|0x08|0x04, w, h), icc, phVP8L(w, h), exif, xmp)
	want = phWebPBuild(phVP8X(0x20, w, h), icc, phVP8L(w, h))
	return in, want
}

// ---------------------------------------------------------------------------
// 送るもの（multipart）
// ---------------------------------------------------------------------------

type phPart struct {
	field, filename, ctype string
	data                   []byte
}

func phFile(filename, ctype string, data []byte) phPart { return phPart{"file", filename, ctype, data} }

// phNameFor は、中身の先頭のバイトに合う、ふつうのファイル名と Content-Type（ブラウザが付けるもの）
func phNameFor(data []byte) (name, ctype string) {
	switch {
	case bytes.HasPrefix(data, []byte{0xFF, 0xD8, 0xFF}):
		return "photo.jpg", "image/jpeg"
	case bytes.HasPrefix(data, []byte("\x89PNG")):
		return "photo.png", "image/png"
	case bytes.HasPrefix(data, []byte("RIFF")):
		return "photo.webp", "image/webp"
	}
	return "photo.bin", "application/octet-stream"
}

func phAuto(data []byte) phPart {
	n, c := phNameFor(data)
	return phFile(n, c, data)
}

// phBody は、multipart の本文と Content-Type を作る
func phBody(parts ...phPart) ([]byte, string) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	for _, p := range parts {
		h := textproto.MIMEHeader{}
		h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="%s"; filename="%s"`, p.field, p.filename))
		if p.ctype != "" {
			h.Set("Content-Type", p.ctype)
		}
		w, err := mw.CreatePart(h)
		if err != nil {
			panic(err)
		}
		_, _ = w.Write(p.data)
	}
	_ = mw.Close()
	return buf.Bytes(), mw.FormDataContentType()
}

// phReq は、送る 1 回分（本文・Content-Type・Content-Length。cl が -1 なら「大きさ不明」）
type phReq struct {
	body  io.Reader
	ctype string
	cl    int64
}

func phReqOf(parts ...phPart) phReq {
	b, ct := phBody(parts...)
	return phReq{bytes.NewReader(b), ct, int64(len(b))}
}

// phCutReader は、先頭の n バイトだけ返して、そのあと読み取りの失敗を返す（送っている途中で、相手が離れた）
func phCutReader(b []byte, n int) io.Reader {
	return io.MultiReader(bytes.NewReader(b[:n]), phErrReader{})
}

type phErrReader struct{}

func (phErrReader) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

// phEndless は、読まれた分だけ数える、終わらない 0 の列（「読み切ってから断る」実装を見分ける）
type phEndless struct {
	prefix []byte
	read   atomic.Int64
}

func (r *phEndless) Read(p []byte) (int, error) {
	n := 0
	if int(r.read.Load()) < len(r.prefix) {
		n = copy(p, r.prefix[r.read.Load():])
	}
	for ; n < len(p); n++ {
		p[n] = 0
	}
	r.read.Add(int64(len(p)))
	return len(p), nil
}

// ---------------------------------------------------------------------------
// 環境
// ---------------------------------------------------------------------------

type phEnv struct {
	*testEnv
	app   *App
	dir   string // 写真の置き場（COOKSHARE_PHOTO_DIR）
	dbDir string // DB のファイルのフォルダ（戻しの印 .restore-done の場所）
	o, x  session
	r     int64 // o のレシピ
	seq   int
}

func newPhEnv(t *testing.T) *phEnv {
	t.Helper()
	swapVar(t, &bcryptCost, bcrypt.MinCost) // 何千回も登録するマスの表を、速く回す
	noPostRateLimit(t)
	swapVar(t, &maxSignupsPerHour, 1<<30) // 登録の速さの上限（L4）は、写真の確かめとは別。マスごとに別の人を作るため外す
	dir := t.TempDir()
	t.Setenv(phEnvName, dir)
	dbDir := t.TempDir()
	store, err := OpenStore(fileDSN(filepath.Join(dbDir, "test.db")))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = store.DB().Close() })
	clock := newFakeClock()
	clock.now = time.Now().UTC().Truncate(time.Second) // 置き場のファイルの更新時刻（本物の時刻）と、年齢を比べるため
	app := newApp(store, clock, testJWTSecret)
	e := &phEnv{testEnv: &testEnv{store: store, clock: clock, h: withAccessLog(app.log, app.serve)}, app: app, dir: dir, dbDir: dbDir, seq: 100}
	e.o = e.signup(t, 1)
	e.x = e.signup(t, 2)
	e.r = asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	return e
}

func (e *phEnv) nextUser() int { e.seq++; return e.seq }

func (e *phEnv) newRecipe(t *testing.T, s session) int64 {
	t.Helper()
	return asInt(e.mustRecipe(t, s.access, validRecipe())["id"])
}

func phURL(recipe int64) string { return fmt.Sprintf("/api/recipes/%d/photo", recipe) }

// raw は、写真の道に 1 回送る（本文・長さは呼び出し側が決める）
func (e *phEnv) raw(method string, recipe int64, token, key string, rq phReq) *httptest.ResponseRecorder {
	return e.rawTo(method, phURL(recipe), token, key, rq)
}

func (e *phEnv) rawTo(method, target, token, key string, rq phReq) *httptest.ResponseRecorder {
	var body io.Reader = rq.body
	if body == nil {
		body = http.NoBody
	}
	req := httptest.NewRequest(method, target, body)
	if rq.ctype != "" {
		req.Header.Set("Content-Type", rq.ctype)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	if rq.body != nil {
		req.ContentLength = rq.cl
	}
	rec := httptest.NewRecorder()
	e.h.ServeHTTP(rec, req)
	return rec
}

// put は、ふつうの PUT（欄 file に parts を入れる）
func (e *phEnv) put(token string, recipe int64, key string, parts ...phPart) *httptest.ResponseRecorder {
	return e.raw("PUT", recipe, token, key, phReqOf(parts...))
}

// putImg は、画像 1 枚を、その形式のふつうの名前で送る
func (e *phEnv) putImg(token string, recipe int64, key string, data []byte) *httptest.ResponseRecorder {
	return e.put(token, recipe, key, phAuto(data))
}

func (e *phEnv) del(token string, recipe int64) *httptest.ResponseRecorder {
	return e.raw("DELETE", recipe, token, "", phReq{})
}

// putOK は、置けること（201 または 200）を確かめて、返事の photo を返す
func (e *phEnv) putOK(t *testing.T, token string, recipe int64, data []byte) (url string, w, h int) {
	t.Helper()
	rec := e.putImg(token, recipe, nextKey(), data)
	if rec.Code != 201 && rec.Code != 200 {
		t.Fatalf("写真を置けない: %d %s", rec.Code, rec.Body.String())
	}
	return phPhoto(t, rec)
}

// phPhoto は、成功の返事の photo を、キーがちょうど url・width・height かを確かめて返す
func phPhoto(t *testing.T, rec *httptest.ResponseRecorder) (url string, w, h int) {
	t.Helper()
	m := decodeMap(t, rec)
	if len(m) != 1 {
		t.Errorf("返事のキーが photo だけではない: %s", rec.Body.String())
	}
	p, ok := m["photo"].(map[string]any)
	if !ok || len(p) != 3 {
		t.Fatalf("photo が {url,width,height} の 3 つではない: %s", rec.Body.String())
	}
	url, _ = p["url"].(string)
	return url, int(asInt(p["width"])), int(asInt(p["height"]))
}

// ---- 置き場・DB の中身 ----

// objects は、置き場にある物（キー → 中身）。決まりのキーでない物があれば、その場で失敗にする（ごみを残さない）
func (e *phEnv) objects(t *testing.T) map[string][]byte {
	t.Helper()
	out := map[string][]byte{}
	_ = filepath.Walk(e.dir, func(p string, info os.FileInfo, err error) error {
		if err != nil || info.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(e.dir, p)
		rel = filepath.ToSlash(rel)
		if !phKeyRe.MatchString(rel) {
			t.Errorf("置き場に、決まりのキーでない物がある（ごみ・一時ファイルを残さない）: %s", rel)
			return nil
		}
		b, rerr := os.ReadFile(p)
		if rerr != nil {
			t.Errorf("置き場の物を読めない: %v", rerr)
		}
		out[rel] = b
		return nil
	})
	return out
}

// objectKeys は、置き場にある物のキーだけ（中身は読まない。何千回も呼ぶマスの表で重くならないように）。
// filepath.WalkDir を使う（2026-11-27）：Walk はファイルごとに Lstat を呼び、Windows では写真の表の時間の 6 割になっていた。
// WalkDir はフォルダーの一覧の情報だけで判定するので、見るもの（キーの一覧）は同じで速い
func (e *phEnv) objectKeys(t *testing.T) []string {
	t.Helper()
	var out []string
	_ = filepath.WalkDir(e.dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		rel, _ := filepath.Rel(e.dir, p)
		rel = filepath.ToSlash(rel)
		if !phKeyRe.MatchString(rel) {
			t.Errorf("置き場に、決まりのキーでない物がある（ごみ・一時ファイルを残さない）: %s", rel)
			return nil
		}
		out = append(out, rel)
		return nil
	})
	sort.Strings(out)
	return out
}

func phKeys(m map[string][]byte) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

type phRow struct {
	id, user, recipe int64
	key              string
	bytes            int64
	w, h             int
	ctype, createdAt string
}

func (e *phEnv) row(t *testing.T, recipe int64) (phRow, bool) {
	t.Helper()
	var r phRow
	err := e.store.DB().QueryRow(`SELECT id, user_id, recipe_id, key, bytes, width, height, content_type, created_at FROM photos WHERE recipe_id = ?`, recipe).
		Scan(&r.id, &r.user, &r.recipe, &r.key, &r.bytes, &r.w, &r.h, &r.ctype, &r.createdAt)
	if err != nil {
		return phRow{}, false
	}
	return r, true
}

func (e *phEnv) photoRows(t *testing.T) int { return e.count(t, "SELECT COUNT(*) FROM photos") }
func (e *phEnv) photoKeyRows(t *testing.T) int {
	return e.count(t, "SELECT COUNT(*) FROM photo_keys")
}

// referenced は、photos の行が指しているキーの全部
func (e *phEnv) referenced(t *testing.T) []string {
	t.Helper()
	rows, err := e.store.DB().Query("SELECT key FROM photos ORDER BY key")
	if err != nil {
		t.Fatalf("photos を読めない: %v", err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var k string
		_ = rows.Scan(&k)
		out = append(out, k)
	}
	return out
}

// phState は、「断ったとき・失敗したときに何も変わらない」を、前後で比べるための写し
type phState struct {
	keys    []string // 置き場のキー
	rows    string   // photos の (recipe_id, key)
	keyRows int
}

func (e *phEnv) state(t *testing.T) phState {
	t.Helper()
	rows, keyRows := e.dbState(t)
	return phState{e.objectKeys(t), rows, keyRows}
}

// dbState は、photos の (recipe_id, key) と photo_keys の行数（置き場を読めないときも使える）
func (e *phEnv) dbState(t *testing.T) (string, int) {
	t.Helper()
	var sb strings.Builder
	rows, err := e.store.DB().Query("SELECT recipe_id, key FROM photos ORDER BY recipe_id")
	if err != nil {
		t.Fatalf("photos を読めない: %v", err)
	}
	for rows.Next() {
		var r int64
		var k string
		_ = rows.Scan(&r, &k)
		fmt.Fprintf(&sb, "%d=%s;", r, k)
	}
	rows.Close()
	return sb.String(), e.photoKeyRows(t)
}

func (s phState) String() string {
	return fmt.Sprintf("置き場 %v / photos %q / photo_keys %d 行", s.keys, s.rows, s.keyRows)
}

func (e *phEnv) assertSame(t *testing.T, what string, before phState) {
	t.Helper()
	if after := e.state(t); after.String() != before.String() {
		t.Errorf("%s：何も変わらないはずが変わった。\n前 %s\n後 %s", what, before, after)
	}
}

// ---- 置き場を壊す・直す・時計を合わせる ----

// breakDir は、置き場のフォルダをふつうのファイルに置きかえる（置けない＝S3 の失敗）。直すのは repairDir
func (e *phEnv) breakDir(t *testing.T) map[string][]byte {
	t.Helper()
	saved := e.objects(t)
	if err := os.RemoveAll(e.dir); err != nil {
		t.Fatalf("置き場を消せない: %v", err)
	}
	if err := os.WriteFile(e.dir, []byte("not a directory"), 0o644); err != nil {
		t.Fatalf("置き場を壊せない: %v", err)
	}
	return saved
}

func (e *phEnv) repairDir(t *testing.T, saved map[string][]byte) {
	t.Helper()
	if err := os.Remove(e.dir); err != nil {
		t.Fatalf("置き場を直せない: %v", err)
	}
	if err := os.MkdirAll(e.dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for k, b := range saved {
		e.place(t, k, b, e.clock.Now())
	}
}

// place は、置き場にキー key の物を直接置き、更新時刻を at にする（孤児・古い物を作る）
func (e *phEnv) place(t *testing.T, key string, data []byte, at time.Time) {
	t.Helper()
	p := filepath.Join(e.dir, filepath.FromSlash(key))
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, data, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(p, at, at); err != nil {
		t.Fatal(err)
	}
}

// livePhotoRow は、x のレシピを 1 件作り、写真の行だけを DB に入れて、そのキーを返す（置き場には置かない）。
// 掃除の歯止め（DB の写真が 0 枚なら止める＝photos_sweep_guard_test.go）にかからない、ふつうの本番の形にするため
func (e *phEnv) livePhotoRow(t *testing.T) string {
	t.Helper()
	recipe := asInt(e.mustRecipe(t, e.x.access, validRecipe())["id"])
	key := phNewKey("jpg")
	e.exec(t, `INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at)
	           VALUES (?, ?, ?, 6, 1, 1, 'image/jpeg', ?)`, e.x.id, recipe, key, formatTS(e.clock.Now()))
	return key
}

// livePhoto は、livePhotoRow に加えて、置き場にも物を置く（古い時刻で。DB が指しているので掃除は消さない）
func (e *phEnv) livePhoto(t *testing.T) string {
	t.Helper()
	key := e.livePhotoRow(t)
	e.place(t, key, []byte("living"), e.clock.Now().Add(-48*time.Hour))
	return key
}

// objectsExcept は、置き場の物のうち、keep 以外のキー（生きている写真を数えない）
func (e *phEnv) objectsExcept(t *testing.T, keep string) map[string][]byte {
	t.Helper()
	out := e.objects(t)
	delete(out, keep)
	return out
}

var phKeySeq atomic.Int64

// newKey は、決まりの形の（まだ使っていない）キーを作る
func phNewKey(ext string) string { return fmt.Sprintf("photos/%032x.%s", phKeySeq.Add(1)+1<<40, ext) }

// stuckDelete は、置き場の物を「消せない形」に置きかえる（ファイルを、中身のあるフォルダにする）。S3 の削除の失敗の代わり
func (e *phEnv) stuckDelete(t *testing.T, key string) {
	t.Helper()
	p := filepath.Join(e.dir, filepath.FromSlash(key))
	if err := os.Remove(p); err != nil {
		t.Fatalf("置き場の物を外せない: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(p, "child"), 0o755); err != nil {
		t.Fatal(err)
	}
}

// markRestore は、戻しの印（.restore-done）を、更新時刻 at で作る
func (e *phEnv) markRestore(t *testing.T, at time.Time) {
	t.Helper()
	p := filepath.Join(e.dbDir, ".restore-done")
	if err := os.WriteFile(p, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(p, at, at); err != nil {
		t.Fatal(err)
	}
}

// sweep は、掃除（cleanupLoop の 1 回目）を 1 回だけ動かして、終わるまで待つ。
// cleanupLoop は、最初に run() を 1 回してから合図を待つので、先に止めても 1 回目は必ず動く（待つのは合図で、時間ではない）
func (e *phEnv) sweep() {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		cleanupLoop(ctx, e.store, e.clock, cleanupInterval)
		close(done)
	}()
	cancel()
	<-done
}

// ---- 札 ----

// phExpired は、署名は正しく、期限だけ切れた札
func phExpired(t *testing.T, tok string) string {
	t.Helper()
	h, c, _ := jwtParts(t, tok)
	c["exp"] = json.Number("1")
	return signJWT("HS256", testJWTSecret, h, c)
}

// ---- 小さな部品の確かめ用 ----

func phTinyJPEG() []byte { return phJPEG(8, 8) }

func phContains(b []byte, s string) bool { return bytes.Contains(b, []byte(s)) }

// phAssertErr は、写真の道のエラー（共通の形：code・detail・fields）を確かめて、fields を返す
func phAssertErr(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) map[string]string {
	t.Helper()
	return assertErr(t, rec, status, code)
}

// phAssertFileField は、400 の返事に fields.file があることを確かめる
func phAssertFileField(t *testing.T, rec *httptest.ResponseRecorder, what string) {
	t.Helper()
	f := phAssertErr(t, rec, 400, phCodeInvalid)
	if f["file"] == "" {
		t.Errorf("%s：fields.file がない: %s", what, rec.Body.String())
	}
}

// phAssertRate は、写真の上限の 429（code・detail あり・fields なし）を確かめる。retry が true なら Retry-After（1 以上の秒）も
func phAssertRate(t *testing.T, rec *httptest.ResponseRecorder, code string, retry bool) {
	t.Helper()
	if f := assertErr(t, rec, 429, code); f != nil {
		t.Errorf("429 に fields が付いている: %s", rec.Body.String())
	}
	v := rec.Header().Values("Retry-After")
	switch {
	case retry && len(v) != 1:
		t.Errorf("Retry-After がない（%s）: %v", code, v)
	case retry:
		var n int
		if _, err := fmt.Sscanf(v[0], "%d", &n); err != nil || n < 1 {
			t.Errorf("Retry-After = %q、1 以上の秒のはず", v[0])
		}
	case !retry && len(v) != 0:
		t.Errorf("Retry-After が付いている（%s は付けない）: %v", code, v)
	}
}

// ---------------------------------------------------------------------------
// 部品の自己確認（今も通る。画像の部品が壊れていて、実装のせいにならないように）
// ---------------------------------------------------------------------------

func TestPhotosFixtures_BuildersAreValid(t *testing.T) {
	// 本物の JPEG・PNG は標準ライブラリで読める
	if _, err := jpeg.Decode(bytes.NewReader(phJPEG(16, 16))); err != nil {
		t.Errorf("phJPEG が読めない: %v", err)
	}
	if _, err := png.Decode(bytes.NewReader(phPNGReal(16, 16))); err != nil {
		t.Errorf("phPNGReal が読めない: %v", err)
	}
	// 縦横だけ決めた偽物は、ヘッダーだけ読むと縦横が合う（画像全体は描けない）
	for _, c := range []struct {
		name string
		data []byte
		w, h int
	}{
		{"fake PNG", phFakePNG(4000, 4000), 4000, 4000},
		{"fake JPEG", phFakeJPEG(4096, 3906), 4096, 3906},
	} {
		cfg, _, err := image.DecodeConfig(bytes.NewReader(c.data))
		if err != nil || cfg.Width != c.w || cfg.Height != c.h {
			t.Errorf("%s：DecodeConfig = %+v, %v、期待 %dx%d", c.name, cfg, err, c.w, c.h)
		}
	}
	// ちょうど 2 MB の JPEG が作れ、COM を足しても読める
	for _, n := range []int{phMaxFile, phMaxFile + 1} {
		b := phPadJPEG(phJPEG(32, 32), n)
		if len(b) != n {
			t.Errorf("phPadJPEG の長さ = %d、期待 %d", len(b), n)
		}
		if _, err := jpeg.Decode(bytes.NewReader(b)); err != nil {
			t.Errorf("COM で埋めた JPEG が読めない（%d）: %v", n, err)
		}
	}
	// メタ情報つき → 取りのぞいたものは、元の画像に ICC などだけ足した形（目印が残っていない・ICC の目印は残る）
	jin, jwant := phJPEGWithMeta(phJPEG(16, 16))
	pin, pwant := phPNGWithMeta(phPNGReal(16, 16))
	win, wwant := phWebPWithMeta(8, 8)
	for name, p := range map[string][2][]byte{"JPEG": {jin, jwant}, "PNG": {pin, pwant}, "WebP": {win, wwant}} {
		if !phContains(p[0], phSentinelPrefix) || phContains(p[1], phSentinelPrefix) {
			t.Errorf("%s：入力に目印があり、あるべき書き出しに目印がないはず", name)
		}
		if !phContains(p[0], phICCKeep) || !phContains(p[1], phICCKeep) {
			t.Errorf("%s：ICC の目印は、入力にも書き出しにも残るはず", name)
		}
	}
	if _, err := jpeg.Decode(bytes.NewReader(jin)); err != nil {
		t.Errorf("メタ情報つき JPEG が読めない: %v", err)
	}
	if _, err := jpeg.Decode(bytes.NewReader(jwant)); err != nil {
		t.Errorf("あるべき JPEG が読めない: %v", err)
	}
	if _, err := png.Decode(bytes.NewReader(pin)); err != nil {
		t.Errorf("メタ情報つき PNG が読めない: %v", err)
	}
	if _, err := png.Decode(bytes.NewReader(pwant)); err != nil {
		t.Errorf("あるべき PNG が読めない: %v", err)
	}
	// WebP の RIFF の大きさは、ファイルの長さ − 8
	for _, b := range [][]byte{win, wwant, phWebPBuild(phVP8L(3, 3)), phWebPBuild(phVP8(5, 5))} {
		if int(binary.LittleEndian.Uint32(b[4:])) != len(b)-8 {
			t.Errorf("WebP の RIFF の大きさが合わない")
		}
	}
}

func TestPhotosFixtures_KeyShape(t *testing.T) {
	for _, ext := range []string{"jpg", "png", "webp"} {
		if k := phNewKey(ext); !phKeyRe.MatchString(k) {
			t.Errorf("phNewKey が決まりの形でない: %s", k)
		}
	}
	if phKeyRe.MatchString("photos/../x.jpg") || phKeyRe.MatchString("photos/abc.gif") {
		t.Errorf("決まりのキーの正規表現がゆるすぎる")
	}
}
