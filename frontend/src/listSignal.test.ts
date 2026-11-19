// listSignal.ts の単体テスト（screen-design-arrange.md 9 節の「合図の番号」の題：番号を後ろに積み・最大 50・合図ごとに増えた分だけを見る。
// 番号が押し出されたとき〈lost〉は、同じ題の「番号が押し出されたとき」と決めたこと 15）。
// 一覧の画面を通さず、積み方・読み方だけを確かめる（画面の動きは arrange-sort-signal.test.ts の LS48 など）。
import { describe, it, expect } from 'vitest'
import { SIGNAL_KEEP, emptySignal, freshSignalIds, raiseSignal } from './listSignal'

describe('listSignal：番号の積み方と読み方', () => {
  it('2 回積んでから 1 回読む → 2 回分の番号が、積んだ順に全部返る（取りこぼさない）。lost は偽', () => {
    const sig = emptySignal()
    const seen = sig.total
    raiseSignal(sig, [3])
    raiseSignal(sig, [10, 7])
    expect(sig.n, '合図は 2 回').toBe(2)
    expect(freshSignalIds(sig, seen)).toEqual({ ids: [3, 10, 7], lost: false })
  })

  it('読んだあとに積んだ分だけを返す（前に読んだ番号は、もう一度は返さない）', () => {
    const sig = emptySignal()
    raiseSignal(sig, [1])
    const seen = sig.total
    raiseSignal(sig, [2])
    expect(freshSignalIds(sig, seen)).toEqual({ ids: [2], lost: false })
    expect(freshSignalIds(sig, sig.total), '増えていなければ空').toEqual({ ids: [], lost: false })
  })

  it('番号なしの合図：n は増えるが total は増えない（total は「合図の回数」でなく「積んだ番号の総数」）', () => {
    const sig = emptySignal()
    raiseSignal(sig)
    raiseSignal(sig, [])
    expect(sig.n).toBe(2)
    expect(sig.total).toBe(0)
    expect(freshSignalIds(sig, 0)).toEqual({ ids: [], lost: false })
  })

  it('番号として読めないもの（0・負・小数・2^53 以上・NaN）は積まず、total にも数えない', () => {
    const sig = emptySignal()
    raiseSignal(sig, [0, -1, 1.5, 2 ** 53, Number.NaN, 4])
    expect(sig.ids).toEqual([4])
    expect(sig.total).toBe(1)
    expect(sig.n).toBe(1)
  })

  it(`ちょうど最大 ${SIGNAL_KEEP} 件まで積んで読む → ${SIGNAL_KEEP} 件とも返り、lost は偽（境目）`, () => {
    const sig = emptySignal()
    const ids = Array.from({ length: SIGNAL_KEEP }, (_, i) => i + 1)
    raiseSignal(sig, ids)
    expect(sig.ids).toHaveLength(SIGNAL_KEEP)
    expect(freshSignalIds(sig, 0)).toEqual({ ids, lost: false })
  })

  it(`${SIGNAL_KEEP + 1} 件積む（1 回で・1 件ずつの両方）→ 最も古い 1 件が押し出され、残るのは新しい ${SIGNAL_KEEP} 件。読むと lost が真`, () => {
    for (const oneByOne of [false, true]) {
      const sig = emptySignal()
      const ids = Array.from({ length: SIGNAL_KEEP + 1 }, (_, i) => i + 1)
      if (oneByOne) for (const id of ids) raiseSignal(sig, [id])
      else raiseSignal(sig, ids)
      expect(sig.ids, '置き場は最大 50 件').toHaveLength(SIGNAL_KEEP)
      expect(sig.ids[0], '最も古い 1 件（番号 1）が押し出された').toBe(2)
      expect(sig.total, 'total は押し出されても減らない').toBe(SIGNAL_KEEP + 1)
      const r = freshSignalIds(sig, 0)
      expect(r.lost, '増えた 51 件のうち 1 件が分からない').toBe(true)
      expect(r.ids).toEqual(ids.slice(1))
    }
  })

  it('押し出されても、前に読んだところより後の分が全部置き場に残っていれば、lost は偽', () => {
    const sig = emptySignal()
    raiseSignal(sig, Array.from({ length: SIGNAL_KEEP }, (_, i) => i + 1))
    const seen = sig.total // 50 件まで読んだ
    raiseSignal(sig, [100, 101]) // 2 件押し出されるが、読んだ分だけ
    expect(freshSignalIds(sig, seen)).toEqual({ ids: [100, 101], lost: false })
  })
})
