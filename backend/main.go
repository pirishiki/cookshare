package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

// fileDSN は、ファイルに保存する DB の接続文字列を作る
// busy_timeout: 他の処理が使っているときに、すぐ諦めず 5 秒待つ
// journal_mode(WAL): 読む処理と書く処理が邪魔し合いにくい保存方式
// foreign_keys(1): 表と表のつながり（ユーザーを消したらレシピも消える、など）を DB が守る
func fileDSN(path string) string {
	return "file:" + path + "?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"
}

// mainContext は、realMain が止める合図（Ctrl+C・SIGTERM）を受ける ctx。テストが差しかえて、自分で止められるようにする
var mainContext = func() (context.Context, context.CancelFunc) {
	return signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
}

// shutdownGrace は、止める合図のあと、送っている途中の返事を待つ最長の時間
const shutdownGrace = 10 * time.Second

// envDevNoWebName は、画面のファイルなしで起動してよい印の環境変数（開発のときだけ "1" にする。本番は付けない）
const envDevNoWebName = "COOKSHARE_DEV_NO_WEB"

func main() {
	// os.Exit は defer を飛ばすので、本体は別の関数に分けて、終了コードだけここで返す
	os.Exit(realMain())
}

func realMain() int {
	// 最初にログの形を決める（ここより前に出す行があると、JSON にならない）
	setupLogging(logOutput)

	// 出す重さの下限。JWT_SECRET より前に確かめる（読めない値のとき、出す行をこの 1 行だけにするため）。
	// 読めない値は、INFO に倒さず起動を断る（DEBUG にしたつもりで行が出ない、を防ぐ。2026-12-06 にユーザーが決定）。
	// 入っていた値は出さない（何が入っているか分からない）。長さだけ出す：前後の空白のような、目に見えないまちがいに気づけるように
	rawLevel := os.Getenv(envLogLevel)
	level, levelName, ok := parseLogLevel(rawLevel)
	if !ok {
		slog.Error("環境変数 "+envLogLevel+" を読めません。使えるのは "+logLevelDebug+"・"+logLevelInfo+"・空（未設定）だけです（前後の空白も不可）",
			"env", envLogLevel, "allowed", []string{logLevelDebug, logLevelInfo, ""}, "value_len", utf8.RuneCountInString(rawLevel))
		return 1
	}
	setupLoggingLevel(logOutput, level)

	// 札の署名の鍵。既定値は置かない（ないと起動しない）。32 文字以上にする
	secret := os.Getenv("JWT_SECRET")
	if len(secret) < 32 {
		// 鍵の値は出さない（短くても本物の鍵の一部かもしれないため）
		slog.Error("環境変数 JWT_SECRET（32 文字以上）を設定してください")
		return 1
	}
	// 画面のファイル（index.html）が入っているか。DB を開く前に確かめる（断るときに DB のファイルを作らない）。
	// 入っていなければ、既定では起動を断る（docs/scenarios-web.md の B2・C2）。
	// 本番で画面を入れ忘れたまま「healthz は 200 なのに画面が出ない」状態で動き続けないよう、安全な側に倒す。
	// 開発（画面は Vite の別サーバー）のときだけ、COOKSHARE_DEV_NO_WEB が文字どおり "1" なら API だけで動く
	// （" 1"・"01"・"true" などは無効。A9）
	web := webFiles
	if !hasWebIndex(web) {
		if os.Getenv(envDevNoWebName) != "1" {
			slog.Error("画面のファイル（index.html）が実行ファイルに入っていません。scripts/build-linux.sh でビルドしてください（開発で API だけ動かすときは COOKSHARE_DEV_NO_WEB=1）")
			return 1
		}
		slog.Warn("画面のファイルがありません（API だけで動きます）", "env", envDevNoWebName)
		web = nil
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
	// 写真の置き場の設定（photo_store.go）。まちがっていれば起動しない（DB を開く前）。
	// どちらも設定がないときは起動する（写真を付ける道は 502 になり、その要求ごとに ERROR が出る）。起動の行は INFO で残す
	// 置き場は、ここで 1 回だけ作り、App（写真の道）と掃除に同じ物を渡す（S3 版は作るたびに設定を読むので、3 回読まない）
	photos, err := photoStoreFromEnv()
	if err != nil {
		slog.Error("写真の置き場の設定がまちがっています", "err", err)
		return 1
	} else if photos == nil {
		slog.Info("写真の置き場が設定されていません（写真を付けられません）", "env", envPhotoDir+"・"+envPhotoBucket+"・"+envPhotoRegion)
	}

	store, err := OpenStore(fileDSN(dbPath))
	if err != nil {
		slog.Error("データベースを用意できません", "err", err)
		return 1
	}
	// どのファイルに保存しているかを出す（COOKSHARE_DB を設定し忘れたとき、作業フォルダの cookshare.db に保存されていると気づけるように）
	// log_level は、いま DEBUG が出る設定かを、あとからログで確かめるため（DEBUG の行が 0 行でも、設定が効いていないのか、断りが無かっただけかを区別できる）
	slog.Info("データベースを開きました", "db", dbPath, "log_level", levelName)
	ln, err := net.Listen("tcp", addr)
	if err != nil { // ポートが使われている、など。DB を閉じてから、失敗として終わる
		slog.Error("待ち受けを始められません", "addr", addr, "err", err)
		_ = store.Close()
		return 1
	}

	clock := realClock{}
	srv := newServer(newHandlerWithWebPhotos(store, clock, secret, web, photos))

	// Ctrl+C や終了の合図を受けたら、送っている途中の返事を待ってから、DB を閉じて終わる
	ctx, stop := mainContext()
	defer stop()
	// 最初の合図を受けたら、合図の横取りをやめる。止めている間（最長 10 秒）に 2 回目の Ctrl+C を押したら、
	// すぐ強制終了できるように（stop を呼ぶと、既定の動作に戻る）
	go func() {
		<-ctx.Done()
		stop()
	}()

	// 起動の行は runServer が出す（待ち受けの場所を ln.Addr() から取るため）。
	// 失敗の行も runServer が出来事ごとに 1 行ずつ出しているので、ここでは出さない（同じ失敗を 2 行にしない）
	if err := runServerWithPhotos(ctx, srv, ln, store, photos, clock, shutdownGrace); err != nil {
		return 1
	}
	return 0
}

// newServer は、realMain が使う http.Server を作る（タイムアウトと ErrorLog を含む）
func newServer(handler http.Handler) *http.Server {
	return &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second, // 遅い送り方でつなぎっぱなしにされるのを防ぐ
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		// net/http 自身が出す行（接続の失敗など）も、同じ JSON のログに WARN で出す（標準エラーに出さない）
		ErrorLog: slog.NewLogLogger(slog.Default().Handler(), slog.LevelWarn),
	}
}

