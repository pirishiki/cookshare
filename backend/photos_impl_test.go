package main

// 3-5 写真（サーバー）：実装の PR で決めたこと（設計書・photos_helpers_test.go の D1〜D12 にない細部）を確かめるテスト。
// どの決めも、変えると（実装をわざと壊すと）ここのどれかが落ちる。決めの一覧と理由は docs/photo-design.md の 10 節。
// ここでは実装の名前（photoStoreFromEnv・dirPhotoStore・photoKeyLocks・sweepPhotos・savePhotoRow・statMarker）を直接使う
// （photos_helpers_test.go の先頭の「実装の PR で、名前そのものを確かめる短いテストを足す」）

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 名前の約束：置き場の 2 つの版は PhotoStore（Put・Delete・List）を満たす
var (
	_ PhotoStore = (*dirPhotoStore)(nil)
	_ PhotoStore = (*s3PhotoStore)(nil)
)

// ---------------------------------------------------------------------------
// 置き場の選び方（環境変数）
// ---------------------------------------------------------------------------

func TestPhotoImpl_EnvChoosesStore(t *testing.T) {
	// 手元の ~/.aws の設定を読まない（S3 版を作るときに、利用者の設定ファイルに左右されないように）
	none := filepath.Join(t.TempDir(), "none")
	t.Setenv("AWS_CONFIG_FILE", none)
	t.Setenv("AWS_SHARED_CREDENTIALS_FILE", none)
	cases := []struct {
		name                string
		dir, bucket, region string
		want                string // "nil"・"dir"・"s3"・"err"
	}{
		{"どれもない", "", "", "", "nil"},
		{"フォルダだけ", t.TempDir(), "", "", "dir"},
		{"バケットとリージョン", "", "b", "ap-northeast-1", "s3"},
		{"フォルダとバケットの両方", t.TempDir(), "b", "ap-northeast-1", "err"},
		{"フォルダとリージョンの両方", t.TempDir(), "", "ap-northeast-1", "err"},
		{"バケットだけ", "", "b", "", "err"},
		{"リージョンだけ", "", "", "ap-northeast-1", "err"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv(envPhotoDir, c.dir)
			t.Setenv(envPhotoBucket, c.bucket)
			t.Setenv(envPhotoRegion, c.region)
			ps, err := photoStoreFromEnv()
			got := "nil"
			// 本物の置き場は、どれもエラーの文からキーを伏せる包みに入れて返す（B-F6。中身を取り出して種類を見る）
			inner := ps
			if r, ok := ps.(*keyRedactingStore); ok {
				inner = r.inner
			} else if ps != nil {
				t.Errorf("置き場がキーを伏せる包みに入っていない: %T", ps)
			}
			switch s := inner.(type) {
			case *dirPhotoStore:
				got = "dir"
				if s.root != c.dir {
					t.Errorf("フォルダ = %q、期待 %q", s.root, c.dir)
				}
			case *s3PhotoStore:
				got = "s3"
				if s.bucket != c.bucket {
					t.Errorf("バケット = %q、期待 %q", s.bucket, c.bucket)
				}
			}
			if err != nil {
				got = "err"
				if ps != nil {
					t.Errorf("設定のまちがいなのに置き場を返した")
				}
			}
			if got != c.want {
				t.Errorf("結果 = %s（%v）、期待 %s", got, err, c.want)
			}
		})
	}
}

// 設定がまちがっていれば、起動しない（終了コード 1・ERROR の行・DB のファイルを作らない）
func TestPhotoImpl_BadConfigStopsStartup(t *testing.T) {
	buf := &lgBuf{}
	oldOut, oldDef := logOutput, slog.Default()
	logOutput = buf
	t.Cleanup(func() { logOutput = oldOut; slog.SetDefault(oldDef) })
	dbPath := filepath.Join(t.TempDir(), "photo-config.db")
	t.Setenv("COOKSHARE_DB", dbPath)
	t.Setenv("JWT_SECRET", testJWTSecret)
	t.Setenv(envDevNoWebName, "1")
	t.Setenv(envPhotoDir, t.TempDir())
	t.Setenv(envPhotoBucket, "b")
	t.Setenv(envPhotoRegion, "")
	t.Setenv("COOKSHARE_ADDR", "127.0.0.1:0") // 起動してしまったとき（落ちる形）に、決まったポートを使わない
	done := make(chan int, 1)
	go func() { done <- realMain() }()
	select {
	case code := <-done:
		if code != 1 {
			t.Errorf("終了コード = %d、期待 1", code)
		}
	case <-time.After(10 * time.Second): // 起動を断らずに待ち受けを始めた（止まらない）ときの安全弁。web_main_test.go と同じ形
		t.Fatal("realMain が戻らない（設定のまちがいなのに起動した疑い）")
	}
	if !strings.Contains(buf.String(), `"level":"ERROR"`) || !strings.Contains(buf.String(), "写真の置き場の設定がまちがっています") {
		t.Errorf("起動の失敗の ERROR の行がない。出力: %s", buf.String())
	}
	if _, err := os.Stat(dbPath); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("起動を断ったのに DB のファイルができた（%v）", err)
	}
}

