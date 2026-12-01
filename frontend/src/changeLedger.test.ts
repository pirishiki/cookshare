// 変わったものの台帳の純粋な部品（決まりの本体は docs/change-ledger.md の 5 節「合図の出し方と受け方」）。
// 1. 返事の分け方（outcomeOf）  2. 合図の積み方（raiseChange・freshChanges）
// 3. 出来事の並びの全マス（9 節「全マスの表の軸」）：読み手 1 つ・変える道 1 つの並びを orderMatrix で全部作り、
//    最後に出る中身と読み直しの回数を、実装とは別に書いた期待（expected）と突き合わせる
// 4. 読み直しの返事の使い方（送った順がいちばん後の成功だけ）
import { describe, expect, it } from 'vitest'
import { ApiError, NetworkError, RefreshUnavailableError, SessionExpiredError } from './session'
import {
  CHANGE_KEEP,
  emptyChanges,
  freshChanges,
  outcomeOf,
  raiseChange,
  readerLeave,
  readerOnChange,
  readerOnLoaded,
  readerStart,
  newReader,
  createRereadGate,
  type ChangeItem,
} from './changeLedger'
import { classifyOrders, permutations, before, at, type OrderRule } from './testing/orderMatrix'

// ---------------------------------------------------------------- 1. 返事の分け方
describe('outcomeOf：返事を「変わった・分からない・変わっていない」に分ける（5.1 節の表）', () => {
  const rows: [string, unknown, 'changed' | 'unsure' | 'none'][] = [
    ['成功（2xx）', undefined, 'changed'],
    ['404', new ApiError(404, 'not_found', '', {}, null), 'changed'],
    ['400', new ApiError(400, 'invalid', '', {}, null), 'none'],
    ['403', new ApiError(403, 'forbidden', '', {}, null), 'none'],
    ['409', new ApiError(409, 'conflict', '', {}, null), 'none'],
    ['429', new ApiError(429, 'limit', '上限です', {}, null), 'none'],
    ['500', new ApiError(500, 'internal', '', {}, null), 'unsure'],
    ['503', new ApiError(503, 'unavailable', '', {}, null), 'unsure'],
    ['通信切れ・時間切れ・読めない返事', new NetworkError(), 'unsure'],
    ['札を確かめられない', new RefreshUnavailableError(), 'unsure'],
    ['札切れ', new SessionExpiredError(), 'none'],
    ['ふつうの Error', new Error('x'), 'unsure'],
  ]
  it.each(rows)('%s', (_name, e, want) => {
    expect(outcomeOf(e === undefined ? { ok: true } : { ok: false, error: e })).toBe(want)
  })
})

// ---------------------------------------------------------------- 2. 合図の積み方
describe('合図の積み方', () => {
  it('積んだ合図を、前に見た所から増えた分だけ返す', () => {
    const s = emptyChanges()
    raiseChange(s, { keys: ['recipe:1'], owner: null })
    const seen = s.total
    raiseChange(s, { keys: ['recipe:2', 'list'], owner: null })
    raiseChange(s, { keys: ['tips:3'], owner: null })
    expect(s.n).toBe(3)
    const f = freshChanges(s, seen)
    expect(f.lost).toBe(false)
    expect(f.items.map((i) => i.keys)).toEqual([['recipe:2', 'list'], ['tips:3']])
    expect(freshChanges(s, s.total)).toEqual({ items: [], lost: false })
  })
  it(`最大 ${CHANGE_KEEP} 件。超えて押し出されたら lost（ちょうど ${CHANGE_KEEP} 件なら lost でない）`, () => {
    const s = emptyChanges()
    for (let i = 0; i < CHANGE_KEEP; i++) raiseChange(s, { keys: [`recipe:${i + 1}`], owner: null })
    expect(freshChanges(s, 0).lost).toBe(false)
    expect(freshChanges(s, 0).items).toHaveLength(CHANGE_KEEP)
    raiseChange(s, { keys: ['recipe:999'], owner: null })
    const f = freshChanges(s, 0)
    expect(f.lost).toBe(true)
    expect(f.items).toHaveLength(CHANGE_KEEP)
    expect(f.items[CHANGE_KEEP - 1].keys).toEqual(['recipe:999'])
  })
  it('鍵のない合図は積まない（数も進めない）', () => {
    const s = emptyChanges()
    raiseChange(s, { keys: [], owner: null })
    expect(s).toEqual(emptyChanges())
  })
})

