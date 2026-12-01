// リベンジ版の入口（3-3 ②-2）の偽のサーバーの仕込み。fakeApi.ts は触らず、ここに足す。
// 偽のサーバーは `revengeOf` を検査しない（記録・親の一致の確認はサーバーの計算。返事はテストが仕込む＝frontend-test-contract.md 8 節と同じ）。
import { isCreateCall, json, MSG, type FakeApi } from './fakeApi'
import { SERVER } from './revengeEntryScenes'

/**
 * 次の POST /api/recipes を止めておき、あとで好きな返事で返す（送っている間に離れる場面用）。
 * status＝200 を渡すと、release() の返事（ふつうの処理）の 201 を 200 に差しかえる（同じ番号札の 2 回目の返事の形）
 */
export function holdCreate(api: FakeApi, opts: { status?: 200 | 201 } = {}) {
  type W = { run: () => void; respond: (status: number, body?: unknown) => void; fail: () => void }
  const waiting: W[] = []
  api.intercept(
    isCreateCall,
    (_req, next) =>
      new Promise<Response | undefined>((resolve, reject) => {
        waiting.push({
          run: () =>
            next().then(async (res) => {
              if (opts.status === 200 && res.status === 201) resolve(json(200, await res.clone().json()))
              else resolve(res)
            }, reject),
          respond: (status, body) => resolve(json(status, body)),
          fail: () => reject(new TypeError('Failed to fetch')),
        })
      }),
    { times: 1 },
  )
  return {
    get pending() {
      return waiting.length
    },
    /** ふつうに処理して返す */
    release() {
      waiting.shift()?.run()
    },
    /** 決めた返事を返す（サーバーの状態は変えない） */
    respond(status: number, body?: unknown) {
      waiting.shift()?.respond(status, body)
    },
    /** 通信切れで失敗させる */
    fail() {
      waiting.shift()?.fail()
    },
  }
}

/** 400 `fields.revengeOf`（記録がこのレシピのものでない。api-design-stage3.md の 3 節「`revengeOf` の入力の決まり」の文言） */
export const replyRevenge400 = (api: FakeApi) => api.replyCreate(400, 'invalid', MSG.invalid, { revengeOf: SERVER.revOtherRecipe })
/** 404 `fields.revengeOf`（自分の失敗の記録でない・消えた。他人の記録の存在を教えない） */
export const replyRevenge404 = (api: FakeApi) => api.replyCreate(404, 'not_found', MSG.notFound, { revengeOf: SERVER.revNotMine })
/** 400 `fields.revengeOf` の返事の本文（止めた要求に gate.respond で返す用） */
export const revenge400Body = () => ({ code: 'invalid', detail: MSG.invalid, fields: { revengeOf: SERVER.revOtherRecipe } })