// 置き場がない（設定なし）：付ける道は 502（DB も番号札も変えない）、消す道は DB の行だけを消して 204
func TestPhotoImpl_NoStoreIs502AndDeleteStillWorks(t *testing.T) {
	e := newPhEnv(t)
	e.putOK(t, e.o.access, e.r, phJPEG(10, 10))
	e.app.photos = nil
	rows, keyRows := e.dbState(t)
	rec := e.putImg(e.o.access, e.r, nextKey(), phJPEG(12, 12))
	phAssertErr(t, rec, 502, phCodeBadGateway)
	if r2, k2 := e.dbState(t); r2 != rows || k2 != keyRows {
		t.Errorf("置き場がないのに DB が変わった: %q %d → %q %d", rows, keyRows, r2, k2)
	}
	assertStatus(t, e.del(e.o.access, e.r), 204)
	if e.photoRows(t) != 0 {
		t.Errorf("置き場がなくても、消す道は DB の行を消す")
	}
}

// ---------------------------------------------------------------------------
// 番号札ごとの鍵
// ---------------------------------------------------------------------------

// 同じ札は待ち、別の札は待たない（決まった数の鍵に割りふらない）。使い終わった札は表から消える
func TestPhotoImpl_KeyLocksPerKey(t *testing.T) {
	var l photoKeyLocks
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	relA, ok := l.acquire(context.Background(), "a")
	if !ok {
		t.Fatal("空いている鍵 a を取れない")
	}
	if _, ok := l.acquire(canceled, "a"); ok {
		t.Errorf("持たれている鍵 a を、切断済みの要求が取れた（待つはず）")
	}
	relB, ok := l.acquire(canceled, "b")
	if !ok {
		t.Errorf("別の札 b が、a に待たされた（札ごとの鍵のはず）")
	}
	if n := l.size(); n != 2 {
		t.Errorf("鍵の表 = %d 個、期待 2（諦めた要求の分は残さない）", n)
	}
	relA()
	relB()
	if n := l.size(); n != 0 {
		t.Errorf("使い終わったのに鍵の表に %d 個残っている（増え続ける）", n)
	}
	// 「ある」の対：返したあとは、また取れる
	if rel, ok := l.acquire(canceled, "a"); !ok {
		t.Errorf("返したあとの鍵 a を取れない")
	} else {
		rel()
	}
}

// 番号札の鍵の名前は、ちがう (人, 札) で同じにならない（人 1 の札「2x」と人 12 の札「x」）
func TestPhotoImpl_UserKeyNameDoesNotCollide(t *testing.T) {
	if userKeyName(1, "2x") == userKeyName(12, "x") || userKeyName(1, "k") == userKeyName(2, "k") {
		t.Errorf("ちがう (人, 札) が同じ鍵の名前になった")
	}
	if userKeyName(7, "k") != userKeyName(7, "k") {
		t.Errorf("同じ (人, 札) が別の名前になった")
	}
}

// ---------------------------------------------------------------------------
// 上限：順番・トランザクションの中の確かめ・ログ
// ---------------------------------------------------------------------------

