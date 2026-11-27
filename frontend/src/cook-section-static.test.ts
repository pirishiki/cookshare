// 作ってみた（3-1）の全マスの表（cooks-matrix.test.ts）が「製品にない道」で除いた組の、呼ぶ側の作りの確かめ（2026-11-28、再レビュー 1 回目の F6：
// 前は名前の近い別のテストを指していた）。主張はどれも components/CookSection.vue の書き方についてなので、ソースを読んで確かめる。
//   ① keepInput は 😅（result が fail）の成功のときだけ真になる：真を渡しうる settle は 'ok' の 1 か所だけで、ほかの settle は false を渡す
//   ② この画面が送っていれば、アプリ全体の送信中の旗も立っている：inFlight を入れる直前に setSending(…, true)、旗を下ろした直後に inFlight を空にする
// 部品は純粋な関数で、悪い例（わざと壊したソース）で止まることも確かめる
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

const SRC = readFileSync(`${__dirname}/components/CookSection.vue`, 'utf8').replace(/\r\n/g, '\n')

/** ① の問題（空なら問題なし） */
export function keepInputProblems(src: string): string[] {
  const p: string[] = []
  const def = /const keepInput = ([^\n]+)/.exec(src)
  if (!def) return ['keepInput の定義がない']
  if (!/^result === 'fail' &&/.test(def[1])) p.push(`keepInput が result === 'fail' で始まらない：${def[1]}`)
  // 記録（cook）の settle は、2 つ目の引数が keepInput（真になりうる）か false。'ok' 以外で keepInput を渡していないか
  // 1 行の中の、引数が 3 つの settle（記録の settle。コツの settle は引数が 2 つなので数えない）。1 つ目の引数には ? : があるので , までを読む
  const calls = [...src.matchAll(/settle\(([^,\n]+?),\s*([^,\n]+?),[^\n]*\)/g)]
  const withKeep = calls.filter((m) => m[2].trim() === 'keepInput')
  if (withKeep.length !== 1) p.push(`keepInput を渡す settle が ${withKeep.length} か所（1 か所のはず）`)
  for (const m of withKeep) if (m[1].trim() !== "'ok'") p.push(`'ok' 以外の settle に keepInput を渡している：${m[0]}`)
  for (const m of calls) if (m[2].trim() !== 'keepInput' && m[2].trim() !== 'false') p.push(`settle の 2 つ目が keepInput でも false でもない：${m[0]}`)
  return p
}

/** ② の問題（空なら問題なし） */
export function sendingFlagProblems(src: string): string[] {
  const p: string[] = []
  const lines = src.split('\n').map((l) => l.trim())
  const sets = lines.flatMap((l, i) => (/^inFlight = \{/.test(l) ? [i] : []))
  if (sets.length === 0) p.push('inFlight を入れる所がない')
  for (const i of sets) if (!/^cs\.cooks\.setSending\(userId, rid, true\)$/.test(lines[i - 1] ?? '')) p.push(`inFlight を入れる直前（${i} 行目）に setSending(…, true) がない`)
  const offs = lines.flatMap((l, i) => (/^cs\.cooks\.setSending\(userId, rid, false\)$/.test(l) ? [i] : []))
  if (offs.length === 0) p.push('setSending(…, false) がない')
  for (const i of offs) if (!/inFlight = null/.test(lines[i + 1] ?? '')) p.push(`旗を下ろした直後（${i} 行目）に inFlight を空にしていない`)
  return p
}

describe('作ってみたの呼ぶ側の作り（cooks-matrix の「製品にない道」の確かめ）', () => {
  it('keepInput は 😅 の成功のときだけ真になる（ほかの返事の settle には false を渡す）', () => {
    expect(keepInputProblems(SRC)).toEqual([])
  })
  it('この画面が送っていれば、アプリ全体の送信中の旗（isSending）も立っている（送る所が両方を立て、両方を下ろす）', () => {
    expect(sendingFlagProblems(SRC)).toEqual([])
  })
  it('悪い例：keepInput を 😋 でも真にする・ほかの返事に keepInput を渡す・旗を立てずに inFlight を入れる・旗を下ろしても inFlight を残す、を止める', () => {
    expect(keepInputProblems(SRC.replace("const keepInput = result === 'fail' &&", 'const keepInput = (')).join('／')).toContain("result === 'fail'")
    expect(keepInputProblems(SRC.replace("'certain', false, 'now')", "'certain', keepInput, 'now')")).join('／')).toContain('か所')
    expect(sendingFlagProblems(SRC.replace('cs.cooks.setSending(userId, rid, true)\n', '\n')).join('／')).toContain('直前')
    expect(sendingFlagProblems(SRC.replace(/(cs\.cooks\.setSending\(userId, rid, false\)\n\s*)if \(inFlight\?\.key === key\) inFlight = null/, '$1void 0')).join('／')).toContain('直後')
  })
})
