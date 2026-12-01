package main

// 掃除の前の版の確かめ（4-1 全体の見直しのインフラの R4。決まりの本体は docs/photo-design.md の 4 節「掃除の前の版の確かめ」）。
// 「消された写真は 7 日は戻せる」は、写真のバケットのバージョン管理が Enabled である前提。前は、それを確かめずに消していた。
// 消す候補があるとき、消す前に置き場の版の状態を見て、Enabled でない・読めないなら 1 つも消さずに「写真の掃除をやめた」（WARN。アラーム）。
// 全マスの表：版の状態（仕組みなし・Enabled・Suspended/未設定・読めない）× 消す候補（なし・あり）× 包み（そのまま・キーを伏せる包み）

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// svStore は、版の仕組みを持つ偽の置き場（中身は sgStore）
type svStore struct {
	*sgStore
	state photoVersioning
	err   error
	calls int
}

func (s *svStore) VersioningState(context.Context) (photoVersioning, error) {
	s.calls++
	return s.state, s.err
}

func TestPhotos_SweepVersioning_AllCells(t *testing.T) {
	type vs struct {
		name    string
		has     bool // 版の仕組みを持つ置き場か
		state   photoVersioning
		err     error
		deletes bool // 消してよいか
	}
	states := []vs{
		{"仕組みなし（フォルダ）", false, versioningNone, nil, true},
		{"Enabled", true, versioningEnabled, nil, true},
		{"Suspended・未設定", true, versioningOff, nil, false},
		{"読めない", true, versioningOff, errors.New("AccessDenied: s3:GetBucketVersioning photos/0123456789abcdef0123456789abcdef.jpg"), false},
	}
	cells := 0
	for _, s := range states {
		for _, old := range []int{0, 3} { // 消す候補（24 時間たった孤児）
			for _, wrapped := range []bool{false, true} {
				cells++
				t.Run(fmt.Sprintf("%s/候補%d/包み%v", s.name, old, wrapped), func(t *testing.T) {
					e, sg := sgWorld(t, 10, old, 1) // DB の写真 10 枚・できたての孤児 1 個（歯止めにかからない数）
					var st PhotoStore = sg
					var sv *svStore
					if s.has {
						sv = &svStore{sgStore: sg, state: s.state, err: s.err}
						st = sv
					}
					if wrapped {
						st = redactPhotoStore(st)
					}
					lines := phSweepLines(t, context.Background(), e, st)
					if len(lines) != 1 {
						t.Fatalf("「写真の掃除」の行が %d 行（期待 1）：%v", len(lines), lines)
					}
					msg, _ := lines[0]["msg"].(string)
					switch {
					case old == 0:
						// 消す物がない回は、版を見ない（S3 に問い合わせない）。ふつうの 1 行
						if msg != "写真の掃除" || len(sg.deleted) != 0 {
							t.Errorf("候補なし：行 %q・消した %v、期待「写真の掃除」・0 個", msg, sg.deleted)
						}
						if sv != nil && sv.calls != 0 {
							t.Errorf("候補なしなのに版を %d 回見た", sv.calls)
						}
					case s.deletes:
						if msg != "写真の掃除" || len(sg.deleted) != old {
							t.Errorf("消してよい：行 %q・消した %d 個、期待「写真の掃除」・%d 個", msg, len(sg.deleted), old)
						}
					default:
						if msg != photoSweepAbortedMessage || len(sg.deleted) != 0 || lines[0]["level"] != "WARN" {
							t.Errorf("消してはいけない：行 %q（%v）・消した %v、期待「%s」の WARN・0 個", msg, lines[0]["level"], sg.deleted, photoSweepAbortedMessage)
						}
						if reason, _ := lines[0]["reason"].(string); !strings.Contains(reason, "バージョン管理") {
							t.Errorf("やめた理由 %q に「バージョン管理」がない", reason)
						}
						if errText, _ := lines[0]["err"].(string); wrapped && strings.Contains(errText, "0123456789abcdef0123456789abcdef") {
							t.Errorf("やめた行の err にキーが出た（包みのとき）：%s", errText)
						}
					}
				})
			}
		}
	}
	if cells != 16 {
		t.Errorf("流したマス %d、期待 16（版の状態 4 × 候補 2 × 包み 2）", cells)
	}
}

// 本物の S3 の版の確かめが、つながらないときに「読めない」を返す（Enabled と取りちがえない）。AWS には触らない
func TestPhotos_SweepVersioning_S3UnreachableIsError(t *testing.T) {
	client := s3.New(s3.Options{
		Region: "ap-northeast-1", BaseEndpoint: aws.String("http://127.0.0.1:1"), UsePathStyle: true,
		Credentials: aws.AnonymousCredentials{}, RetryMaxAttempts: 1,
	})
	st, err := redactPhotoStore(&s3PhotoStore{client: client, bucket: "b"}).(photoVersioner).VersioningState(context.Background())
	if err == nil || st == versioningEnabled {
		t.Errorf("つながらないのに 状態 %v・err %v（Enabled と答えた・失敗にならない）", st, err)
	}
}
