package main

// 3-6 の上限の数と返事の文言が、設計書（docs/api-design-stage3.md の 7 節・8 節）とコードで同じことを確かめる（social_docs_test.go と同じ考え方）。
// コードの定数（textFollowLimit・textFollowSelf を想定）は、まだ無い名前を直接呼ぶとパッケージ全体がコンパイルできなくなるので、
// go/parser でソースから読む（なければ、「コードにない」と言って落ちる）。HTTP で叩いて返った文言も、設計書の文字と比べる（コードの名前に頼らない）。

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// packageStringConst は、Go のソース 1 つの、一番外の const・var で、名前が name・値が文字そのもの（"…" か `…`）の定義の値を返す。
// 見つからない・文字でない値（計算・ほかの名前）はエラー（黙って空を返さない）
func packageStringConst(src, name string) (string, error) {
	f, err := parser.ParseFile(token.NewFileSet(), "", src, parser.SkipObjectResolution)
	if err != nil {
		return "", err
	}
	found := false
	var value string
	for _, d := range f.Decls {
		gd, ok := d.(*ast.GenDecl)
		if !ok || (gd.Tok != token.CONST && gd.Tok != token.VAR) {
			continue
		}
		for _, spec := range gd.Specs {
			vs := spec.(*ast.ValueSpec)
			for i, id := range vs.Names {
				if id.Name != name {
					continue
				}
				found = true
				if i >= len(vs.Values) {
					return "", fmt.Errorf("%s に値がない", name)
				}
				lit, ok := vs.Values[i].(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					return "", fmt.Errorf("%s が文字そのものではない（計算・ほかの名前）", name)
				}
				s, err := strconv.Unquote(lit.Value)
				if err != nil {
					return "", err
				}
				value = s
			}
		}
	}
	if !found {
		return "", fmt.Errorf("%s の定義がない", name)
	}
	return value, nil
}

func TestFollowDocs_PackageStringConstBadExamples(t *testing.T) {
	good := "package main\nconst (\n\ta = \"あ\"\n\tb = `い`\n)\nvar c = \"う\"\n"
	for name, want := range map[string]string{"a": "あ", "b": "い", "c": "う"} {
		if got, err := packageStringConst(good, name); err != nil || got != want {
			t.Errorf("%s：%q（%v）、期待 %q", name, got, err, want)
		}
	}
	for name, src := range map[string]string{
		"ない名前":         "package main\nconst z = \"x\"\n",
		"計算":           "package main\nconst a = \"x\" + \"y\"\n",
		"別の名前":         "package main\nconst b = \"x\"\nconst a = b\n",
		"数":            "package main\nconst a = 1\n",
		"関数の中の定義は数えない": "package main\nfunc f() { const a = \"x\" }\n",
		"読めないソース":      "package main\nconst a = \"x\"\nfunc (",
	} {
		if got, err := packageStringConst(src, "a"); err == nil {
			t.Errorf("%s：エラーにならず %q を返した", name, got)
		}
	}
}

// codeStringConst は、このパッケージの本番のソース（_test でない .go）から、名前の定義の値を読む。1 か所にだけあること
func codeStringConst(t *testing.T, name string) string {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	var values []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		v, err := packageStringConst(string(b), name)
		if err != nil {
			if strings.Contains(err.Error(), "の定義がない") {
				continue
			}
			t.Fatalf("%s の %s：%v", f, name, err)
		}
		values = append(values, v)
	}
	if len(values) != 1 {
		t.Fatalf("コードに定数 %s の定義が %d 個ある（1 個のはず。実装が足す名前）", name, len(values))
	}
	return values[0]
}

// docFollowTexts は、設計書から、上限の文言（8 節の表）と自分自身の 400 の detail（7 節）を取り出す
func docFollowTexts(t *testing.T, doc string) (limit, self string) {
	t.Helper()
	m := regexp.MustCompile(`(?m)^\| フォロー \| ([^|\n]+) \|$`).FindStringSubmatch(doc)
	if m == nil {
		t.Fatalf("設計書の 8 節に「| フォロー | 文言 |」の行がない")
	}
	s := regexp.MustCompile("`detail` は「([^」]+)」").FindStringSubmatch(doc)
	if s == nil {
		t.Fatalf("設計書の 7 節に「`detail` は「…」」の行がない")
	}
	return m[1], s[1]
}

func TestFollowDocs_LimitAndSelfTextsMatchCode(t *testing.T) {
	doc := readStage3Design(t)
	limit, self := docFollowTexts(t, doc)
	for _, want := range []string{
		"| お気に入り 1,000・作りたい 200・定番 200・フォロー 500 |",
		"| フォロー | " + limit + " |",
		"`code` は `invalid`・`detail` は「" + self + "」",
	} {
		if !strings.Contains(doc, want) {
			t.Errorf("設計書に「%s」がありません", want)
		}
	}
	// コードの定数と設計書が同じ（コードの定数がまだ無ければ、ここで落ちる）
	if got := codeStringConst(t, "textFollowLimit"); got != limit {
		t.Errorf("textFollowLimit = %q、設計書の 8 節は %q", got, limit)
	}
	if got := codeStringConst(t, "textFollowSelf"); got != self {
		t.Errorf("textFollowSelf = %q、設計書の 7 節は %q", got, self)
	}
	// テストの側の文字（follow_test.go の flMsgLimit・flMsgSelf）も設計書と同じ
	if flMsgLimit != limit || flMsgSelf != self {
		t.Errorf("テストの文字が設計書とちがう：%q・%q、設計書 %q・%q", flMsgLimit, flMsgSelf, limit, self)
	}
	// 数：文言の中の人数が、上限の数（500）と同じ
	if !strings.Contains(limit, fmt.Sprintf("%d 人まで", flMaxFollows)) {
		t.Errorf("上限の文言「%s」の人数が %d と食いちがっています", limit, flMaxFollows)
	}
}

// 実際に返る文言（HTTP で叩く）が、設計書の文字と同じ。コードの名前に頼らない
func TestFollowDocs_ServerRepliesMatchDoc(t *testing.T) {
	limit, self := docFollowTexts(t, readStage3Design(t))
	e := newFlEnv(t)
	rec := e.follow("PUT", e.a.access, e.a.id)
	assertErr(t, rec, 400, "invalid")
	if d := decodeMap(t, rec)["detail"]; d != self {
		t.Errorf("自分自身の 400 の detail = %v、設計書 %q", d, self)
	}
	ids := newUsersOn(t, e.testEnv, flMaxFollows)
	seedRange(t, e.testEnv, e.a.id, ids, "2026-11-01T00:00:00Z")
	assertLimit(t, e.follow("PUT", e.a.access, e.b.id), "collection_limit", limit, retryNone)
	// 数：499 人なら通り、500 人で止まる（設計書の「フォロー 500」と同じ）
	e.exec(t, "DELETE FROM follows WHERE follower_id = ? AND followee_id = ?", e.a.id, ids[0])
	flNoBody(t, e.follow("PUT", e.a.access, e.b.id))
	assertLimit(t, e.follow("PUT", e.a.access, e.c.id), "collection_limit", limit, retryNone)
}