// 上限の順は「合計の大きさ → 1 人の枚数 → 1 時間の回数」（待っても直らないものを先に）
func TestPhotoImpl_LimitOrder(t *testing.T) {
	e := newPhEnv(t)
	for i := 0; i < 20; i++ { // 1 時間の回数をいっぱいにする（20 枚）
		assertStatus(t, e.putImg(e.o.access, e.newRecipe(t, e.o), nextKey(), phTinyJPEG()), 201)
	}
	rx := e.newRecipe(t, e.x)
	e.exec(t, `INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at) VALUES (?, ?, ?, ?, 1, 1, 'image/jpeg', ?)`,
		e.x.id, rx, phNewKey("jpg"), phTotalLimit, formatTS(e.clock.Now()))
	phAssertRate(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), phCodeStorageFull, false) // 合計 ＞ 回数
	e.exec(t, "DELETE FROM photos WHERE recipe_id = ?", rx)
	// 1 人の枚数を 200 にする（o の行を、x のレシピに 180 行足す）
	e.fillRecipes(t, e.x.id, 180)
	e.exec(t, `INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at)
		SELECT ?, id, 'photos/' || printf('%032x', id + 4096) || '.jpg', 1, 1, 1, 'image/jpeg', ? FROM recipes WHERE user_id = ? AND id <> ?`,
		e.o.id, formatTS(e.clock.Now()), e.x.id, rx)
	if n := e.count(t, "SELECT COUNT(*) FROM photos WHERE user_id = ?", e.o.id); n != 200 {
		t.Fatalf("準備：o の写真 = %d 枚、期待 200", n)
	}
	phAssertRate(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), phCodeCollection, false) // 枚数 ＞ 回数
	// 替える道は枚数を見ないので、回数の上限が出る（「ある」の対：回数の上限そのものは効いている）
	replaced := e.count(t, "SELECT recipe_id FROM photos WHERE user_id = ? AND recipe_id IN (SELECT id FROM recipes WHERE user_id = ?) LIMIT 1", e.o.id, e.o.id)
	phAssertRate(t, e.putImg(e.o.access, int64(replaced), nextKey(), phTinyJPEG()), phCodeWriteRate, true)
}

// 上限は、置く前に確かめ、DB のトランザクションの中でもう一度確かめる（置いている間に別の保存が入っても、21 回目にしない）
func TestPhotoImpl_LimitRecheckedInsideTx(t *testing.T) {
	e := newPhEnv(t)
	for i := 0; i < 19; i++ {
		assertStatus(t, e.putImg(e.o.access, e.newRecipe(t, e.o), nextKey(), phTinyJPEG()), 201)
	}
	r2 := e.newRecipe(t, e.o)
	var called bool
	e.onPhoto(&called, func() {
		assertStatus(t, e.putImg(e.o.access, r2, nextKey(), phTinyJPEG()), 201) // 置いている間に 20 回目
	})
	before := e.photoRows(t)
	phAssertRate(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), phCodeWriteRate, true)
	if !called {
		t.Fatal("beforeTxHook(\"photo\") が呼ばれていない")
	}
	if got := e.photoRows(t); got != before+1 {
		t.Errorf("写真の行 = %d、期待 %d（間に入った 1 枚だけ）", got, before+1)
	}
	if got := len(e.objectKeys(t)); got != 20 {
		t.Errorf("置き場の物 = %d 個、期待 20（断った側の置いた物は消す）", got)
	}
}

// 合計の上限の ERROR の行は、DB の大きさ（L1）とは別の文（運営が、どちらが満杯か分かる）
func TestPhotoImpl_StorageFullLogLine(t *testing.T) {
	buf := lgCapture(t)
	e := newPhEnv(t)
	rx := e.newRecipe(t, e.x)
	e.exec(t, `INSERT INTO photos (user_id, recipe_id, key, bytes, width, height, content_type, created_at) VALUES (?, ?, ?, ?, 1, 1, 'image/jpeg', ?)`,
		e.x.id, rx, phNewKey("jpg"), phTotalLimit, formatTS(e.clock.Now()))
	buf.Reset()
	phAssertRate(t, e.putImg(e.o.access, e.r, nextKey(), phTinyJPEG()), phCodeStorageFull, false)
	var hits int
	for _, m := range lgParse(t, buf.String()) {
		if m["level"] == "ERROR" {
			// used_bytes は、いまの合計（置こうとした分を足す前）
			if m["msg"] != "写真の置き場の合計が上限に達したため断った" || asInt(m["max_bytes"]) != phTotalLimit || asInt(m["used_bytes"]) != phTotalLimit {
				t.Errorf("ERROR の行 = %v", m)
			}
			hits++
		}
	}
	if hits != 1 {
		t.Errorf("ERROR の行が %d 行（期待 1）。ログ: %s", hits, buf.String())
	}
}

