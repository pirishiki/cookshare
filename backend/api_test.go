package main

import (
	"net/http"
	"path/filepath"
	"testing"
)

// 閉じて開き直しても、登録したユーザーでログインでき、投稿したレシピが読める。
// （別プロセスの強制終了は kill_test.go。ここは、同じプロセスでの開き直し）
func TestDataPersistsAcrossReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "reopen.db")
	clock := newFakeClock()

	s1, err := OpenStore(fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	e1 := &testEnv{store: s1, clock: clock, h: NewHandler(s1, clock, testJWTSecret)}
	sess := e1.signup(t, 1)
	e1.mustRecipe(t, sess.access, validRecipe())
	if err := s1.Close(); err != nil {
		t.Fatal(err)
	}

	s2, err := OpenStore(fileDSN(path))
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	e2 := &testEnv{store: s2, clock: clock, h: NewHandler(s2, clock, testJWTSecret)}
	e2.loginSession(t, sess) // 同じメールとパスワードで、ログインできる
	ids, _, _ := e2.listPage(t, 0)
	if len(ids) != 1 {
		t.Fatalf("開き直したら、レシピが %d 件（1 件のはず）", len(ids))
	}
	assertStatus(t, e2.call("GET", "/api/recipes", nil, ""), http.StatusOK)
}
