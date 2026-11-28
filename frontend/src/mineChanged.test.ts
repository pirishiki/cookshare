// マイ記録・お気に入りの一覧の合図を出すか（src/mineChanged.ts の shouldAnnounce）の全マスの表。決まりの本体は docs/screen-design-stage3.md の 2.2 節「外す・戻す」の A→B→A の段落。
// 軸：返事の種類 5（成功・404・結果が分からない・上限・札切れ）× いまの画面に入れたか 2 ＝ 10 マス。除くマスはない。
// 画面に当てはめた確かめは src/mine-remove.test.ts の「A→B→A：前の画面の外す・戻すと、戻った画面の最初の読み込みの順番」。
// 2026-11-28、再レビュー 2 回目の R5・R7
import { describe, it, expect } from 'vitest'
import { shouldAnnounce, type ActionOutcome } from './mineChanged'

const OUTCOMES: readonly ActionOutcome[] = ['ok', 'gone', 'unsure', 'limit', 'expired']
const cells = OUTCOMES.flatMap((outcome) => [true, false].map((shownHere) => ({ outcome, shownHere })))

/** 答えの決まり（設計書の文をそのまま書いたもの）：いまの画面に入れなかった返事で、サーバーの一覧が変わった・変わったかもしれないときだけ出す */
const CHANGED_MAYBE: Record<ActionOutcome, boolean> = { ok: true, gone: true, unsure: true, limit: false, expired: false }
const expected = (c: (typeof cells)[number]) => !c.shownHere && CHANGED_MAYBE[c.outcome]

describe('shouldAnnounce：全マスの表', () => {
  it('マスは 5 × 2 ＝ 10（ちょうど）。出すのは 3 マス', () => {
    expect(cells).toHaveLength(10)
    expect(cells.filter(expected)).toHaveLength(3)
  })
  it.each(cells.map((c) => [`${c.outcome}／${c.shownHere ? 'いまの画面に入れた' : '入れない'}`, c] as const))('%s', (_n, c) => {
    expect(shouldAnnounce(c.outcome, c.shownHere)).toBe(expected(c))
  })
})
