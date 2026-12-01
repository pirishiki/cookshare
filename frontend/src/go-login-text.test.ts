// 札切れでログイン画面へ移るときの一言（goLogin に渡す一言）。4-1 の画面の小さい C-F8（2026-12-02）：
// 前は写真の札切れ（PU11）が goLogin のあとに、ふつうの一言「もう一度ログインしてください」を出し手なしで外し（flash.hide）、
// 写真の一言を出していた。同じ文言は、ほかの出来事（先に札切れになった別の操作など）も出すので、その一言まで消えた（チェックリスト C5）。
// 直し：goLogin に出す一言を渡す（外してから出し直さない）。flash.hide は出し手（owner）を必ず渡す（型で止める）。
// 決まりの本体は docs/screen-design.md の 2.2 節（お知らせの帯）
import { describe, expect, it } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createCookShare } from './createCookShare'
import { COOKSHARE } from './context'
import type { CookShare } from './context'
import { MemoryStorage } from './testing/harness'
import { createFakeApi } from './testing/fakeApi'
import { PHOTO_PUT_LOGIN } from './photo'

const GENERIC = 'もう一度ログインしてください'
const SWITCHED = 'ログインが切りかわったため、操作は送られませんでした。もう一度お試しください'

async function boot() {
  const api = createFakeApi()
  const { app, router } = createCookShare({
    fetch: api.fetch,
    localStorage: new MemoryStorage(),
    sessionStorage: new MemoryStorage(),
    history: createMemoryHistory(),
    randomId: () => 'r',
    now: () => 1_000,
  })
  await router.push('/')
  const cs = (app as any)._context.provides[COOKSHARE as any] as CookShare
  return { api, cs }
}
const texts = (cs: CookShare) => cs.flash.state.items.map((i) => i.text)

describe('goLogin に渡す一言（C-F8）', () => {
  it('一言を渡すと、ふつうの一言の代わりにその一言だけを出す', async () => {
    const { cs } = await boot()
    await cs.goLogin(PHOTO_PUT_LOGIN)
    expect(texts(cs)).toEqual([PHOTO_PUT_LOGIN])
  })
  it('渡さないときは、今までどおりふつうの一言', async () => {
    const { cs } = await boot()
    await cs.goLogin()
    expect(texts(cs)).toEqual([GENERIC])
  })
  it('先に別の操作が札切れで移っている途中：先の一言を外さず、渡した一言を足す', async () => {
    const { cs } = await boot()
    const first = cs.goLogin()
    const second = cs.goLogin(PHOTO_PUT_LOGIN)
    await Promise.all([first, second])
    expect(texts(cs).sort()).toEqual([GENERIC, PHOTO_PUT_LOGIN].sort())
  })
  it('別の人がログインしていた：切りかわった一言だけ（写真の「もう一度ログイン…」は出さない）', async () => {
    const { api, cs } = await boot()
    const u = api.seedUser()
    await cs.session.login(u.email, u.password)
    await cs.goLogin(PHOTO_PUT_LOGIN)
    expect(texts(cs)).toEqual([SWITCHED])
  })
})
