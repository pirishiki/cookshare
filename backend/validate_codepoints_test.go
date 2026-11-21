package main

// 画面（frontend/src/validate.ts）とサーバー（validate.go）の判定を、全コードポイントで突き合わせるテスト（Go 側）。
// 決まりの本体は docs/scenarios-validate-codepoints.md。
//
// 仕組み：testdata/validate_codepoints.txt が「正解表」。全コードポイント（U+0000〜U+10FFFF と、対でないサロゲート）を
// 同じ入力で本物の関数に流した結果が、規則ごとの範囲の一覧で書いてある。
// Go のテスト（このファイル）も、画面のテスト（frontend/src/validate-codepoints.test.ts）も、
// 自分の結果が正解表と一致するかを確かめる。どちらかの言語の Unicode の版が上がって結果が変わると、その側だけが落ちる。
// 表を作り直す（COOKSHARE_UPDATE_GOLDEN=1）と、もう一方が落ちるので、2 つのちがいが必ず見える。

import (
	"fmt"
	"os"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"
)

const codepointGoldenPath = "testdata/validate_codepoints.txt"

// cpString は、コードポイント 1 つの文字列を作る。対でないサロゲート（U+D800〜U+DFFF）は Go の string にできない
// （utf8.EncodeRune は U+FFFD にする）ので、サーバーが受け取る「UTF-8 として読めない並び」を、バイトで直接作る
func cpString(cp int) string {
	if cp >= 0xD800 && cp <= 0xDFFF {
		return string([]byte{byte(0xE0 | cp>>12), byte(0x80 | (cp>>6)&0x3F), byte(0x80 | cp&0x3F)})
	}
	return string(rune(cp))
}

func isSurrogateCP(cp int) bool { return cp >= 0xD800 && cp <= 0xDFFF }

// 規則の一覧。名前は正解表の見出しになる。画面側（validate-codepoints.test.ts）も同じ名前・同じ入力で作る
var codepointRules = []struct {
	name string
	fn   func(cp int) bool
}{
	// 前後から取る字か（その字 1 つだけの文字列が、前後を取ると空になるか）
	{"trimEdge", func(cp int) bool { return trimBlank(cpString(cp)) == "" }},
	// 見えない字だけなら空と同じか（cleanText の結果が空か）
	{"emptyText", func(cp int) bool { return cleanText(cpString(cp)) == "" }},
	// 使えない字か（制御文字・向きを変える字・読めない並び。改行・復帰・タブは許す）
	{"badText", func(cp int) bool { return hasBadText(cpString(cp)) }},
	// メールの真ん中・前後にあると断るか
	{"emailBadMiddle", func(cp int) bool { _, m := validateEmail("a" + cpString(cp) + "b@c.de"); return m != "" }},
	{"emailBadEdge", func(cp int) bool { _, m := validateEmail(cpString(cp) + "a@b.cd"); return m != "" }},
	{"emailBadDomain", func(cp int) bool { _, m := validateEmail("a@b" + cpString(cp) + "c.de"); return m != "" }},
	{"emailBadTail", func(cp int) bool { _, m := validateEmail("a@b.cd" + cpString(cp)); return m != "" }},
	// 表示名：真ん中にあると「使えない字」か・その字だけだと「空」か
	{"displayBadMiddle", func(cp int) bool { _, m := validateDisplayName("a" + cpString(cp) + "b"); return m == textBadChars }},
	{"displayEmptyAlone", func(cp int) bool { _, m := validateDisplayName(cpString(cp)); return m == textNameEmpty }},
	// ユーザー名として通るか（半角英数字と _ だけ）
	{"usernameOK", func(cp int) bool { _, m := validateUsername("ab" + cpString(cp)); return m == "" }},
	// パスワードで「英字と数字を含めて」の文言になるか。対でないサロゲートは、画面は別の文言（使えない字）で先に止め、
	// サーバーは JSON を読む段階で別の字に化けるので、ここでは比べない（常に false）
	{"passwordKind", func(cp int) bool {
		if isSurrogateCP(cp) {
			return false
		}
		return validatePassword(cpString(cp)+"xxxxxxx") == textPwKind
	}},
}

