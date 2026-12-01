package main

// 3-5 写真（サーバー）の 1 回目のレビュー（必須 2・推奨 5・任意 3・穴 5）の指摘を直すための、落ちるテスト。
// 決まりの本体は docs/photo-design.md（3 節・4 節・5 節・6 節・7 節・8 節の P4・P7・P12・P20）。
//   必須 1   同じ番号札で別のレシピに PUT すると 409（写真の道と、作ってみた〔cook_keys〕の道）。投稿の道は対象を持たないので変えない
//   推奨 1   消した写真が URL を知る人に見え続けることを、画面の文言で知らせる（photos_docs_test.go の側で確かめる）
//   推奨 2   写真の PUT だけ、読み取りと書き出しの時間切れを延ばす
//   推奨 3   メタ情報の消し方は許可リスト（残す物だけを通す）
//   推奨 4   WebP は VP8X があっても、中の画像（VP8・VP8L）の縦横を読んで検査する
//   任意 2   置き場の設定は、起動で 1 回だけ読む
//   穴 5     マイ記録の一覧（定番・作りたい）の photo の値

import (
	"bytes"
	"context"
	"fmt"
	"image/jpeg"
	"image/png"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// 必須 1：同じ番号札を別のレシピに使ったら、はっきり断る（409）
// ---------------------------------------------------------------------------

// phAssertKeyConflict は、409 の返事（code=conflict・fields.idempotencyKey・日本語の detail）を確かめる
func phAssertKeyConflict(t *testing.T, rec *httptest.ResponseRecorder, what string) {
	t.Helper()
	f := phAssertErr(t, rec, 409, "conflict")
	if f["idempotencyKey"] == "" {
		t.Errorf("%s：409 に fields.idempotencyKey がない: %s", what, rec.Body.String())
	}
	if d, _ := decodeMap(t, rec)["detail"].(string); d == "" || !strings.ContainsAny(d, "ぁあいうえおかきくけこ") {
		t.Errorf("%s：409 の detail が日本語でない: %q", what, d)
	}
}

// R1 に付けた札を R2 に使うと 409。R2 には何も付かず、R1 の写真も置き場も変わらない。
// 「ある」の対：同じ札を R1 に使えば 200 で最初の返事。R2 に別の札なら 201
func TestPhotoReview1_SameKeyOtherRecipeIs409(t *testing.T) {
	e := newPhEnv(t)
	r2 := e.newRecipe(t, e.o)
	key := nextKey()
	rec1 := e.putImg(e.o.access, e.r, key, phTinyJPEG())
	assertStatus(t, rec1, 201)
	url1, _, _ := phPhoto(t, rec1)
	before := e.state(t)

	phAssertKeyConflict(t, e.putImg(e.o.access, r2, key, phJPEG(20, 20)), "別のレシピに同じ札")
	e.assertSame(t, "別のレシピに同じ札（置き場・photos・photo_keys とも変えない）", before)
	if _, ok := e.row(t, r2); ok {
		t.Errorf("断ったのに R2 に写真が付いた")
	}
	// 検査で断られる中身でも、番号札の確認が先（D2）なので 409
	phAssertKeyConflict(t, e.put(e.o.access, r2, key, phFile("a.gif", "image/gif", []byte("GIF89a\x01\x00\x01\x00"))), "壊れた中身でも番号札が先")

	rec := e.putImg(e.o.access, e.r, key, phJPEG(30, 30))
	assertStatus(t, rec, 200)
	if u, _, _ := phPhoto(t, rec); u != url1 {
		t.Errorf("同じレシピへの 2 回目の url = %s、期待 最初と同じ %s", u, url1)
	}
	assertStatus(t, e.putImg(e.o.access, r2, nextKey(), phTinyJPEG()), 201)
}

// 最初のレシピが消えていても、その札を別のレシピに使えば 409（札の行は残っているので、前の返事を返さない）
func TestPhotoReview1_SameKeyAfterFirstRecipeDeletedIs409(t *testing.T) {
	e := newPhEnv(t)
	r2 := e.newRecipe(t, e.o)
	key := nextKey()
	assertStatus(t, e.putImg(e.o.access, e.r, key, phTinyJPEG()), 201)
	assertStatus(t, e.deleteRecipe(e.o.access, e.r), 204)
	before := e.state(t)
	phAssertKeyConflict(t, e.putImg(e.o.access, r2, key, phTinyJPEG()), "最初のレシピが消えたあと")
	e.assertSame(t, "最初のレシピが消えたあと", before)
}

// 別の人の同じ札は、別の札として扱う（(user_id, key) で 1 行）：他人のレシピへは 403 のまま
func TestPhotoReview1_OtherUsersKeyIsNotAConflict(t *testing.T) {
	e := newPhEnv(t)
	xr := e.newRecipe(t, e.x)
	key := nextKey()
	assertStatus(t, e.putImg(e.o.access, e.r, key, phTinyJPEG()), 201)
	assertStatus(t, e.putImg(e.x.access, xr, key, phTinyJPEG()), 201)
}

// 鍵の中の確かめ（savePhotoRow）でも、行の recipe_id が今のレシピとちがえば 409 で、今置いた物を消す。
// 置いている間に、同じ札の行が別のレシピで先にできた形を、差しこみ口で作る。同じレシピなら今までどおり 200（最初の返事）
func TestPhotoReview1_InTxRecheckConflict(t *testing.T) {
	e := newPhEnv(t)
	r2 := e.newRecipe(t, e.o)
	key := nextKey()
	insert := func() {
		e.exec(t, "INSERT INTO photo_keys (key, user_id, recipe_id, photo_json, created_at) VALUES (?, ?, ?, ?, ?)",
			key, e.o.id, e.r, `{"url":"/photos/00000000000000000000000000000000.jpg","width":1,"height":1}`, formatTS(e.clock.Now()))
	}
	before := e.state(t)
	var called bool
	e.onPhoto(&called, insert)
	phAssertKeyConflict(t, e.putImg(e.o.access, r2, key, phTinyJPEG()), "置いている間に別のレシピで札ができた")
	if !called {
		t.Fatalf("beforeTxHook(\"photo\") が呼ばれていない")
	}
	if got := e.objectKeys(t); strings.Join(got, ",") != strings.Join(before.keys, ",") {
		t.Errorf("409 なのに今置いた物が残った。前 %v 後 %v", before.keys, got)
	}
	if _, ok := e.row(t, r2); ok {
		t.Errorf("409 なのに R2 に写真が付いた")
	}

	// 同じレシピなら 200（札の行の返事）で、今置いた物は消す
	e2 := newPhEnv(t)
	key2 := nextKey()
	var called2 bool
	e2.onPhoto(&called2, func() {
		e2.exec(t, "INSERT INTO photo_keys (key, user_id, recipe_id, photo_json, created_at) VALUES (?, ?, ?, ?, ?)",
			key2, e2.o.id, e2.r, `{"url":"/photos/00000000000000000000000000000000.jpg","width":1,"height":1}`, formatTS(e2.clock.Now()))
	})
	rec := e2.putImg(e2.o.access, e2.r, key2, phTinyJPEG())
	assertStatus(t, rec, 200)
	if u, _, _ := phPhoto(t, rec); u != "/photos/00000000000000000000000000000000.jpg" {
		t.Errorf("同じレシピの 2 回目の url = %s（札の行の返事のはず）", u)
	}
	if n := len(e2.objectKeys(t)); n != 0 {
		t.Errorf("200（札の行の返事）なのに今置いた物が %d 個残った", n)
	}
}

// 作ってみた：同じ札を別のレシピに使うと 409（記録は増えない）。同じレシピなら 200。
// 消した記録の札は、別のレシピへでも 404 のまま（記録がないので、どのレシピの札だったか分からない。生き返らせない）
func TestCooks_CK20_SameKeyOtherRecipeIs409(t *testing.T) {
	e := newCkEnv(t)
	a := e.signup(t, 2)
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	key := nextKey()
	m1 := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "good"}, key), 201)
	phAssertKeyConflict(t, e.cook(a.access, r2, map[string]any{"result": "good"}, key), "別のレシピに同じ札")
	if e.cooks(t) != 1 || e.cookKeys(t) != 1 || e.writeLogN(t) != 1 {
		t.Errorf("409 のあとの cooks=%d cook_keys=%d write_log=%d、期待 1・1・1", e.cooks(t), e.cookKeys(t), e.writeLogN(t))
	}
	m2 := okMap(t, e.cook(a.access, e.r, map[string]any{"result": "fail", "reasons": []string{"taste"}}, key), 200)
	if asInt(dig(m2, "cook", "id")) != asInt(dig(m1, "cook", "id")) {
		t.Errorf("同じレシピの 2 回目は最初の記録のはず: %v", m2["cook"])
	}
	okMap(t, e.cook(a.access, r2, map[string]any{"result": "good"}, nextKey()), 201)

	// 消した記録の札
	assertStatus(t, e.call("DELETE", fmt.Sprintf("/api/cooks/%d", asInt(dig(m1, "cook", "id"))), nil, a.access), 204)
	assertErr(t, e.cook(a.access, r2, map[string]any{"result": "good"}, key), 404, "not_found")
}

