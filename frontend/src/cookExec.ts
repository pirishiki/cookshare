// 作ってみた（3-1）の記録の「計画」（cookPlan.ts の CookPlan）を、預かりの置き場（cookStore）に当てはめる部分。
// 以前は CookSection.vue の runCook の中にあって、画面を作らないとテストできなかった。取り出したので、
// 本物の置き場（createCookStore）で、あらゆる計画 × 預かりの状態 × 札の持ち方に、不変条件を当てて確かめられる
// （frontend/src/cooks-exec-matrix.test.ts）。ここは画面の旗（heldKey・フォームの値）を受け取って返すだけで、画面には触らない。
// 一言の出し方（reportNotStored）と、開き直させる印（reopen）は、画面の側（CookSection.vue）が、この結果を見てやる。
import type { CookPlan } from './cookPlan'
import type { CookReason, PendingCookSend } from './cookStore'
import type { ScreenStash } from './stash'
import { op } from './stashOps'

/** 当てはめに要る画面の口（依頼書を出す run と、札の読み・捨て〔メモリの印〕だけ） */
export type CookRunner = { run: ScreenStash['run']; cook: Pick<ScreenStash['cook'], 'dropKey' | 'keyFor'> }

export type ApplyCookArgs = {
  owner: number
  rid: number
  /** 出来事の札（送った札。なければ null） */
  eventKey: string | null
  /** この画面が預けた・戻した札 */
  heldKey: string | null
  /** いまの 😅 のフォームの理由・メモ（put.from が form のときに預ける） */
  reasons: readonly CookReason[]
  note: string
  now: number
}
export type ApplyCookResult = {
  /** 実行後の heldKey */
  heldKey: string | null
  /** 預かりに書けたか（書こうとしなかったときは true） */
  stored: boolean
  /** 預かりを書こうとしたか（false なら、書けたかの一言は出さない） */
  attempted: boolean
}

/** 記録の計画を、預かりの置き場に当てはめる。順番：札を捨てる → 預かりを外す・送ったにする → heldKey を外す → 預ける */
export function applyCookPlan(st: CookRunner, p: CookPlan, a: ApplyCookArgs): ApplyCookResult {
  let heldKey = a.heldKey
  if (a.eventKey !== null) {
    if (p.dropKey) st.cook.dropKey(a.owner, a.rid, a.eventKey)
    if (p.dropPending) st.run(op.cookDropPending(a.owner, a.rid, a.eventKey, a.now))
    if (p.markSent) st.run(op.cookMarkSent(a.owner, a.rid, a.eventKey, a.now))
    if ((p.dropKey || p.dropPending) && heldKey === a.eventKey) heldKey = null
  }
  let stored = true
  let attempted = false
  if (p.put) {
    // 札：event＝送った札／held＝この画面が預けた札／new・current＝いまの札（dropKey のあとなら新しい札）
    const key = p.put.key === 'event' ? a.eventKey : p.put.key === 'held' ? heldKey : st.cook.keyFor(a.owner, a.rid)
    if (key !== null) {
      const entry: PendingCookSend =
        p.put.from === 'form'
          ? { key, result: 'fail', reasons: [...a.reasons], note: a.note, sent: p.put.sent }
          : { key, result: 'good', reasons: [], note: '', sent: p.put.sent }
      stored = st.run(op.cookPut(a.owner, a.rid, { cook: entry }, a.now, { exactSent: p.put.exact }))
      if (p.holdKey) heldKey = key
      attempted = true
    }
  }
  return { heldKey, stored, attempted }
}
