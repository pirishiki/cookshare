package main

// 写真の置き場（3-5。決まりの本体は docs/photo-design.md の 4 節・6 節）。
// 置き場は「置く・消す・一覧」の 3 つだけの入れ物（PhotoStore）。本物は S3、テストと手元はフォルダ。
//   - フォルダ版：環境変数 COOKSHARE_PHOTO_DIR が空でなければ、そのフォルダ（キー photos/<hex>.<ext> は、その下の同じ相対パス）
//   - S3 版：環境変数 COOKSHARE_PHOTO_BUCKET（バケット名）と COOKSHARE_PHOTO_REGION（リージョン）が両方あるときだけ
//   - どちらもなければ置き場なし（写真を付ける道は 502。消す道は DB の行だけを消す。起動の WARN で知らせる）
// 環境変数を読むのは photoStoreFromEnv だけ。本番の起動は realMain が 1 回だけ呼び、App と掃除に同じ置き場を渡す
// （呼ぶのは realMain と、テストの呼び方の newApp・cleanupLoop・runServer・NewHandlerWithWeb。docs/photo-design.md の P26）

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
)

const (
	envPhotoDir    = "COOKSHARE_PHOTO_DIR"
	envPhotoBucket = "COOKSHARE_PHOTO_BUCKET"
	envPhotoRegion = "COOKSHARE_PHOTO_REGION"

	photoKeyPrefix = "photos/"

	// 置き場の物に付ける Cache-Control（キーはランダムで、替えると別のキーになるので、長く持たせてよい。P7）
	photoCacheControl = "public, max-age=31536000, immutable"
)

// photoKeyRe は、このアプリが作るキーの形（photos/<ランダム 128 ビットの 16 進 32 桁>.<jpg|png|webp>）。
// 置き場の一覧で、この形でない物（置いている途中の一時ファイルなど）は掃除の対象にしない
var photoKeyRe = regexp.MustCompile(`^photos/[0-9a-f]{32}\.(jpg|png|webp)$`)

// photoObject は、置き場の物 1 つ（キーと、作った時刻）
type photoObject struct {
	key      string
	modified time.Time
}

// PhotoStore は、写真の置き場。Delete は、物がなくても成功（S3 の DeleteObject と同じ）
type PhotoStore interface {
	Put(ctx context.Context, key string, data []byte, contentType string) error
	Delete(ctx context.Context, key string) error
	List(ctx context.Context) ([]photoObject, error)
}

// photoEnvReads は、photoStoreFromEnv を呼んだ回数（S3 版は呼ぶたびに設定を読むので、本番の起動で 1 回だけかをテストが数える）
var photoEnvReads atomic.Int64

// photoStoreFromEnv は、環境変数から置き場を作る。どちらも設定がなければ (nil, nil)。
// 設定がまちがっている（両方ある・バケットだけでリージョンがない など）ときは err（起動を止める）
func photoStoreFromEnv() (PhotoStore, error) {
	photoEnvReads.Add(1)
	dir := os.Getenv(envPhotoDir)
	bucket := os.Getenv(envPhotoBucket)
	region := os.Getenv(envPhotoRegion)
	switch {
	case dir != "" && (bucket != "" || region != ""):
		return nil, fmt.Errorf("%s と %s・%s は、どちらか一方だけ設定してください", envPhotoDir, envPhotoBucket, envPhotoRegion)
	case dir != "":
		return redactPhotoStore(&dirPhotoStore{root: dir}), nil
	case bucket == "" && region == "":
		return nil, nil
	case bucket == "" || region == "":
		return nil, fmt.Errorf("S3 の写真の置き場は、%s と %s の両方が要ります", envPhotoBucket, envPhotoRegion)
	}
	// 資格情報は既定の探し方（EC2 のロールなど）。ここでは通信しない（最初に使うときに取りに行く）
	cfg, err := config.LoadDefaultConfig(context.Background(), config.WithRegion(region))
	if err != nil {
		return nil, fmt.Errorf("S3 の設定を読めません: %w", err)
	}
	return redactPhotoStore(&s3PhotoStore{client: s3.NewFromConfig(cfg), bucket: bucket}), nil
}

// ---------------------------------------------------------------------------
// エラーの文からキーを伏せる包み（4-1 の見直しの B-F6）
// ---------------------------------------------------------------------------

// 決まりの本体は docs/photo-design.md の 4 節「置き場のエラーとキー」。
// キーは写真の URL そのもの（知っていれば、消した・替えた写真も掃除までは読める）なので、ログに出さない。
// フォルダ版の os のエラーはパスに、S3 版の通信のエラーは URL に、キーが入る。ログを書く所ごとに伏せると書き忘れるので、
// 本物の置き場を作る入口（photoStoreFromEnv）で包み、どの道のエラーも、ここを通ってから呼び出し元に返る

