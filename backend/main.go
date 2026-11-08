package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

// fileDSN は、ファイルに保存する DB の接続文字列を作る
// busy_timeout: 他の処理が使っているときに、すぐ諦めず 5 秒待つ
// journal_mode(WAL): 読む処理と書く処理が邪魔し合いにくい保存方式
// foreign_keys(1): 表と表のつながり（ユーザーを消したらレシピも消える、など）を DB が守る
func fileDSN(path string) string {
	return "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"
}

// shutdownGrace は、止める合図のあと、送っている途中の返事を待つ最長の時間
const shutdownGrace = 10 * time.Second

func main() {
	// os.Exit は defer を飛ばすので、本体は別の関数に分けて、終了コードだけここで返す
	os.Exit(realMain())
}

func realMain() int {
	// 札の署名の鍵。既定値は置かない（ないと起動しない）。32 文字以上にする
	secret := os.Getenv("JWT_SECRET")
	if len(secret) < 32 {
		log.Print("環境変数 JWT_SECRET（32 文字以上）を設定してください")
		return 1
	}
	// データベースのファイル。環境変数で変えられる
	dbPath := os.Getenv("COOKSHARE_DB")
	if dbPath == "" {
		dbPath = "cookshare.db"
	}
	addr := os.Getenv("COOKSHARE_ADDR") // 例 ":18080"。空なら 8080 番
	if addr == "" {
		addr = ":8080"
	}

	store, err := OpenStore(fileDSN(dbPath))
	if err != nil {
		log.Print(err)
		return 1
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil { // ポートが使われている、など。DB を閉じてから、失敗として終わる
		log.Printf("待ち受けを始められません: %v", err)
		_ = store.Close()
		return 1
	}

	clock := realClock{}
	srv := &http.Server{
		Handler:           NewHandler(store, clock, secret),
		ReadHeaderTimeout: 5 * time.Second, // 遅い送り方でつなぎっぱなしにされるのを防ぐ
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
	}

	// Ctrl+C や終了の合図を受けたら、送っている途中の返事を待ってから、DB を閉じて終わる
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// 最初の合図を受けたら、合図の横取りをやめる。止めている間（最長 10 秒）に 2 回目の Ctrl+C を押したら、
	// すぐ強制終了できるように（stop を呼ぶと、既定の動作に戻る）
	go func() {
		<-ctx.Done()
		stop()
	}()

	log.Printf("起動します: http://localhost%s（DB: %s）", addr, dbPath)
	if err := runServer(ctx, srv, ln, store, clock, shutdownGrace); err != nil {
		log.Printf("サーバーが異常終了しました: %v", err)
		return 1
	}
	return 0
}

// runServer は、ln でサーバーを動かし、古い行の掃除も裏で動かす。
// ctx が終わったら、送っている途中の返事を最長 grace だけ待ち、掃除を止め、そのあとで DB を閉じる。
// （DB を閉じるのは必ず最後。途中の返事が DB を使えなくなるのを防ぐ）
// 起動の失敗や、返事を待ちきれなかったときは、エラーを返す（呼び出し側は終了コード 1 にする）
func runServer(ctx context.Context, srv *http.Server, ln net.Listener, store *Store, clock Clock, grace time.Duration) error {
	bgCtx, stopBackground := context.WithCancel(context.Background())
	var bg sync.WaitGroup
	bg.Add(1)
	go func() {
		defer bg.Done()
		cleanupLoop(bgCtx, store, clock, cleanupInterval)
	}()

	serveErr := make(chan error, 1)
	go func() { serveErr <- srv.Serve(ln) }()

	var result error
	select {
	case err := <-serveErr: // 合図の前に、サーバーのほうが止まった
		if !errors.Is(err, http.ErrServerClosed) {
			result = err
		}
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), grace)
		// Shutdown は、途中の返事が終わるまで戻ってこない
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("返事を待ちきれず、強制的に止めます: %v", err)
			_ = srv.Close()
			result = err
		}
		cancel()
		<-serveErr // Serve も終わったことを確かめる
	}

	stopBackground()
	bg.Wait()
	if err := store.Close(); err != nil {
		log.Printf("DB を閉じられません: %v", err)
		if result == nil {
			result = err
		}
	}
	return result
}
