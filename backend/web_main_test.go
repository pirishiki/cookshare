package main

// 起動の場面（B1〜B3）の「落ちるテスト」。決まりは docs/scenarios-web.md。
// 前提にする新しい名前は、設計書の「テストの入口」にある webFiles（realMain が読むパッケージの変数）だけ。
//
// 作り：
//   - B2（起動を断る）は realMain をこのプロセスの中で呼び、終了コード・ログ・DB のファイルを確かめる。
//     断る場面は realMain がすぐ戻るので、止める合図は要らない。
//   - B1・B3（起動して動く）は、既存の kill_test.go と同じく「このテスト自身を別プロセスのサーバーとして起動」して、
//     HTTP で確かめてから止める。realMain はプロセスを終えるまで戻らず、止める合図（Ctrl+C）をこのプロセスの中から
//     送る方法が Windows にないため。止め方は、合図が送れる OS では合図（os.Interrupt）、送れなければ強制終了。
//     別プロセスの webFiles は、下の init で環境変数 COOKSHARE_TEST_WEBFILES に応じて書きかえる
//     （TestMain が main() を呼ぶより前に動く）。

import (
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

const (
	envDevNoWeb  = "COOKSHARE_DEV_NO_WEB"
	envTestWeb   = "COOKSHARE_TEST_WEBFILES" // 別プロセスの webFiles の中身を決める（テスト専用）
	webModeNone  = "none"                    // nil（画面なし）
	webModeIndex = "index-only"              // index.html だけ（assets/ なし）
	webModeNoIdx = "no-index"                // assets/ はあるが index.html がない
)

// init は、別プロセスのサーバー（COOKSHARE_TEST_SERVER=1）として動くときだけ、webFiles を書きかえる。
func init() {
	switch os.Getenv(envTestWeb) {
	case webModeNone:
		webFiles = nil
	case webModeIndex:
		webFiles = fstest.MapFS{"index.html": {Data: []byte(webIndexHTML)}}
	case webModeNoIdx:
		webFiles = fstest.MapFS{"assets/app-ABC123.js": {Data: []byte(webJS)}}
	}
}

// ---------------------------------------------------------------------------
// B2：画面のファイルがなく、印もない → 起動を断る（終了コード 1・ERROR・DB は開く前に断る）
// ---------------------------------------------------------------------------

// webRefusalRun は、webFiles と印（COOKSHARE_DEV_NO_WEB）を決めて realMain を呼び、断られたことを確かめる。
// flag が nil なら、印の環境変数を「設定しない」。
func webRefusalRun(t *testing.T, files fs.FS, flag *string) {
	t.Helper()

	oldFiles := webFiles
	webFiles = files
	t.Cleanup(func() { webFiles = oldFiles }) // 必ず元に戻す

	buf := &lgBuf{}
	oldOut, oldDef := logOutput, slog.Default()
	logOutput = buf
	t.Cleanup(func() { logOutput = oldOut; slog.SetDefault(oldDef) })

	dir := t.TempDir()
	dbPath := filepath.Join(dir, "refuse.db")
	t.Setenv("COOKSHARE_DB", dbPath)
	t.Setenv("JWT_SECRET", testJWTSecret)
	t.Setenv("COOKSHARE_ADDR", "127.0.0.1:0")
	// 印：t.Setenv で元の値を覚えさせてから、設定する／消す
	if flag == nil {
		t.Setenv(envDevNoWeb, "")
		_ = os.Unsetenv(envDevNoWeb)
	} else {
		t.Setenv(envDevNoWeb, *flag)
	}

	// 断らずに起動してしまうと realMain が戻らないので、時間を区切って待つ
	done := make(chan int, 1)
	go func() { done <- realMain() }()
	select {
	case code := <-done:
		if code != 1 {
			t.Errorf("終了コード = %d、期待 1", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("realMain が戻らない（画面がないのに起動してしまった疑い）")
	}

	lines := lgParse(t, buf.String())
	hasError := false
	for _, m := range lines {
		if m["level"] == "ERROR" {
			hasError = true
		}
		if m["msg"] == "request" {
			t.Errorf("断ったのにアクセスログがある: %v", m)
		}
	}
	if !hasError {
		t.Errorf("ERROR の行がない。出力: %s", buf.String())
	}

	// DB は開く前に断る：ファイル（-wal・-shm もふくめ）が 1 つも作られていない
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		var names []string
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Errorf("断ったのに DB のファイルが作られている: %v", names)
	}
}

func strPtr(s string) *string { return &s }

// B2：印は "1" のときだけ有効。"0"・空・"true"・未設定は無効（断る）
func TestMainWebB2_RefusesWithoutWebUnlessFlagIsOne(t *testing.T) {
	flags := []struct {
		name string
		flag *string
	}{
		{"未設定", nil},
		{"空", strPtr("")},
		{"0", strPtr("0")},
		{"true", strPtr("true")},
		{"yes", strPtr("yes")},
	}
	// 「画面のファイルがない」と数える入れ物：nil・空の入れ物・index.html がなく assets だけ
	noWeb := []struct {
		name  string
		files fs.FS
	}{
		{"nil", nil},
		{"空の MapFS", fstest.MapFS{}},
		{"index.html なし（assets だけ）", fstest.MapFS{"assets/app-ABC123.js": {Data: []byte(webJS)}}},
	}
	for _, w := range noWeb {
		for _, f := range flags {
			t.Run("B2/"+w.name+"/印="+f.name, func(t *testing.T) {
				webRefusalRun(t, w.files, f.flag)
			})
		}
	}
}

// ---------------------------------------------------------------------------
// B1・B3：起動して動く場面（別プロセス）
// ---------------------------------------------------------------------------

// webProc は、別プロセスで動かしているサーバー。
type webProc struct {
	cmd    *exec.Cmd
	out    *lgBuf // 標準出力（JSON のログ）
	errOut *lgBuf // 標準エラー
	exited chan struct{}
	base   string // http://127.0.0.1:番号
}

// stop は、止める合図（送れなければ強制終了）を送り、終わるのを待つ。何回呼んでもよい。
func (p *webProc) stop() {
	select {
	case <-p.exited:
		return
	default:
	}
	if err := p.cmd.Process.Signal(os.Interrupt); err != nil {
		_ = p.cmd.Process.Kill() // Windows など、合図を送れない OS
	}
	select {
	case <-p.exited:
	case <-time.After(15 * time.Second):
		_ = p.cmd.Process.Kill()
		<-p.exited
	}
}

// webChildEnv は、親の環境から、このテストが決める変数を取りのぞいたもの
// （利用者の手元の環境変数が、場面の前提を変えないように）。
func webChildEnv() []string {
	drop := map[string]bool{
		envDevNoWeb: true, envTestWeb: true, "COOKSHARE_DB": true, "COOKSHARE_ADDR": true,
		"JWT_SECRET": true, "COOKSHARE_TEST_SERVER": true,
	}
	var env []string
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if !drop[k] {
			env = append(env, kv)
		}
	}
	return env
}

// startWebProc は、webMode の画面の入れ物・印 flag（nil なら設定しない）で別プロセスを起動し、答えるまで待つ。
// 番号を探してから使うまでのすき間に取られることがあるので、失敗したら別の番号で最大 5 回やり直す。
func startWebProc(t *testing.T, webMode string, flag *string) *webProc {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "web-main.db")
	var last string
	for try := 0; try < 5; try++ {
		addr := freeAddr(t) // ":番号"
		cmd := exec.Command(os.Args[0])
		env := append(webChildEnv(),
			"COOKSHARE_TEST_SERVER=1", "COOKSHARE_DB="+dbPath, "COOKSHARE_ADDR="+addr,
			"JWT_SECRET="+testJWTSecret, envTestWeb+"="+webMode)
		if flag != nil {
			env = append(env, envDevNoWeb+"="+*flag)
		}
		cmd.Env = env
		p := &webProc{cmd: cmd, out: &lgBuf{}, errOut: &lgBuf{}, exited: make(chan struct{}), base: "http://127.0.0.1" + addr}
		cmd.Stdout, cmd.Stderr = p.out, p.errOut
		if err := cmd.Start(); err != nil {
			t.Fatalf("別プロセスを起動できない: %v", err)
		}
		go func() { _ = cmd.Wait(); close(p.exited) }()

		ready := false
		for i := 0; i < 100 && !ready; i++ {
			select {
			case <-p.exited:
				last = "起動の途中で終わった。出力: " + p.out.String() + p.errOut.String()
				i = 100
			default:
				if resp, err := http.Get(p.base + "/api/recipes"); err == nil {
					resp.Body.Close()
					// 答えた相手が、自分が起動した子であることを確かめるため、少し待って生きているかを見る
					select {
					case <-p.exited:
						last = "答えたのは別のものだった"
					case <-time.After(300 * time.Millisecond):
						ready = true
					}
					i = 100
				} else {
					time.Sleep(100 * time.Millisecond)
				}
			}
		}
		if ready {
			t.Cleanup(p.stop)
			return p
		}
		p.stop()
		if last == "" {
			last = "サーバーが起動しなかった"
		}
	}
	t.Fatalf("別プロセスのサーバーを起動できませんでした: %s", last)
	return nil
}

