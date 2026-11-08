package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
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

func main() {
	// 札の署名の鍵。既定値は置かない（ないと起動しない）。32 文字以上にする
	secret := os.Getenv("JWT_SECRET")
	if len(secret) < 32 {
		log.Fatal("環境変数 JWT_SECRET（32 文字以上）を設定してください")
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
		log.Fatal(err)
	}

	srv := &http.Server{
		Addr:              addr,
		Handler:           NewHandler(store, realClock{}, secret),
		ReadHeaderTimeout: 5 * time.Second, // 遅い送り方でつなぎっぱなしにされるのを防ぐ
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
	}

	// Ctrl+C や終了の合図を受けたら、送っている途中の返事を待ってから、DB を閉じて終わる
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			log.Printf("停止に失敗: %v", err)
		}
	}()

	log.Printf("起動します: http://localhost%s（DB: %s）", addr, dbPath)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Printf("サーバーが止まりました: %v", err)
	}
	if err := store.Close(); err != nil {
		log.Printf("DB を閉じられません: %v", err)
	}
}
