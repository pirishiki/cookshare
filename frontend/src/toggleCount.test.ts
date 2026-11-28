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
  // R2 の 404（レシピが消えた）も足した（2026-11-28、再レビュー 4 回目の推奨 2：前は R1 だけにあった）
  r2: ['none', 'ok', 'fail', 'gone'],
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
    // 2026-11-28、再レビュー 4 回目の推奨 1：前はこの決まりがなく、離れた・ログアウトしたあとに押す並び（起きない）を 114 マス流していた
    name: '押すのは、離れる・ログアウトする前',
    impossible:
      '押せない：離れたら部品が外れてボタンがなく、ログアウトしたあとに押しても要求を送らずログイン画面へ移るので、押下（P）は L より前だけ（確かめ：「その場でログアウトしたあとに押すと、要求を送らずログイン画面へ移る」）',
    violates: (c) => c.press !== 'none' && c.leave !== 'none' && before(c.order, 'L', 'P'),
  },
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
  //   候補：押さない 47（1＋2×2＋2×3＋6×6）＋押す 4 通り × 846（6＋24×2＋24×3＋120×6）＝ 3,431 → 10,293
  //   流す：押さない 5＋失敗 3 通り × 19（P が Q・L より前：3＋8×2）＋204 で 91（R2 なしは P・L・Q の順の 4・R2 ありは 3 ×〔離れない 4＋ログアウト 15＋離れる 10〕）＝ 153 → 459
  it('候補は 10,293・流すのは 459（ちょうど）。決まりの理由の形が正しく、どの決まりも効いている', () => {
    expect(bases).toHaveLength(180)
    expect(cands).toHaveLength(10293)
    expect(problems).toEqual([])
    expect(kept).toHaveLength(459)
    // 1 つの並びが複数の決まりに反してもよいので、決まりごとの数の合計は、除く数（9,834）より多い
    expect(Object.fromEntries([...byRule].map(([k, v]) => [k, v.length]))).toEqual({
      '押すのは、離れる・ログアウトする前': 4608, // 押す 4 × 離れ方 2 ×（12＋60×3）× 3
      '押した返事は、押したあと': 5076, // 押す 4 通り × 846 の半分 × 3
      'R2 の返事は、押した返事のあと': 4752, // 押す 4 × R2 3 ×（12＋60×2）× 3
      'R2 は、204 がいまの画面に届いたときだけ送る': 7794, // （押さない 42＋失敗 2,376＋204 で L が Q より前 180）× 3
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

// R2 の 404 の並びを名前で 1 つ流す（R1 の失敗の一言は、R2 の 404 では消えない＝消すのは次に押したとき・より新しい成功のとき）
describe('♡ の数の台帳：R2 の 404', () => {
  it('押す → R1 の失敗が届く → 204 → R2 が 404：数は前のまま、R1 の失敗の一言は残る（404 は数も一言も変えない）', () => {
    const c: Cell = { r1: 'fail', press: '204', leave: 'none', r2: 'gone', order: ['P', 'A', 'Q', 'B'] }
    expect(play(c)).toEqual({ count: INITIAL, note: true, sentR2: true })
    expect(play({ ...c, r2: 'ok' }), '対：R2 が成功なら一言は消えて、R2 の数').toEqual({ count: R2_N, note: false, sentR2: true })
  })
})

// 2 回目の押下（R2 を読み直している間に、もう一度押す）。上の表は「次の押下 1 回」までで、2 回目は表の範囲の外
// （軸に足すと並べかえが大きく増える。部品の作りは 1 回目と同じで、ちがうのは台帳の番号と一言だけなので、台帳だけを並びの表で確かめる。
// 2026-11-28、再レビュー 4 回目の推奨 2・ユーザー決定 A）。出来事：B＝R2 が届く・P＝2 回目に押す・Q＝その返事・C＝R3（Q が 204 のときの読み直し）が届く
describe('♡ の数の台帳：2 回目の押下の並び（台帳だけ）', () => {
  type Ev2 = 'B' | 'P' | 'Q' | 'C'
  type Cell2 = { r2: 'ok' | 'fail' | 'gone'; press2: '204' | 'fail'; r3: 'none' | 'ok' | 'fail' | 'gone'; order: Ev2[] }
  const R3_N = 11
  const bases2 = crossProduct({ r2: ['ok', 'fail', 'gone'], press2: ['204', 'fail'], r3: ['none', 'ok', 'fail', 'gone'] }) as Omit<Cell2, 'order'>[]
  const cands2: Cell2[] = bases2.flatMap((b) => permutations<Ev2>(b.r3 === 'none' ? ['B', 'P', 'Q'] : ['B', 'P', 'Q', 'C']).map((order) => ({ ...b, order })))
  const RULES2: OrderRule<Cell2>[] = [
    { name: '2 回目の返事は、2 回目に押したあと', impossible: '定義上ない：2 回目の押下の返事（Q）は、その押下（P）を送ったあとにしか届かない', violates: (c) => before(c.order, 'Q', 'P') },
    { name: 'R3 の返事は、2 回目の返事のあと', impossible: '定義上ない：R3 は 2 回目の 204（Q）が届いてから送るので、その返事（C）は Q より前に届かない', violates: (c) => c.r3 !== 'none' && before(c.order, 'C', 'Q') },
    { name: 'R3 は 204 のときだけ・204 なら必ず', impossible: '定義上ない：R3 は 2 回目の押下が 204 のときだけ送り、204 なら必ず送る（この表は離れない画面だけ）', violates: (c) => (c.press2 === '204') !== (c.r3 !== 'none') },
  ]
  const { kept: kept2, problems: problems2 } = classifyOrders(cands2, RULES2)
  /** 台帳に並びの順に入れる（離れない画面なので countStep はいつも送る・入れる） */
  function play2(c: Cell2) {
    const l = createCountLedger(INITIAL)
    const s2 = l.stamp() // 1 回目の 204 のあとの R2（もう送ってある）
    let s3 = 0
    const put = (seq: number, r: 'ok' | 'fail' | 'gone', n: number) => (r === 'ok' ? l.learn(seq, n) : r === 'fail' ? l.fail(seq) : l.gone(seq))
    for (const e of c.order) {
      if (e === 'B') put(s2, c.r2, R2_N)
      else if (e === 'P') l.pressed()
      else if (e === 'Q') {
        if (c.press2 === '204') s3 = l.stamp()
      } else put(s3, c.r3 as 'ok' | 'fail' | 'gone', R3_N)
    }
    return { count: l.count(), note: l.note() }
  }
  /** 答えの決まり（設計書の文を並びの位置で書いたもの。台帳は見ない） */
  function expected2(c: Cell2) {
    const has = (e: Ev2) => c.order.includes(e)
    const count = has('C') && c.r3 === 'ok' ? R3_N : c.r2 === 'ok' ? R2_N : INITIAL
    // R2 の失敗が一言になるのは、届いた時点で R2 がまだ最後に送った読み直しのとき（R3 を送ったあとに届いた R2 の失敗は古い）
    const r2Fail = c.r2 === 'fail' && !(has('C') && before(c.order, 'Q', 'B'))
    const r2Cleared = before(c.order, 'B', 'P') || (has('C') && c.r3 === 'ok' && before(c.order, 'B', 'C'))
    const r3Fail = has('C') && c.r3 === 'fail'
    return { count, note: r3Fail || (r2Fail && !r2Cleared) }
  }
  it('流すのは 45（ちょうど）。決まりの理由の形が正しく、どの決まりも効いている', () => {
    // 数え方：204 は R3 あり 3 通り × 4 個の並べかえ 24 のうち P＜Q＜C の 4＝12、失敗は R3 なしで 3 個の並べかえ 6 のうち P＜Q の 3。R2 の 3 通りをかけて (12＋3) × 3 ＝ 45
    expect(problems2).toEqual([])
    expect(kept2).toHaveLength(45)
  })
  it.each(kept2.map((c) => [`${c.r2}・${c.press2}・${c.r3}・${c.order.join('')}`, c] as const))('%s', (_n, c) => {
    expect(play2(c)).toEqual(expected2(c))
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
