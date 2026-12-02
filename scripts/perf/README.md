# 負荷テストの道具（scripts/perf/）

k6〔ケーシックス〕で、CookShare の速さと失敗の数を測る道具。**決まり（人数・割合・合格の目安・準備の順・場面の一覧）の本体は [docs/performance-test.md](../../docs/performance-test.md)**。ここには使い方だけを書く（書き写さない）。

## 使い方

```
node scripts/perf/run.mjs            # 2 本とも
node scripts/perf/run.mjs mixed      # ふだんの使い方だけ
node scripts/perf/run.mjs writes     # 書きだけ集中
node scripts/perf/run.mjs smoke      # 道具の確かめ（3 人・30 秒。数字は記録に写さない）
node scripts/perf/run.mjs smoke mixed   # smoke を 1 本だけ（mixed か writes。道具を直したあとの確かめを短くする）
node --test scripts/perf/lib/        # 純粋な部品のテスト（k6 もサーバーも要らない）
```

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
| `lib/node-parts.mjs`・`lib/node-parts.test.mjs` | Node 専用の小さな部品（トランザクション・ファイルの控え・ポートへの接続の確かめ）と、本物の DB・ポート・ファイルに当てるテスト |