// 1 人の枚数（P14）は、索引 photos_user_id で数える（表を全部読まない。統計なしの計画）
func TestPhotoImpl_CountPerUserUsesIndex(t *testing.T) {
	e := newPhEnv(t)
	rows, err := e.store.DB().Query("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM photos WHERE user_id = ?", e.o.id)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var plan []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatal(err)
		}
		plan = append(plan, detail)
	}
	if got := strings.Join(plan, " / "); !strings.Contains(got, "photos_user_id") {
		t.Errorf("1 人の枚数の計画 = %q、期待 索引 photos_user_id を使う", got)
	}
}

// ---------------------------------------------------------------------------
// 後始末・鍵の順番
// ---------------------------------------------------------------------------

// ctxPhotos は、置くのは成功し、消すときの ctx が終わっていないかを覚える置き場
type ctxPhotos struct {
	placed     []string
	deleteErrs []error
}

func (c *ctxPhotos) Put(_ context.Context, key string, _ []byte, _ string) error {
	c.placed = append(c.placed, key)
	return nil
}
func (c *ctxPhotos) Delete(ctx context.Context, key string) error {
	c.deleteErrs = append(c.deleteErrs, ctx.Err())
	return nil
}
func (c *ctxPhotos) List(context.Context) ([]photoObject, error) { return nil, nil }

// DB が失敗したあとの「今置いた物を消す」は、相手が切断していてもやる（切断で後始末をやめない）
func TestPhotoImpl_CleanupIgnoresClientDisconnect(t *testing.T) {
	e := newPhEnv(t)
	cp := &ctxPhotos{}
	e.app.photos = cp
	e.exec(t, `CREATE TRIGGER ph_fail_ins BEFORE INSERT ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`)
	ctx, cancel := context.WithCancel(context.Background())
	// 置いたあと（DB の前）に、相手が切断する
	var called bool
	e.onPhoto(&called, cancel)
	rq := phReqOf(phAuto(phJPEG(8, 8)))
	req := httptestRequest("PUT", phURL(e.r), rq, e.o.access, nextKey()).WithContext(ctx)
	rec := newRecorder()
	e.h.ServeHTTP(rec, req)
	if !called || len(cp.placed) != 1 {
		t.Fatalf("置くところまで進んでいない（hook %v・置いた %d 個）。状態番号 %d", called, len(cp.placed), rec.Code)
	}
	if len(cp.deleteErrs) != 1 || cp.deleteErrs[0] != nil {
		t.Errorf("後始末の削除 = %v、期待 1 回・ctx は終わっていない", cp.deleteErrs)
	}
}

// 本文は、番号札の鍵を待つ前に読む（遅い相手に鍵を持たせたままにしない・鍵を待つ要求が本文を読まずに止まらない）
func TestPhotoImpl_BodyIsReadBeforeWaitingForKeyLock(t *testing.T) {
	e := newPhEnv(t)
	key := nextKey()
	release, ok := e.app.photoLocks.acquire(context.Background(), userKeyName(e.o.id, key))
	if !ok {
		t.Fatal("鍵を取れない")
	}
	defer release()
	b, ct := phBody(phAuto(phJPEG(8, 8)))
	cr := &countReader{r: bytes.NewReader(b)}
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // 鍵を待ち始めたら、すぐ諦める（空いていれば取れる形なので、待つのは鍵がふさがっているときだけ）
	req := httptestRequest("PUT", phURL(e.r), phReq{body: cr, ctype: ct, cl: int64(len(b))}, e.o.access, key).WithContext(ctx)
	e.h.ServeHTTP(newRecorder(), req)
	if cr.n != int64(len(b)) {
		t.Errorf("鍵を待つ前に読んだ本文 = %d バイト、期待 全部の %d バイト", cr.n, len(b))
	}
	if e.photoRows(t) != 0 || e.photoKeyRows(t) != 0 {
		t.Errorf("鍵を取れなかったのに保存した")
	}
}

// httptestRequest は、写真の道への 1 回分の要求（ctx を差しかえるため、送らずに返す）
func httptestRequest(method, target string, rq phReq, token, key string) *http.Request {
	req := httptest.NewRequest(method, target, rq.body)
	req.Header.Set("Content-Type", rq.ctype)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Idempotency-Key", key)
	req.ContentLength = rq.cl
	return req
}

