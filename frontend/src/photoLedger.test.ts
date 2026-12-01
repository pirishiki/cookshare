// 写真の新しさの決まり（photo-design.md の 5.4）：出す写真は、送った順がいちばん後の、成功した返事のもの。
// 3 本の要求の「届く順番 6 通り × 成功・失敗 8 通り」を全部流し、1 本届くたびに確かめる
import { describe, it, expect } from 'vitest'
import { createPhotoLedger } from './photoLedger'

const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
const CASES = ORDERS.flatMap((order) => Array.from({ length: 8 }, (_, mask) => [order.join('→'), [0, 1, 2].map((i) => (mask & (1 << i) ? '成' : '否')).join(''), order, mask] as const))

describe('写真の台帳：全部の届く順番 × 成否', () => {
  it('48 通りある', () => expect(CASES).toHaveLength(48))
  it.each(CASES)('届く順 %s・送った順の成否 %s', (_o, _m, order, mask) => {
    const ledger = createPhotoLedger()
    const sent = [0, 1, 2].map(() => ledger.stamp()) // 送った順に番号を取る
    let shown: unknown = '最初の写真'
    const arrived: number[] = []
    for (const i of order) {
      if (!(mask & (1 << i))) continue // 失敗した返事は、何も変えない
      if (ledger.learn(7, sent[i], `写真${i}`)) shown = `写真${i}`
      arrived.push(i)
      const want = `写真${Math.max(...arrived)}`
      expect(shown).toBe(want)
      expect(ledger.latest(7, 'ほかの値')).toBe(want)
    }
  })
  it('レシピごとに別々に数える。知らないレシピは、渡した値のまま', () => {
    const ledger = createPhotoLedger()
    const [a, b] = [ledger.stamp(), ledger.stamp()]
    expect(ledger.learn(1, b, 'B')).toBe(true)
    expect(ledger.learn(2, a, 'A')).toBe(true)
    expect(ledger.latest(1, null)).toBe('B')
    expect(ledger.latest(2, null)).toBe('A')
    expect(ledger.latest(3, 'そのまま')).toBe('そのまま')
  })
  it('「写真なし」（null）も、新しければ覚える', () => {
    const ledger = createPhotoLedger()
    const [a, b] = [ledger.stamp(), ledger.stamp()]
    ledger.learn(1, b, null)
    expect(ledger.learn(1, a, '古い写真')).toBe(false)
    expect(ledger.latest(1, '古い写真')).toBeNull()
  })
})
