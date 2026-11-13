package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// TestMain は、環境変数 COOKSHARE_TEST_SERVER=1 のときだけ、テストではなく本物のサーバーとして動く。
// 「別のプロセスとしてサーバーを起動し、強制終了し、起動し直す」を試すための仕掛け。
// どちらの場合も、テストを速くするため、パスワードのハッシュの重さを最小にする
func TestMain(m *testing.M) {
	bcryptCost = bcrypt.MinCost
	if os.Getenv("COOKSHARE_TEST_SERVER") == "1" {
		main()
		return
	}
	os.Exit(m.Run())
}

// freeAddr は、空いている番号を 1 つ探して ":番号" の形で返す
func freeAddr(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return fmt.Sprintf(":%d", l.Addr().(*net.TCPAddr).Port)
}

// testServer は、別プロセスで動かしているサーバー。
// Wait は、見張りの goroutine が終わりを見つけるのを待つだけ（Cmd.Wait を 2 回呼ばないため）
type testServer struct {
	*exec.Cmd
	exited chan struct{}
}

func (s *testServer) Wait() error {
	<-s.exited
	return nil
}

// tryStartServer は、このテスト自身をサーバーとして別プロセスで起動し、答えるまで待つ。
// 起動に失敗したら（その番号をほかの通信が先に使っていた、など）、プロセスを止めて err を返す。
// 「答えた相手が、自分が起動した子ではなく、同じ番号を使っていた別のもの」を見逃さないよう、
// 答えが返ったあとも少し待って、子がまだ生きていることを確かめる
func tryStartServer(dbPath, addr string) (*testServer, error) {
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(),
		"COOKSHARE_TEST_SERVER=1", "COOKSHARE_DB="+dbPath, "COOKSHARE_ADDR="+addr, "JWT_SECRET="+testJWTSecret)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	// cmd.Wait を呼ぶのはここの 1 か所だけ（2 か所から呼ぶとデータ競合になる）。
	// 呼び出し側の Wait は、ここの終わりを待つだけにする
	exited := make(chan struct{})
	go func() { _ = cmd.Wait(); close(exited) }()
	srv := &testServer{Cmd: cmd, exited: exited}
	url := "http://127.0.0.1" + addr + "/api/recipes"
	for i := 0; i < 100; i++ {
		select {
		case <-exited:
			return nil, fmt.Errorf("サーバーが起動の途中で終わりました（%s）", addr)
		default:
		}
		if resp, err := http.Get(url); err == nil {
			resp.Body.Close()
			select {
			case <-exited:
				return nil, fmt.Errorf("答えたのは別のものでした（%s）", addr)
			case <-time.After(300 * time.Millisecond):
				return srv, nil
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	_ = cmd.Process.Kill()
	<-exited
	return nil, fmt.Errorf("サーバーが起動しませんでした（%s）", addr)
}

// startServerFresh は、空いている番号を探して起動する。番号を探してから使うまでのすき間に
// ほかの通信が取ってしまうことがあるので、失敗したら別の番号で最大 5 回やり直す
func startServerFresh(t *testing.T, dbPath string) (*testServer, string) {
	t.Helper()
	var last error
	for i := 0; i < 5; i++ {
		addr := freeAddr(t)
		cmd, err := tryStartServer(dbPath, addr)
		if err == nil {
			return cmd, addr
		}
		last = err
	}
	t.Fatalf("サーバーを起動できませんでした: %v", last)
	return nil, ""
}

// startServer は、前に使った番号で起動し直す。番号は変えられないので、同じ番号で最大 5 回やり直す
func startServer(t *testing.T, dbPath, addr string) *testServer {
	t.Helper()
	var last error
	for i := 0; i < 5; i++ {
		cmd, err := tryStartServer(dbPath, addr)
		if err == nil {
			return cmd
		}
		last = err
		time.Sleep(300 * time.Millisecond)
	}
	t.Fatalf("サーバーを起動し直せませんでした: %v", last)
	return nil
}

// postJSON は、JSON を POST して、状態番号と返事の JSON を返す
func postJSON(t *testing.T, url, token string, body any) (int, map[string]any) {
	t.Helper()
	buf, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(buf))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var m map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&m)
	return resp.StatusCode, m
}

// 登録・投稿のあとにサーバーを強制終了して起動し直しても、データが残っていること
func TestDataSurvivesServerKill(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "kill.db")
	srv, addr := startServerFresh(t, dbPath)
	base := "http://127.0.0.1" + addr

	reg := map[string]any{"email": "kill@example.com", "password": "password1", "username": "kill_user", "displayName": "強制終了"}
	if code, m := postJSON(t, base+"/api/auth/register", "", reg); code != http.StatusCreated {
		_ = srv.Process.Kill()
		t.Fatalf("登録の状態番号が %d: %v", code, m)
	}
	code, login := postJSON(t, base+"/api/auth/login", "", map[string]any{"email": "kill@example.com", "password": "password1"})
	if code != http.StatusOK {
		_ = srv.Process.Kill()
		t.Fatalf("ログインの状態番号が %d: %v", code, login)
	}
	access, _ := login["accessToken"].(string)
	recipe := map[string]any{
		"title":       "肉じゃが",
		"ingredients": []map[string]any{{"name": "鶏もも肉", "amount": "300g"}},
		"steps":       []string{"煮る"},
	}
	if code, m := postJSON(t, base+"/api/recipes", access, recipe); code != http.StatusCreated {
		_ = srv.Process.Kill()
		t.Fatalf("投稿の状態番号が %d: %v", code, m)
	}

	// 強制終了（正常に閉じる処理を通らない）
	_ = srv.Process.Kill()
	_ = srv.Wait()

	srv2 := startServer(t, dbPath, addr)
	defer func() { _ = srv2.Process.Kill(); _ = srv2.Wait() }()

	// 前のアカウントでログインでき、レシピも残っている
	if code, m := postJSON(t, base+"/api/auth/login", "", map[string]any{"email": "kill@example.com", "password": "password1"}); code != http.StatusOK {
		t.Fatalf("起動し直したあとのログインが %d: %v", code, m)
	}
	resp, err := http.Get(base + "/api/recipes")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var list struct {
		Items []struct {
			Title string `json:"title"`
		} `json:"items"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&list); err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 1 || list.Items[0].Title != "肉じゃが" {
		t.Fatalf("強制終了のあとにレシピが消えた: %+v", list)
	}
}