// 作ってみたの鍵の中の確かめ（insertCook）でも、別のレシピの札なら 409 で、何も書かない
func TestCooks_CK20_InTxRecheckConflict(t *testing.T) {
	e, app := newCkHookEnv(t)
	a := e.signup(t, 2)
	r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
	key := nextKey()
	app.beforeTxHook = func(op string) {
		if op != "cook" {
			return
		}
		app.beforeTxHook = nil
		e.exec(t, "INSERT INTO cooks (user_id, recipe_id, recipe_title, result, reasons, note, created_at) VALUES (?, ?, 'x', 'good', '', '', ?)",
			a.id, e.r, formatTS(e.clock.Now()))
		e.exec(t, "INSERT INTO cook_keys (user_id, key, cook_id) VALUES (?, ?, (SELECT MAX(id) FROM cooks))", a.id, key)
	}
	phAssertKeyConflict(t, e.cook(a.access, r2, map[string]any{"result": "good"}, key), "鍵の中の確かめ")
	if e.cooks(t) != 1 || e.cookKeys(t) != 1 || e.writeLogN(t) != 0 {
		t.Errorf("409 のあとの cooks=%d cook_keys=%d write_log=%d、期待 1・1・0（先にできた分だけ）", e.cooks(t), e.cookKeys(t), e.writeLogN(t))
	}
}

// ---------------------------------------------------------------------------
// 推奨 2：写真の PUT だけ、読み取りと書き出しの時間切れを延ばす
// ---------------------------------------------------------------------------

// phDeadlineRec は、SetReadDeadline・SetWriteDeadline の呼び出しを覚える ResponseWriter（本物のサーバーの接続の代わり）
type phDeadlineRec struct {
	*httptest.ResponseRecorder
	reads, writes []time.Time
	writesAtReply int // 返事を書き始めた時点で、書き出しの期限を延ばし終えていた回数
	replied       bool
}

func (r *phDeadlineRec) noteReply() {
	if !r.replied {
		r.replied, r.writesAtReply = true, len(r.writes)
	}
}
func (r *phDeadlineRec) WriteHeader(code int) {
	r.noteReply()
	r.ResponseRecorder.WriteHeader(code)
}
func (r *phDeadlineRec) Write(b []byte) (int, error) {
	r.noteReply()
	return r.ResponseRecorder.Write(b)
}