// webHTTP は、実際の通信で 1 回送る（状態番号・Content-Type・本文）。
func webHTTP(t *testing.T, method, url string) (int, string, string) {
	t.Helper()
	req, err := http.NewRequest(method, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, url, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, resp.Header.Get("Content-Type"), string(body)
}

// webAssertJSON404 は、API と同じ JSON の形の 404（code=not_found）であることを確かめる。
func webAssertJSON404(t *testing.T, status int, ct, body string) {
	t.Helper()
	if status != 404 {
		t.Errorf("状態番号 = %d、期待 404。本文: %s", status, body)
		return
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		t.Errorf("404 の本文が JSON ではない: %v。本文: %q", err, body)
		return
	}
	if m["code"] != "not_found" {
		t.Errorf("code = %v、期待 not_found", m["code"])
	}
	if !strings.HasPrefix(strings.ToLower(ct), "application/json") {
		t.Errorf("Content-Type = %q、期待 application/json", ct)
	}
}

// webLevelLines は、アクセスログ以外の行のうち、level が lv のもの。
func webLevelLines(lines []map[string]any, lv string) []map[string]any {
	var out []map[string]any
	for _, m := range lgOthers(lines) {
		if m["level"] == lv {
			out = append(out, m)
		}
	}
	return out
}

// B1：画面のファイルがない実行ファイルを、開発用の印 COOKSHARE_DEV_NO_WEB=1 つきで起動 → 起動する（API だけ）。WARN を 1 回
func TestMainWebB1_StartsWithoutWebWhenDevFlagIsOne(t *testing.T) {
	for _, mode := range []struct{ name, mode string }{
		{"webFiles が nil", webModeNone},
		{"index.html がない", webModeNoIdx},
	} {
		t.Run("B1/"+mode.name, func(t *testing.T) {
			p := startWebProc(t, mode.mode, strPtr("1"))

			// 起動はする：API は動き、/ は 404（JSON）
			if st, _, body := webHTTP(t, "GET", p.base+"/api/recipes"); st != 200 {
				t.Errorf("GET /api/recipes = %d、期待 200。本文: %s", st, body)
			}
			st, ct, body := webHTTP(t, "GET", p.base+"/")
			webAssertJSON404(t, st, ct, body)
			st, ct, body = webHTTP(t, "GET", p.base+"/recipes/12")
			webAssertJSON404(t, st, ct, body)

			p.stop() // 止めてから、出力を全部読む
			lines := lgParse(t, p.out.String())
			warns := webLevelLines(lines, "WARN")
			if len(warns) != 1 {
				t.Fatalf("WARN の行が %d 行（期待 1 回）。出力: %s", len(warns), p.out.String())
			}
			if msg, _ := warns[0]["msg"].(string); !strings.Contains(msg, "画面のファイルがありません") {
				t.Errorf("WARN の文 = %q、「画面のファイルがありません」を含むはず", msg)
			}
			if errs := webLevelLines(lines, "ERROR"); len(errs) != 0 {
				t.Errorf("ERROR の行がある: %v", errs)
			}
			if s := p.errOut.String(); s != "" {
				t.Errorf("標準エラーに出ている: %q", s)
			}
		})
	}
}

// B3：index.html があれば画面ありとして動く（assets は個別に 404）。印があってもなくても同じで、WARN は出ない
func TestMainWebB3_IndexOnlyIsEnoughForWeb(t *testing.T) {
	for _, f := range []struct {
		name string
		flag *string
	}{
		{"印なし", nil},
		{"印=1", strPtr("1")},
	} {
		t.Run("B3/index.html だけ/"+f.name, func(t *testing.T) {
			p := startWebProc(t, webModeIndex, f.flag)

			st, ct, body := webHTTP(t, "GET", p.base+"/")
			if st != 200 || body != webIndexHTML {
				t.Errorf("GET / = %d %q、期待 200 と index.html", st, body)
			}
			if ct != "text/html; charset=utf-8" {
				t.Errorf("Content-Type = %q", ct)
			}
			if st, _, body := webHTTP(t, "GET", p.base+"/recipes/12"); st != 200 || body != webIndexHTML {
				t.Errorf("GET /recipes/12 = %d %q、期待 200 と index.html", st, body)
			}
			// assets/ がなくても、個別に 404（JSON）。index.html を返さない
			st, ct, body = webHTTP(t, "GET", p.base+"/assets/app-ABC123.js")
			webAssertJSON404(t, st, ct, body)
			// API は動く
			if st, _, body := webHTTP(t, "GET", p.base+"/api/healthz"); st != 200 {
				t.Errorf("GET /api/healthz = %d、期待 200。本文: %s", st, body)
			}

			p.stop()
			lines := lgParse(t, p.out.String())
			if w := webLevelLines(lines, "WARN"); len(w) != 0 {
				t.Errorf("画面ありなのに WARN の行がある: %v", w)
			}
			if e := webLevelLines(lines, "ERROR"); len(e) != 0 {
				t.Errorf("ERROR の行がある: %v", e)
			}
		})
	}
}

// B3：index.html がなければ画面なし。assets/ があっても、印なしなら断る（B2）・印=1 なら API だけで動く（B1）
func TestMainWebB3_NoIndexMeansNoWeb(t *testing.T) {
	// 印なし：断る（assets があっても）
	t.Run("B3/index.html なし・印なし/断る", func(t *testing.T) {
		webRefusalRun(t, fstest.MapFS{"assets/app-ABC123.js": {Data: []byte(webJS)}}, nil)
	})
	// 印=1：API だけで動く。/assets/ のファイルがあっても配らない（画面なし）
	t.Run("B3/index.html なし・印=1/API だけ", func(t *testing.T) {
		p := startWebProc(t, webModeNoIdx, strPtr("1"))
		st, ct, body := webHTTP(t, "GET", p.base+"/assets/app-ABC123.js")
		webAssertJSON404(t, st, ct, body)
		st, ct, body = webHTTP(t, "GET", p.base+"/")
		webAssertJSON404(t, st, ct, body)
		if st, _, body := webHTTP(t, "GET", p.base+"/api/recipes"); st != 200 {
			t.Errorf("GET /api/recipes = %d、期待 200。本文: %s", st, body)
		}
	})
}