// ---------------------------------------------------------------- 3. 出来事の並びの全マス
// 出来事：
//   send＝読み手が開いて読み込みを送る（開いた時点）  gread＝サーバーがその読み込みを読む  reply＝読み込みの返事が届く
//   wsrv＝サーバーが変更を済ませる  wreply＝変更の返事が届く（台帳が合図を出す）  t5・t15＝結果が分からないときの出し直し
//   leave＝読み手が離れる
// 静かな読み直しは、決めたその時にサーバーを読み、すぐ返事が届くものとする（読み直しの返事の届く順は 4 で別に確かめる）
type Outcome = 'changed' | 'unsure' | 'none'
type Hit = 'known' | 'afterLoad' | 'none' | 'owner'
type Load = 'ok' | 'fail'
type Cell = { order: string[]; outcome: Outcome; hit: Hit; load: Load }

function eventsOf(outcome: Outcome, wsrv: boolean, leave: boolean): string[] {
  const e = ['send', 'gread', 'reply']
  if (wsrv) e.push('wsrv')
  e.push('wreply')
  if (outcome === 'unsure') e.push('t5', 't15')
  if (leave) e.push('leave')
  return e
}
const rules: OrderRule<Cell>[] = [
  { name: '読み込みの順', impossible: '定義上ない：サーバーは送られた読み込みしか読めず、返事は読んだあとにしか届かない', violates: (c) => !(before(c.order, 'send', 'gread') && before(c.order, 'gread', 'reply')) },
  {
    name: '成功は済ませたあと',
    impossible: '定義上ない：成功・404 の返事は、サーバーが変更を済ませた（404 は、もうないと分かった）あとにしか届かない',
    violates: (c) => at(c.order, 'wsrv') >= 0 && c.outcome === 'changed' && before(c.order, 'wreply', 'wsrv'),
  },
  { name: '出し直しの順', impossible: '定義上ない：5 秒・15 秒の出し直しは、返事のあとの時計で、5 秒が先', violates: (c) => c.outcome === 'unsure' && !(before(c.order, 'wreply', 't5') && before(c.order, 't5', 't15')) },
  { name: '開く前に離れない', impossible: '定義上ない：離れるのは開いた（読み込みを送った）あと', violates: (c) => at(c.order, 'leave') >= 0 && before(c.order, 'leave', 'send') },
]

const cands: Cell[] = []
for (const outcome of ['changed', 'unsure', 'none'] as const)
  for (const wsrv of outcome === 'changed' ? [true] : outcome === 'none' ? [false] : [true, false])
    for (const leave of [false, true])
      for (const hit of ['known', 'afterLoad', 'none', 'owner'] as const)
        for (const load of ['ok', 'fail'] as const)
          for (const order of permutations(eventsOf(outcome, wsrv, leave))) cands.push({ order, outcome, hit, load })
const { kept, problems } = classifyOrders(cands, rules)

/** 実装の部品で、並びを 1 つ流す。返すのは、最後に出ている版（null＝出ていない）と読み直しの回数 */
function run(c: Cell): { shown: number | null; rereads: number } {
  let server = 0
  let gotAtRead = -1
  let shown: number | null = null
  let rereads = 0
  const me = {} // 読み手の札（自分で結果を当てた画面か）
  const r = newReader()
  // 開く前から分かっている鍵（known）と、読めた中身から分かる鍵（afterLoad＝親・元）
  const myKeys = (): string[] => {
    const k = ['recipe:7']
    if (shown !== null || r.phase === 'ready') k.push('recipe:3')
    return k
  }
  const item: ChangeItem = {
    keys: c.hit === 'known' || c.hit === 'owner' ? ['recipe:7'] : c.hit === 'afterLoad' ? ['recipe:3'] : ['recipe:99'],
    owner: c.hit === 'owner' ? me : null,
  }
  const reread = () => {
    rereads++
    shown = server
  }
  const emit = () => {
    if (readerOnChange(r, [item], false, myKeys, me) === 'reread') reread()
  }
  for (const ev of c.order) {
    if (ev === 'send') readerStart(r)
    else if (ev === 'gread') gotAtRead = server
    else if (ev === 'reply') {
      if (r.phase !== 'loading') continue // 離れたあとの返事は捨てる
      if (c.load === 'fail') {
        readerOnLoaded(r, false, myKeys)
        continue
      }
      shown = gotAtRead
      if (readerOnLoaded(r, true, myKeys)) reread()
    } else if (ev === 'wsrv') server = 1
    else if (ev === 'wreply' || ev === 't5' || ev === 't15') {
      if (c.outcome !== 'none') emit()
    } else if (ev === 'leave') readerLeave(r)
  }
  return { shown, rereads }
}