func (r *phDeadlineRec) SetReadDeadline(t time.Time) error { r.reads = append(r.reads, t); return nil }
func (r *phDeadlineRec) SetWriteDeadline(t time.Time) error {
	r.writes = append(r.writes, t)
	return nil
}

func (e *phEnv) serveWithDeadlines(method string, recipe int64, token, key string, rq phReq) (*phDeadlineRec, time.Time, time.Time) {
	var body *bytes.Reader
	if b, ok := rq.body.(*bytes.Reader); ok {
		body = b
	} else {
		body = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, phURL(recipe), body)
	if rq.ctype != "" {
		req.Header.Set("Content-Type", rq.ctype)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if key != "" {
		req.Header.Set("Idempotency-Key", key)
	}
	rec := &phDeadlineRec{ResponseRecorder: httptest.NewRecorder()}
	t0 := time.Now()
	e.h.ServeHTTP(rec, req)
	return rec, t0, time.Now()
}

// 写真の PUT：読み取りは約 60 秒、書き出しは「読み取り 60 秒＋置き場に置く時間（photoPutTimeout）＋余裕」。
// 本文を読む前に延ばす（遅い回線の 2 MB を、既定の 15 秒で切らない）。
// どの相手に延ばすか（札の種類 × 行き先 × メソッド）は photos_deadline_test.go の全マスの表で確かめる
func TestPhotoReview1_PutExtendsDeadlines(t *testing.T) {
	e := newPhEnv(t)
	rec, t0, t1 := e.serveWithDeadlines("PUT", e.r, e.o.access, nextKey(), phReqOf(phAuto(phTinyJPEG())))
	assertStatus(t, rec.ResponseRecorder, 201)
	if len(rec.reads) != 1 || len(rec.writes) != 2 {
		t.Fatalf("SetReadDeadline %d 回・SetWriteDeadline %d 回、期待 1 回・2 回（最初と、順番が来たところ）", len(rec.reads), len(rec.writes))
	}
	const readWindow = 60 * time.Second
	if d := rec.reads[0]; d.Before(t0.Add(readWindow)) || d.After(t1.Add(readWindow)) {
		t.Errorf("読み取りの期限 = 要求の開始から %v、期待 60 秒", d.Sub(t0))
	}
	lo := t0.Add(readWindow + photoPutTimeout)
	hi := t1.Add(readWindow + photoPutTimeout + 30*time.Second)
	if d := rec.writes[0]; d.Before(lo) || d.After(hi) {
		t.Errorf("書き出しの期限 = 要求の開始から %v、期待 読み取り 60 秒 ＋ 置き場 %v 以上・余裕 30 秒以内", d.Sub(t0), photoPutTimeout)
	}
	// 書き出しは、本文を読み終える最長の時刻（読み取りの期限）より後（置く時間を残す）
	if !rec.writes[0].After(rec.reads[0].Add(photoPutTimeout - time.Second)) {
		t.Errorf("書き出しの期限が、読み取りの期限 ＋ 置き場の時間に足りない")
	}
}

// ---------------------------------------------------------------------------
// 推奨 3：メタ情報の消し方は許可リスト（画像に必要な物だけを通す）
// ---------------------------------------------------------------------------

func phJPEGDrop(marker byte, name string) []byte {
	return phSeg(marker, phSentinel(name))
}

// JPEG：許可リストの外のセグメントは、1 つも残らない（APP1・APP3〜APP13・APP15・COM・JPGn）。残るのは元の画像そのもの。画像として読める
func TestPhotoReview1_JPEGDropsEverythingOutsideAllowList(t *testing.T) {
	plain := phJPEG(24, 16)
	var segs [][]byte
	var names []string
	for _, m := range []byte{0xE1, 0xE3, 0xE4, 0xE5, 0xE6, 0xE7, 0xE8, 0xE9, 0xEA, 0xEB, 0xEC, 0xED, 0xEF, 0xFE, 0xF0, 0xF5, 0xFD} {
		name := fmt.Sprintf("seg%02X", m)
		names = append(names, name)
		segs = append(segs, phJPEGDrop(m, name))
	}
	in := phJPEGWith(plain, segs...)
	c, err := inspectPhoto(in)
	if err != nil {
		t.Fatalf("inspectPhoto: %v", err)
	}
	for _, n := range names {
		if phContains(c.data, n) {
			t.Errorf("許可リストの外のセグメント（%s）が出力に残った", n)
		}
	}
	if !bytes.Equal(c.data, plain) {
		t.Errorf("出力が元の画像（メタ情報なし）と同じでない（%d バイト、期待 %d）", len(c.data), len(plain))
	}
	img, err := jpeg.Decode(bytes.NewReader(c.data))
	if err != nil || img.Bounds().Dx() != 24 || img.Bounds().Dy() != 16 {
		t.Errorf("出力が画像として読めない: %v", err)
	}
}

// JPEG：許可リストの中（APP0・APP2・APP14・DRI）は、順序もそのまま残る（全部消した実装を見分ける）
func TestPhotoReview1_JPEGKeepsAllowList(t *testing.T) {
	plain := phJPEG(16, 16)
	app14 := phSeg(0xEE, []byte("Adobe\x00\x64\x00\x00\x00\x00\x01"))
	dri := phSeg(0xDD, []byte{0x00, 0x10})
	keep := [][]byte{phJFIF, phICCSeg, app14, dri}
	in := phJPEGWith(plain, phJPEGDrop(0xE1, "x1"), keep[0], phJPEGDrop(0xE3, "x3"), keep[1], phJPEGDrop(0xFE, "xc"), keep[2], keep[3])
	c, err := inspectPhoto(in)
	if err != nil {
		t.Fatalf("inspectPhoto: %v", err)
	}
	want := phJPEGWith(plain, keep...)
	if !bytes.Equal(c.data, want) {
		t.Errorf("許可リストの中のセグメントが、そのままの順序で残っていない（%d バイト、期待 %d）", len(c.data), len(want))
	}
}

// R5：APP0・APP2・APP14 は、マーカーの種類だけでなく**中身の見出し**を見て通す。
// APP0 は `JFIF\0`（JFXX は落とす。埋め込みサムネイルに位置情報つき JPEG が入りうる）・APP2 は `ICC_PROFILE\0`（MPF などは落とす）・APP14 は `Adobe`。
// 悪い例の表：見出しがちがう・見出しがない・短すぎるものは出力に残らない。「ある」の対：本物の JFIF・ICC・Adobe は残る
func TestPhotoReview1_JPEGAppSegmentHeaders(t *testing.T) {
	plain := phJPEG(20, 14)
	good := [][]byte{
		phJFIF,
		phICCSeg,
		phSeg(0xEE, []byte("Adobe\x00\x64\x00\x00\x00\x00\x01")),
	}
	bad := []struct {
		name string
		seg  []byte
	}{
		{"APP0 JFXX（埋め込みサムネイル）", phSeg(0xE0, append([]byte("JFXX\x00\x10"), phSentinel("JFXX")...))},
		{"APP0 見出しなし", phSeg(0xE0, phSentinel("APP0none"))},
		{"APP0 JFIF の終端の 0 がない", phSeg(0xE0, append([]byte("JFIF"), phSentinel("APP0nonul")...))},
		{"APP0 空", phSeg(0xE0, nil)},
		{"APP2 MPF", phSeg(0xE2, append([]byte("MPF\x00"), phSentinel("MPF")...))},
		{"APP2 見出しなし", phSeg(0xE2, phSentinel("APP2none"))},
		{"APP2 ICC_PROFILE の終端の 0 がない", phSeg(0xE2, append([]byte("ICC_PROFILE"), phSentinel("APP2nonul")...))},
		{"APP2 空", phSeg(0xE2, nil)},
		{"APP14 見出しなし", phSeg(0xEE, phSentinel("APP14none"))},
		{"APP14 Adobe の途中まで", phSeg(0xEE, []byte("Adob"))},
		{"APP14 空", phSeg(0xEE, nil)},
	}
	for _, b := range bad {
		in := phJPEGWith(plain, good[0], b.seg, good[1], good[2])
		c, err := inspectPhoto(in)
		if err != nil {
			t.Errorf("%s：inspectPhoto: %v", b.name, err)
			continue
		}
		if phContains(c.data, phSentinelPrefix) {
			t.Errorf("%s：見出しのちがうセグメントの中身が出力に残った", b.name)
		}
		if want := phJPEGWith(plain, good...); !bytes.Equal(c.data, want) {
			t.Errorf("%s：出力が「本物の JFIF・ICC・Adobe だけ」と同じでない（%d バイト、期待 %d）", b.name, len(c.data), len(want))
		}
	}
	// ある の対：本物の 3 つは、順序もそのまま残る
	c, err := inspectPhoto(phJPEGWith(plain, good...))
	if err != nil || !bytes.Equal(c.data, phJPEGWith(plain, good...)) {
		t.Errorf("本物の JFIF・ICC・Adobe が、そのまま残らない: %v", err)
	}
}

// 推奨 1（決定＝A）：許可した物も、既知の長さだけ通す（VP8X の 10 バイトへの切り詰めと同じ形）。
// APP14 は 12 バイト（Adobe ＋ 版 2 ＋ flags0 2 ＋ flags1 2 ＋ transform 1）に切る。APP0 は JFIF 本体の 14 バイトに切り、サムネイル（tx×ty）は落として tx・ty を 0 に書き直す。
// 短すぎる物（APP14 が 12 バイト未満・APP0 が 14 バイト未満）は落とす。悪い例の表と、ある の対（普通の JFIF・Adobe・ICC は、そのまま残り、画像として読める）
func TestPhotoReview1_JPEGAppSegmentKnownLengths(t *testing.T) {
	plain := phJPEG(20, 14)
	adobe12 := []byte("Adobe\x00\x64\x00\x00\x00\x00\x01")
	jfif14 := []byte("JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
	thumb := append(append([]byte{}, jfif14[:12]...), 0x02, 0x02) // tx＝ty＝2 のサムネイルつき
	thumb = append(thumb, phSentinel("JFIFthumb")...)
	cases := []struct {
		name string
		in   [][]byte
		want [][]byte
	}{
		{"APP14 の 12 バイトの後ろに位置情報の文字列", [][]byte{phSeg(0xEE, append(append([]byte{}, adobe12...), phSentinel("APP14tail")...))}, [][]byte{phSeg(0xEE, adobe12)}},
		{"APP0 の JFIF にサムネイルがある（tx・ty を 0 に、サムネイルは落とす）", [][]byte{phSeg(0xE0, thumb)}, [][]byte{phSeg(0xE0, jfif14)}},
		{"APP0 の 14 バイトの後ろだけに文字列（tx・ty は 0）", [][]byte{phSeg(0xE0, append(append([]byte{}, jfif14...), phSentinel("JFIFtail")...))}, [][]byte{phSeg(0xE0, jfif14)}},
		{"APP14 が 12 バイト未満", [][]byte{phSeg(0xEE, adobe12[:11])}, nil},
		{"APP0 が 14 バイト未満", [][]byte{phSeg(0xE0, jfif14[:13])}, nil},
		// ある の対：普通の物は、そのまま
		{"普通の JFIF（14 バイト）・Adobe（12 バイト）・ICC", [][]byte{phJFIF, phSeg(0xEE, adobe12), phICCSeg}, [][]byte{phJFIF, phSeg(0xEE, adobe12), phICCSeg}},
	}
	for _, c := range cases {
		c0, err := inspectPhoto(phJPEGWith(plain, c.in...))
		if err != nil {
			t.Errorf("%s：inspectPhoto: %v", c.name, err)
			continue
		}
		if phContains(c0.data, phSentinelPrefix) {
			t.Errorf("%s：既知の長さより後ろの内容が出力に残った", c.name)
		}
		if want := phJPEGWith(plain, c.want...); !bytes.Equal(c0.data, want) {
			t.Errorf("%s：出力が期待とちがう（%d バイト、期待 %d）", c.name, len(c0.data), len(want))
		}
		if _, err := jpeg.Decode(bytes.NewReader(c0.data)); err != nil {
			t.Errorf("%s：出力が画像として読めない: %v", c.name, err)
		}
	}
}

// 推奨 1：WebP の VP8・VP8L・ICCP・ALPH・VP8X は 1 個だけ。2 個以上は 400（2 個目に自由な内容を持たせない）。ある の対：1 個ずつは通る
func TestPhotoReview1_WebPDuplicateChunks(t *testing.T) {
	icc := phChunk{"ICCP", phICC()}
	alph := phChunk{"ALPH", []byte{0, 1, 2, 3}}
	bad := map[string][]byte{
		"VP8L が 2 個":      phWebPBuild(phVP8X(0, 12, 12), phVP8L(12, 12), phVP8L(12, 12)),
		"VP8 が 2 個":       phWebPBuild(phVP8X(0, 12, 12), phVP8(12, 12), phVP8(12, 12)),
		"VP8 と VP8L":      phWebPBuild(phVP8X(0, 12, 12), phVP8(12, 12), phVP8L(12, 12)),
		"ICCP が 2 個":      phWebPBuild(phVP8X(0x20, 12, 12), icc, icc, phVP8L(12, 12)),
		"ALPH が 2 個":      phWebPBuild(phVP8X(0x10, 12, 12), alph, alph, phVP8(12, 12)),
		"VP8X が 2 個":      phWebPBuild(phVP8X(0, 12, 12), phVP8X(0, 12, 12), phVP8L(12, 12)),
		"ICCP の 2 個目に文字列": phWebPBuild(phVP8X(0x20, 12, 12), icc, phChunk{"ICCP", phSentinel("ICCP2")}, phVP8L(12, 12)),
	}
	for name, in := range bad {
		_, err := inspectPhoto(in)
		var bp *photoBadError
		if !asPhotoBad(err, &bp) {
			t.Errorf("%s：err = %v、期待 400（photoBadError）", name, err)
		}
	}
	good := phWebPBuild(phVP8X(0x20|0x10, 12, 12), icc, alph, phVP8(12, 12))
	if c, err := inspectPhoto(good); err != nil || !bytes.Equal(c.data, good) {
		t.Errorf("1 個ずつなら通り、そのまま残る: %v", err)
	}
}

// 推奨 2：短い VP8X（長さ 0・4・9）は 400。10 ちょうどは通る。9 バイトは、高さの最後の 1 バイトが詰め物（0）で、キャンバス 12×12 に読める形にしてある
// （長さの検査が甘いと、そのまま通ってしまう）
func TestPhotoReview1_WebPShortVP8X(t *testing.T) {
	short := map[string][]byte{
		"長さ 0": nil,
		"長さ 4": {0, 0, 0, 0},
		"長さ 9": {0, 0, 0, 0, 11, 0, 0, 11, 0}, // 幅−1＝11・高さ−1＝11（3 バイト目は詰め物の 0）
	}
	for name, d := range short {
		_, err := inspectPhoto(phWebPBuild(phChunk{"VP8X", d}, phVP8L(12, 12)))
		var bp *photoBadError
		if !asPhotoBad(err, &bp) {
			t.Errorf("%s：err = %v、期待 400（photoBadError）", name, err)
		}
	}
	// ある の対：10 ちょうど
	ok := phWebPBuild(phVP8X(0, 12, 12), phVP8L(12, 12))
	if c, err := inspectPhoto(ok); err != nil || !bytes.Equal(c.data, ok) || c.width != 12 {
		t.Errorf("10 バイトちょうどの VP8X が通らない: %v", err)
	}
}

// PNG：許可リストの外のチャンクは残らない（tIME・独自の補助チャンク・eXIf・tEXt・iTXt・zTXt など）。残るのは元の画像そのもの。画像として読める
func TestPhotoReview1_PNGDropsEverythingOutsideAllowList(t *testing.T) {
	plain := phPNGReal(20, 12)
	var extra []phChunk
	var names []string
	for _, typ := range []string{"tIME", "prVT", "vpAg", "oFFs", "tEXt", "eXIf", "iTXt", "zTXt", "dSIG", "pCAL", "sCAL", "sTER", "sPLT"} {
		names = append(names, typ)
		extra = append(extra, phChunk{typ, phSentinel(typ)})
	}
	in := phPNGInsertAfterIHDR(plain, extra...)
	c, err := inspectPhoto(in)
	if err != nil {
		t.Fatalf("inspectPhoto: %v", err)
	}
	for _, n := range names {
		if phContains(c.data, phSentinelPrefix+n) {
			t.Errorf("許可リストの外のチャンク（%s）が出力に残った", n)
		}
	}
	if !bytes.Equal(c.data, plain) {
		t.Errorf("出力が元の画像（メタ情報なし）と同じでない（%d バイト、期待 %d）", len(c.data), len(plain))
	}
	if img, err := png.Decode(bytes.NewReader(c.data)); err != nil || img.Bounds().Dx() != 20 {
		t.Errorf("出力が画像として読めない: %v", err)
	}
}

// PNG：許可リストの中のチャンクは、順序もそのまま残る
func TestPhotoReview1_PNGKeepsAllowList(t *testing.T) {
	plain := phPNGReal(16, 16)
	keep := []phChunk{
		{"gAMA", []byte{0, 1, 0x86, 0xa0}},
		{"cHRM", make([]byte, 32)},
		{"sRGB", []byte{0}},
		{"iCCP", phPNGICCData()},
		{"sBIT", []byte{8, 8, 8}},
		{"pHYs", []byte{0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1}},
		{"bKGD", []byte{0, 0, 0, 0, 0, 0}},
	}
	var mixed []phChunk
	for i, k := range keep {
		mixed = append(mixed, k, phChunk{"tIME", []byte{0x07, 0xea, 11, byte(i), 0, 0, 0}})
	}
	in := phPNGInsertAfterIHDR(plain, mixed...)
	c, err := inspectPhoto(in)
	if err != nil {
		t.Fatalf("inspectPhoto: %v", err)
	}
	want := phPNGInsertAfterIHDR(plain, keep...)
	if !bytes.Equal(c.data, want) {
		t.Errorf("許可リストの中のチャンクが、そのままの順序で残っていない（%d バイト、期待 %d）", len(c.data), len(want))
	}
}

// WebP：許可リストの外のチャンク（EXIF・XMP・独自。奇数の長さの詰め物つき）は残らない。VP8X の旗は EXIF・XMP を下ろす。残るのは VP8X・ICCP・画像
func TestPhotoReview1_WebPDropsEverythingOutsideAllowList(t *testing.T) {
	icc := phChunk{"ICCP", phICC()}
	in := phWebPBuild(phVP8X(0x20|0x08|0x04, 12, 12), icc, phChunk{"ZZZZ", phSentinel("ZZZZ-odd!")[:21]}, phVP8L(12, 12),
		phChunk{"EXIF", phSentinel("EXIF")}, phChunk{"XMP ", phSentinel("XMP")}, phChunk{"meta", phSentinel("meta")})
	c, err := inspectPhoto(in)
	if err != nil {
		t.Fatalf("inspectPhoto: %v", err)
	}
	for _, n := range []string{"ZZZZ", "EXIF", "XMP", "meta"} {
		if phContains(c.data, phSentinelPrefix+n) {
			t.Errorf("許可リストの外のチャンク（%s）が出力に残った", n)
		}
	}
	want := phWebPBuild(phVP8X(0x20, 12, 12), icc, phVP8L(12, 12))
	if !bytes.Equal(c.data, want) {
		t.Errorf("出力が期待とちがう（%d バイト、期待 %d）", len(c.data), len(want))
	}
}

// WebP：許可リストの中（VP8X・ALPH・ICCP・VP8）は残る。ANMF があれば（どの形でも）動く WebP として 400
func TestPhotoReview1_WebPKeepsAllowListAndRejectsANMF(t *testing.T) {
	icc := phChunk{"ICCP", phICC()}
	alph := phChunk{"ALPH", []byte{0, 1, 2, 3, 4, 5, 6, 7}}
	in := phWebPBuild(phVP8X(0x20|0x10, 12, 12), icc, alph, phVP8(12, 12))
	c, err := inspectPhoto(in)
	if err != nil {
		t.Fatalf("inspectPhoto: %v", err)
	}
	if !bytes.Equal(c.data, in) {
		t.Errorf("許可リストの中のチャンクが、そのまま残っていない")
	}
	// ANMF（動く WebP の 1 コマ）が 1 つでもあれば、動く WebP として 400（P20）。中の許可リスト検査（filterANMF）は、
	// 通る形が無いので要らない（消した）。ANMF の中の EXIF が出力に残る道は無い：どの形でも 400
	frame := append(make([]byte, 16), phWebPChunkBytes(phVP8L(12, 12))...)
	frame = append(frame, phWebPChunkBytes(phChunk{"EXIF", phSentinel("inANMF")})...)
	anmf := phChunk{"ANMF", frame}
	for name, bad := range map[string][]byte{
		"ANMF＋最上位に VP8L（旗あり）": phWebPBuild(phVP8X(0x20|0x02, 12, 12), phVP8L(12, 12), anmf),
		"ANMF＋最上位に VP8L（旗なし）": phWebPBuild(phVP8X(0x20, 12, 12), phVP8L(12, 12), anmf),
		"ANMF だけ（最上位に画像なし）":   phWebPBuild(phVP8X(0x20|0x02, 12, 12), anmf),
		"VP8X なしで ANMF＋VP8L":  phWebPBuild(phVP8L(12, 12), anmf),
	} {
		if _, e0 := inspectPhoto(bad); e0 == nil {
			t.Errorf("%s：通った（ANMF があれば動く WebP は 400）", name)
		}
	}
}

// R5 の続き：VP8X は 10 バイト（旗・予約 3 バイト・縦横）に切り詰めて書き出す。予約バイトと予約の旗は 0。10 バイトより後ろの自由な内容は残さない
func TestPhotoReview1_WebPVP8XIsTruncatedTo10Bytes(t *testing.T) {
	x := phVP8X(0x20|0xC1, 12, 12)                     // ICC の旗＋予約の旗（0xC0・0x01）
	x.data[1], x.data[2], x.data[3] = 0xAA, 0xBB, 0xCC // 予約バイト
	x.data = append(x.data, phSentinel("VP8Xtail")...) // 10 バイトより後ろ
	icc := phChunk{"ICCP", phICC()}
	c, err := inspectPhoto(phWebPBuild(x, icc, phVP8L(12, 12)))
	if err != nil {
		t.Fatalf("inspectPhoto: %v", err)
	}
	if phContains(c.data, phSentinelPrefix) {
		t.Errorf("VP8X の 10 バイトより後ろの内容が出力に残った")
	}
	if want := phWebPBuild(phVP8X(0x20, 12, 12), icc, phVP8L(12, 12)); !bytes.Equal(c.data, want) {
		t.Errorf("出力が期待とちがう（予約バイト・予約の旗を 0 に、10 バイトで）。%d バイト、期待 %d", len(c.data), len(want))
	}
	// ある の対：きれいな VP8X は、そのまま（10 バイト・旗もそのまま）
	clean := phWebPBuild(phVP8X(0x20|0x10, 12, 12), icc, phVP8L(12, 12))
	if c2, err := inspectPhoto(clean); err != nil || !bytes.Equal(c2.data, clean) {
		t.Errorf("きれいな VP8X が、そのまま残らない: %v", err)
	}
}

// phWebPChunkBytes は、WebP のチャンク 1 つのバイト列（種類・大きさ・中身・詰め物）
func phWebPChunkBytes(c phChunk) []byte {
	b := append([]byte(c.typ), phLE32(len(c.data))...)
	b = append(b, c.data...)
	if len(c.data)%2 == 1 {
		b = append(b, 0)
	}
	return b
}

// ---------------------------------------------------------------------------
// 推奨 4：WebP の VP8X があっても、中の画像の縦横を見る
// ---------------------------------------------------------------------------

// 悪い例の表：キャンバス（VP8X）と中の画像（VP8・VP8L）の縦横が食いちがうものは 400（2 つの最大値で検査する）。「ある」の対：そろっていれば通る
func TestPhotoReview1_WebPVP8XInnerFrameSize(t *testing.T) {
	bad := []struct {
		name string
		in   []byte
	}{
		{"VP8X が小さく VP8 が大きい（16383×16383）", phWebPBuild(phVP8X(0, 10, 10), phVP8(16383, 16383))},
		{"VP8X が小さく VP8L が 4096 を超える", phWebPBuild(phVP8X(0, 10, 10), phVP8L(5000, 20))},
		{"VP8X が小さく VP8L が 1,600 万画素を超える", phWebPBuild(phVP8X(0, 10, 10), phVP8L(4096, 4096))},
		{"VP8X は範囲内だが VP8L とちがう（キャンバスのほうが大きい）", phWebPBuild(phVP8X(0, 3000, 3000), phVP8L(10, 10))},
		{"VP8X は範囲内だが VP8 とちがう（高さだけちがう）", phWebPBuild(phVP8X(0, 12, 12), phVP8(12, 13))},
		// R1：動く印（VP8X の旗 0x02・ANIM・ANMF のどれか）があり、最上位に画像（VP8・VP8L・ALPH）もある形は 400（P20「動く WebP は 400」）。
		// 旗だけを下ろして通す案は取らない（画像はあるのに旗だけ立つ形は、ブラウザで表示が壊れうる）
		{"R1：動く旗（0x02）だけが立ち、最上位に VP8L（10×10）がある", phWebPBuild(phVP8X(0x02, 10, 10), phVP8L(10, 10))},
		{"R1：動く旗（0x02）だけが立ち、最上位に VP8 がある", phWebPBuild(phVP8X(0x02, 12, 12), phVP8(12, 12))},
		{"R1：動く旗＋ALPH＋VP8", phWebPBuild(phVP8X(0x12, 12, 12), phChunk{"ALPH", []byte{0, 1, 2, 3}}, phVP8(12, 12))},
		{"R1：ANIM はあるが ANMF はない（旗なし）＋最上位に VP8L", phWebPBuild(phVP8X(0, 10, 10), phChunk{"ANIM", make([]byte, 6)}, phVP8L(10, 10))},
		{"R1：ANIM があり VP8X がない＋最上位に VP8L", phWebPBuild(phChunk{"ANIM", make([]byte, 6)}, phVP8L(10, 10))},
		{"R1：ANMF があり（旗なし）、最上位に VP8L がある", phWebPBuild(phVP8X(0, 10, 10), phVP8L(10, 10), phChunk{"ANMF", append(make([]byte, 16), phWebPChunkBytes(phVP8L(10, 10))...)})},
	}
	for _, c := range bad {
		_, err := inspectPhoto(c.in)
		var bp *photoBadError
		if !asPhotoBad(err, &bp) {
			t.Errorf("%s：err = %v、期待 400（photoBadError）", c.name, err)
		}
	}
	e := newPhEnv(t)
	phAssertFileField(t, e.putImg(e.o.access, e.r, nextKey(), bad[0].in), bad[0].name)
	// ある の対：そろっていれば通り、縦横は返事に出る
	for name, in := range map[string][]byte{
		"VP8X＋VP8L": phWebPBuild(phVP8X(0, 12, 8), phVP8L(12, 8)),
		"VP8X＋VP8":  phWebPBuild(phVP8X(0, 12, 8), phVP8(12, 8)),
	} {
		c, err := inspectPhoto(in)
		if err != nil || c.width != 12 || c.height != 8 {
			t.Errorf("%s：そろっているのに通らない／縦横がちがう: %v %dx%d", name, err, c.width, c.height)
		}
	}
}

func asPhotoBad(err error, target **photoBadError) bool {
	b, ok := err.(*photoBadError)
	if ok {
		*target = b
	}
	return ok
}

// ---------------------------------------------------------------------------
// 任意 2：置き場の設定は、起動で 1 回だけ読む
// ---------------------------------------------------------------------------

// 本物の起動（realMain）の通し：photoStoreFromEnv は 1 回だけ（newApp・cleanupLoop・起動の確かめで 3 回読まない）。
// 掃除（cleanupLoop）も、その置き場で動く（古い孤児を消す）
func TestPhotoReview1_StartupReadsPhotoEnvOnce(t *testing.T) {
	buf := &lgBuf{}
	e0 := newPhEnv(t) // 置き場のフォルダ（環境変数 COOKSHARE_PHOTO_DIR）と、置く部品（place）を借りる
	dir := e0.dir
	stale := phNewKey("jpg")
	e0.place(t, stale, []byte("orphan"), time.Now().Add(-48*time.Hour)) // 24 時間より古い孤児
	oldOut, oldDef := logOutput, slog.Default()
	logOutput = buf
	t.Cleanup(func() { logOutput = oldOut; slog.SetDefault(oldDef) })
	dbDir := t.TempDir()
	t.Setenv("COOKSHARE_DB", filepath.Join(dbDir, "once.db"))
	// 新しい空の DB なので、掃除の歯止め（DB の写真が 0 枚なら止める＝photos_sweep_guard_test.go）を、人が外した形にする
	if err := os.WriteFile(filepath.Join(dbDir, photoSweepAllowMarker), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("JWT_SECRET", testJWTSecret)
	t.Setenv(envDevNoWebName, "1")
	t.Setenv(envPhotoDir, dir)
	t.Setenv(envPhotoBucket, "")
	t.Setenv(envPhotoRegion, "")
	t.Setenv("COOKSHARE_ADDR", "127.0.0.1:0")
	ctx, cancel := context.WithCancel(context.Background())
	old := mainContext
	mainContext = func() (context.Context, context.CancelFunc) { return ctx, cancel }
	t.Cleanup(func() { mainContext = old })

	photoEnvReads.Store(0)
	done := make(chan int, 1)
	go func() { done <- realMain() }()
	deadline := time.After(15 * time.Second)
	for !strings.Contains(buf.String(), "写真の掃除") {
		select {
		case code := <-done:
			t.Fatalf("掃除の行が出る前に realMain が戻った（%d）。出力: %s", code, buf.String())
		case <-deadline:
			cancel()
			t.Fatalf("掃除の行が出ない（掃除が置き場を使えていない疑い）。出力: %s", buf.String())
		case <-time.After(20 * time.Millisecond):
		}
	}
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("終了コード = %d、期待 0", code)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("realMain が戻らない")
	}
	if n := photoEnvReads.Load(); n != 1 {
		t.Errorf("置き場の設定を読んだ回数 = %d、期待 1（起動の確かめ・App・掃除で使い回す）", n)
	}
	if _, err := os.Stat(filepath.Join(dir, filepath.FromSlash(stale))); err == nil {
		t.Errorf("古い孤児が掃除で消えていない（掃除が、起動で作った置き場を使えていない）")
	}
}

// 本番の組み立ては、置き場を渡されたら、環境変数を読まない（読むのは realMain の 1 回だけ）
func TestPhotoReview1_ExplicitStoreDoesNotReadEnv(t *testing.T) {
	e := newPhEnv(t)
	t.Setenv(envPhotoDir, t.TempDir())
	photoEnvReads.Store(0)
	ps := &dirPhotoStore{root: e.dir}
	a := newAppWithPhotos(e.store, e.clock, testJWTSecret, ps)
	if a.photos != ps {
		t.Errorf("渡した置き場を使っていない")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	cleanupLoopWith(ctx, e.store, ps, e.clock, time.Hour)
	if n := photoEnvReads.Load(); n != 0 {
		t.Errorf("置き場を渡したのに環境変数を %d 回読んだ", n)
	}
	// 既存の呼び方（newApp・cleanupLoop）は、今までどおり環境変数から作る
	_ = newApp(e.store, e.clock, testJWTSecret)
	cleanupLoop(ctx, e.store, e.clock, time.Hour)
	if n := photoEnvReads.Load(); n != 2 {
		t.Errorf("newApp・cleanupLoop が環境変数を読んだ回数 = %d、期待 2", n)
	}
}

// ---------------------------------------------------------------------------
// 穴 5：マイ記録の一覧（定番・作りたい）の photo の値
// ---------------------------------------------------------------------------

// 一覧の 1 件の photo は、写真があれば {url, width, height}（url は「/」＋キー）、なければ null（キーはある）
func TestPhotoReview1_MineRowsCarryPhotoValue(t *testing.T) {
	for _, k := range mrKinds {
		t.Run(k.label, func(t *testing.T) {
			e := newRvEnv(t)
			r2 := asInt(e.mustRecipe(t, e.o.access, validRecipe())["id"])
			key := "photos/" + strings.Repeat("ab", 16) + ".jpg"
			e.exec(t, "INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
				e.o.id, e.r, key, 1000, 640, 480, "image/jpeg", formatTS(e.clock.Now()))
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, e.r))
			mrNoBody(t, e.mrMark(k, "PUT", e.a.access, r2))
			items := storyItems(t, e.mrList(k, e.a.access, ""))
			if len(items) != 2 {
				t.Fatalf("一覧 = %d 件、期待 2", len(items))
			}
			for _, it := range items {
				v, has := it["photo"]
				if !has {
					t.Errorf("recipe %v に photo のキーがない（なければ null）", it["id"])
					continue
				}
				if asInt(it["id"]) == r2 {
					if v != nil {
						t.Errorf("写真のないレシピの photo = %v、期待 null", v)
					}
					continue
				}
				p, _ := v.(map[string]any)
				if p == nil || p["url"] != "/"+key || asInt(p["width"]) != 640 || asInt(p["height"]) != 480 || len(p) != 3 {
					t.Errorf("写真のあるレシピの photo = %v、期待 {url:/%s, width:640, height:480}", v, key)
				}
			}
		})
	}
}
