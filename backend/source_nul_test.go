package main

// 文章とソースに、本物の NUL バイトがないことを確かめる。
// 台本で逆斜線の書き方が本物の制御文字に化けると、そのファイルはバイナリ扱いになり、検索や差分の確認から漏れる
// （2026-11-26 に 1 日で 2 回：テストと設計書）。

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
)

var nulCheckedExt = []string{".md", ".go", ".sh", ".ts", ".vue", ".js", ".json", ".yml", ".tf", ".tftpl", ".css", ".html"}

// filesWithNUL は、対象の拡張子で NUL を含むファイルと、調べた数を返す。node_modules と . で始まるフォルダは見ない
func filesWithNUL(root fs.FS) (bad []string, checked int, err error) {
	err = fs.WalkDir(root, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if p != "." && (d.Name() == "node_modules" || d.Name() == "dist" || strings.HasPrefix(d.Name(), ".") && d.Name() != ".github") {
				return fs.SkipDir
			}
			return nil
		}
		if !slices.Contains(nulCheckedExt, filepath.Ext(p)) {
			return nil
		}
		b, err := fs.ReadFile(root, p)
		if err != nil {
			return err
		}
		checked++
		if bytes.IndexByte(b, 0) >= 0 {
			bad = append(bad, p)
		}
		return nil
	})
	return bad, checked, err
}

func TestSources_NoNULBytes(t *testing.T) {
	bad, checked, err := filesWithNUL(os.DirFS(".."))
	if err != nil {
		t.Fatal(err)
	}
	if checked < 100 {
		t.Fatalf("調べたファイルが少なすぎます（%d 件）：探す場所がちがう可能性", checked)
	}
	for _, p := range bad {
		t.Errorf("NUL バイトがあります：%s", p)
	}
}

// 調べる部品の悪い例の表
func TestSources_NULCheckerCatches(t *testing.T) {
	root := fstest.MapFS{
		"docs/ok.md":            {Data: []byte(`JFIF\0 は文字で書く`)},
		"docs/bad.md":           {Data: []byte("JFIF\x00")},
		"backend/bad.go":        {Data: []byte("a\x00b")},
		".github/bad.yml":       {Data: []byte("\x00")},
		"frontend/image.png":    {Data: []byte("\x00")},
		"node_modules/x/bad.js": {Data: []byte("\x00")},
		".git/bad.md":           {Data: []byte("\x00")},
	}
	bad, checked, err := filesWithNUL(root)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{".github/bad.yml", "backend/bad.go", "docs/bad.md"}
	slices.Sort(bad)
	if !slices.Equal(bad, want) || checked != 4 {
		t.Errorf("見つけたもの %v（調べた %d 件）、期待 %v（4 件）", bad, checked, want)
	}
}
