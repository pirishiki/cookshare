package main

// 投稿の保存直後の読み直しが、トランザクションの中で行われていること（コードの形で確かめる）。
// コミットのあと外で読み直すと、その間に別のタブで消されたとき !found で 500 になる。
// 「コミットと読み直しの間」に割りこむ口はないので、動きでは再現できない。

import (
	"os"
	"strings"
	"testing"
)

// funcBody は、src の中の「func ... name(」で始まる関数の本体（次の「\nfunc 」まで）を返す
func funcBody(t *testing.T, src, name string) string {
	t.Helper()
	i := strings.Index(src, ") "+name+"(")
	if i < 0 {
		t.Fatalf("関数 %s が見つからない", name)
	}
	rest := src[i:]
	if j := strings.Index(rest, "\nfunc "); j >= 0 {
		rest = rest[:j]
	}
	return rest
}

func TestCreate_ReadBackIsInsideTransaction(t *testing.T) {
	b, err := os.ReadFile("recipes.go")
	if err != nil {
		t.Fatal(err)
	}
	src := string(b)

	handler := funcBody(t, src, "createRecipe")
	if strings.Contains(handler, "a.loadRecipe(") {
		t.Errorf("createRecipe がコミットのあとにトランザクションの外で読み直している（a.loadRecipe）")
	}

	ins := funcBody(t, src, "insertRecipe")
	read := strings.LastIndex(ins, "loadRecipeFrom(tx,")
	commit := strings.LastIndex(ins, "tx.Commit()")
	if read < 0 || commit < 0 || read > commit {
		t.Errorf("insertRecipe が、コミットの前に loadRecipeFrom(tx, id) で返す内容を読んでいない（read=%d commit=%d）", read, commit)
	}
}
