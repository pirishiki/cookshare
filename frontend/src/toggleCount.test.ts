// ♡ の数の台帳（src/toggleCount.ts）と、離れたときの決まり（src/mineToggle.ts の countStep）の全マスの表。決まりの本体は docs/screen-design-social.md の 1 節の「数の読み直しの全マスの表」。
// 軸：R1 の結果 × 次の押下の結果 × 離れ方 × R2 の結果 × 出来事の並び。時点は「出来事の並び」1 つだけが持つ（testing/orderMatrix.ts）。
// 出来事：A＝R1（最初の 204 のあとの読み直し）が届く・P＝次に押す・Q＝その返事が届く・B＝R2（Q が 204 のときの読み直し）が届く・L＝離れる／ログアウトする。
// 並べかえを全部作り、順番の決まり（下の RULES）に反するものだけを除く。人が「この並びはありえない」と 1 つずつ書かない。
// 流すマスでは、台帳と countStep の答えを、実装とは別に書いた「答えの決まり」（下の expected）と比べる。数は「ちょうど」で縛る。
// 2026-11-28（再レビュー 3 回目の推奨 1・ユーザー決定 B）：前は「状況」と「R1 の届く順」の 2 つの軸が別々に時点を持っていて、
// 「次の押下が失敗 × R1 が押下の返事のあとに届く」（失敗して離れたあとに R1 が届く並び）を「R2 がないので、その届く順はない」と除いていた（除きすぎの 6 回目）。
// それより前の経過：3-4 の画面の最初のレビュー M3（配列の IMPOSSIBLE で除いて網から漏れた）・再レビュー 2 回目の R2・R3（押している最中に離れる・countStep を呼ぶ）
import { describe, it, expect } from 'vitest'
import { createCountLedger, isCount } from './toggleCount'
import { countStep } from './mineToggle'
import { crossProduct } from './testing/matrixRows'
import { at, before, classifyOrders, permutations, type OrderRule } from './testing/orderMatrix'

const AXES = {
  r1: ['ok', 'fail', 'gone'],
  press: ['none', '204', 'unsure', '429', '404'],
  // left＝画面を離れる（画面が外れる）・changed＝その場でログアウトする（画面は外れない。期待は離れないのと同じ＝数も一言も入れる。2026-11-28 にユーザーが決定）
  leave: ['none', 'left', 'changed'],
  r2: ['none', 'ok', 'fail'],
} as const
type Base = { [K in keyof typeof AXES]: (typeof AXES)[K][number] }
type Ev = 'A' | 'P' | 'Q' | 'B' | 'L'
type Cell = Base & { order: Ev[] }

/** そのマスにある出来事（A はいつもある。P・Q は押すとき、B は R2 の結果があるとき、L は離れる・ログアウトするとき） */
function eventsOf(b: Base): Ev[] {
  const e: Ev[] = ['A']
  if (b.press !== 'none') e.push('P', 'Q')
  if (b.r2 !== 'none') e.push('B')
  if (b.leave !== 'none') e.push('L')
  return e
}
/** 204 がいまの画面に届いたか（設計書の「R2 は 204 がいまの画面に届いたときだけ送る」。離れる＝L が Q より前なら届いていない） */
const reached204 = (c: Cell): boolean => c.press === '204' && !(c.leave === 'left' && before(c.order, 'L', 'Q'))

/** 順番の決まり（設計書の「数の読み直しの全マスの表」の箇条と同じ。どの並びを除くかは、これだけで決まる） */
const RULES: OrderRule<Cell>[] = [
  {
    name: '押した返事は、押したあと',
    impossible: '定義上ない：押下の返事（Q）は、その押下（P）を送ったあとにしか届かない',
    violates: (c) => c.press !== 'none' && before(c.order, 'Q', 'P'),
  },
  {
    name: 'R2 の返事は、押した返事のあと',
    impossible: '定義上ない：R2 は押下の返事（Q）が届いてから送るので、R2 の返事（B）は Q より前に届かない',
    violates: (c) => c.r2 !== 'none' && c.press !== 'none' && before(c.order, 'B', 'Q'),
  },
  {
    name: 'R2 は、204 がいまの画面に届いたときだけ送る',
    impossible: '定義上ない：R2 は 204 がいまの画面に届いたときだけ送るので、それ以外のマスに R2 の返事（B）はない（実装がちがえば、流すマスの sentR2 がずれて落ちる）',
    violates: (c) => c.r2 !== 'none' && (c.press === 'none' || !reached204(c)),
  },
  {
    name: '204 がいまの画面に届けば、必ず R2 を送る',
    impossible: '定義上ない：204 がいまの画面に届けば必ず R2 を送るので、R2 の返事（成功・失敗のどちらか）がないマスはない（人が変わっても送る）',
    violates: (c) => c.r2 === 'none' && c.press !== 'none' && reached204(c),
  },
]

