package main

// DG23：README の「ログを探す手順」に書いた jq の例を、本物のログに 1 つずつ実行する（docs/scenarios-logging.md の 2.9 節）。
// なぜ要るか：ログの項目の名前を変えたとき、README の例だけが古いまま残ると、読んだ人が打っても 1 行も返らない。
// 文書の例が合わなくなる形は、人のレビューでは何度も見落とした（review-findings の「数の入った例が合わない」）ので、機械で実行する。
//
// 見られないもの（人が見る）：README の表の説明の文・AWS（Logs Insights）の例。後者は jq では実行できない。

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	rjHeading     = "### ログを探す手順"     // README の節の題（変えたら、ここも変える。題がなければテストが止まる）
	rjPrefix      = "jq -c '"         // 例の行の頭
	rjSuffix      = "' app.log"       // 例の行の終わり
	rjPlaceholder = "X-Request-Id の値" // 例の中の「ここに値を入れる」の印。テストは本物の request_id に置きかえる
)

// rjExamples は、README の文から、「ログを探す手順」の節のコードの枠の中にある jq の式を取り出す純粋な関数。
// 形（rjPrefix … rjSuffix）に合わない jq の行は、黙って飛ばさず problems に入れる
// （飛ばすと、書き方を少し変えた例が、確かめられないまま緑になる）
func rjExamples(md string) (exprs []string, problems []string) {
	lines := strings.Split(strings.ReplaceAll(md, "\r\n", "\n"), "\n")
	in, fence, found := false, false, false
	for _, line := range lines {
		if strings.HasPrefix(line, "#") && !fence {
			// 次の見出しで、節は終わる
			in = strings.TrimSpace(line) == rjHeading
			found = found || in
			continue
		}
		if !in {
			continue
		}
		if strings.HasPrefix(strings.TrimSpace(line), "```") {
			fence = !fence
			continue
		}
		t := strings.TrimSpace(line)
		if !fence || !strings.HasPrefix(t, "jq") {
			continue
		}
		if !strings.HasPrefix(t, rjPrefix) || !strings.HasSuffix(t, rjSuffix) || len(t) <= len(rjPrefix)+len(rjSuffix) {
			problems = append(problems, "決めた形（"+rjPrefix+"式"+rjSuffix+"）でない jq の行: "+t)
			continue
		}
		expr := t[len(rjPrefix) : len(t)-len(rjSuffix)]
		if strings.Contains(expr, "'") {
			problems = append(problems, "式の中に ' がある（シェルで切れる）: "+t)
			continue
		}
		exprs = append(exprs, expr)
	}
	if !found {
		problems = append(problems, "README に見出し「"+rjHeading+"」がない")
	}
	if fence {
		problems = append(problems, "コードの枠が閉じていない")
	}
	if len(exprs) == 0 {
		problems = append(problems, "jq の例が 0 個（例を確かめないまま合格にしない）")
	}
	return exprs, problems
}

// 部品が、悪い例で止まり、良い例を通すこと（実物にだけ当てると、部品が壊れても緑になる）
func TestDG23_ExamplesReaderStopsOnBadReadme(t *testing.T) {
	good := "## a\n" + rjHeading + "\n文\n```\njq -c 'select(.msg == \"refused\")' app.log\njq -c '.x' app.log\n```\n## 次\n```\njq -c '.y' other\n```\n"
	exprs, problems := rjExamples(good)
	if len(problems) != 0 || len(exprs) != 2 || exprs[0] != `select(.msg == "refused")` || exprs[1] != ".x" {
		t.Fatalf("良い例: 式 = %q、問題 = %q（期待：式 2 つ・問題なし。次の節の jq は数えない）", exprs, problems)
	}
	bad := []struct{ name, md string }{
		{"見出しがない", "## a\n```\njq -c '.x' app.log\n```\n"},
		{"例が 0 個", rjHeading + "\n文だけ\n"},
		{"枠の外にだけある", rjHeading + "\njq -c '.x' app.log\n"},
		{"形がちがう（-c がない）", rjHeading + "\n```\njq '.x' app.log\n```\n"},
		{"形がちがう（ファイルがちがう）", rjHeading + "\n```\njq -c '.x' other.log\n```\n"},
		{"式が空", rjHeading + "\n```\njq -c '' app.log\n```\n"},
		{"式の中に引用符", rjHeading + "\n```\njq -c '.x' '.y' app.log\n```\n"},
		{"枠が閉じていない", rjHeading + "\n```\njq -c '.x' app.log\n"},
	}
	for _, c := range bad {
		if _, problems := rjExamples(c.md); len(problems) == 0 {
			t.Errorf("%s：問題が 0 件（止まるはず）", c.name)
		}
	}
}