func newRecorder() *httptest.ResponseRecorder { return httptest.NewRecorder() }

type countReader struct {
	r *bytes.Reader
	n int64
}

func (c *countReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// ---------------------------------------------------------------------------
// 番号札の記録
// ---------------------------------------------------------------------------

// 読めない番号札の記録（手で壊した行）は 500（黙って新しい保存にしない）
func TestPhotoImpl_BrokenKeyRowIs500(t *testing.T) {
	e := newPhEnv(t)
	key := nextKey()
	e.exec(t, "INSERT INTO photo_keys (key, user_id, recipe_id, photo_json, created_at) VALUES (?, ?, ?, '{', ?)", key, e.o.id, e.r, formatTS(e.clock.Now()))
	before := e.state(t)
	phAssertErr(t, e.putImg(e.o.access, e.r, key, phTinyJPEG()), 500, phCodeServer)
	e.assertSame(t, "壊れた番号札の行", before)
}

// トランザクションの中でも番号札を見る（鍵の外から同じ札が先に済んでいても、2 枚目の行を作らない）
func TestPhotoImpl_SaveRowSeesKeyInsideTx(t *testing.T) {
	e := newPhEnv(t)
	key := nextKey()
	e.exec(t, `INSERT INTO photo_keys (key, user_id, recipe_id, photo_json, created_at) VALUES (?, ?, ?, '{"url":"/photos/x.jpg","width":1,"height":1}', ?)`,
		key, e.o.id, e.r, formatTS(e.clock.Now()))
	res, err := e.app.savePhotoRow(e.o.id, e.r, key, phNewKey("jpg"), cleanPhoto{kind: kindJPEG, data: []byte{1}, width: 1, height: 1})
	if err != nil || res.replay == nil || res.photo != nil {
		t.Errorf("結果 = %+v, %v、期待 最初の返事（replay）", res, err)
	}
	if e.photoRows(t) != 0 {
		t.Errorf("済んだ札なのに行を作った")
	}
}

// ---------------------------------------------------------------------------
// 受け取り（multipart）
// ---------------------------------------------------------------------------

// 送っている途中で切れた本文は 400 fields.file（500 にしない・何も保存しない）
func TestPhotoImpl_CutBodyIs400(t *testing.T) {
	e := newPhEnv(t)
	b, ct := phBody(phAuto(phJPEG(16, 16)))
	before := e.state(t)
	rec := e.raw("PUT", e.r, e.o.access, nextKey(), phReq{body: phCutReader(b, len(b)/2), ctype: ct, cl: int64(len(b))})
	phAssertFileField(t, rec, "途中で切れた本文")
	e.assertSame(t, "途中で切れた本文", before)
}

// file のほかの欄は読み飛ばす（「ある」の対：ほかの欄があっても、file が 1 つなら通る）
func TestPhotoImpl_OtherFieldsAreIgnored(t *testing.T) {
	e := newPhEnv(t)
	rec := e.put(e.o.access, e.r, nextKey(), phPart{"note", "", "", []byte("memo")}, phAuto(phJPEG(16, 16)), phPart{"caption", "", "text/plain", []byte("x")})
	assertStatus(t, rec, 201)
}

// 欄の中身は、送られたバイトのまま読む（Content-Transfer-Encoding を解かない）
func TestPhotoImpl_PartIsReadRaw(t *testing.T) {
	e := newPhEnv(t)
	// 許可リストの中のセグメント（APP0）に、quoted-printable として読めない字を入れる（COM は許可リストの外で落ちるので使えない）
	img := phJPEGWith(phJPEG(16, 16), phSeg(0xE0, []byte("JFIF\x00=ZZ=3D=\x00\x00"))) // JFIF 本体の 14 バイトちょうど（それより後ろは落ちる。tx・ty は 0）。「=ZZ=3D=」は quoted-printable として読めない・解くと変わる字
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", `form-data; name="file"; filename="a.jpg"`)
	h.Set("Content-Type", "image/jpeg")
	h.Set("Content-Transfer-Encoding", "quoted-printable")
	w, _ := mw.CreatePart(h)
	_, _ = w.Write(img)
	_ = mw.Close()
	rec := e.raw("PUT", e.r, e.o.access, nextKey(), phReq{body: bytes.NewReader(buf.Bytes()), ctype: mw.FormDataContentType(), cl: int64(buf.Len())})
	assertStatus(t, rec, 201)
	for _, stored := range e.objects(t) {
		if !bytes.Equal(stored, img) {
			t.Errorf("保存した中身が、送ったバイトとちがう（%d → %d バイト）", len(img), len(stored))
		}
	}
}

// ---------------------------------------------------------------------------
// 形式の検査（純粋な関数）
// ---------------------------------------------------------------------------

func TestPhotoImpl_InspectDecisions(t *testing.T) {
	jpg := phJPEG(16, 16)
	png := phPNGReal(16, 16)
	cs := phPNGParse(png)
	badCRC := append([]byte{}, png...)
	badCRC[len(badCRC)-1] ^= 0xFF // IEND の CRC
	badIHDRCRC := append([]byte{}, png...)
	badIHDRCRC[8+8+13] ^= 0xFF // IHDR の CRC の先頭
	sof := phSeg(0xC0, []byte{8, 0, 16, 0, 16, 1, 1, 0x11, 0})
	cases := []struct {
		name string
		in   []byte
		ok   bool
		want []byte // ok のとき、書き出しのあるべき姿（nil なら入力と同じ）
	}{
		{"JPEG：EOI のあとのバイトは書き出さない", append(append([]byte{}, jpg...), "TRAILER-GPS"...), true, jpg},
		{"PNG：IEND のあとのバイトは書き出さない", append(append([]byte{}, png...), "TRAILER-GPS"...), true, png},
		{"JPEG：マーカーの前の詰め物の FF は、1 個にそろえる", phJPEGWith(jpg, append([]byte{0xFF}, phJFIF...)), true, phJPEGWith(jpg, phJFIF)},
		{"PNG：IEND の CRC がちがう", badCRC, false, nil},
		{"PNG：IHDR の CRC がちがう", badIHDRCRC, false, nil},
		{"PNG：画像のデータ（IDAT）がない", phPNGBuild([]phChunk{cs[0], cs[len(cs)-1]}), false, nil},
		{"PNG：先頭が IHDR でない", phPNGBuild(append([]phChunk{{"pHYs", []byte{0, 0, 0, 1, 0, 0, 0, 1, 1}}}, cs...)), false, nil},
		{"JPEG：画像のデータ（SOS）がない", append(append([]byte{0xFF, 0xD8}, sof...), 0xFF, 0xD9), false, nil},
		// 後ろの VP8X のキャンバス（4×4）は、画像（8×8）と食いちがう。先頭でない VP8X を受けると、縦横がその値に上書きされる
		{"WebP：VP8X が先頭でない", phWebPBuild(phVP8L(8, 8), phVP8X(0, 4, 4)), false, nil},
		{"WebP：動く WebP（VP8X・ANIM・ANMF だけで、画像のチャンクがない）", phWebPBuild(phVP8X(0x02, 8, 8), phChunk{"ANIM", make([]byte, 6)}, phChunk{"ANMF", make([]byte, 30)}), false, nil},
		// 許可リストの中（ICCP）の奇数の長さ。許可リストの外のチャンクは詰め物ごと落ちる（photos_review1_test.go）
		{"WebP：奇数の長さのチャンクは詰め物ごと残す", phWebPBuild(phVP8X(0x20, 8, 8), phChunk{"ICCP", phICC()}, phVP8L(8, 8)), true, nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := inspectPhoto(c.in)
			if !c.ok {
				var bad *photoBadError
				if !errors.As(err, &bad) {
					t.Errorf("err = %v、期待 photoBad（400）", err)
				}
				return
			}
			if err != nil {
				t.Fatalf("通るはずが err = %v", err)
			}
			want := c.want
			if want == nil {
				want = c.in
			}
			if !bytes.Equal(got.data, want) {
				t.Errorf("書き出し %d バイト、期待 %d バイト", len(got.data), len(want))
			}
		})
	}
}

