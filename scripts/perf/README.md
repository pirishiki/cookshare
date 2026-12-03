# 負荷テストの道具（scripts/perf/）

k6〔ケーシックス〕で、CookShare の速さと失敗の数を測る道具。**決まり（人数・割合・合格の目安・準備の順・場面の一覧）の本体は [docs/performance-test.md](../../docs/performance-test.md)**。ここには使い方だけを書く（書き写さない）。

## 使い方

```
node scripts/perf/run.mjs            # 2 本とも
node scripts/perf/run.mjs mixed      # ふだんの使い方だけ
node scripts/perf/run.mjs writes     # 書きだけ集中
node scripts/perf/run.mjs smoke      # 道具の確かめ（3 人・30 秒。数字は記録に写さない）
node scripts/perf/run.mjs smoke mixed   # smoke を 1 本だけ（mixed か writes。道具を直したあとの確かめを短くする）
node scripts/perf/run.mjs remote     # 本物の EC2 に短く流す（下の「remote」）
node --test scripts/perf/lib/        # 純粋な部品のテスト（k6 もサーバーも要らない）
```

## remote（本物の EC2 に短く流す）

**決まりの本体は [docs/performance-test.md](../../docs/performance-test.md) の 11 節**（R1〜R7）。ここには使い方だけを書く。

- 前に：AWS にログインし、`AWS_PROFILE` に、このプロジェクトのプロファイル名を入れる（名前はここにも文書にも書かない）。Go・`node:sqlite` は要らない。k6 と AWS CLI は要る。
- `node scripts/perf/run.mjs remote`（**ほかの語と一緒には使えない**。付けたら、何も動かさず終了コード 2）。
- 向き先は、SSM の `/cookshare/edge-url`（CloudFront の URL）を自分で読む。URL は手で打たない。読めない・形がちがうときは、何も送らず終了コード 2。
- 15 人を本物の API で登録する（登録は全体で 1 時間 20 人までなので、**1 時間に 1 回しか流せない**。429 になったら、登録できた人数と「1 時間たってから」を出して止まる）。パスワードは実行ごとに乱数で作り、結果・画面に出さない。
- 流す前と後に、EC2 の中の行（recipes・cooks・comments）を SSM の Run Command で数え、k6 が受け取った 201 の数と突き合わせる。**流している間は、人がアプリに書かない**。数えられなかったときも失敗。
- 結果は `results/remote-…` の JSON と Markdown（向き先は「自分のデプロイの CloudFront」とだけ書き、URL・EC2 の番号・パスワードは書かない。書こうとしたら止まる）。テスト用の人とデータは消さない。
- 手元の形（ビルド・18090 番・時刻をずらす・人を DB に直接入れる）は行わない。ふだんの DB の前後の比べは行う。

- 要るもの：Go・k6・Node（`node:sqlite` が使える版）。足りなければ、何がないかを出して止まる。
- 終わりに 1 行で合格／失敗を出し、失敗なら終了コードは 0 以外。結果は `results/`（Git に入れない）。
- 実行役はポート 18090 を使う（ふだんの開発・e2e の 8080 とは別）。18090 が使われていたら、何も起動せずに止まる。
- ふだんの `backend/cookshare.db` には触らない（測る専用の DB は、毎回 OS の一時フォルダに作って消す）。

## 中身

| ファイル | 役目 |
| --- | --- |
| `run.mjs` | 実行役：準備・サーバーの起動と停止・k6・突き合わせ・結果の書き出し |
| `mixed.js`・`writes.js` | k6 の台本（①ふだんの使い方・②書きだけ集中） |
| `lib/k6-common.js` | 2 本の台本の共通部分（ログイン・送信・数える・考える時間） |
| `lib/pure.mjs` | 純粋な部品（向き先の確かめ・状態番号の分け方・割合の表・突き合わせ・集計の読み取りと合否）。k6 からも Node からも使う |
| `lib/pure.test.mjs` | 上の部品のテスト（悪い例の表つき） |
| `lib/pure.remote.test.mjs`・`lib/pure.remote2.test.mjs` | remote の部品のテスト（前者は設計書から別の担当が書いた分。後者は引数・SSM の値・レシピの番号・人の一覧・命令の状態・秘密の混入の確かめ） |
| `lib/node-parts.mjs`・`lib/node-parts.test.mjs` | Node 専用の小さな部品（トランザクション・ファイルの控え・ポートへの接続の確かめ）と、本物の DB・ポート・ファイルに当てるテスト |