// rjWantRows は、README の例の式ごとに、「その式が拾うはずの行か」を Go で答える表（鍵は、README に書いた式そのまま）。
// jq の結果の行の数を、これで数えた数と比べる。id は、例の「X-Request-Id の値」に入れた本物の request_id
var rjWantRows = map[string]func(m map[string]any, id string) bool{
	`select(.msg == "refused")`:                            func(m map[string]any, _ string) bool { return m["msg"] == "refused" },
	`select(.request_id == "` + rjPlaceholder + `")`:       func(m map[string]any, id string) bool { return m["request_id"] == id },
	`select(.user_id == 1) | {time, method, path, status}`: func(m map[string]any, _ string) bool { return m["user_id"] == float64(1) },
	`select(.level == "DEBUG")`:                            func(m map[string]any, _ string) bool { return m["level"] == "DEBUG" },
	`select(.msg == "request" and .status >= 400) | {status, method, route, request_id}`: func(m map[string]any, _ string) bool {
		st, _ := m["status"].(float64)
		return m["msg"] == "request" && st >= 400
	},
	`select(.log_level != null) | {time, log_level}`: func(m map[string]any, _ string) bool { return m["log_level"] != nil },
}

// rjFindJq は、jq の実行ファイルを探す。PATH になければ、Windows の winget の置き場も見る
// （入れた直後のターミナルでは、PATH にまだ入っていないことがある）
func rjFindJq() string {
	if p, err := exec.LookPath("jq"); err == nil {
		return p
	}
	if local := os.Getenv("LOCALAPPDATA"); local != "" {
		hits, _ := filepath.Glob(filepath.Join(local, "Microsoft", "WinGet", "Packages", "jqlang.jq_*", "jq.exe"))
		if len(hits) > 0 {
			return hits[0]
		}
	}
	return ""
}

