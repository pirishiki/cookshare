package main

// 本文を読み切る前に返す返事（photo-design.md の 5 節の「早い返事」）。
// サーバーが読み残したまま接続を閉じると、本物の Chrome は返事を読めず「通信切れ」になる（2026-11-26 に e2e で確認）。
// Go の通信の道具は早い返事も読めて再現できないので、「サーバーが本文を何バイト読んだか」を数えて確かめる。

import (
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"testing"
)

type phCounted struct {
	r io.Reader
	n int64
}

func (c *phCounted) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

func TestPhotoEarlyReplyReadsWholeBody(t *testing.T) {
	e := newPhEnv(t)
	other := e.newRecipe(t, e.o)
	if rec := e.putImg(e.o.access, e.r, "done-key", phJPEG(10, 10)); rec.Code != http.StatusCreated {
		t.Fatalf("前提の保存 %d %s", rec.Code, rec.Body.String())
	}
	big, ctype := phBody(phFile("photo.jpg", "image/jpeg", make([]byte, photoMaxFileBytes-1024)))

	cases := []struct {
		name   string
		recipe int64
		token  string
		key    string
		status int
	}{
		{"札が使えない", e.r, "expired", "k1", http.StatusUnauthorized},
		{"札がない", e.r, "", "k2", http.StatusUnauthorized},
		{"他人のレシピ", e.r, e.x.access, "k3", http.StatusForbidden},
		{"ないレシピ", 999999, e.o.access, "k4", http.StatusNotFound},
		{"読めない番号", 0, e.o.access, "k5", http.StatusNotFound},
		{"番号札がない", e.r, e.o.access, "", http.StatusBadRequest},
		{"保存済みの番号札の送り直し", e.r, e.o.access, "done-key", http.StatusOK},
		{"保存済みの番号札を別のレシピに", other, e.o.access, "done-key", http.StatusConflict},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			body := &phCounted{r: bytes.NewReader(big)}
			rec := e.raw("PUT", c.recipe, c.token, c.key, phReq{body, ctype, int64(len(big))})
			if rec.Code != c.status {
				t.Fatalf("状態番号 %d、期待 %d（%s）", rec.Code, c.status, rec.Body.String())
			}
			if body.n != int64(len(big)) {
				t.Errorf("読んだのは %d バイト、期待は全部の %d バイト", body.n, len(big))
			}
		})
	}
}

// 読み捨てには上限がある：大きすぎると分かっている本文は読まない・大きさの分からない本文は上限で止める
func TestPhotoEarlyReplyDrainIsBounded(t *testing.T) {
	e := newPhEnv(t)
	limit := photoMaxFileBytes + photoBodySlack
	for _, token := range []string{"expired", e.x.access} {
		over := &phCounted{r: &phEndless{}}
		rec := e.raw("PUT", e.r, token, "k", phReq{over, "multipart/form-data; boundary=x", limit + 1})
		if rec.Code != http.StatusUnauthorized && rec.Code != http.StatusForbidden {
			t.Fatalf("状態番号 %d", rec.Code)
		}
		if over.n != 0 {
			t.Errorf("大きすぎると分かる本文を %d バイト読んだ（期待 0）", over.n)
		}
		unknown := &phCounted{r: &phEndless{}}
		e.raw("PUT", e.r, token, "k", phReq{unknown, "multipart/form-data; boundary=x", -1})
		if unknown.n != limit {
			t.Errorf("大きさ不明の本文を %d バイト読んだ（期待は上限の %d ちょうど）", unknown.n, limit)
		}
	}
}

// 読み捨てが途中で失敗したら WARN を 1 行（アクセスログは状態番号だけで、届かなかったことが分からない）。読めたら何も出さない
func TestPhotoEarlyReplyDrainFailureIsLogged(t *testing.T) {
	for _, c := range []struct {
		name  string
		body  io.Reader
		warns int
	}{
		{"途中で切れる", phErrReader{}, 1},
		{"最後まで読める", bytes.NewReader([]byte("abc")), 0},
	} {
		t.Run(c.name, func(t *testing.T) {
			var out bytes.Buffer
			drainPhotoBody(3, &countedBody{ReadCloser: io.NopCloser(c.body)}, slog.New(slog.NewJSONHandler(&out, nil)))
			if n := strings.Count(out.String(), `"level":"WARN"`); n != c.warns {
				t.Errorf("WARN は %d 行、期待 %d 行（%s）", n, c.warns, out.String())
			}
		})
	}
}

// 上限は合計で数える：受け取りの検査が上限まで読んで断った（413）あとに、もう一度上限まで読まない
func TestPhotoEarlyReplyDrainCountsAlreadyRead(t *testing.T) {
	e := newPhEnv(t)
	limit := photoMaxFileBytes + photoBodySlack
	head := "--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.jpg\"\r\n\r\n"
	body := &phCounted{r: &phEndless{prefix: []byte(head)}}
	rec := e.raw("PUT", e.r, e.o.access, "k", phReq{body, "multipart/form-data; boundary=x", -1})
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("状態番号 %d（%s）", rec.Code, rec.Body.String())
	}
	if body.n > limit+64<<10 {
		t.Errorf("合計 %d バイト読んだ（上限 %d に、読み取りの区切り 1 回分までのはず）", body.n, limit)
	}
}