// 壊れやすい並び（旗・つなぐ字・異体字の選択など）。cleanText の結果の「字の列」を正解表に書く
var codepointSequences = [][]int{
	{0x1F3F4, 0xE0067, 0xE0062, 0xE0065, 0xE006E, 0xE0067, 0xE007F}, // イングランドの旗（末尾がタグの字＝Cf）
	{0x1F1EF, 0x1F1F5},                          // 日本の旗（地域の字 2 つ）
	{0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467}, // 家族（ZWJ でつなぐ）
	{0x2764, 0xFE0F},                            // ハート＋絵文字の選択（異体字の選択）
	{0x3000, 0x61, 0x3000},                      // 前後が全角の空白
	{0x61, 0x200B, 0x62},                        // 途中の幅のない空白（途中は変えない）
	{0x200B, 0x61, 0x200B},                      // 前後の幅のない空白
	{0x200B, 0x200D, 0xFE0F},                    // 見えない字だけ（空になる）
	{0x0085, 0x61, 0x0085},                      // 次の行（Go と JS で空白の扱いがちがいやすい字）
	{0x2800},                                    // 点字の空白（見えない）
	{0x3164, 0x61},                              // ハングルの詰め物＋文字
}

func hexList(cps []int) string {
	parts := make([]string, len(cps))
	for i, c := range cps {
		parts[i] = fmt.Sprintf("%04X", c)
	}
	return strings.Join(parts, " ")
}

// ranges は、true だったコードポイントの一覧を「開始-終わり,開始,…」の形にする
func ranges(hit []int) string {
	var parts []string
	for i := 0; i < len(hit); {
		j := i
		for j+1 < len(hit) && hit[j+1] == hit[j]+1 {
			j++
		}
		if i == j {
			parts = append(parts, fmt.Sprintf("%04X", hit[i]))
		} else {
			parts = append(parts, fmt.Sprintf("%04X-%04X", hit[i], hit[j]))
		}
		i = j + 1
	}
	return strings.Join(parts, ",")
}

// goCodepointTable は、Go の本物の関数を全コードポイントに流した結果を、正解表と同じ形の行で返す
func goCodepointTable() []string {
	var lines []string
	for _, r := range codepointRules {
		var hit []int
		for cp := 0; cp <= unicode.MaxRune; cp++ {
			if r.fn(cp) {
				hit = append(hit, cp)
			}
		}
		lines = append(lines, "rule "+r.name+": "+ranges(hit))
	}
	for _, seq := range codepointSequences {
		var sb strings.Builder
		for _, c := range seq {
			sb.WriteString(cpString(c))
		}
		out := cleanText(sb.String())
		var outCPs []int
		for _, r := range out {
			outCPs = append(outCPs, int(r))
		}
		lines = append(lines, "seq "+hexList(seq)+" => "+hexList(outCPs))
	}
	return lines
}

// loadGolden は、正解表の行（# で始まる説明行と空行は除く）を読む。改行は CRLF でも LF でもよい
func loadGolden(t *testing.T) []string {
	t.Helper()
	b, err := os.ReadFile(codepointGoldenPath)
	if err != nil {
		t.Fatalf("正解表を読めない（COOKSHARE_UPDATE_GOLDEN=1 で go test を動かすと作る）: %v", err)
	}
	var lines []string
	for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
		if l == "" || strings.HasPrefix(l, "#") {
			continue
		}
		lines = append(lines, l)
	}
	return lines
}

