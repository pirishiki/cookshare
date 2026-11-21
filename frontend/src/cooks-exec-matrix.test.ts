// 第 3 段階 3-1・作ってみたの預かり：計画（CookPlan）を預かりの置き場に当てはめる部分（cookExec.ts の applyCookPlan）の全組み合わせ。
// cooks-matrix.test.ts は「何を計画するか」（planCook・planTip）の全マス。ここは「計画を本物の置き場に当てはめた結果」の全マス
// （PR #39 の見直しレビュー G4：預かりの状態・札の持ち方の軸が、どの表にもなかった）。
//
// 軸（直積を全部流す）：
//   計画 528 通り（dropKey × dropPending × markSent × put〔なし or 札 4 × 入力元 2 × sent 2 × exact 2〕 × holdKey）
//   × 預かりの状態 6（なし・「送っていない」の札 k1・「送った」の札 k1・別の札 k2・コツだけ・記録とコツ）
//   × この画面の heldKey 3（なし・k1・k2）× 出来事の札 3（なし・k1・預かりにない k3）× いまの札 2（なし・k1）
// 各マスに「不変条件」を当てる。期待の値を 1 マスずつ手で書く代わりに、どのマスでも守るべき決まりを書く
// （計画の「中身の選び方」は cooks-matrix.test.ts が見る）。どの不変条件も、1 つ以上のマスで本当に効いていること（空振りでないこと）も確かめる。
import { describe, it, expect } from 'vitest'
import { applyCookPlan } from './cookExec'
import { createCookStore, PENDING_COOK_KEY, type PendingCook } from './cookStore'
import type { CookPlan } from './cookPlan'

const OWNER = 7
const RID = 3
const NOW = 1_000_000

/** 軸 */
const BOOL = [false, true] as const
const PUTS: CookPlan['put'][] = [
  null,
  ...(['event', 'new', 'current', 'held'] as const).flatMap((key) =>
    (['form', 'good'] as const).flatMap((from) => BOOL.flatMap((sent) => BOOL.map((exact) => ({ key, from, sent, exact })))),
  ),
]
const PLANS: CookPlan[] = BOOL.flatMap((dropKey) =>
  BOOL.flatMap((dropPending) =>
    BOOL.flatMap((markSent) => PUTS.flatMap((put) => BOOL.map((holdKey) => ({ dropKey, dropPending, markSent, put, holdKey, reopen: false })))),
  ),
)
const STORES = ['none', 'sentFalse', 'sentTrue', 'other', 'tipsOnly', 'cookAndTips'] as const
const HELD = [null, 'k1', 'k2'] as const
const EVENT = [null, 'k1', 'k3'] as const
const CURRENT = ['none', 'k1'] as const

/** 何も保存できないメモリだけの Storage（テスト用） */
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
    setItem: (k, v) => void m.set(k, String(v)),
  }
}

/** 預かりの状態を作る */
function setup(state: (typeof STORES)[number], current: (typeof CURRENT)[number]) {
  const storage = memoryStorage()
  let n = 0
  const cooks = createCookStore(storage, () => `n${++n}`)
  const cook = (key: string, sent: boolean) => ({ key, result: 'fail' as const, reasons: ['taste' as const], note: '前のメモ', sent })
  if (state === 'sentFalse' || state === 'cookAndTips') cooks.put(OWNER, RID, { cook: cook('k1', false) }, NOW - 10)
  if (state === 'sentTrue') cooks.put(OWNER, RID, { cook: cook('k1', true) }, NOW - 10)
  if (state === 'other') cooks.put(OWNER, RID, { cook: cook('k2', false) }, NOW - 10)
  if (state === 'tipsOnly' || state === 'cookAndTips') cooks.put(OWNER, RID, { tip: { cookId: 5, body: '前のコツ' } }, NOW - 10)
  if (current === 'k1') cooks.adoptKey(OWNER, RID, 'k1')
  return { storage, cooks }
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null))