const INITIAL = 5
const R1_N = 7
const R2_N = 9

/**
 * 台帳に、そのマスの出来事を並びの順に入れる。返事を入れるか・読み直しを送るかは、実装の countStep（mineToggle.ts）に聞く
 * （ここで「離れたら入れない」と書かない。書くと、実装を見ずに自分の決まりと比べるだけになる。再レビュー 2 回目の R3）
 */
function play(c: Cell) {
  const l = createCountLedger(INITIAL)
  let alive = true // 画面が外れていないか（離れたら false。ログアウトでは外れない）
  const s1 = l.stamp() // 最初の 204 のあとの読み直し（R1）
  let s2 = 0
  let sentR2 = false
  const deliver = (seq: number, r: 'ok' | 'fail' | 'gone', n: number) => {
    if (countStep('reread', alive) === 'drop') return
    if (r === 'ok') l.learn(seq, n)
    else if (r === 'fail') l.fail(seq)
    else l.gone(seq)
  }
  for (const e of c.order) {
    if (e === 'L') {
      if (c.leave === 'left') alive = false
    } else if (e === 'A') deliver(s1, c.r1, R1_N)
    else if (e === 'P') l.pressed()
    else if (e === 'Q') {
      // 失敗した押下（結果が分からない・429・404）は、数を読み直さない（台帳にも入れない）
      if (c.press === '204' && countStep('204', alive) === 'send') {
        s2 = l.stamp()
        sentR2 = true
      }
    } else {
      // B：表は「R2 を送るマス」にだけ置く。実装が送らなかったのに結果を入れると、偽の合格になるので止める
      if (!sentR2 || c.r2 === 'none') throw new Error(`R2 を送っていないのに、その返事が届いた：${JSON.stringify(c)}`)
      deliver(s2, c.r2, R2_N)
    }
  }
  return { count: l.count(), note: l.note(), sentR2 }
}

/**
 * 答えの決まり（設計書の文をそのまま式にしたもの。台帳の作りと countStep は見ない。並びの位置だけで書く）：
 *   台帳に入るのは、離れる（L）より前に届いた返事だけ。ログアウトは何も止めない
 *   R2 を送るのは、204 がいまの画面に届いたとき
 *   数＝送った順がいちばんあとの、入った成功（R2 の成功があれば R2、なければ R1 の成功、どちらもなければ最初の数）
 *   一言＝入った失敗のうち、その時点で最後に送った読み直しのもので、そのあとに押していない・それより新しい成功が入っていない。
 *        R2 の失敗が入れば一言が出る（R2 より新しい読み直しはない。押すのは R2 より前）
 */
function expected(c: Cell) {
  const cut = c.leave === 'left' ? at(c.order, 'L') : Infinity
  const has = (e: Ev) => at(c.order, e) >= 0
  const applied = (e: Ev) => has(e) && at(c.order, e) < cut
  const r2Sent = c.press === '204' && at(c.order, 'Q') < cut
  const count = applied('B') && c.r2 === 'ok' ? R2_N : applied('A') && c.r1 === 'ok' ? R1_N : INITIAL
  // R1 の失敗が一言になるのは、届いた時点で R1 がまだ最後に送った読み直しのとき（R2 を送ったあとに届いた R1 の失敗は古い）
  const r1Fail = applied('A') && c.r1 === 'fail' && !(r2Sent && before(c.order, 'Q', 'A'))
  // R1 の失敗の一言が消えるのは、そのあとに押したとき・そのあとに R2 の成功が入ったとき
  const r1Cleared = (has('P') && before(c.order, 'A', 'P')) || (applied('B') && c.r2 === 'ok' && before(c.order, 'A', 'B'))
  const r2Fail = applied('B') && c.r2 === 'fail'
  return { count, note: r2Fail || (r1Fail && !r1Cleared), sentR2: r2Sent }
}