// 正解表を作り直す（COOKSHARE_UPDATE_GOLDEN=1）。作り直したら、画面のテストも通るか必ず確かめる
// （通らなければ、画面とサーバーの判定がちがっている）。
func TestValidateCodepoints_UpdateGolden(t *testing.T) {
	if os.Getenv("COOKSHARE_UPDATE_GOLDEN") != "1" {
		t.Skip("COOKSHARE_UPDATE_GOLDEN=1 のときだけ動かす（正解表の作り直し）")
	}
	head := "# 画面とサーバーの判定の正解表（全コードポイント）。手で直さない。\n" +
		"# 作り直し：cd backend && COOKSHARE_UPDATE_GOLDEN=1 go test -run UpdateGolden（そのあと frontend で npm test も通すこと）\n" +
		"# 決まりの本体は docs/scenarios-validate-codepoints.md。作った Go：" + runtime.Version() + "／Unicode " + unicode.Version + "\n"
	if err := os.MkdirAll("testdata", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(codepointGoldenPath, []byte(head+strings.Join(goCodepointTable(), "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

// Go の判定が、正解表と一致するか。ちがえば、どの規則の・どのコードポイントがちがうかを出す
func TestValidateCodepoints_GoMatchesGolden(t *testing.T) {
	want := loadGolden(t)
	got := goCodepointTable()
	if len(want) != len(got) {
		t.Fatalf("行の数がちがう：正解表 %d 行・Go %d 行（規則や並びを足したなら、正解表を作り直す）", len(want), len(got))
	}
	for i := range want {
		if want[i] != got[i] {
			t.Errorf("正解表とちがう（%d 行目）\n  正解表：%s\n  Go    ：%s\n  ちがう字：%s", i+1, clip(want[i]), clip(got[i]), diffCPs(want[i], got[i]))
		}
	}
}

// 正解表そのものが壊れていないこと（「ある」の対）。空・極端な形・主な字の抜けは、ここで落ちる
func TestValidateCodepoints_GoldenSanity(t *testing.T) {
	has := func(line string, cp int) bool { return rangeHas(line, cp) }
	byName := map[string]string{}
	for _, l := range loadGolden(t) {
		if strings.HasPrefix(l, "rule ") {
			name, rest, _ := strings.Cut(strings.TrimPrefix(l, "rule "), ": ")
			byName[name] = rest
		}
	}
	for _, r := range codepointRules {
		if _, ok := byName[r.name]; !ok {
			t.Errorf("正解表に規則 %s がない", r.name)
		}
	}
	must := []struct {
		rule string
		cp   int
		want bool
		why  string
	}{
		{"trimEdge", 0x20, true, "半角の空白は前後から取る"},
		{"trimEdge", 0x3000, true, "全角の空白は前後から取る"},
		{"trimEdge", 0x200B, true, "幅のない空白は前後から取る"},
		{"trimEdge", 0x61, false, "英字は取らない"},
		{"trimEdge", 0xE007F, false, "旗の絵文字の末尾（タグの字 Cf）を前後から取ると絵文字が壊れる"},
		{"emptyText", 0xFE0F, true, "異体字の選択だけなら空"},
		{"emptyText", 0x2800, true, "点字の空白だけなら空"},
		{"emptyText", 0x1F1EF, false, "旗の絵文字（地域の字）は見える字"},
		{"badText", 0x00, true, "NUL は使えない"},
		{"badText", 0x202E, true, "向きを変える字は使えない"},
		{"badText", 0xD800, true, "対でないサロゲートは使えない"},
		{"badText", 0x0A, false, "改行は許す"},
		{"badText", 0x09, false, "タブは許す"},
		{"badText", 0x61, false, "英字は使える"},
		{"emailBadMiddle", 0x20, true, "メールの途中の空白は断る"},
		{"emailBadMiddle", 0x61, false, "メールの途中の英字は通る"},
		{"emailBadEdge", 0x40, true, "先頭の @ は断る"},
		{"emailBadEdge", 0x61, false, "先頭の英字は通る"},
		{"emailBadDomain", 0x20, true, "ドメインの途中の空白は断る"},
		{"emailBadDomain", 0x61, false, "ドメインの途中の英字は通る"},
		{"emailBadTail", 0x40, true, "末尾の @ は断る"},
		{"emailBadTail", 0x20, false, "末尾の空白は前後から取るので断らない"},
		{"emailBadTail", 0x61, false, "末尾の英字は通る"},
		{"displayBadMiddle", 0x202E, true, "表示名の途中の向きを変える字は断る"},
		{"displayBadMiddle", 0x61, false, "表示名の途中の英字は通る"},
		{"displayEmptyAlone", 0x200B, true, "見えない字だけの表示名は「空」"},
		{"displayEmptyAlone", 0x61, false, "英字だけの表示名は空ではない"},
		{"usernameOK", 0x5F, true, "_ は通る"},
		{"usernameOK", 0x3042, false, "全角の文字は断る"},
		{"passwordKind", 0x31, false, "数字があれば「英字と数字」の文言にならない"},
		{"passwordKind", 0x21, true, "記号だけなら「英字と数字」の文言"},
	}
	// 全部の規則に、「入っている字」と「入っていない字」の項目が 1 つ以上ある（規則を足して項目を足し忘れると落ちる）
	for _, r := range codepointRules {
		hasTrue, hasFalse := false, false
		for _, m := range must {
			if m.rule == r.name {
				if m.want {
					hasTrue = true
				} else {
					hasFalse = true
				}
			}
		}
		if !hasTrue || !hasFalse {
			t.Errorf("規則 %s に、「入っている」項目（%v）と「入っていない」項目（%v）の両方が要る", r.name, hasTrue, hasFalse)
		}
	}
	for _, m := range must {
		if got := has(byName[m.rule], m.cp); got != m.want {
			t.Errorf("正解表 %s の U+%04X：期待 %v、実際 %v（%s）", m.rule, m.cp, m.want, got, m.why)
		}
	}
	seqs := 0
	for _, l := range loadGolden(t) {
		if strings.HasPrefix(l, "seq ") {
			seqs++
		}
	}
	if seqs != len(codepointSequences) {
		t.Errorf("seq の行が %d 行で、並びの数 %d と合わない", seqs, len(codepointSequences))
	}
	// 旗（イングランド）は、取りのぞかれずに残る
	flag := "seq " + hexList(codepointSequences[0]) + " => " + hexList(codepointSequences[0])
	found := false
	for _, l := range loadGolden(t) {
		if l == flag {
			found = true
		}
	}
	if !found {
		t.Errorf("イングランドの旗が、そのまま残る形で正解表にない（%s）", flag)
	}
}

// rangeHas は、「開始-終わり,開始,…」の一覧に cp があるか
func rangeHas(list string, cp int) bool {
	if list == "" {
		return false
	}
	for _, p := range strings.Split(list, ",") {
		lo, hi, isRange := strings.Cut(p, "-")
		a, err := strconv.ParseInt(lo, 16, 32)
		if err != nil {
			continue
		}
		b := a
		if isRange {
			b, _ = strconv.ParseInt(hi, 16, 32)
		}
		if int(a) <= cp && cp <= int(b) {
			return true
		}
	}
	return false
}

func clip(s string) string {
	if utf8.RuneCountInString(s) > 160 {
		return string([]rune(s)[:160]) + "…"
	}
	return s
}

// diffCPs は、2 つの規則行で片方にしかないコードポイント（最大 8 個）を返す
func diffCPs(want, got string) string {
	toSet := func(line string) map[int]bool {
		m := map[int]bool{}
		_, rest, ok := strings.Cut(line, ": ")
		if !ok {
			return m
		}
		for _, p := range strings.Split(rest, ",") {
			lo, hi, isRange := strings.Cut(p, "-")
			a, err := strconv.ParseInt(lo, 16, 32)
			if err != nil {
				continue
			}
			b := a
			if isRange {
				b, _ = strconv.ParseInt(hi, 16, 32)
			}
			for c := a; c <= b; c++ {
				m[int(c)] = true
			}
		}
		return m
	}
	w, g := toSet(want), toSet(got)
	var diff []int
	for c := range w {
		if !g[c] {
			diff = append(diff, c)
		}
	}
	for c := range g {
		if !w[c] {
			diff = append(diff, c)
		}
	}
	sort.Ints(diff)
	if len(diff) == 0 {
		return "（字の一覧は同じ。seq の行の中身を見る）"
	}
	if len(diff) > 8 {
		diff = diff[:8]
	}
	return hexList(diff) + " など"
}
