package main

// テストの実行ファイルでの webFiles の既定値（テストの道具。場面のテストではない）。
//
// 本番の webFiles は backend/web/ を埋め込んだもの。手元や CI の go test では、画面をビルドしてコピーしていないので
// 中は .gitkeep だけで、realMain は「画面がない」と起動を断る（B2）。そのままだと、realMain を動かす前からある
// テスト（kill_test.go の強制終了、logging のポートが使われている・DB の場所の行など）が、
// 本来の確かめたいところに着く前に、画面の確認で終わってしまう。
// そこで、テストの実行ファイルの中だけ、埋め込みに index.html がなければ、index.html だけの入れ物にする。
//   - 画面の場面のテスト（web_main_test.go）は、webFiles を自分で書きかえる（B2）か、
//     COOKSHARE_TEST_WEBFILES で別プロセスの中身を決める（B1・B3）ので、ここは何もしない
//   - 本物の画面をコピー済み（index.html あり）のときは、埋め込みのまま使う

import (
	"os"
	"testing/fstest"
)

func init() {
	if os.Getenv(envTestWeb) != "" || hasWebIndex(webFiles) {
		return
	}
	webFiles = fstest.MapFS{"index.html": {Data: []byte(webIndexHTML)}}
}
