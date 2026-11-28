// mineToggle.ts で、♡ の数を読み直すか・読み直しの返事を入れるかを、countStep 1 か所で決めていることを、ソースの字で確かめる
// （2026-11-28、再レビュー 3 回目の小さい指摘：作り直した部品の待つ道だけ alive を直接見ていて、countStep を変えても表に響かなかった）。
// 決まりの本体は mineToggle.ts の countStep の説明。部品は純粋な関数にして、悪い例の表で止まることを確かめる（チェックリスト共通 3）
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

/** 行の // コメントと、/* … *\/ の中の行を消す（字の中の // は、このファイルの書き方では出ない） */
function codeLines(src: string): string[] {
  let inBlock = false
  return src.split('\n').map((line) => {
    if (inBlock) {
      if (line.includes('*/')) inBlock = false
      return ''
    }
    const t = line.trim()
    if (t.startsWith('/*') || t.startsWith('/**')) {
      if (!t.includes('*/')) inBlock = true
      return ''
    }
    const i = line.indexOf('//')
    return i >= 0 ? line.slice(0, i) : line
  })
}

/** 守り（countStep）が、その読み直しの呼び出しの何行前まで有効か。同じ行・同じ then の中の直前の return の行だけを見る */
const GUARD_SPAN = 4
const GUARD = /countStep\('204', alive\)/
/** countStep を通さずに alive を見てよい所（数以外：帯・ログイン画面へ）と、alive そのものの宣言・書きかえ */
const ALIVE_OK = [/^\s*let alive = true\s*$/, /^\s*alive = false\s*$/, /if \(alive\) bandNow\.value = /, /if \(alive\) void cs\.goLogin\(\)/, /countStep\('(204|reread)', alive\)/, /function countStep\(event: '204' \| 'reread', alive: boolean\)/, /^\s*if \(!alive\) return 'drop'\s*$/]

export function countGuardProblems(src: string): { problems: string[]; rereads: number; aliveUses: number } {
  const lines = codeLines(src)
  const problems: string[] = []
  let rereads = 0
  let aliveUses = 0
  lines.forEach((line, i) => {
    // 読み直しの呼び出し（定義の async function reread は除く）
    if (/\breread\(/.test(line) && !/function reread\(/.test(line)) {
      rereads++
      const span = lines.slice(Math.max(0, i - GUARD_SPAN), i + 1)
      if (!span.some((l) => GUARD.test(l))) problems.push(`${i + 1} 行：読み直しの前に countStep('204', alive) がない：${line.trim()}`)
    }
    if (/\balive\b/.test(line)) {
      aliveUses++
      if (!ALIVE_OK.some((re) => re.test(line))) problems.push(`${i + 1} 行：alive を countStep の外で見ている：${line.trim()}`)
    }
  })
  return { problems, rereads, aliveUses }
}

describe('countGuardProblems（悪い例で止まる）', () => {
  const ok = ["  let alive = true", "    if (countStep('204', alive) === 'send') void reread(user)", '  alive = false'].join('\n')
  it('良い例は止めない', () => {
    expect(countGuardProblems(ok)).toEqual({ problems: [], rereads: 1, aliveUses: 3 })
  })
  it.each([
    ['守りなしの読み直し', '    void reread(before.user)', '読み直しの前に'],
    ['alive を直接見る読み直し', '      if (!alive || on === null) return\n      void reread(before.user)', 'countStep の外'],
    ['alive で返事を捨てる', '      if (!alive) return\n      ledger.learn(seq, n)', 'countStep の外'],
    ['守りが遠すぎる', "      if (countStep('204', alive) === 'drop') return\n\n\n\n\n      void reread(u)", '読み直しの前に'],
    ['コメントの中の守りは数えない', "      // countStep('204', alive)\n      void reread(u)", '読み直しの前に'],
  ])('%s', (_n, src, want) => {
    expect(countGuardProblems(src).problems.join('／')).toContain(want)
  })
})

describe('実物：mineToggle.ts', () => {
  const src = readFileSync(`${__dirname}/mineToggle.ts`, 'utf8')
  it('読み直しは、どれも countStep を通る。alive を countStep の外で見るのは、帯とログイン画面へだけ（数はちょうど）', () => {
    const r = countGuardProblems(src)
    expect(r.problems).toEqual([])
    // 読み直し 3（press の 204・start が ended・待っていた before.done）。alive 11＝宣言 1・書きかえ 1・countStep の定義 2 行・
    // countStep を呼ぶ 5（reread の返事 2・204 の 3）・帯とログイン画面へ 2。足し引きしたら、守りを確かめて数を直す
    expect(r.rereads).toBe(3)
    expect(r.aliveUses).toBe(11)
  })
})