// ---------------------------------------------------------------------------
// フォルダの置き場
// ---------------------------------------------------------------------------

// 一覧は、キーの形の物だけ（置いている途中の一時ファイル・形のちがう物は、掃除の対象にしない）
func TestPhotoImpl_DirListOnlyKeyShapedFiles(t *testing.T) {
	root := t.TempDir()
	d := &dirPhotoStore{root: root}
	good := phNewKey("jpg")
	for _, rel := range []string{good, "photos/.put-123", "photos/abc.gif", "other/" + strings.TrimPrefix(phNewKey("png"), "photos/")} {
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	objs, err := d.List(context.Background())
	if err != nil || len(objs) != 1 || objs[0].key != good {
		t.Errorf("一覧 = %+v, %v、期待 %s の 1 個だけ", objs, err, good)
	}
}

// 置けなかったとき、一時ファイルを残さない
func TestPhotoImpl_DirPutFailureLeavesNoTempFile(t *testing.T) {
	root := t.TempDir()
	d := &dirPhotoStore{root: root}
	key := phNewKey("jpg")
	// 置く先が、中身のあるフォルダ（名前の変更が失敗する）
	if err := os.MkdirAll(filepath.Join(root, filepath.FromSlash(key), "child"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := d.Put(context.Background(), key, []byte("data"), "image/jpeg"); err == nil {
		t.Fatal("置けないはずが成功した")
	}
	entries, err := os.ReadDir(filepath.Join(root, "photos"))
	if err != nil {
		t.Fatal(err)
	}
	for _, en := range entries {
		if strings.HasPrefix(en.Name(), ".put-") {
			t.Errorf("一時ファイル %s が残った", en.Name())
		}
	}
	// 「ある」の対：ふつうのキーなら置け、一時ファイルも残らない
	ok := phNewKey("png")
	if err := d.Put(context.Background(), ok, []byte("data"), "image/png"); err != nil {
		t.Fatalf("ふつうのキーが置けない: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(ok))); err != nil || string(b) != "data" {
		t.Errorf("置いた中身 = %q, %v", b, err)
	}
}

// 置き場のフォルダがまだない＝空（失敗ではない）。フォルダがふつうのファイル＝読めない（失敗）。形のちがうキーは渡さない
func TestPhotoImpl_DirRootMissingVsBroken(t *testing.T) {
	missing := &dirPhotoStore{root: filepath.Join(t.TempDir(), "not-yet")}
	if objs, err := missing.List(context.Background()); err != nil || len(objs) != 0 {
		t.Errorf("まだないフォルダの一覧 = %v, %v、期待 空・成功", objs, err)
	}
	if err := missing.Delete(context.Background(), phNewKey("jpg")); err != nil {
		t.Errorf("まだないフォルダの削除 = %v、期待 成功（物もない）", err)
	}
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	broken := &dirPhotoStore{root: file}
	if _, err := broken.List(context.Background()); err == nil {
		t.Errorf("ふつうのファイルを置き場にした一覧が成功した（「ない」と「読めない」を取りちがえている）")
	}
	if err := broken.Delete(context.Background(), phNewKey("jpg")); err == nil {
		t.Errorf("ふつうのファイルを置き場にした削除が成功した")
	}
	for _, bad := range []string{"photos/../x.jpg", "x.jpg", "photos/ABC.jpg"} {
		if err := missing.Put(context.Background(), bad, []byte("x"), ""); err == nil {
			t.Errorf("形のちがうキー %q を置けた", bad)
		}
	}
}

// ---------------------------------------------------------------------------
// 掃除：戻しの印の端・ログの形
// ---------------------------------------------------------------------------

func TestPhotoImpl_SweepRestoreMarkerEdges(t *testing.T) {
	cases := []struct {
		name    string
		age     time.Duration
		stat    func(string) (fs.FileInfo, error) // nil なら本物
		deleted bool
		// aborted：「写真の掃除をやめた」の WARN（アラーム photo_sweep_aborted でメールが届く）か。false は INFO の 1 行
		aborted bool
	}{
		{"戻してちょうど 24 時間", 24 * time.Hour, nil, true, false},
		{"戻してまだ 23 時間", 23 * time.Hour, nil, false, false},
		// 時計が戻った・印の時刻がおかしい：消さない（安全側）のは同じ。ただ、時計が印に追いつくまで黙って止まり続けるので、
		// 「やめた」の WARN にして知らせる（2026-12-01、4-1 のインフラの小さい S4）
		{"戻しの印が時計より新しい（時計が戻った）", -time.Hour, nil, false, true},
		{"戻しの印が時計より 1 秒新しい", -time.Second, nil, false, true},
		{"戻しの印がいまちょうど", 0, nil, false, false},
		{"戻しの印が読めない", 48 * time.Hour, func(string) (fs.FileInfo, error) { return nil, errors.New("読めない") }, false, true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			e.livePhoto(t) // 掃除の歯止め（DB の写真が 0 枚）にかからない、ふつうの形
			buf := lgCapture(t)
			now := e.clock.Now()
			key := phNewKey("jpg")
			e.place(t, key, []byte("orphan"), now.Add(-30*time.Hour))
			e.markRestore(t, now.Add(-c.age))
			if c.stat != nil {
				swapVar(t, &statMarker, c.stat)
			}
			e.sweep()
			if _, present := e.objects(t)[key]; present == c.deleted {
				t.Errorf("孤児：残っている=%v、期待 消える=%v", present, c.deleted)
			}
			var lines []map[string]any
			for _, m := range lgParse(t, buf.String()) {
				if msg, _ := m["msg"].(string); strings.Contains(msg, "写真の掃除") {
					lines = append(lines, m)
				}
			}
			if len(lines) != 1 {
				t.Fatalf("「写真の掃除」の行が %d 行（期待 1）", len(lines))
			}
			wantLevel, wantMsg := "INFO", ""
			if c.aborted {
				wantLevel, wantMsg = "WARN", photoSweepAbortedMessage
			}
			if lines[0]["level"] != wantLevel {
				t.Errorf("行の level = %v、期待 %s", lines[0]["level"], wantLevel)
			}
			if wantMsg != "" && lines[0]["msg"] != wantMsg {
				t.Errorf("行の msg = %v、期待 %q（アラームが数える文）", lines[0]["msg"], wantMsg)
			}
		})
	}
}

// fakePhotos は、掃除の失敗を作るための置き場（一覧と削除の失敗を決められる）
type fakePhotos struct {
	objs    []photoObject
	listErr error
	failKey string
	deleted []string
}

func (f *fakePhotos) Put(context.Context, string, []byte, string) error {
	return errors.New("使わない")
}
func (f *fakePhotos) Delete(_ context.Context, key string) error {
	if key == f.failKey {
		return errors.New("消せない")
	}
	f.deleted = append(f.deleted, key)
	return nil
}
func (f *fakePhotos) List(context.Context) ([]photoObject, error) { return f.objs, f.listErr }

// 消せない孤児・一覧の失敗は、WARN の 1 行（deleted・failed つき）。全部消せたら INFO の 1 行
func TestPhotoImpl_SweepFailureLogLevels(t *testing.T) {
	old := time.Now().Add(-48 * time.Hour)
	a, b := phNewKey("jpg"), phNewKey("png")
	cases := []struct {
		name            string
		f               *fakePhotos
		level           string
		deleted, failed int
	}{
		{"1 つ消せない", &fakePhotos{objs: []photoObject{{a, old}, {b, old}}, failKey: b}, "WARN", 1, 1},
		{"一覧を読めない", &fakePhotos{listErr: errors.New("一覧の失敗")}, "WARN", 0, 0},
		{"全部消せた", &fakePhotos{objs: []photoObject{{a, old}, {b, old}}}, "INFO", 2, 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newPhEnv(t)
			// 生きている写真（DB の行と、一覧の古い物）。掃除の歯止め（DB の写真が 0 枚）にかからない、ふつうの形
			c.f.objs = append(c.f.objs, photoObject{e.livePhotoRow(t), old})
			buf := lgCapture(t)
			sweepPhotos(context.Background(), e.store, c.f, realClock{})
			lines := lgParse(t, buf.String())
			if len(lines) != 1 {
				t.Fatalf("ログが %d 行（期待 1）: %s", len(lines), buf.String())
			}
			m := lines[0]
			if msg, _ := m["msg"].(string); !strings.Contains(msg, "写真の掃除") || m["level"] != c.level {
				t.Errorf("行 = %v、期待 「写真の掃除」の %s", m, c.level)
			}
			if asInt(m["deleted"]) != int64(c.deleted) || asInt(m["failed"]) != int64(c.failed) {
				t.Errorf("deleted=%v failed=%v、期待 %d・%d", m["deleted"], m["failed"], c.deleted, c.failed)
			}
			if fmt.Sprint(len(c.f.deleted)) != fmt.Sprint(c.deleted) {
				t.Errorf("実際に消した数 = %d、期待 %d", len(c.f.deleted), c.deleted)
			}
		})
	}
}
