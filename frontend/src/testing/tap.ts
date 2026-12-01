// 要求を 1 つずつ止めて、好きな順で返す部品（3-6 の数の読み直しの届く順の表・follow-count-matrix.test.ts が使う）。画面に依存しない（fakeApi-follow.test.ts が確かめる）。
// api.hold は「先頭から」か「いちばん最後」しか返せない。届く順を並びで決める表は、どの要求を先に返すかを要求ごとに決めたいので、要求ごとに返せる形にする（返す前の要求だけを pending に数える）。
import { json, type FakeApi, type FakeRequest, type Matcher } from './fakeApi'

export type TapEntry = {
  req: FakeRequest
  settled: boolean
  /** ふつうに処理して返す。map があれば、返事の JSON を差しかえる */
  release(map?: (body: any) => any): void
  /** 通信切れで失敗させる */
  fail(): void
  /** 決めた返事を返す（サーバーの状態は変えない） */
  respond(status: number, body?: unknown): void
}
export function tap(api: FakeApi, match: Matcher) {
  const all: TapEntry[] = []
  api.intercept(
    match,
    (req, next) =>
      new Promise<Response | undefined>((resolve, reject) => {
        const e: TapEntry = {
          req,
          settled: false,
          release: (map) => {
            e.settled = true
            if (!map) return resolve(undefined)
            next().then(async (res) => {
              const body = await res.clone().json()
              resolve(json(res.status, map(body) ?? body))
            }, reject)
          },
          fail: () => {
            e.settled = true
            reject(new TypeError('Failed to fetch'))
          },
          respond: (status, body) => {
            e.settled = true
            resolve(json(status, body))
          },
        }
        all.push(e)
      }),
    { times: Infinity },
  )
  return { all, pending: () => all.filter((e) => !e.settled) }
}
