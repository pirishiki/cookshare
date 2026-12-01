// 第 3 段階 3-1・作ってみたの預かり：計画（CookPlan）を預かりの置き場に当てはめる部分（cookExec.ts の applyCookPlan）の全組み合わせ。
// cooks-matrix.test.ts は「何を計画するか」（planCook・planTip）の全マス。ここは「計画を本物の置き場に当てはめた結果」の全マス
// （PR #39 の見直しレビュー G4：預かりの状態・札の持ち方の軸が、どの表にもなかった）。
//
// 軸（直積を全部流す）：
//   計画 528 通り（dropKey × dropPending × markSent × put〔なし or 札 4 × 入力元 2 × sent 2 × exact 2〕 × holdKey）
//   × 預かりの状態 7（なし・「送っていない」の札 k1・「送った」の札 k1・別の札 k2・コツだけ・記録とコツ・「送った」の札とコツ）
//   × この画面の heldKey 4（なし・k1・k2・預かりにない k3）× 出来事の札 3（なし・k1・預かりにない k3）× いまの札 3（なし・k1・k2）
//   × 預かりを書けるか 2（書ける・容量いっぱいで書けない）
// 注記（3-5 のレビュー 2 回目 R7）：409（fields.idempotencyKey＝番号札の重なり）は、新しい outcome を足さず、既存の 404 と同じ `gone` の計画に当てる
// （CookSection.vue の isKeyConflict）。計画の形は 404 の行と同じで、この表の軸（計画 × 預かりの状態）にも新しい値はない。
// 409 から gone へ当てる所は cooks-fail.test.ts の「R7」（fields の有無・離れて返る場面・次の押下が新しい札）が見る。設計書 screen-design-stage3.md の表にも行は足していない
// 各マスに「不変条件」を当てる。期待の値を 1 マスずつ手で書く代わりに、どのマスでも守るべき決まりを書く
// （計画の「中身の選び方」は cooks-matrix.test.ts が見る）。どの不変条件も、1 つ以上のマスで本当に効いていること（空振りでないこと）も確かめる。
import { describe, it, expect } from 'vitest'
import { applyCookPlan, type CookRunner } from './cookExec'
import { applyOp } from './stashOps'
import type { StashWriter } from './stash'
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
const STORES = ['none', 'sentFalse', 'sentTrue', 'other', 'tipsOnly', 'cookAndTips', 'sentTrueAndTips'] as const
const HELD = [null, 'k1', 'k2', 'k3'] as const
const EVENT = [null, 'k1', 'k3'] as const
const CURRENT = ['none', 'k1', 'k2'] as const // いまの札：なし・k1（預かりと同じ）・k2（出来事の札とも預かりとも別）
const WRITABLE = [true, false] as const // 預かりを sessionStorage に書けるか（false＝容量いっぱいなどで書けない）

/**
 * メモリだけの Storage（テスト用）。breakWrites() を呼ぶと、そのあとの setItem が例外を出す（容量いっぱいの sessionStorage。
 * 預かりは書けず、置き場はこの画面のメモリだけで持つ。書けなかったときの「入力を預かれませんでした」の一言が出るかは、この stored の値で決まる）
 */
function memoryStorage() {
  const m = new Map<string, string>()
  let broken = false
  const storage: Storage = {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => {
      if (broken) throw new Error('QuotaExceededError')
      m.set(k, String(v))
    },
  }
  return { storage, breakWrites: () => void (broken = true) }
}

/** 預かりの状態を作る */
function setup(state: (typeof STORES)[number], current: (typeof CURRENT)[number]) {
  const { storage, breakWrites } = memoryStorage()
  let n = 0
  const cooks = createCookStore(storage, () => `n${++n}`)
  const cook = (key: string, sent: boolean) => ({ key, result: 'fail' as const, reasons: ['taste' as const], note: '前のメモ', sent })
  if (state === 'sentFalse' || state === 'cookAndTips') cooks.put(OWNER, RID, { cook: cook('k1', false) }, NOW - 10)
  if (state === 'sentTrue' || state === 'sentTrueAndTips') cooks.put(OWNER, RID, { cook: cook('k1', true) }, NOW - 10)
  if (state === 'other') cooks.put(OWNER, RID, { cook: cook('k2', false) }, NOW - 10)
  if (state === 'tipsOnly' || state === 'cookAndTips' || state === 'sentTrueAndTips') cooks.put(OWNER, RID, { tip: { cookId: 5, body: '前のコツ' } }, NOW - 10)
  if (current !== 'none') cooks.adoptKey(OWNER, RID, current)
  return { storage, cooks, breakWrites }
}