/** 実装を見ずに決めた期待（5.2 節の表から） */
function expected(c: Cell): { shown: number | null; rereads: number } | 'left' {
  const o = c.order
  const leaveAt = at(o, 'leave')
  if (c.load === 'fail') return { shown: null, rereads: 0 }
  const replyAt = at(o, 'reply')
  if (leaveAt >= 0 && leaveAt < replyAt) return 'left' // 読み込みの返事の前に離れた：画面は出ない
  const wsrvAt = at(o, 'wsrv')
  // 読み手に届いた合図（開いたあと・離れる前。結果が変わっていないときは出ない）
  const emits = c.outcome === 'none' ? [] : ['wreply', 't5', 't15'].map((e) => at(o, e)).filter((i) => i >= 0 && i > at(o, 'send') && (leaveAt < 0 || i < leaveAt))
  const relevant = c.hit === 'known' || c.hit === 'afterLoad'
  if (!relevant) return { shown: wsrvAt >= 0 && wsrvAt < at(o, 'gread') ? 1 : 0, rereads: 0 }
  const during = emits.filter((i) => i < replyAt)
  const afterReply = emits.filter((i) => i > replyAt)
  const rereads = (during.length > 0 ? 1 : 0) + afterReply.length
  // 最後に読んだ時点：読み込み（gread）・読み込み中の合図のあとの読み直し（reply の時点）・表示中の合図の時点
  const reads = [at(o, 'gread'), ...(during.length > 0 ? [replyAt] : []), ...afterReply]
  const lastRead = Math.max(...reads)
  return { shown: wsrvAt >= 0 && wsrvAt < lastRead ? 1 : 0, rereads }
}

describe('出来事の並びの全マス（9 節「全マスの表の軸」）', () => {
  it('順番の決まりの形が正しく、どれも効いている', () => {
    expect(problems).toEqual([])
  })
  it('流すマスの数（ちょうど）', () => {
    // 候補と流す数は、決まりを変えたら数え直す（黙って減らない）
    // 候補：成功 (5!+6!)×8＝6720・分からないで済ませた (7!+8!)×8＝362880・分からないで済ませない (6!+7!)×8＝46080・変わっていない (4!+5!)×8＝1152
    // 流す：読み込みの順で 1/6、出し直しの順で 1/6、成功は済ませたあとで 1/2、離れる出来事があれば「開く前に離れない」で 3/4
    //（離れるのは 送る・読む・返事 の 3 つの並びの 4 か所のどこかで、送る より前の 1 か所だけを除く）。
    // 成功 (10+45)×8＝440・分からないで済ませた (140+840)×8＝7840・済ませない (20+105)×8＝1000・変わっていない (4+15)×8＝152
    expect({ cands: cands.length, kept: kept.length }).toEqual({ cands: 416832, kept: 9432 })
  })
  it.each(kept.map((c) => [`${c.outcome}・${c.hit}・${c.load}・${c.order.join(' ')}`, c] as const))('%s', (_n, c) => {
    const want = expected(c)
    const got = run(c)
    if (want === 'left') {
      expect(got.rereads).toBe(0)
      return
    }
    expect(got).toEqual(want)
  })
  it('決まり：最後の合図より前にサーバーが済ませた変更は、離れていなければ出る（鍵が重なるとき）', () => {
    const bad = kept.filter((c) => {
      const want = expected(c)
      if (want === 'left' || c.load === 'fail' || at(c.order, 'leave') >= 0) return false
      if (c.hit !== 'known' && c.hit !== 'afterLoad') return false
      const ws = at(c.order, 'wsrv')
      const lastEmit = Math.max(...['wreply', 't5', 't15'].map((e) => at(c.order, e)))
      return ws >= 0 && ws < lastEmit && c.outcome !== 'none' && run(c).shown !== 1
    })
    expect(bad.map((c) => c.order.join(' '))).toEqual([])
  })
})

