// check-runbook.mjs（手順書の「サーバーを止める」の検査）の部品が、わざと壊した例で止まることを確かめる
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkRunbook } from './check-runbook.mjs'

const doc = (...lines) => lines.join('\n')
const cases = [
  // [名前, 文書, 見つかるはずの数]
  ['stop だけで理由がない', doc('## 4.4', '1. `systemctl stop cookshare`'), 1],
  ['ほかの unit と並べた stop', doc('## a', '`systemctl stop cookshare cookshare-backup.timer`'), 1],
  ['サーバーが後ろに並ぶ stop', doc('## a', '`systemctl stop cookshare-backup.timer cookshare`'), 1],
  ['理由つきの stop', doc('## a', '`systemctl stop cookshare` <!-- stop-ok: 同じ手順で start する -->'), 0],
  ['理由が空の印は認めない', doc('## a', '`systemctl stop cookshare` <!-- stop-ok:  -->'), 1],
  ['backup の timer だけの stop は対象外', doc('## a', '`systemctl stop cookshare-backup.timer`'), 0],
  ['見張りの unit の stop は対象外', doc('## a', '`systemctl stop cookshare-health.timer`'), 0],
  ['disable して戻さない', doc('## a', '`systemctl disable --now cookshare cookshare-backup.timer`'), 1],
  ['--now なしの disable も同じ', doc('## a', '`systemctl disable cookshare cookshare-backup.timer`'), 1],
  ['同じ節で enable --now する', doc('## a', '`systemctl disable --now cookshare`', '`systemctl enable --now cookshare cookshare-backup.timer`'), 0],
  ['戻すのが次の節では数えない', doc('#### a', '`systemctl disable --now cookshare`', '#### b', '`systemctl enable --now cookshare`'), 1],
  ['--now なしの enable は動き出さないので数えない', doc('## a', '`systemctl disable --now cookshare`', '`systemctl enable cookshare`'), 1],
  ['戻さない理由がある', doc('## a', '`systemctl disable --now cookshare` <!-- disable-ok: このあと destroy する -->'), 0],
  ['1 行に 2 つの命令で、片方が stop だけ', doc('## a', '`systemctl disable cookshare` と `systemctl stop cookshare`', '`systemctl enable --now cookshare`'), 1],
]

for (const [name, text, want] of cases) {
  test(name, () => {
    const got = checkRunbook(text)
    assert.equal(got.length, want, JSON.stringify(got))
  })
}