// photoKeyRedacted は、伏せたキーの代わりに置く字
const photoKeyRedacted = "<写真のキー>"

// photoKeyHexRe は、キーのランダムな部分（16 進 32 桁）。ここだけ伏せる（「photos/」と拡張子は残し、どの種類の失敗かは読める）
var photoKeyHexRe = regexp.MustCompile(`[0-9a-f]{32}`)

// redactedPhotoErr は、文からキーを伏せたエラー。元のエラーは Unwrap でたどれる
// （掃除は errors.Is(err, context.Canceled) で打ち切りを見分ける。JSON のログは Error() の文だけを書く）
type redactedPhotoErr struct {
	msg string
	err error
}

func (e *redactedPhotoErr) Error() string { return e.msg }
func (e *redactedPhotoErr) Unwrap() error { return e.err }

// redactPhotoErr は、err の文にキーがあれば伏せる。nil は nil のまま返す（中身が nil の *redactedPhotoErr を error にすると、err != nil になる）
func redactPhotoErr(err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	if !photoKeyHexRe.MatchString(msg) {
		return err
	}
	return &redactedPhotoErr{msg: photoKeyHexRe.ReplaceAllString(msg, photoKeyRedacted), err: err}
}

// keyRedactingStore は、置き場のエラーの文から写真のキーを伏せる包み（一覧の中身のキーは伏せない＝掃除が DB と突き合わせる）
type keyRedactingStore struct{ inner PhotoStore }

func redactPhotoStore(p PhotoStore) PhotoStore { return &keyRedactingStore{inner: p} }

func (s *keyRedactingStore) Put(ctx context.Context, key string, data []byte, contentType string) error {
	return redactPhotoErr(s.inner.Put(ctx, key, data, contentType))
}

func (s *keyRedactingStore) Delete(ctx context.Context, key string) error {
	return redactPhotoErr(s.inner.Delete(ctx, key))
}

func (s *keyRedactingStore) List(ctx context.Context) ([]photoObject, error) {
	objs, err := s.inner.List(ctx)
	return objs, redactPhotoErr(err)
}

// ---------------------------------------------------------------------------
// 置き場の版の仕組み（4-1 全体の見直しのインフラの R4。決まりの本体は docs/photo-design.md の 4 節「掃除の前の版の確かめ」）
// ---------------------------------------------------------------------------

// photoVersioning は、置き場が「消した物を前の版として残す」状態か
type photoVersioning int

const (
	versioningNone    photoVersioning = iota // 置き場に版の仕組みがない（フォルダ・テストの偽物）。確かめない
	versioningEnabled                        // 残す（S3 の Enabled）
	versioningOff                            // 残さない（S3 の Suspended・未設定）
)

// photoVersioner は、版の仕組みを持つ置き場（S3 だけ）。持たない置き場は、この型を満たさない
type photoVersioner interface {
	VersioningState(ctx context.Context) (photoVersioning, error)
}

// versioningOf は、置き場の版の状態。版の仕組みを持たない置き場は versioningNone
func versioningOf(ctx context.Context, p PhotoStore) (photoVersioning, error) {
	if v, ok := p.(photoVersioner); ok {
		return v.VersioningState(ctx)
	}
	return versioningNone, nil
}

// VersioningState は、中の置き場に取り次ぐ（包んでも、包む前と同じ答え。エラーの文のキーは伏せる）
func (s *keyRedactingStore) VersioningState(ctx context.Context) (photoVersioning, error) {
	st, err := versioningOf(ctx, s.inner)
	return st, redactPhotoErr(err)
}

// checkPhotoKey は、置き場に渡すキーが、このアプリの作る形かを確かめる（フォルダの外を指すキーを置き場に渡さない）
func checkPhotoKey(key string) error {
	if !photoKeyRe.MatchString(key) {
		return fmt.Errorf("写真のキーの形がちがいます")
	}
	return nil
}

// ---------------------------------------------------------------------------
// フォルダ版（テスト・手元）
// ---------------------------------------------------------------------------

type dirPhotoStore struct{ root string }

func (d *dirPhotoStore) path(key string) string {
	return filepath.Join(d.root, filepath.FromSlash(key))
}

// Put は、同じフォルダの一時ファイルに書いてから名前を変える（途中で落ちても、半分だけの写真をキーの名前で残さない）。
// 失敗したら一時ファイルを消す
func (d *dirPhotoStore) Put(_ context.Context, key string, data []byte, _ string) error {
	if err := checkPhotoKey(key); err != nil {
		return err
	}
	p := d.path(key)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(p), ".put-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	_, werr := f.Write(data)
	if werr == nil {
		werr = f.Sync()
	}
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	if werr == nil {
		werr = os.Rename(tmp, p)
	}
	if werr != nil {
		_ = os.Remove(tmp)
	}
	return werr
}