const name = (c: Cell) => `${c.r1}・${c.press}・${c.leave}・${c.r2}・${c.order.join('')}`

describe('♡ の数の台帳：出来事の並びの全マスの表', () => {
  const bases = crossProduct(AXES) as Base[]
  const cands: Cell[] = bases.flatMap((b) => permutations(eventsOf(b)).map((order) => ({ ...b, order })))
  const { kept, byRule, problems } = classifyOrders(cands, RULES)
  // 数え方（R1 の 3 通りをかける前。出来事が n 個なら並びは n! 通り）：
  //   候補：押さない 33（1＋2×2＋2×2＋6×4）＋押す 4 通り × 582（6＋24×2＋24×2＋120×4）＝ 2,361 → 7,083
  //   流す：押さない 5＋失敗 3 通り × 27（P が Q より前）＋204 で 76（R2 なしは L が Q より前の 8・R2 ありは 2 × 34）＝ 162 → 486
  it('候補は 7,083・流すのは 486（ちょうど）。決まりの理由の形が正しく、どの決まりも効いている', () => {
    expect(bases).toHaveLength(135)
    expect(cands).toHaveLength(7083)
    expect(problems).toEqual([])
    expect(kept).toHaveLength(486)
    // 1 つの並びが複数の決まりに反してもよいので、決まりごとの数の合計は、除く数（6,597）より多い
    expect(Object.fromEntries([...byRule].map(([k, v]) => [k, v.length]))).toEqual({
      '押した返事は、押したあと': 3492, // 押す 4 通り × 582 の半分 × 3
      'R2 の返事は、押した返事のあと': 3168, // 押す 4 × R2 2 ×（12＋60×2）× 3
      'R2 は、204 がいまの画面に届いたときだけ送る': 5196, // （押さない 28＋失敗 1,584＋204 で L が Q より前 120）× 3
      '204 がいまの画面に届けば、必ず R2 を送る': 126, // （離れない 6＋ログアウト 24＋離れるで L が Q よりあと 12）× 3
    })
  })
  it.each(kept.map((c) => [name(c), c] as const))('%s', (_n, c) => {
    expect(play(c)).toEqual(expected(c))
  })
  it('再レビュー 3 回目の推奨 1 の並び（次の押下が失敗して離れ、そのあとに R1 が届く）を流している', () => {
    for (const press of ['unsure', '429', '404'] as const) {
      const c = kept.find((k) => k.press === press && k.leave === 'left' && k.order.join('') === 'PQLA' && k.r1 === 'ok')
      expect(c, press).toBeDefined()
      expect(play(c!), `${press}：離れたあとの R1 は入らない`).toEqual({ count: INITIAL, note: false, sentR2: false })
    }
  })
  it('対：ログアウトは何も変えない（L を抜いた離れないマスと同じ）。離れるは、変えるマスがある', () => {
    const strip = (c: Cell): Cell => ({ ...c, leave: 'none', order: c.order.filter((e) => e !== 'L') })
    const changed = kept.filter((c) => c.leave === 'changed')
    expect(changed.length).toBeGreaterThan(0)
    for (const c of changed) expect(play(c), name(c)).toEqual(play(strip(c)))
    const lefts = kept.filter((c) => c.leave === 'left')
    const differs = lefts.filter((c) => JSON.stringify(play(c)) !== JSON.stringify(play({ ...c, leave: 'changed' })))
    expect(differs.length, '離れたことで、入らなかった返事・送らなかった R2 がある').toBeGreaterThan(0)
  })
})

describe('countStep（離れたときの決まり）', () => {
  it('いまの画面なら、204 で読み直し、読み直しの返事を入れる。離れたら、どちらも捨てる', () => {
    expect(countStep('204', true)).toBe('send')
    expect(countStep('reread', true)).toBe('learn')
    expect(countStep('204', false)).toBe('drop')
    expect(countStep('reread', false)).toBe('drop')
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
