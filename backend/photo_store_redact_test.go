package main

// 置き場のエラーの文から写真のキーを伏せる（4-1 の見直しの B-F6。決まりの本体は docs/photo-design.md の 4 節「置き場のエラーとキー」）。
// キーは写真の URL そのもの（知っていれば、消した・替えた写真も掃除までは読める）なので、ログに出さない。
// 前提の確かめ：どのテストも、包む前の元のエラーには本当にキーが入っていることを先に見る（入っていなければ、伏せなくても通る偽の合格になる）

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// rdHex は、テストで使うキーのランダムな部分（16 進 32 桁）
const rdHex = "0123456789abcdef0123456789abcdef"

const rdKey = "photos/" + rdHex + ".jpg"

// rdCheck は、包む前の元のエラー raw にキーが入っていて、包んだあとのエラー got には入っておらず、伏せた印があるかを確かめる
func rdCheck(t *testing.T, what string, raw, got error) {
	t.Helper()
	if raw == nil || !strings.Contains(raw.Error(), rdHex) {
		t.Fatalf("%s：前提がくずれた（元のエラーにキーが入っていない）: %v", what, raw)
	}
	if got == nil {
		t.Fatalf("%s：包んだら失敗が消えた", what)
	}
	if strings.Contains(got.Error(), rdHex) {
		t.Errorf("%s：エラーの文にキーが残っている: %s", what, got.Error())
	}
	if !strings.Contains(got.Error(), photoKeyRedacted) {
		t.Errorf("%s：伏せた印 %q がない（文ごと捨てると、何が起きたか読めない）: %s", what, photoKeyRedacted, got.Error())
	}
	// 元のエラーは捨てずに中に持つ（raw は別の呼び出しのエラーなので、同じ物かは見ない。同じ物かは rdFake の場面で errors.Is で見る）
	if u := errors.Unwrap(got); u == nil || !strings.Contains(u.Error(), rdHex) {
		t.Errorf("%s：包んだエラーから元のエラーをたどれない: %v", what, u)
	}
}

// rdBlockKey は、キーの場所に中身のあるフォルダを置く（置く・消すが、キーの入ったパスつきで失敗する）
func rdBlockKey(t *testing.T, root string) {
	t.Helper()
	blocker := filepath.Join(root, filepath.FromSlash(rdKey))
	if err := os.MkdirAll(blocker, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(blocker, "x"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestPhotoRedact_DirStoreErrorsHideKey(t *testing.T) {
	root := t.TempDir()
	rdBlockKey(t, root)
	t.Setenv(envPhotoBucket, "")
	t.Setenv(envPhotoRegion, "")
	t.Setenv(envPhotoDir, root)
	ps, err := photoStoreFromEnv() // 本番と同じ入口から作る
	if err != nil {
		t.Fatal(err)
	}
	raw := &dirPhotoStore{root: root}
	ctx := context.Background()
	rdCheck(t, "置く", raw.Put(ctx, rdKey, []byte("x"), "image/jpeg"), ps.Put(ctx, rdKey, []byte("x"), "image/jpeg"))
	rdCheck(t, "消す", raw.Delete(ctx, rdKey), ps.Delete(ctx, rdKey))
}

func TestPhotoRedact_S3StoreErrorsHideKey(t *testing.T) {
	// 本物の SDK を、つながらない宛先に向ける（AWS には触らない）。通信のエラーの文には、キーの入った URL が出る
	client := s3.New(s3.Options{
		Region:           "ap-northeast-1",
		BaseEndpoint:     aws.String("http://127.0.0.1:1"),
		UsePathStyle:     true,
		Credentials:      aws.AnonymousCredentials{},
		RetryMaxAttempts: 1,
	})
	raw := &s3PhotoStore{client: client, bucket: "b"}
	ps := redactPhotoStore(raw)
	ctx := context.Background()
	rdCheck(t, "置く", raw.Put(ctx, rdKey, []byte("x"), "image/jpeg"), ps.Put(ctx, rdKey, []byte("x"), "image/jpeg"))
	rdCheck(t, "消す", raw.Delete(ctx, rdKey), ps.Delete(ctx, rdKey))
}

// rdFake は、決めたエラーを返す置き場（一覧の道と、打ち切りの見分けを確かめる）
type rdFake struct{ err error }

func (f rdFake) Put(context.Context, string, []byte, string) error { return f.err }
func (f rdFake) Delete(context.Context, string) error              { return f.err }
func (f rdFake) List(context.Context) ([]photoObject, error) {
	if f.err != nil {
		return nil, f.err
	}
	return []photoObject{{key: rdKey}}, nil
}

func TestPhotoRedact_ListAndCancelStillRecognized(t *testing.T) {
	ctx := context.Background()
	// 一覧の失敗も伏せる
	raw := fmt.Errorf("一覧の 2 ページ目（%s のあと）が読めない", rdKey)
	_, got := redactPhotoStore(rdFake{err: raw}).List(ctx)
	rdCheck(t, "一覧", raw, got)
	if !errors.Is(got, raw) {
		t.Errorf("一覧：包んだエラーが元のエラーと同じ物を指していない")
	}
	// 掃除は errors.Is(err, context.Canceled) で「サーバーを止める合図の打ち切り」を見分ける（photos.go の sweepPhotos・abortSweep）
	canceled := fmt.Errorf("Delete %q: %w", rdKey, context.Canceled)
	got = redactPhotoStore(rdFake{err: canceled}).Delete(ctx, rdKey)
	rdCheck(t, "打ち切り", canceled, got)
	if !errors.Is(got, context.Canceled) {
		t.Errorf("伏せたら打ち切りを見分けられない（掃除が打ち切りを故障として知らせる）")
	}
}

// 成功はそのまま（nil のエラーを、中身が nil の別の型で包まない＝err != nil にならない。一覧の中身も変えない）
func TestPhotoRedact_SuccessIsUntouched(t *testing.T) {
	ctx := context.Background()
	ps := redactPhotoStore(rdFake{})
	if err := ps.Put(ctx, rdKey, nil, ""); err != nil {
		t.Errorf("置くの成功が失敗になった: %v", err)
	}
	if err := ps.Delete(ctx, rdKey); err != nil {
		t.Errorf("消すの成功が失敗になった: %v", err)
	}
	objs, err := ps.List(ctx)
	if err != nil || len(objs) != 1 || objs[0].key != rdKey {
		t.Errorf("一覧 = %v, %v、期待 キー 1 つ（一覧のキーは伏せない＝掃除が DB と突き合わせる）", objs, err)
	}
}
