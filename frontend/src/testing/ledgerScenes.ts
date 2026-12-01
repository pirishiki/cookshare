// 変わったものの台帳（docs/change-ledger.md）の画面のテストの道具。
// hold は「放した時点でサーバーが読む」ので、「サーバーは先に読み、返事だけ遅れて届く」形を作れない。そこで差しこみ口（intercept）で作る。
//   lateReply：サーバーはすぐ処理し（その時点の中身で返事を作る）、画面に届けるのは deliver() のあと
//   controlledWrite：変える道を、finish(結果) を呼ぶまで止め、そのとき決めた結果で返す（成功・返事だけ消えた・通信切れ・400）
import type { FakeApi, Matcher } from './fakeApi'
import { json, networkError } from './fakeApi'

/** 変える道の結果。ok＝成功・lost＝サーバーは済ませたが返事が消えた・down＝届いていない（通信切れ）・bad＝400（確かな失敗） */
export type WriteOutcome = 'ok' | 'lost' | 'down' | 'bad'
export const WRITE_OUTCOMES: readonly WriteOutcome[] = ['ok', 'lost', 'down', 'bad']
/** サーバーに変更が残る結果か */
export const savedBy = (o: WriteOutcome) => o === 'ok' || o === 'lost'
/** 台帳の合図が出る結果か（成功・結果が分からない。docs/change-ledger.md の 5.1 節） */
export const signalsBy = (o: WriteOutcome) => o !== 'bad'

function gate() {
  let open!: () => void
  const p = new Promise<void>((r) => (open = r))
  return { p, open }
}

/** 1 回だけ：サーバーはすぐ読み、返事は deliver() まで届けない。arrived は、要求が届いたか */
export function lateReply(api: FakeApi, match: Matcher) {
  const g = gate()
  let arrived = false
  api.intercept(
    match,
    async (_req, next) => {
      arrived = true
      const res = await next() // サーバーはここで読む（いまの中身で返事を作る）
      await g.p
      return res
    },
    { times: 1 },
  )
  return {
    get arrived() {
      return arrived
    },
    deliver: () => g.open(),
  }
}

/** 1 回だけ：finish(結果) まで止め、その結果で返す。arrived は、要求が届いたか */
export function controlledWrite(api: FakeApi, match: Matcher) {
  const g = gate()
  let mode: WriteOutcome = 'ok'
  let arrived = false
  api.intercept(
    match,
    async (_req, next) => {
      arrived = true
      await g.p
      if (mode === 'ok') return next()
      if (mode === 'lost') {
        await next() // サーバーは済ませた
        networkError() // 返事だけ消えた
      }
      if (mode === 'down') networkError()
      return json(400, { code: 'invalid_input', detail: '入力を確かめてください' })
    },
    { times: 1 },
  )
  return {
    get arrived() {
      return arrived
    },
    finish(m: WriteOutcome) {
      mode = m
      g.open()
    },
  }
}