// rootOK は、置き場のフォルダが、フォルダとして読めるかを確かめる（まだないのは exists=false で、失敗ではない）。
// フォルダがふつうのファイルになっているとき、その下のパスは Windows では「ない」と返るので、
// 「ない（消し済み・まだ 1 枚も置いていない）」と「読めない（置き場が壊れている）」を取りちがえないよう、先に確かめる
func (d *dirPhotoStore) rootOK() (exists bool, err error) {
	fi, err := os.Stat(d.root)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !fi.IsDir() {
		return false, fmt.Errorf("写真の置き場 %s がフォルダではありません", d.root)
	}
	return true, nil
}

func (d *dirPhotoStore) Delete(_ context.Context, key string) error {
	if err := checkPhotoKey(key); err != nil {
		return err
	}
	if exists, err := d.rootOK(); err != nil || !exists {
		return err // 置き場がまだない＝物もない（成功）
	}
	err := os.Remove(d.path(key))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

// List は、photos/ の下のふつうのファイルのうち、キーの形の物だけを返す（作った時刻＝ファイルの更新時刻）。
// photos/ がまだない（1 枚も置いていない）のは、空の一覧
func (d *dirPhotoStore) List(_ context.Context) ([]photoObject, error) {
	base := filepath.Join(d.root, filepath.FromSlash(strings.TrimSuffix(photoKeyPrefix, "/")))
	if exists, err := d.rootOK(); err != nil || !exists {
		return nil, err // 置き場そのものが読めない（「ない」と「読めない」を分ける）。まだないのは空の一覧
	}
	var out []photoObject
	err := filepath.WalkDir(base, func(p string, de fs.DirEntry, err error) error {
		if err != nil {
			if p == base && errors.Is(err, fs.ErrNotExist) {
				return filepath.SkipDir
			}
			return err
		}
		if !de.Type().IsRegular() {
			return nil
		}
		rel, rerr := filepath.Rel(d.root, p)
		if rerr != nil {
			return rerr
		}
		key := filepath.ToSlash(rel)
		if !photoKeyRe.MatchString(key) {
			return nil
		}
		info, ierr := de.Info()
		if ierr != nil {
			return ierr
		}
		out = append(out, photoObject{key: key, modified: info.ModTime()})
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// S3 版（本番）。本物の S3 に触るテストは書かない（docs/photo-design.md の 6 節）
// ---------------------------------------------------------------------------

type s3PhotoStore struct {
	client *s3.Client
	bucket string
}

func (s *s3PhotoStore) Put(ctx context.Context, key string, data []byte, contentType string) error {
	if err := checkPhotoKey(key); err != nil {
		return err
	}
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket:        aws.String(s.bucket),
		Key:           aws.String(key),
		Body:          bytes.NewReader(data),
		ContentLength: aws.Int64(int64(len(data))),
		ContentType:   aws.String(contentType),
		CacheControl:  aws.String(photoCacheControl),
	})
	return err
}

func (s *s3PhotoStore) Delete(ctx context.Context, key string) error {
	if err := checkPhotoKey(key); err != nil {
		return err
	}
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key)})
	return err
}

// VersioningState は、バケットのバージョン管理が Enabled か（Suspended・一度も設定していない〔Status が空〕は versioningOff）
func (s *s3PhotoStore) VersioningState(ctx context.Context) (photoVersioning, error) {
	out, err := s.client.GetBucketVersioning(ctx, &s3.GetBucketVersioningInput{Bucket: aws.String(s.bucket)})
	if err != nil {
		return versioningOff, err
	}
	if out.Status == types.BucketVersioningStatusEnabled {
		return versioningEnabled, nil
	}
	return versioningOff, nil
}

// List は、photos/ の下を全部（1,000 件ごとのページを続けて）読む
func (s *s3PhotoStore) List(ctx context.Context) ([]photoObject, error) {
	var out []photoObject
	pages := s3.NewListObjectsV2Paginator(s.client, &s3.ListObjectsV2Input{Bucket: aws.String(s.bucket), Prefix: aws.String(photoKeyPrefix)})
	for pages.HasMorePages() {
		page, err := pages.NextPage(ctx)
		if err != nil {
			return nil, err
		}
		for _, o := range page.Contents {
			if o.Key == nil || o.LastModified == nil || !photoKeyRe.MatchString(*o.Key) {
				continue
			}
			out = append(out, photoObject{key: *o.Key, modified: *o.LastModified})
		}
	}
	return out, nil
}
