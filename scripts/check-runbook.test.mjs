// check-runbook.mjs（手順書の段の表の検査）の部品が、わざと壊した例で止まることを確かめる
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRunbook, checkStopClock } from './check-runbook.mjs'

// 「時刻を控える」段に「1 秒以上あける」があるか（悪い例で止まり、良い例で通る。1 行もないときも止まる）
const clockCases = [
  ['あけると書いてある', '1. 止める（時刻を控える）→ 1 秒以上あける（`sleep 1`）→ 取る', []],
  ['同じ行の別の言い方でも通る', '4. 止めた時刻を控えて 1 秒以上あけ、待つ', []],
  ['あけると書いていない', '1. 止める（時刻を控える）→ 取る', ['「1 秒以上あける」がありません']],
  ['2 行のうち 1 行だけ書いていない', '1. 時刻を控える → 1 秒以上あける\n2. 時刻を控える → 取る', ['「1 秒以上あける」がありません']],
  ['別の行に書いても、その行になければ止まる', '1. 時刻を控える → 取る\n2. 1 秒以上あける', ['「1 秒以上あける」がありません']],
  ['「時刻を控え」が 1 行もない（空振り）', '1. 止める → 取る', ['1 つも見つかりません']],
  ['空の文書（空振り）', '', ['1 つも見つかりません']],
]
for (const [name, text, want] of clockCases) {
  test(`時刻を控える段：${name}`, () => {
    const got = checkStopClock(text)
    assert.equal(got.length, want.length, JSON.stringify(got))
    for (const w of want) assert.ok(got.some((p) => p.includes(w)), `「${w}」がない: ${JSON.stringify(got)}`)
  })
}

const BOTH = 'cookshare cookshare-backup.timer'
const OFF = `\`systemctl disable --now ${BOTH}\``
const ON = `\`systemctl enable --now ${BOTH}\``
const OFF_ALL = `\`systemctl disable --now ${BOTH} cookshare-restore\``

// 段の表の 1 行：[手順, 段, 対象, 命令, cookshare, backup.timer, やめるとき]
const table = (...rows) => [
  '### 5.0 段の表',
  '| 手順 | 段 | 対象 | 命令 | あとの cookshare | あとの backup.timer | ここでやめるとき |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  ...rows.map((r) => `| ${r.join(' | ')} |`),
]
const doc = (body, ...rows) => [...body, ...table(...rows)].join('\n')

const offRow = ['4.4', '1', 'その EC2', OFF, '停止・自動なし', '停止・自動なし', `戻す：${ON}`]
const onRow = ['4.4', '2', 'その EC2', ON, '稼働・自動', '稼働・自動', '—']
const body = ['### 4.4 戻し方', `1. ${OFF}`, `2. ${ON}`]
const stopRow = (note) => ['5.2', '2', 'その EC2', '`systemctl stop cookshare` / `systemctl start cookshare`', '稼働・自動', '稼働・自動', note]
const stopBody = ['### 5.2 出す', '2. `systemctl stop cookshare` → `systemctl start cookshare`']