// ---------------------------------------------------------------- 3 の補い：押し出された合図・離れたあと
describe('読み手の決まりの端', () => {
  const mine = () => ['recipe:7']
  it('表示中に、押し出された（lost）合図は、鍵が重ならなくても読み直す', () => {
    const r = newReader()
    readerStart(r)
    readerOnLoaded(r, true, mine)
    expect(readerOnChange(r, [{ keys: ['recipe:99'], owner: null }], true, mine, {})).toBe('reread')
  })
  it('読み込み中に押し出された合図は、読めたあとに読み直す', () => {
    const r = newReader()
    readerStart(r)
    expect(readerOnChange(r, [], true, mine, {})).toBe('hold')
    expect(readerOnLoaded(r, true, mine)).toBe(true)
  })
  it('読み込みを始め直したら、ためた鍵は捨てる', () => {
    const r = newReader()
    readerStart(r)
    readerOnChange(r, [{ keys: ['recipe:7'], owner: null }], false, mine, {})
    readerStart(r)
    expect(readerOnLoaded(r, true, mine)).toBe(false)
  })
  it('読み込めなかった画面・離れた画面は、合図を受けない', () => {
    const r = newReader()
    readerStart(r)
    readerOnLoaded(r, false, mine)
    expect(readerOnChange(r, [{ keys: ['recipe:7'], owner: null }], false, mine, {})).toBe('ignore')
    readerLeave(r)
    expect(readerOnChange(r, [{ keys: ['recipe:7'], owner: null }], true, mine, {})).toBe('ignore')
  })
  it('自分で結果を当てた合図は受けないが、同じ回のほかの合図で重なれば読み直す', () => {
    const r = newReader()
    const me = {}
    readerStart(r)
    readerOnLoaded(r, true, mine)
    expect(readerOnChange(r, [{ keys: ['recipe:7'], owner: me }], false, mine, me)).toBe('ignore')
    expect(readerOnChange(r, [{ keys: ['recipe:7'], owner: me }, { keys: ['recipe:7'], owner: null }], false, mine, me)).toBe('reread')
    // ほかの読み手が当てた合図は受ける
    expect(readerOnChange(r, [{ keys: ['recipe:7'], owner: {} }], false, mine, me)).toBe('reread')
  })
})

// ---------------------------------------------------------------- 4. 読み直しの返事の使い方
describe('createRereadGate：送った順がいちばん後の成功だけを使う（5.2 節の「静かな読み直し」）', () => {
  // 2 本の読み直し a（先に送る）・b（あとに送る）の返事の届く順 × 成否
  const rows: [string, 'a' | 'b', boolean, boolean, ('a' | 'b')[]][] = [
    ['a が先に届く・両方成功', 'a', true, true, ['a', 'b']],
    ['b が先に届く・両方成功', 'b', true, true, ['b']],
    ['a が先に届く・a 失敗', 'a', false, true, ['b']],
    ['b が先に届く・b 失敗', 'b', true, false, ['a']],
    ['a が先に届く・b 失敗', 'a', true, false, ['a']],
    ['b が先に届く・a 失敗', 'b', false, true, ['b']],
    ['両方失敗', 'a', false, false, []],
  ]
  it.each(rows)('%s', (_n, first, aOk, bOk, want) => {
    const g = createRereadGate()
    const a = g.send()
    const b = g.send()
    const used: ('a' | 'b')[] = []
    const arrive = (name: 'a' | 'b') => {
      const ok = name === 'a' ? aOk : bOk
      if (ok && g.accept(name === 'a' ? a : b)) used.push(name)
    }
    arrive(first)
    arrive(first === 'a' ? 'b' : 'a')
    expect(used).toEqual(want)
  })
  it('始め直したら（別のレシピ・読み込み直し）、前に送った読み直しは使わない', () => {
    const g = createRereadGate()
    const a = g.send()
    g.reset()
    expect(g.accept(a)).toBe(false)
    expect(g.accept(g.send())).toBe(true)
  })
})