// activeConns は、net/http の Shutdown が待っている「要求の処理中の接続と、つながったばかりで要求がまだ来ていない新しい接続」を数える（強制停止の行の in_flight）。
// Shutdown は、handler が戻ったかではなく、接続の状態が Active でなくなる（返事を書き終えて Idle になる・閉じる）のを待つ。
// handler が戻っても、返事を遅い相手へ書き出している最中の接続は Active のままなので、handler の数ではなく接続の状態で数える。
// ConnState は接続ごとに何度も呼ばれる（Active→Idle→Active…）ので、数を足し引きせず、接続をキーにした map で持つ
// （同じ接続を 2 回数えない・Idle のあとに Closed が来ても 2 回引かない）
type activeConns struct {
	mu    sync.Mutex
	conns map[net.Conn]struct{}
}

func (a *activeConns) track(c net.Conn, st http.ConnState) {
	a.mu.Lock()
	defer a.mu.Unlock()
	switch st {
	case http.StateNew, http.StateActive:
		// 要求の処理中の接続と、つながったばかりで要求がまだ来ていない新しい接続。
		// 新しい接続も Shutdown は待つ（Idle になるまで閉じない）ので、数えないと in_flight が少なくなる
		a.conns[c] = struct{}{}
	case http.StateIdle, http.StateClosed, http.StateHijacked:
		// Hijacked は net/http の手を離れる（Shutdown は待たない）ので外す
		delete(a.conns, c)
	}
}

func (a *activeConns) count() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.conns)
}