const cases = [
  // [名前, 文書, 見つかる問題に入っているはずの言葉（空なら問題なし）]
  ['正しい文書', doc(body, offRow, onRow), []],
  ['本文の段が表にない', doc(body, offRow), ['表に行がありません']],
  ['表の段が本文にない', doc(body.slice(0, 2), offRow, onRow), ['本文に命令がありません']],
  ['本文と表の命令がちがう（--now の抜け）', doc(['### 4.4 戻し方', `1. \`systemctl disable ${BOTH}\``, `2. ${ON}`], offRow, onRow), ['命令がちがいます']],
  ['本文だけに命令が 1 つ多い', doc(['### 4.4 戻し方', `1. ${OFF} → \`systemctl start cookshare\``, `2. ${ON}`], offRow, onRow), ['命令がちがいます']],
  ['表の状態が計算とちがう', doc(body, ['4.4', '1', 'その EC2', OFF, '停止・自動あり', '停止・自動なし', `戻す：${ON}`], onRow), ['状態がちがいます']],
  ['stop のあとの disable（間の再起動で動き出す）',
    doc(['### 5.3 作り直し', `1. \`systemctl stop cookshare\` → \`systemctl disable ${BOTH}\``],
      ['5.3', '1', '古い EC2', `\`systemctl stop cookshare\` / \`systemctl disable ${BOTH}\``, '停止・自動なし', '稼働・自動なし', '戻さない：消す']),
    ['再起動で動き出します']],
  ['--now なしの disable で、動いたまま',
    doc(['### 5.3 作り直し', `1. \`systemctl disable ${BOTH}\``],
      ['5.3', '1', '古い EC2', `\`systemctl disable ${BOTH}\``, '稼働・自動なし', '稼働・自動なし', '—']),
    ['戻し方がありません', '稼働・自動なし」で段が終わっています']],
  ['理由のない stop', doc(stopBody, stopRow('—')), ['再起動で動き出します']],
  ['理由のある stop', doc(stopBody, stopRow('再起動で動いてよい：同じ DB')), []],
  ['理由が空の stop', doc(stopBody, stopRow('再起動で動いてよい：')), ['再起動で動き出します']],
  ['止まったままで戻し方がない', doc(body, ['4.4', '1', 'その EC2', OFF, '停止・自動なし', '停止・自動なし', '—'], onRow), ['戻し方がありません']],
  ['戻す命令では戻りきらない（timer の戻し忘れ）',
    doc(body, ['4.4', '1', 'その EC2', OFF, '停止・自動なし', '停止・自動なし', '戻す：`systemctl enable --now cookshare`'], onRow), ['戻しきれません']],
  ['戻す命令が start だけ（自動起動が戻らない）',
    doc(body, ['4.4', '1', 'その EC2', OFF, '停止・自動なし', '停止・自動なし', `戻す：\`systemctl start ${BOTH}\``], onRow), ['戻しきれません']],
  ['戻さない理由がある', doc(body, ['4.4', '1', 'その EC2', OFF, '停止・自動なし', '停止・自動なし', '戻さない：このあと消す'], onRow), []],
  ['戻さない理由が空', doc(body, ['4.4', '1', 'その EC2', OFF, '停止・自動なし', '停止・自動なし', '戻さない：'], onRow), ['戻し方がありません']],
  ['EC2 ごとに状態を分ける',
    doc(['### 5.3.1 引き継ぎ', `1. ${OFF}`, `2. ${ON}`],
      ['5.3.1', '1', '新しい EC2', OFF, '停止・自動なし', '停止・自動なし', '戻さない：理由'],
      ['5.3.1', '2', '古い EC2', ON, '稼働・自動', '稼働・自動', '—']), []],
  ['動詞の前のオプションも読む', doc(['### 4.7 写真', '1. `systemctl --quiet stop cookshare`']), ['表に行がありません']],
  ['コードの枠で行を継いだ命令も読む', doc(['### 4.7 写真', '```', 'systemctl \\', '  stop cookshare', '```']), ['表に行がありません']],
  ['CRLF でも読む', doc(body, offRow).replaceAll('\n', '\r\n'), ['表に行がありません']],
  ['知らない動詞', doc(['### 4.4 戻し方', '1. `systemctl mask cookshare`']), ['知らない動詞']],
  ['読むだけの命令は数えない', doc(['### 4.4 戻し方', '1. `systemctl is-active cookshare` と `systemctl reset-failed cookshare`']), []],
  ['手順でない節は数えない', doc(['### 3.1 確かめ', '| `systemctl stop cookshare` |']), []],
  ['一覧にない新しい節の命令は止める', doc(['### 5.9 新しい手順', '1. `systemctl stop cookshare`']), ['手順の一覧にない節']],
  ['ほかの節の途中までを借りる書き方', doc(['### 5.4 順番', '先に 5.2 の 2（止める）を行う']), ['借りないでください']],
  ['段の表がない', ['### 4.4 戻し方', `1. ${OFF}`].join('\n'), ['段の表がありません']],
  // 2026-11-27 の再レビュー 2 回目で通ってしまった書き方（推奨 R6・任意 O1）と、M1・R1
  ['対象の字を変えて、状態の引き継ぎを切る',
    doc(body, offRow, ['4.4', '2', '同じ EC2', ON, '稼働・自動', '稼働・自動', '—']), ['対象「同じ EC2」は使えません']],
  ['本文は新しい EC2・表は古い EC2（取りちがえ）',
    doc(['### 5.3.1 引き継ぎ', `1. **新しい EC2** で ${OFF}`],
      ['5.3.1', '1', '古い EC2', OFF, '停止・自動なし', '停止・自動なし', '戻さない：理由']), ['本文の対象とちがいます']],
  ['知らない unit（.timer の抜け）', doc(['### 4.4 戻し方', '1. `systemctl disable --now cookshare cookshare-backup`']), ['許していない命令']],
  ['知らない unit（打ちまちがい）', doc(['### 4.4 戻し方', '1. `systemctl stop cookshar`']), ['許していない命令']],
  ['cookshare-backup は start だけ許す', doc(['### 4.4 戻し方', '1. `systemctl enable --now cookshare-backup`']), ['許していない命令']],
  ['引用符つきの unit 名', doc(['### 4.4 戻し方', '1. `systemctl start "cookshare"`']), ['読めない systemctl']],
  ['service の命令', doc(['### 4.4 戻し方', '1. `sudo service cookshare start`']), ['service の命令']],
  ['systemctl と動詞が別の行', doc(['### 4.4 戻し方', '```', 'systemctl', '  stop cookshare', '```']), ['読めない systemctl']],
  ['手順でない節の、番号つきの手順', doc(['### 3.3 記録', '1. `systemctl stop cookshare`']), ['手順でない節']],
  ['ほかの節の「止める所まで」を借りる', doc(['### 5.4 順番', '5.1 の 1 の止める所までを行う']), ['借りないでください']],
  ['戻さない理由が横線だけ', doc(body, ['4.4', '1', 'その EC2', OFF, '停止・自動なし', '停止・自動なし', '戻さない：—'], onRow), ['戻し方がありません']],
  ['表の同じ段の行が 2 つ', doc(body, offRow, onRow, onRow), ['同じ段の行が 2 つ']],
  ['表の段の順が逆', doc(body, onRow, offRow), ['段の順がちがいます']],
  ['手順の途中の段へ、ほかの節から入る', doc(['### 5.3 作り直し', '4.4 から来たときは、この段を行わず 2 へ']), ['段を飛ばして入る']],
  ['止めたと言わずに 5.3 の 2 から始める', doc(['### 4.4 戻し方', '3 のあとは 5.3 の 2 から作り直してよい']), ['インスタンスごと止め']],
  ['インスタンスごと止めてから 5.3 の 2 から', doc(['### 4.4 戻し方', '壊れていれば、インスタンスごと止めて、版を選び、5.3 の 2 から作り直す']), []],
  ['5.3.2 の新しい EC2 が、起動のたびの戻しを切らない',
    doc(['### 5.3.2 やめる', `1. **新しい EC2** で ${OFF}`],
      ['5.3.2', '1', '新しい EC2', OFF, '停止・自動なし', '停止・自動なし', '戻さない：理由']), ['cookshare-restore を切って']],
  ['5.3.2 の新しい EC2 が、起動のたびの戻しも切る',
    doc(['### 5.3.2 やめる', `1. **新しい EC2** で ${OFF_ALL}`],
      ['5.3.2', '1', '新しい EC2', OFF_ALL, '停止・自動なし', '停止・自動なし', '戻さない：理由']), []],
  ['5.3.1 の新しい EC2 が、起動のたびの戻しを有効に戻さない',
    doc(['### 5.3.1 引き継ぎ', `6. **新しい EC2** で ${ON}`],
      ['5.3.1', '6', '新しい EC2', ON, '稼働・自動', '稼働・自動', '—']), ['cookshare-restore を有効に戻して']],
  // 2026-11-29、4-1 の見直しの R6：ほかの手順の段を借りる・EC2 ごと止める／動かす
  ['命令のある段を、印なしで借りる', doc([...body, '### 5.4 順番', '壊れたら 4.4 の 1 を行う'], offRow, onRow), ['借りています']],
  ['範囲で借りる（4.4 の 1〜2 の 2 に命令）', doc([...body, '### 5.4 順番', '壊れたら 4.4 の 1〜2 で戻す'], offRow, onRow), ['借りています']],
  ['並べて借りる（4.4 の 1・2）', doc([...body, '### 5.4 順番', '壊れたら 4.4 の 1・2 で戻す'], offRow, onRow), ['借りています']],
  ['借りる理由がある', doc([...body, '### 5.4 順番', '壊れたら 4.4 の 1〜2 で戻す（借りる：4.4 を最初から行い、2 で両方が戻る）'], offRow, onRow), []],
  ['借りる理由が空', doc([...body, '### 5.4 順番', '壊れたら 4.4 の 1〜2 で戻す（借りる：）'], offRow, onRow), ['借りています']],
  ['参照だけの理由がある', doc([...body, '### 5.4 順番', '4.4 の 1 で止まる（参照だけ：説明）'], offRow, onRow), []],
  ['段の中の名前のついた部分を指す', doc([...body, '### 5.4 順番', '（4.4 の 1 の「命令を打てないとき」）'], offRow, onRow), []],
  ['命令のない段を借りる', doc([...body, '3. 確かめる', '### 5.4 順番', '4.4 の 3 を行う'], offRow, onRow), []],
  // (11) 2026-12-01、4-1 のインフラの小さい S5：借り先の命令を書き写した段（5.3.1 の 6 の形）が、借り先と食いちがう
  ['書き写した命令が借り先と同じ', doc([...body, '### 5.4 順番', `1. 4.4 の 1・2 を行う（借りる：命令はこの段に書き写して計算する）：${OFF} → ${ON}`],
    offRow, onRow, ['5.4', '1', 'その EC2', `${OFF} / ${ON}`, '稼働・自動', '稼働・自動', '—']), []],
  ['書き写した命令が 1 つ足りない', doc([...body, '### 5.4 順番', `1. 4.4 の 1・2 を行う（借りる：命令はこの段に書き写して計算する）：${OFF}`],
    offRow, onRow, ['5.4', '1', 'その EC2', OFF, '停止・自動なし', '停止・自動なし', `戻す：${ON}`]), ['食いちがいます']],
  ['書き写した命令の順がちがう', doc([...body, '### 5.4 順番', `1. 4.4 の 1・2 を行う（借りる：命令はこの段に書き写して計算する）：${ON} → ${OFF}`],
    offRow, onRow, ['5.4', '1', 'その EC2', `${ON} / ${OFF}`, '停止・自動なし', '停止・自動なし', `戻す：${ON}`]), ['食いちがいます']],
  ['借りる行に別の場合の命令があるだけ（書き写しと書いていない）は比べない', doc([...body, '### 5.4 順番', `1. 4.4 の 1・2 を行う（借りる：4.4 を最初から行う）。読めないなら ${ON}`],
    offRow, onRow, ['5.4', '1', 'その EC2', ON, '稼働・自動', '稼働・自動', '—']), []],
  ['同じ節の段は借用にしない', doc([...body, '3. 4.4 の 1 をやり直す'], offRow, onRow), []],
  ['EC2 ごと動かす命令', doc(['### 4.4 戻し方', '1. `aws ec2 start-instances --instance-ids i-1`']), ['EC2 ごと動かす命令']],
  ['EC2 ごと再起動する命令', doc(['### 4.4 戻し方', '1. `aws ec2 reboot-instances --instance-ids i-1`']), ['EC2 ごと動かす命令']],
  ['EC2 ごと止める命令（作り直しの道でない）', doc(['### 4.4 戻し方', '1. `aws ec2 stop-instances --instance-ids i-1`']), ['EC2 ごと止める命令']],
  ['EC2 ごと止めて 5.3 の 2 から', doc(['### 4.4 戻し方', 'インスタンスごと止めてから（`aws ec2 stop-instances --instance-ids i-1`）、5.3 の 2 から作り直す']), []],
]

for (const [name, text, want] of cases) {
  test(name, () => {
    const got = checkRunbook(text)
    if (!want.length) assert.deepEqual(got, [])
    for (const w of want) assert.ok(got.some((p) => p.includes(w)), `「${w}」がない: ${JSON.stringify(got)}`)
  })
}