// 置き場をそのまま当てはめる口（依頼書を、置き場をつないだ書き手で実行する。受付の守りはここでは見ない＝この表は計画の当てはめだけを見る）
const runnerOf = (cooks: ReturnType<typeof createCookStore>): CookRunner => ({
  cook: cooks,
  run: (o) => applyOp(o, { cook: cooks } as unknown as StashWriter),
})

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null))

describe('applyCookPlan の全組み合わせ（本物の預かりの置き場で）', () => {
  it('どのマスでも不変条件を守る。どの不変条件も、1 つ以上のマスで本当に効いている', () => {
    const failures: string[] = []
    const hits = {
      other: 0, // 別の札の預かりに触らない
      tips: 0, // 前にコツがあるマスで、コツが変わらない
      dropPending: 0, // 同じ札の外し
      markSent: 0, // 同じ札の「送った」
      sentKept: 0, // 「送った」を「送っていない」に戻さない
      noKey: 0, // 札がないときは書かない
      heldDrop: 0, // heldKey が外れた
      heldTake: 0, // heldKey を持ち直した
      from: 0, // 入力元と中身
      one: 0, // 預かりは 1 件まで（書ける置き場のマス）
      keyDrop: 0, // 札を捨てたあと、いまの札が変わる
      keyKeep: 0, // 札を捨てないとき、いまの札が変わらない
      keyNew: 0, // いまの札で書くとき（new・current）、捨てたあとなら新しい札・捨てないならいまの札
      keyNext: 0, // いまの札がなかったとき、書いた札が次の押下のいまの札になる
      storedFalse: 0, // 書けない置き場で、書こうとしたら stored が false
      storedTrue: 0, // 書ける置き場で、書こうとしたら stored が true
      savedAtNew: 0, // 新しく書いた預かりの時刻は「いま」
      savedAtKept: 0, // 「送った」を保ったまま書き直した預かりの時刻は、元のまま
    }
    let cells = 0
    for (const plan of PLANS)
      for (const state of STORES)
        for (const held of HELD)
          for (const eventKey of EVENT)
            for (const current of CURRENT)
              for (const writable of WRITABLE) {
              cells++
              const { storage, cooks, breakWrites } = setup(state, current)
              const pre: PendingCook | null = clone(cooks.get(OWNER, RID))
              // 書けない置き場は、状態を作ったあとで書けなくする（作る前は書けていた預かりが、書けなくなった）
              if (!writable) breakWrites()
              const name = `${JSON.stringify(plan)} 預かり=${state} held=${held} event=${eventKey} current=${current} 書ける=${writable}`
              const r = applyCookPlan(runnerOf(cooks), plan, { owner: OWNER, rid: RID, eventKey, heldKey: held, reasons: ['moisture'], note: '新しいメモ', now: NOW })
              const post: PendingCook | null = clone(cooks.get(OWNER, RID))
              const fail = (why: string) => failures.length < 12 && failures.push(`${why}｜${name}`)

              // I1 コツには、どの計画も触らない（この部品は記録の計画だけを当てはめる）
              if (JSON.stringify(post?.tips ?? null) !== JSON.stringify(pre?.tips ?? null)) fail('コツが変わった')
              else if (pre?.tips) hits.tips++

              // I2 預かりは 1 件まで（「人:レシピ」の欄 1 つ）。書けない置き場では、sessionStorage は元のまま（新しい中身はメモリ）なので見ない
              if (writable) {
                const raw = storage.getItem(PENDING_COOK_KEY)
                const slots = raw ? Object.keys(JSON.parse(raw)).length : 0
                if (slots > 1) fail(`預かりが ${slots} 件`)
                else hits.one++
              }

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
              // I8 stored：書こうとしたなら、置き場に書けたかのとおり（書けないとき false ＝「入力を預かれませんでした」の一言を出す元）。書かないなら true
              if (attempts) {
                if (r.stored !== writable) fail(`stored が、書けるか（${writable}）と合わない（${r.stored}）`)
                else if (writable) hits.storedTrue++
                else hits.storedFalse++
              } else if (r.stored !== true) fail('書かないのに stored が true でない')

              // I3 heldKey：外す・持ち直す
              const expectHeld = attempts && plan.holdKey ? (r.attempted ? post?.cook?.key ?? null : null) : heldAfterDrop
              if (attempts && plan.holdKey) {
                // 持ち直す札は、書いた札（new・current なら置き場が決めた札）
                if (r.heldKey === null || r.heldKey !== post?.cook?.key) fail(`heldKey が書いた札と合わない（${r.heldKey} と ${post?.cook?.key}）`)
              } else if (r.heldKey !== expectHeld) fail(`heldKey がちがう（${r.heldKey}）`)
              if (dropsHeld) hits.heldDrop++
              if (attempts && plan.holdKey) hits.heldTake++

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
                  // 「送っていない」から「送った」になった預かりは、送った時刻から期限を数える（savedAt が「いま」）
                  if (post?.cook?.sent !== true || post.cook.note !== pre.cook.note) fail('「送った」にならない・中身が変わった')
                  else if (post.savedAt !== NOW) fail(`「送った」にしたのに、期限を数え始める時刻が「いま」でない（${post.savedAt}）`)
                  else hits.markSent++
                }
                if (plan.put === null && eventKey === null && JSON.stringify(post) !== JSON.stringify(pre)) fail('出来事の札がないのに預かりが変わった')
              } else {
                // I5 書く計画：札・入力元・中身
                const c = post?.cook
                if (!c) fail('書いたのに預かりがない')
                else {
                  if (target !== 'ANY' && c.key !== target) fail(`書いた札がちがう（${c.key}）`)
                  // I5b 札が new・current（いまの札で書く）のとき：札を捨てる計画（出来事の札がいまの札と同じ）なら、捨てたあとの新しい札で書く。
                  // 捨てないなら、いまの札のまま書く。「書く前に捨てる」順番を縛る（捨てる前に書くと、捨てたはずの札で書いてしまう）
                  if (target === 'ANY' && current !== 'none') {
                    const droppedNow = plan.dropKey && eventKey === current
                    if (droppedNow ? c.key === current : c.key !== current) fail(`書いた札がいまの札と合わない（${droppedNow ? '捨てたのに同じ札' : '捨てないのに別の札'}：${c.key}）`)
                    else hits.keyNew++
                  }
                  // いまの札がなかったとき（current='none'）に new・current で書いた札は、次の押下のいまの札になる（置き場が札を採用する）。
                  // 採用しないと、次の押下が別の札になり、同じ記録を 2 件作ってしまう
                  if (target === 'ANY' && current === 'none') {
                    if (cooks.keyFor(OWNER, RID) !== c.key) fail(`書いた札が、次の押下のいまの札と同じでない（${c.key}）`)
                    else hits.keyNext++
                  }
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
                  // I9 期限を数え始める時刻（savedAt）：同じ札を「送った」のまま書き直したときだけ元のまま。それ以外（新しい札・別の札・
                  // 「送っていない」から「送った」になった）は「いま」。外す・送ったにする計画を先に当てたあとの預かりと比べる
                  const sentNow = before && eventKey !== null && plan.markSent && !plan.dropPending && pre?.cook?.key === eventKey && !pre.cook.sent
                  const beforeSaved = sentNow ? NOW : pre?.savedAt
                  const keepsTime = before?.key === c.key && !(c.sent && !before.sent)
                  const expectSaved = keepsTime ? beforeSaved : NOW
                  if (post?.savedAt !== expectSaved) fail(`savedAt がちがう（期待 ${expectSaved}、実際 ${post?.savedAt}）`)
                  else if (keepsTime) hits.savedAtKept++
                  else hits.savedAtNew++
                }
                // I7 別の札の預かりは、書く計画では置きかわる（1 件のまま）。コツは I1 が見る
                if (pre?.cook && pre.cook.key !== target && target !== 'ANY' && post?.cook?.key === pre.cook.key) fail('別の札のまま残った（置きかわるはず）')
              }
              // 札がない（event なのに eventKey が null）ときは、何も書かない
              if (plan.put !== null && plan.put.key === 'event' && eventKey === null) {
                if (r.attempted || JSON.stringify(post) !== JSON.stringify(pre)) fail('出来事の札がないのに書いた')
                else hits.noKey++
              }
              // I10 札（いまの番号札）：捨てる計画で出来事の札と同じなら、いまの札が変わる（次の押下は別の記録）。そうでなければ変わらない。
              // 捨て忘れると、次の押下が同じ札になり、本当にもう 1 回作った記録が 1 件に潰れる
              if (current !== 'none') {
                const keyAfter = cooks.keyFor(OWNER, RID)
                const dropped = plan.dropKey && eventKey === current
                if (dropped ? keyAfter === current : keyAfter !== current) fail(`いまの札が、${dropped ? '捨てたのに変わらない' : '捨てないのに変わった'}（${keyAfter}）`)
                else if (dropped) hits.keyDrop++
                else hits.keyKeep++
              }
            }
    expect(failures, '破った不変条件（最初の 12 件）').toEqual([])
    expect(cells, '全マスの数').toBe(PLANS.length * STORES.length * HELD.length * EVENT.length * CURRENT.length * WRITABLE.length)
    expect(cells, '全マスの数（528 × 7 × 4 × 3 × 3 × 2）').toBe(528 * 7 * 4 * 3 * 3 * 2)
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