// runServer は、ln でサーバーを動かし、古い行の掃除も裏で動かす。
// ctx が終わったとき、または待ち受けのほうが先に止まったとき（Accept の失敗など）は、
// どちらも、送っている途中の返事を最長 grace だけ待ち（待ちきれなければ強制的に切り）、掃除を止め、そのあとで DB を閉じる。
// （DB を閉じるのは必ず最後。途中の返事が DB を使えなくなるのを防ぐ）
// 起動の失敗・待ち受けの失敗・返事を待ちきれなかった・DB を閉じられなかったときは、エラーを返す（呼び出し側は終了コード 1 にする）。
// 失敗はここで 1 つの出来事につき 1 行（ERROR）出すので、呼び出し側は同じ失敗の行を出さない。
// 正しく止まったときだけ、最後に INFO「止まりました」を出す
func runServer(ctx context.Context, srv *http.Server, ln net.Listener, store *Store, clock Clock, grace time.Duration) error {
	photos, err := photoStoreFromEnv() // テストの呼び方。本番の起動は realMain が 1 回だけ読んで runServerWithPhotos に渡す
	if err != nil {
		slog.Warn("写真の置き場の設定がまちがっているため、写真の掃除をしません", "err", err)
	}
	return runServerWithPhotos(ctx, srv, ln, store, photos, clock, grace)
}

// runServerWithPhotos は、runServer の、写真の置き場（nil なら写真の掃除をしない）を呼び出し側が渡す版
func runServerWithPhotos(ctx context.Context, srv *http.Server, ln net.Listener, store *Store, photos PhotoStore, clock Clock, grace time.Duration) error {
	// 処理中の接続を数える（強制停止の行に in_flight として出す）。
	// 呼び出し側がすでに ConnState を設定していたら、それも続けて呼ぶ（上書きして消さない）
	active := &activeConns{conns: map[net.Conn]struct{}{}}
	prevConnState := srv.ConnState
	srv.ConnState = func(c net.Conn, st http.ConnState) {
		active.track(c, st)
		if prevConnState != nil {
			prevConnState(c, st)
		}
	}

	bgCtx, stopBackground := context.WithCancel(context.Background())
	var bg sync.WaitGroup
	bg.Add(1)
	go func() {
		defer bg.Done()
		cleanupLoopWith(bgCtx, store, photos, clock, cleanupInterval)
	}()

	serveErr := make(chan error, 1)
	slog.Info("起動します", "addr", ln.Addr().String())
	go func() { serveErr <- srv.Serve(ln) }()

	var result error
	select {
	case err := <-serveErr: // 合図の前に、サーバーのほうが止まった（Accept の失敗など）
		if !errors.Is(err, http.ErrServerClosed) {
			slog.Error("待ち受けが止まりました", "err", err)
			result = err
		}
		// 待ち受けが止まっても、受け付け済みの接続の handler はまだ動いていて、DB を使っているかもしれない。
		// すぐ DB を閉じると、その途中の処理が DB を使えなくなるので、合図のときと同じく grace だけ待つ
		if err := shutdownWithin(srv, active, grace); err != nil && result == nil {
			result = err
		}
	case <-ctx.Done():
		slog.Info("止める合図を受けました。途中の返事を待ってから止めます", "grace_ms", grace.Milliseconds())
		result = shutdownWithin(srv, active, grace)
		<-serveErr // Serve も終わったことを確かめる
	}

	stopBackground()
	bg.Wait()
	if err := store.Close(); err != nil {
		slog.Error("DB を閉じられません", "err", err)
		if result == nil {
			result = err
		}
	}
	if result == nil {
		slog.Info("止まりました")
	}
	return result
}

// shutdownWithin は、途中の返事が終わるのを最長 grace だけ待つ（srv.Shutdown）。
// 待ちきれなければ、強制停止の行（ERROR・in_flight）を出してから srv.Close で接続を切り、エラーを返す。
// in_flight は、Close で切る前に数える（Close のあとは接続が閉じられて数が減っていく）
func shutdownWithin(srv *http.Server, active *activeConns, grace time.Duration) error {
	shutdownCtx, cancel := context.WithTimeout(context.Background(), grace)
	defer cancel()
	// Shutdown は、途中の返事が終わるまで（または grace が過ぎるまで）戻ってこない
	err := srv.Shutdown(shutdownCtx)
	switch {
	case err == nil:
		return nil
	case errors.Is(err, context.DeadlineExceeded):
		// 途中の返事を切り捨てるので ERROR。何本切ったかを、強制的に切る前に数えて出す
		slog.Error("返事を待ちきれず、強制的に止めます", "err", err, "in_flight", active.count())
		_ = srv.Close()
		return err
	default:
		// 接続は全部終わったが、待ち受けを閉じるのに失敗した（Shutdown は、そのエラーを最後に返す）。
		// 途中の返事は切っていないので、強制停止の行（in_flight）にはしない
		slog.Error("待ち受けを閉じられません", "err", err)
		return err
	}
}
