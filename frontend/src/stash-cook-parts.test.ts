// 預かりの受付（stash.ts）の、作ってみたの枠の「部分ごと」の守りの全マスの表（2026-12-01、4-1 の C-F6 の再レビュー 2 回目の必須 F2）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」。状態を持つ：はい。
// 前は作ってみたの枠（人・レシピ）を 1 つの中身として比べたので、離れた画面がコツの成功で外すとき、新しい画面が記録のメモを書いていると
// 外すのが止まり、送り済みのコツが預かりに残った（次に開くと戻り、押すと 2 件）。記録の部分とコツ（記録の番号ごと）は別の枠として比べる。
// 軸：A が書いた部分 2（記録・コツ 10）× A がする後始末 2（書く・外す）× 書き手 A 2（画面にいる・離れた）×
//   A が書いたあとに B がしたこと 7（何もしない・ほかの部分を書いた・ほかの部分を外した・同じ部分を別の中身で書いた・同じ部分を外した・同じ部分を同じ中身でそのまま書いた・同じ部分を別の中身に変えてから元に戻した）
//   ＝ 56 マス。除く行はない。
// 期待（設計書から別に書く）：画面にいる A はいつも効く。離れた A は、A が最後に書いたあと、ほかの書き手が自分の部分の中身を一度も変えていないときだけ効く
// （ほかの部分への書きこみ・外しでは止まらない。別の中身に変えてから元に戻した〔ABA〕も「変えた」＝止まる。同じ中身をそのまま書いただけは、中身が変わらないので止まらない。
// 2026-12-01、C-F6 の再レビュー 4 回目の推奨 3：世代で比べる／再レビュー 5 回目の推奨 4・ユーザー決定：中身が変わらない書きこみは世代を進めない）。
// どのマスでも、B が書いたほかの部分は消えない
import { describe, expect, it } from 'vitest'
import { createStash, type StashWriter } from './stash'
import type { Flash } from './flash'

function memoryStorage(): Storage {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  }
}
const flash = { show: () => undefined, hide: () => undefined } as unknown as Flash
const U = 1
const R = 7
const TIP = 10

type Part = 'cook' | 'tip'
type Op = 'write' | 'remove'
type Other = 'none' | 'otherWrite' | 'otherRemove' | 'sameOther' | 'sameRemove' | 'sameSame' | 'sameABA'
const OTHERS: Other[] = ['none', 'otherWrite', 'otherRemove', 'sameOther', 'sameRemove', 'sameSame', 'sameABA']
const cells = (['cook', 'tip'] as const).flatMap((part) =>
  (['write', 'remove'] as const).flatMap((op) => [false, true].flatMap((left) => OTHERS.map((other) => ({ part: part as Part, op: op as Op, left, other })))),
)

/** 部分ごとの書く・外す・いまの中身 */
const parts = {
  cook: {
    write: (w: StashWriter, note: string) => w.cook.put(U, R, { cook: { key: 'k', result: 'fail', reasons: [], note, sent: true } }, 1),
    remove: (w: StashWriter) => w.cook.dropPendingCook(U, R, 'k', 1),
    now: (w: StashWriter) => w.cook.get(U, R)?.cook?.note ?? null,
  },
  tip: {
    write: (w: StashWriter, body: string) => w.cook.put(U, R, { tip: { cookId: TIP, body } }, 1),
    remove: (w: StashWriter) => w.cook.dropPendingTip(U, R, TIP, 1),
    now: (w: StashWriter) => w.cook.get(U, R)?.tips?.[TIP] ?? null,
  },
} as const
const otherOf = (p: Part): Part => (p === 'cook' ? 'tip' : 'cook')

describe('受付の作ってみたの枠：部分ごとの守り', () => {
  it('マスは 2 × 2 × 2 × 7 ＝ 56（ちょうど）', () => expect(cells).toHaveLength(56))
  it.each(cells.map((c) => [`${c.part}・${c.op}・${c.left ? '離れた' : '画面にいる'}・B ${c.other}`, c] as const))('%s', (_n, c) => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    const mine = parts[c.part]
    const theirs = parts[otherOf(c.part)]
    // ほかの部分は、最初から B の入力がある形（「ほかの部分を外した」を作れるように）
    theirs.write(b, 'B のほかの部分')
    mine.write(a, 'A の中身')
    if (c.left) a.leave()
    if (c.other === 'otherWrite') theirs.write(b, 'B の直し')
    else if (c.other === 'otherRemove') theirs.remove(b)
    else if (c.other === 'sameOther') mine.write(b, 'B の直し')
    else if (c.other === 'sameRemove') mine.remove(b)
    else if (c.other === 'sameSame') mine.write(b, 'A の中身')
    else if (c.other === 'sameABA') {
      mine.write(b, 'B の直し')
      mine.write(b, 'A の中身')
    }
    const mineBefore = mine.now(b)
    const theirsBefore = theirs.now(b)
    if (c.op === 'write') mine.write(a, 'A の後始末')
    else mine.remove(a)
    const allowed = !c.left || ['none', 'otherWrite', 'otherRemove', 'sameSame'].includes(c.other)
    if (allowed) expect(mine.now(b), 'A の後始末が効く').toBe(c.op === 'write' ? 'A の後始末' : null)
    else expect(mine.now(b), '新しい画面の直し・後始末を上書きしない').toBe(mineBefore)
    expect(theirs.now(b), 'ほかの部分（B の入力）は、どのマスでも消えない').toBe(theirsBefore)
  })
  it('コツは記録の番号ごとに別の枠：別の記録へのコツを B が書いても、A のコツの後始末は効く', () => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    a.cook.put(U, R, { tip: { cookId: TIP, body: 'A のコツ' } }, 1)
    a.leave()
    b.cook.put(U, R, { tip: { cookId: 11, body: 'B の別の記録へのコツ' } }, 1)
    a.cook.dropPendingTip(U, R, TIP, 1)
    expect(b.cook.get(U, R)?.tips).toEqual({ 11: 'B の別の記録へのコツ' })
  })
})
