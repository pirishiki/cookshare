// ♡ の数の台帳（src/toggleCount.ts）の全マスの表。決まりの本体は docs/screen-design-social.md の 1 節の「数の読み直しの全マスの表」。
// 軸：R1 の結果 × R1 の届く順 × 次の押下の結果 × R2 の結果 × 状況 ＝ 3 × 4 × 5 × 3 × 3 ＝ 540 マス。
// ありえないマスは、理由をちょうど 1 つ当てる（理由が当たらないマスは流す）。流すマスでは、台帳の答えを、
// 実装とは別に書いた「答えの決まり」（下の expected）と比べる。数は「ちょうど」で縛る（ありえない 489・流す 51）。
import { describe, it, expect } from 'vitest'
import { createCountLedger, isCount } from './toggleCount'

const AXES = {
  r1: ['ok', 'fail', 'gone'],
  arrive: ['beforePress', 'afterPressBefore204', 'afterR2SentBeforeR2', 'afterR2'],
  press: ['none', '204', 'unsure', '429', '404'],
  r2: ['none', 'ok', 'fail'],
  where: ['here', 'left', 'changed'],
} as const
type Cell = { [K in keyof typeof AXES]: (typeof AXES)[K][number] }

function allCells(): Cell[] {
  const out: Cell[] = []
  for (const r1 of AXES.r1)
    for (const arrive of AXES.arrive)
      for (const press of AXES.press)
        for (const r2 of AXES.r2) for (const where of AXES.where) out.push({ r1, arrive, press, r2, where })
  return out
}

/** ありえない理由（設計書の「ありえない組み合わせ」の箇条と 1 対 1） */
const IMPOSSIBLE: { name: string; hit: (c: Cell) => boolean }[] = [
  { name: '次の押下が 204 以外 × R2 を送る（204 のあとにしか読み直さない）', hit: (c) => c.press !== '204' && c.r2 !== 'none' },
  { name: '次の押下が 204 × R2 を送らない（204 なら必ず読み直す）', hit: (c) => c.press === '204' && c.r2 === 'none' },
  { name: '次の押下が「押さない」× R1 の届く順が「次の押下の前」以外', hit: (c) => c.press === 'none' && c.arrive !== 'beforePress' },
  {
    name: '次の押下が「結果が分からない・429・404」× R1 の届く順が「R2 より前・R2 よりあと」（R2 を送らない）',
    hit: (c) => ['unsure', '429', '404'].includes(c.press) && (c.arrive === 'afterR2SentBeforeR2' || c.arrive === 'afterR2'),
  },
  { name: '状況が「離れた・人が変わった」× 次の押下が「押さない」以外（部品が外れて押せない・前の人の押下がない）', hit: (c) => c.where !== 'here' && c.press !== 'none' },
]

const INITIAL = 5
const R1_N = 7
const R2_N = 9

/** 台帳に、そのマスの出来事を順に入れる（離れた・人が変わったときは、呼ぶ側が返事を捨てるので入れない） */
function play(c: Cell) {
  const l = createCountLedger(INITIAL)
  const apply = c.where === 'here'
  const s1 = l.stamp() // 1 回目の 204 のあとの読み直し
  const deliver = (seq: number, r: 'ok' | 'fail' | 'gone', n: number) => {
    if (!apply) return
    if (r === 'ok') l.learn(seq, n)
    else if (r === 'fail') l.fail(seq)
    else l.gone(seq)
  }
  const r1 = () => deliver(s1, c.r1, R1_N)
  if (c.arrive === 'beforePress') r1()
  if (c.press !== 'none') l.pressed()
  if (c.arrive === 'afterPressBefore204') r1()
  let s2 = 0
  if (c.press === '204') s2 = l.stamp()
  if (c.arrive === 'afterR2SentBeforeR2') r1()
  if (c.r2 !== 'none') deliver(s2, c.r2, R2_N)
  if (c.arrive === 'afterR2') r1()
  return { count: l.count(), note: l.note() }
}

/**
 * 答えの決まり（設計書の文をそのまま式にしたもの。台帳の作りは見ない）：
 *   数＝送った順がいちばんあとの成功（R2 の成功があれば R2、なければ R1 の成功、どちらもなければ最初の数）
 *   一言＝最後に送った読み直し（R2 を送ったなら R2、でなければ R1）が失敗し、その失敗が届いたあとに押していない
 */
function expected(c: Cell) {
  if (c.where !== 'here') return { count: INITIAL, note: false }
  const count = c.r2 === 'ok' ? R2_N : c.r1 === 'ok' ? R1_N : INITIAL
  const lastIsR2 = c.press === '204'
  let note: boolean
  if (lastIsR2) note = c.r2 === 'fail'
  else note = c.r1 === 'fail' && !(c.press !== 'none' && c.arrive === 'beforePress') // R1 の失敗が押す前に届いたら、押したので消える
  return { count, note }
}

describe('♡ の数の台帳：全マスの表', () => {
  const cells = allCells()
  it('マスは 540・ありえないは 489・流すのは 51（ちょうど）。ありえないマスには理由がちょうど 1 つ当たり、使われない理由はない', () => {
    expect(cells).toHaveLength(540)
    const used = new Map(IMPOSSIBLE.map((r) => [r.name, 0]))
    let impossible = 0
    for (const c of cells) {
      const hits = IMPOSSIBLE.filter((r) => r.hit(c))
      if (hits.length > 0) {
        impossible++
        used.set(hits[0].name, used.get(hits[0].name)! + 1)
      }
    }
    expect(impossible).toBe(489)
    expect(cells.length - impossible).toBe(51)
    for (const [name, n] of used) expect(n, `使われない理由：${name}`).toBeGreaterThan(0)
  })

  const playable = cells.filter((c) => !IMPOSSIBLE.some((r) => r.hit(c)))
  it.each(playable.map((c) => [JSON.stringify(c), c] as const))('%s', (_name, c) => {
    expect(play(c)).toEqual(expected(c))
  })
})

describe('♡ の数の台帳：表の外の決まり', () => {
  it('最初の数の形が外れていれば出さない（null）。成功が来れば、その数を出す', () => {
    for (const bad of [-1, 1.5, '3', null, undefined, NaN, Infinity]) {
      const l = createCountLedger(bad)
      expect(l.count(), String(bad)).toBeNull()
      l.learn(l.stamp(), 4)
      expect(l.count(), String(bad)).toBe(4)
    }
    expect(createCountLedger(0).count(), '0 は出す').toBe(0)
  })

  it('読み直しの数の形が外れていたら、読めない返事として失敗と同じ（数は変えず一言）', () => {
    const l = createCountLedger(5)
    l.learn(l.stamp(), '9')
    expect(l.count()).toBe(5)
    expect(l.note()).toBe(true)
  })

  it('古い読み直しの成功は、新しい読み直しの失敗の一言を消さない。新しい成功は消す', () => {
    const l = createCountLedger(5)
    const a = l.stamp()
    const b = l.stamp()
    l.fail(b)
    l.learn(a, 6)
    expect([l.count(), l.note()]).toEqual([6, true])
    const c = l.stamp()
    l.learn(c, 8)
    expect([l.count(), l.note()]).toEqual([8, false])
  })

  it('isCount は 0 以上の整数だけ真', () => {
    expect([0, 1, 1000].every(isCount)).toBe(true)
    expect([-1, 0.5, '1', null, NaN].some(isCount)).toBe(false)
  })
})