func TestDG23_ReadmeJqExamplesReturnRows(t *testing.T) {
	md, err := os.ReadFile(filepath.Join("..", "README.md"))
	if err != nil {
		t.Fatalf("README を読めない: %v", err)
	}
	exprs, problems := rjExamples(string(md))
	for _, p := range problems {
		t.Error(p)
	}
	if t.Failed() {
		t.FailNow()
	}

	jq := rjFindJq()
	if jq == "" {
		if os.Getenv("CI") != "" {
			// CI（ubuntu の runner には jq が入っている）では、飛ばして緑にしない
			t.Fatal("jq が見つからない（CI では失敗にする。README の例を確かめないまま合格にしない）")
		}
		t.Skip("手元に jq がない（README の「ログを探す手順」の入れ方を見る）。CI では jq がなければ失敗にするので、確かめは CI が必ず行う")
	}

	// 本物の入口（realMain）から DEBUG で起動し、README の例が探すもの（断り・ログインした人の操作・起動の行）を全部起こす
	post := func(client *http.Client, url, token, body string) (int, map[string]any, string) {
		req, err := http.NewRequest(http.MethodPost, url, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Errorf("起動したサーバーに送れない: %v", err)
			return 0, nil, ""
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		return resp.StatusCode, m, resp.Header.Get("X-Request-Id")
	}
	var refusedID string
	run := dgRealMain(t, strp("debug"), testJWTSecret, func(addr string) {
		client := &http.Client{Timeout: 10 * time.Second}
		defer client.CloseIdleConnections()
		base := "http://" + addr
		// 断り（項目つきの 400）。この request_id を、例の「X-Request-Id の値」に入れる
		st, _, id := post(client, base+"/api/auth/register", "", `{"email":"bad","password":"x","username":"jiro","displayName":"Jiro"}`)
		if st != http.StatusBadRequest || id == "" {
			t.Errorf("（前提）断りの 400 を送れていない（status=%d・X-Request-Id=%q）", st, id)
		}
		refusedID = id
		// 登録してログインし、札つきで 1 回操作する（user_id の付いた行を作る）
		if st, _, _ := post(client, base+"/api/auth/register", "", `{"email":"jiro@example.com","password":"Passw0rd-long-enough","username":"jiro","displayName":"Jiro"}`); st != http.StatusCreated {
			t.Errorf("（前提）登録できていない（status=%d）", st)
		}
		st, body, _ := post(client, base+"/api/auth/login", "", `{"email":"jiro@example.com","password":"Passw0rd-long-enough"}`)
		token, _ := body["accessToken"].(string)
		if st != http.StatusOK || token == "" {
			t.Errorf("（前提）ログインできていない（status=%d）", st)
		}
		if st, _, _ := post(client, base+"/api/recipes", token, `{"title":""}`); st != http.StatusBadRequest {
			t.Errorf("（前提）札つきの断り（400）を送れていない（status=%d）", st)
		}
	})
	if t.Failed() {
		t.Fatalf("ログを作れなかった。出力: %s", run.out.String())
	}
	logFile := filepath.Join(t.TempDir(), "app.log")
	if err := os.WriteFile(logFile, []byte(run.out.String()), 0o600); err != nil {
		t.Fatal(err)
	}

	lines := lgParse(t, run.out.String())
	usedPlaceholder := 0
	for _, expr := range exprs {
		real := expr
		if strings.Contains(expr, rjPlaceholder) {
			real = strings.ReplaceAll(expr, rjPlaceholder, refusedID)
			usedPlaceholder++
		}
		var stdout, stderr bytes.Buffer
		cmd := exec.Command(jq, "-c", real, logFile)
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		if err := cmd.Run(); err != nil {
			t.Errorf("例 %q：jq が失敗した: %v（%s）", expr, err, stderr.String())
			continue
		}
		rows := 0
		for _, l := range strings.Split(stdout.String(), "\n") {
			if strings.TrimSpace(l) != "" {
				rows++
			}
		}
		if rows == 0 {
			t.Errorf("例 %q：1 行も返らない（項目の名前を変えたのに、README の例が古いままではないか）。ログ: %s", expr, run.out.String())
			continue
		}
		// 「1 行以上」だけだと、式が壊れて別の行を拾っても通る（レビュー R7）。
		// 例ごとに、同じログを Go で数えた数と、ちょうど同じかを見る。README に例を足したら、ここにも数え方を足す（なければ止まる）
		want, known := rjWantRows[expr]
		if !known {
			t.Errorf("例 %q：数え方が rjWantRows にない（README に例を足した・変えたら、ここにも足す）", expr)
			continue
		}
		n := 0
		for _, m := range lines {
			if want(m, refusedID) {
				n++
			}
		}
		if n == 0 || rows != n {
			t.Errorf("例 %q：jq が返した行 = %d、Go で数えた行 = %d（同じで、1 以上のはず）", expr, rows, n)
		}
	}
	// README から例が減っていないこと（数え方の表と、同じ数）
	if len(exprs) != len(rjWantRows) {
		t.Errorf("README の例が %d 個、数え方の表が %d 個（同じはず）", len(exprs), len(rjWantRows))
	}
	// 「1 回の操作を探す」例が README から消えていないこと（印を置きかえた例が、ちょうど 1 つ）
	if usedPlaceholder != 1 {
		t.Errorf("「%s」を使う例が %d 個（期待 1 個）", rjPlaceholder, usedPlaceholder)
	}
}
