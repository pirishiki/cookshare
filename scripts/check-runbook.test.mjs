// check-runbook.mjs（手順書の段の表の検査）の部品が、わざと壊した例で止まることを確かめる
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRunbook } from './check-runbook.mjs'

const BOTH = 'cookshare cookshare-backup.timer'
const OFF = `\`systemctl disable --now ${BOTH}\``
const ON = `\`systemctl enable --now ${BOTH}\``

// 段の表の 1 行：[手順, 段, 対象, 命令, cookshare, backup.timer, やめるとき]
const table = (...rows) => [
  '### 5.0 段の表',
  '| 手順 | 段 | 対象 | 命令 | あとの cookshare | あとの backup.timer | ここでやめるとき |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...rows.map((r) => `| ${r.join(' | ')} |`),
]
const doc = (body, ...rows) => [...body, ...table(...rows)].join('\n')

const offRow = ['4.4', '1', 'EC2', OFF, '停止・自動なし', '停止・自動なし', `戻す：${ON}`]
const onRow = ['4.4', '2', 'EC2', ON, '稼働・自動', '稼働・自動', '—']
const body = ['### 4.4 戻し方', `1. ${OFF}`, `2. ${ON}`]
const stopRow = (note) => ['5.2', '2', 'EC2', '`systemctl stop cookshare` / `systemctl start cookshare`', '稼働・自動', '稼働・自動', note]
const stopBody = ['### 5.2 出す', '2. `systemctl stop cookshare` → `systemctl start cookshare`']

const cases = [
  // [名前, 文書, 見つかる問題に入っているはずの言葉（空なら問題なし）]
  ['正しい文書', doc(body, offRow, onRow), []],
  ['本文の段が表にない', doc(body, offRow), ['表に行がありません']],
  ['表の段が本文にない', doc(body.slice(0, 2), offRow, onRow), ['本文に命令がありません']],
  ['本文と表の命令がちがう（--now の抜け）', doc(['### 4.4 戻し方', `1. \`systemctl disable ${BOTH}\``, `2. ${ON}`], offRow, onRow), ['命令がちがいます']],
  ['本文だけに命令が 1 つ多い', doc(['### 4.4 戻し方', `1. ${OFF} → \`systemctl start cookshare\``, `2. ${ON}`], offRow, onRow), ['命令がちがいます']],
  ['表の状態が計算とちがう', doc(body, ['4.4', '1', 'EC2', OFF, '停止・自動あり', '停止・自動なし', `戻す：${ON}`], onRow), ['状態がちがいます']],
  ['stop のあとの disable（間の再起動で動き出す）',
    doc(['### 5.3 作り直し', `1. \`systemctl stop cookshare\` → \`systemctl disable ${BOTH}\``],
      ['5.3', '1', 'EC2', `\`systemctl stop cookshare\` / \`systemctl disable ${BOTH}\``, '停止・自動なし', '稼働・自動なし', '戻さない：消す']),
    ['再起動で動き出します']],
  ['--now なしの disable で、動いたまま',
    doc(['### 5.3 作り直し', `1. \`systemctl disable ${BOTH}\``],
      ['5.3', '1', 'EC2', `\`systemctl disable ${BOTH}\``, '稼働・自動なし', '稼働・自動なし', '—']),
    ['戻し方がありません']],
  ['理由のない stop', doc(stopBody, stopRow('—')), ['再起動で動き出します']],
  ['理由のある stop', doc(stopBody, stopRow('再起動で動いてよい：同じ DB')), []],
  ['理由が空の stop', doc(stopBody, stopRow('再起動で動いてよい：')), ['再起動で動き出します']],
  ['止まったままで戻し方がない', doc(body, ['4.4', '1', 'EC2', OFF, '停止・自動なし', '停止・自動なし', '—'], onRow), ['戻し方がありません']],
  ['戻す命令では戻りきらない（timer の戻し忘れ）',
    doc(body, ['4.4', '1', 'EC2', OFF, '停止・自動なし', '停止・自動なし', '戻す：`systemctl enable --now cookshare`'], onRow), ['戻しきれません']],
  ['戻す命令が start だけ（自動起動が戻らない）',
    doc(body, ['4.4', '1', 'EC2', OFF, '停止・自動なし', '停止・自動なし', `戻す：\`systemctl start ${BOTH}\``], onRow), ['戻しきれません']],
  ['戻さない理由がある', doc(body, ['4.4', '1', 'EC2', OFF, '停止・自動なし', '停止・自動なし', '戻さない：このあと消す'], onRow), []],
  ['戻さない理由が空', doc(body, ['4.4', '1', 'EC2', OFF, '停止・自動なし', '停止・自動なし', '戻さない：'], onRow), ['戻し方がありません']],
  ['EC2 ごとに状態を分ける',
    doc(['### 5.3.1 引き継ぎ', `1. ${OFF}`, `2. ${ON}`],
      ['5.3.1', '1', '新', OFF, '停止・自動なし', '停止・自動なし', '戻さない：理由'],
      ['5.3.1', '2', '古', ON, '稼働・自動', '稼働・自動', '—']), []],
  ['動詞の前のオプションも読む', doc(['### 4.7 写真', '1. `systemctl --quiet stop cookshare`']), ['表に行がありません']],
  ['コードの枠で行を継いだ命令も読む', doc(['### 4.7 写真', '```', 'systemctl \\', '  stop cookshare', '```']), ['表に行がありません']],
  ['CRLF でも読む', doc(body, offRow).replaceAll('\n', '\r\n'), ['表に行がありません']],
  ['知らない動詞', doc(['### 4.4 戻し方', '1. `systemctl mask cookshare`']), ['知らない動詞']],
  ['読むだけの命令は数えない', doc(['### 4.4 戻し方', '1. `systemctl is-active cookshare` と `systemctl reset-failed cookshare`']), []],
  ['手順でない節は数えない', doc(['### 3.1 確かめ', '| `systemctl stop cookshare` |']), []],
  ['一覧にない新しい節の命令は止める', doc(['### 5.9 新しい手順', '1. `systemctl stop cookshare`']), ['手順の一覧にない節']],
  ['ほかの節の途中までを借りる書き方', doc(['### 5.4 順番', '先に 5.2 の 2（止める）を行う']), ['借りないでください']],
  ['段の表がない', ['### 4.4 戻し方', `1. ${OFF}`].join('\n'), ['段の表がありません']],
]

for (const [name, text, want] of cases) {
  test(name, () => {
    const got = checkRunbook(text)
    if (!want.length) assert.deepEqual(got, [])
    for (const w of want) assert.ok(got.some((p) => p.includes(w)), `「${w}」がない: ${JSON.stringify(got)}`)
  })
}