describe('applyCookPlan の全組み合わせ（本物の預かりの置き場で）', () => {
  it('どのマスでも不変条件を守る。どの不変条件も、1 つ以上のマスで本当に効いている', () => {
    const failures: string[] = []
    const hits = {
      other: 0, // 別の札の預かりに触らない
      tips: 0, // コツに触らない
      dropPending: 0, // 同じ札の外し
      markSent: 0, // 同じ札の「送った」
      sentKept: 0, // 「送った」を「送っていない」に戻さない
      noKey: 0, // 札がないときは書かない
      held: 0, // heldKey の外し・持ち直し
      from: 0, // 入力元と中身
      one: 0, // 預かりは 1 件まで
    }
    let cells = 0
    for (const plan of PLANS)
      for (const state of STORES)
        for (const held of HELD)
          for (const eventKey of EVENT)
            for (const current of CURRENT) {
              cells++
              const { storage, cooks } = setup(state, current)
              const pre: PendingCook | null = clone(cooks.get(OWNER, RID))
              const name = `${JSON.stringify(plan)} 預かり=${state} held=${held} event=${eventKey} current=${current}`
              const r = applyCookPlan(cooks, plan, { owner: OWNER, rid: RID, eventKey, heldKey: held, reasons: ['moisture'], note: '新しいメモ', now: NOW })
              const post: PendingCook | null = clone(cooks.get(OWNER, RID))
              const fail = (why: string) => failures.length < 12 && failures.push(`${why}｜${name}`)

              // I1 コツには、どの計画も触らない（この部品は記録の計画だけを当てはめる）
              if (JSON.stringify(post?.tips ?? null) !== JSON.stringify(pre?.tips ?? null)) fail('コツが変わった')
              else hits.tips++

              // I2 預かりは 1 件まで（「人:レシピ」の欄 1 つ）
              const raw = storage.getItem(PENDING_COOK_KEY)
              const slots = raw ? Object.keys(JSON.parse(raw)).length : 0
              if (slots > 1) fail(`預かりが ${slots} 件`)
              else hits.one++

              // 書く計画かどうかで分ける
              const putKey = plan.put === null ? undefined : plan.put.key === 'event' ? eventKey : plan.put.key === 'held' ? held : 'ANY'
              const wrote = plan.put !== null && putKey !== null
              // heldKey は、捨てる計画（札・預かり）で、出来事の札と同じなら外れる。そのあと預けたら、その札になる
              const dropsHeld = eventKey !== null && (plan.dropKey || plan.dropPending) && held === eventKey
              const heldAfterDrop = dropsHeld ? null : held
              // 書こうとして使う札（held は外したあとの値）
              const target = plan.put === null ? null : plan.put.key === 'event' ? eventKey : plan.put.key === 'held' ? heldAfterDrop : 'ANY'
              const attempts = plan.put !== null && target !== null
              if (r.attempted !== attempts) fail(`書こうとしたかがちがう（期待 ${attempts}）`)
              if (!attempts && !wrote && r.stored !== true) fail('書かないのに stored が true でない')

              // I3 heldKey：外す・持ち直す
              const expectHeld = attempts && plan.holdKey ? (r.attempted ? post?.cook?.key ?? null : null) : heldAfterDrop
              if (attempts && plan.holdKey) {
                // 持ち直す札は、書いた札（new・current なら置き場が決めた札）
                if (r.heldKey === null || r.heldKey !== post?.cook?.key) fail(`heldKey が書いた札と合わない（${r.heldKey} と ${post?.cook?.key}）`)
              } else if (r.heldKey !== expectHeld) fail(`heldKey がちがう（${r.heldKey}）`)
              hits.held++

              if (!attempts) {
                // I4 書かない計画：預かりの「記録」は、触れる札のとき以外、変わらない
                const touches = (plan.dropPending || plan.markSent) && eventKey !== null && pre?.cook?.key === eventKey
                if (!touches && JSON.stringify(post?.cook ?? null) !== JSON.stringify(pre?.cook ?? null)) fail('触れない札の預かりが変わった')
                else if (!touches) pre?.cook ? hits.other++ : void 0
                // 札が違う・出来事の札がないときは、外す・送ったにするを何もしない
                if (plan.dropPending && eventKey !== null && pre?.cook?.key === eventKey) {
                  if (post?.cook) fail('同じ札なのに外れていない')
                  else hits.dropPending++
                }
                if (plan.markSent && !plan.dropPending && eventKey !== null && pre?.cook?.key === eventKey && !pre.cook.sent) {
                  if (post?.cook?.sent !== true || post.cook.note !== pre.cook.note) fail('「送った」にならない・中身が変わった')
                  else hits.markSent++
                }
                if (plan.put === null && eventKey === null && JSON.stringify(post) !== JSON.stringify(pre)) fail('出来事の札がないのに預かりが変わった')
              } else {
                // I5 書く計画：札・入力元・中身
                const c = post?.cook
                if (!c) fail('書いたのに預かりがない')
                else {
                  if (target !== 'ANY' && c.key !== target) fail(`書いた札がちがう（${c.key}）`)
                  if (plan.put!.from === 'good') {
                    if (c.result !== 'good' || c.reasons.length !== 0 || c.note !== '') fail('😋 の中身がちがう')
                    else hits.from++
                  } else if (c.result !== 'fail' || c.reasons.join() !== 'moisture' || c.note !== '新しいメモ') fail('😅 の中身（フォームの値）がちがう')
                  else hits.from++
                  // I6 一度「送った」にした同じ札は、exact でないかぎり「送っていない」に戻さない
                  // 比べる元は、「外す」「送ったにする」を当てたあとの預かり（外したあとなら元の「送った」は残っていない）
                  let before = pre?.cook
                  if (before && eventKey !== null && before.key === eventKey) {
                    if (plan.dropPending) before = undefined
                    else if (plan.markSent && !before.sent) before = { ...before, sent: true }
                  }
                  if (before?.key === c.key && before.sent && !plan.put!.exact) {
                    if (!c.sent) fail('「送った」が「送っていない」に戻った')
                    else hits.sentKept++
                  }
                  // exact なら、渡した sent のとおり
                  if (plan.put!.exact && c.sent !== plan.put!.sent) fail('exact なのに sent がちがう')
                }
                // I7 別の札の預かりは、書く計画では置きかわる（1 件のまま）。コツは I1 が見る
                if (pre?.cook && pre.cook.key !== target && target !== 'ANY' && post?.cook?.key === pre.cook.key) fail('別の札のまま残った（置きかわるはず）')
              }
              // 札がない（event なのに eventKey が null）ときは、何も書かない
              if (plan.put !== null && plan.put.key === 'event' && eventKey === null) {
                if (r.attempted || JSON.stringify(post) !== JSON.stringify(pre)) fail('出来事の札がないのに書いた')
                else hits.noKey++
              }
            }
    expect(failures, '破った不変条件（最初の 12 件）').toEqual([])
    expect(cells, '全マスの数').toBe(528 * 6 * 3 * 3 * 2)
    // 空振りでない：どの不変条件も、本当に当たったマスがある
    for (const [k, v] of Object.entries(hits)) expect(v, `不変条件「${k}」が当たったマスがある`).toBeGreaterThan(0)
  }, 120_000)

  it('計画の数が 528 通りになっている（計画の型に欄を足したら、ここも足す）', () => {
    expect(PLANS.length).toBe(528)
    // 欄の数：CookPlan が持つ欄が、ここで直積にしている欄（reopen は画面の側が扱うので固定）と同じ
    const empty: CookPlan = { dropKey: false, dropPending: false, markSent: false, put: null, holdKey: false, reopen: false }
    expect(Object.keys(empty).sort()).toEqual(['dropKey', 'dropPending', 'holdKey', 'markSent', 'put', 'reopen'])
  })
})
