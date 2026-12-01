// PR②（一覧・詳細・削除）のレビュー（Opus）で見つかった不具合を、落ちるテストにしたもの
// （review-findings/cookshare.md の「4 回目：PR②」の #1〜#5）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, squash, type Ctx } from './testing/harness'
import { createFakeApi, json, MSG, type FakeRequest } from './testing/fakeApi'

const isDelete = (r: FakeRequest) => r.method === 'DELETE' && /^\/api\/recipes\/\d+$/.test(r.path)
const isListGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/recipes'
const isHeadGet = (r: FakeRequest) => isListGet(r) && r.query.before === undefined
const FRAME = 'このレシピを削除しますか？'
const titles = (ctx: Ctx) => Array.from(ctx.container.querySelectorAll('.card-title')).map((e) => squash(e.textContent ?? ''))

function frameDelete(ctx: Ctx) {
  const frame = ctx.box(FRAME)!
  return Array.from(frame.querySelectorAll('button')).find((b) => squash(b.textContent ?? '') === '削除する') as HTMLElement
}

describe('#1: 削除を送っている間に別の画面へ移ったとき', () => {
  function two() {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: 'レシピA' })
    const b = api.seedRecipe({ author: me, title: 'レシピB' })
    return { api, me, a, b }
  }

  it('成功の返事が来ても、いま開いている別の画面から一覧へ引き戻さない。「削除しました」は出す', async () => {
    const { api, me, a } = two()
    const ctx = await mountAt(`/recipes/${a.id}`, { api, user: me })
    await ctx.press('削除する')
    const gate = api.hold(isDelete)
    await ctx.press(frameDelete(ctx))
    await ctx.router.push('/recipes/new') // 送っている間に別の画面へ
    await settle()
    gate.release()
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has('削除しました')).toBe(true)
  })

  it('一覧へ移っていたら、消したレシピは一覧に残らない（一覧を読み直す）', async () => {
    const { api, me, a } = two()
    const ctx = await mountAt(`/recipes/${a.id}`, { api, user: me })
    await ctx.press('削除する')
    const gate = api.hold(isDelete)
    await ctx.press(frameDelete(ctx))
    await ctx.press(/一覧へ/) // 一覧の GET が先に処理される
    expect(titles(ctx)).toContain('レシピA')
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(titles(ctx)).not.toContain('レシピA')
  })

  it('失敗（500）の返事が来ても、別のレシピの画面に失敗の帯や「削除しています…」を出さない', async () => {
    const { api, me, a, b } = two()
    const ctx = await mountAt(`/recipes/${a.id}`, { api, user: me })
    await ctx.press('削除する')
    const gate = api.hold(isDelete)
    await ctx.press(frameDelete(ctx))
    await ctx.router.push(`/recipes/${b.id}`)
    await settle(6)
    gate.respond(500, { code: 'server_error', detail: MSG.server })
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${b.id}`)
    expect(ctx.has('削除できませんでした')).toBe(false)
    expect(ctx.has('削除しています…')).toBe(false)
    // b の「削除する」は、ふつうに押せる
    await ctx.press('削除する')
    expect(ctx.has(FRAME)).toBe(true)
  })
})

describe('#2: 説明と手順の改行が詳細の画面で消えない', () => {
  it('説明と手順に入れた改行は、表示でも改行のまま（white-space: pre-wrap）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '改行', description: '一行目\n二行目', steps: ['切る\nそのあと洗う'] })
    const ctx = await mountAt(`/recipes/${r.id}`, { api })
    const ws = (text: string) => getComputedStyle(ctx.containing(text)[0]).whiteSpace
    expect(ws('一行目')).toBe('pre-wrap')
    expect(ws('そのあと洗う')).toBe('pre-wrap')
  })
})

describe('#3: 「先頭から読み直す」が失敗しても、出ている一覧は消えない', () => {
  it('読み進めた一覧が残り、赤の帯と「もう一度読み込む」が出る。押すと読み直せる', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(25, me)
    const ctx = await mountAt('/?sort=updated', { api })
    api.editBehindTheScenes(2)
    await ctx.press('さらに読み込む')
    expect(ctx.has('更新があります。先頭から読み直す')).toBe(true)
    api.networkDown(isHeadGet)
    await ctx.press(/先頭から読み直す/)
    // 更新順の読み進めでは、編集されて先頭へ動いた 1 件（レシピ02）は続きに出ない（設計書 3 節）ので 24 件。それが消えない
    expect(titles(ctx)).toHaveLength(24)
    expect(ctx.has('読み込めませんでした')).toBe(true)
    await ctx.press('もう一度読み込む')
    expect(titles(ctx)[0]).toBe('レシピ02')
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })
})

describe('#4: 前の「さらに読み込む」の先頭の取り直しが、新しい結果を上書きしない', () => {
  it('1 回目の取り直しの失敗があとから届いても、新しい取り直しが成功していれば赤の帯は出ない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(45, me)
    const ctx = await mountAt('/?sort=updated', { api })
    const g1 = api.hold(isHeadGet, { times: 1 })
    await ctx.press('さらに読み込む') // 1 回目：続きは届いたが、取り直しは止まったまま
    const g2 = api.hold(isHeadGet, { times: 1 })
    await ctx.press('さらに読み込む') // 2 回目
    g2.release() // 2 回目の取り直しが先に成功
    await settle(4)
    g1.fail() // 1 回目の取り直しが、あとから失敗
    await settle(6)
    expect(ctx.has('更新を確かめられませんでした')).toBe(false)
  })
})

describe('#5: 同じ秒の中での変化', () => {
  it('続きに同じレシピが同じ updatedAt で出たら、あとから来たほう（新しい内容）を残す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const rs = api.seedMany(25, me)
    const ctx = await mountAt('/', { api })
    api.intercept(
      isListGet,
      async (req, next) => {
        const data: any = await (await next()).json()
        if (req.query.before !== undefined) {
          data.items.unshift({ id: rs[24].id, title: 'レシピ25（直した）', authorDisplayName: 'みどり', ingredientCount: 1, createdAt: rs[24].createdAt, updatedAt: rs[24].updatedAt })
        }
        return json(200, data)
      },
      { times: 1 },
    )
    await ctx.press('さらに読み込む')
    expect(titles(ctx)).toContain('レシピ25（直した）')
    expect(titles(ctx)).not.toContain('レシピ25')
  })

  it('先頭の取り直しで、updatedAt は同じでもタイトルが変わっていたら「更新があります」を出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(25, me)
    const ctx = await mountAt('/?sort=updated', { api })
    api.intercept(
      isHeadGet,
      async (_req, next) => {
        const data: any = await (await next()).json()
        data.items[0].title = 'レシピ25（同じ秒に直した）'
        return json(200, data)
      },
      { times: 1 },
    )
    await ctx.press('さらに読み込む')
    expect(ctx.has('更新があります。先頭から読み直す')).toBe(true)
  })
})

// ---- 再レビュー（Sonnet）の指摘（#R1〜#R7）----
import { createMemoryHistory, createRouter } from 'vue-router'
import { createFlash } from './flash'

describe('#R1: 古い取り直しでも「変わった」は捨てない', () => {
  it('1 回目の取り直しの返事が「変わっていた」なら、2 回目の続きが失敗しても「更新があります」が出る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(45, me)
    const ctx = await mountAt('/?sort=updated', { api })
    const g1 = api.hold(isHeadGet, { times: 1 })
    await ctx.press('さらに読み込む') // 1 回目：続きは届き、取り直しは止まったまま
    api.editBehindTheScenes(2)
    api.replyError((r) => isListGet(r) && r.query.before !== undefined, 500, 'server_error', MSG.server)
    await ctx.press('さらに読み込む') // 2 回目：続きが失敗
    g1.release() // 1 回目の取り直しの返事（変わっている）があとから届く
    await settle(6)
    expect(ctx.has('更新があります。先頭から読み直す')).toBe(true)
  })
})

describe('#R3: 削除を送っている間に同じレシピを開き直したとき', () => {
  it('削除が成功したら、開き直した画面は「見つかりませんでした」になる（消えたレシピを出したままにしない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: 'レシピA' })
    const ctx = await mountAt(`/recipes/${a.id}`, { api, user: me })
    await ctx.press('削除する')
    const gate = api.hold(isDelete)
    await ctx.press(frameDelete(ctx))
    await ctx.router.push('/')
    await settle()
    await ctx.router.push(`/recipes/${a.id}`) // 同じレシピを開き直す（返事はまだ）
    await settle()
    gate.release()
    await settle(8)
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
  })
})

describe('#R5: 別の画面にいるとき、403 は「削除できません」', () => {
  it('何度やっても失敗する 403 に「もう一度お試しください」を出さない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: 'レシピA' })
    const ctx = await mountAt(`/recipes/${a.id}`, { api, user: me })
    await ctx.press('削除する')
    const gate = api.hold(isDelete)
    await ctx.press(frameDelete(ctx))
    await ctx.router.push('/')
    await settle()
    gate.respond(403, { code: 'forbidden', detail: MSG.forbidden })
    await settle(6)
    expect(ctx.has('「レシピA」は削除できません')).toBe(true)
    expect(ctx.has('もう一度お試しください')).toBe(false)
  })
})

describe('#R6: お知らせは複数持てる（別の画面の知らせが上書きしない）', () => {
  it('移動先に出したい知らせと、いま出す知らせを両方持つ。数えは別々', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }, { path: '/a', component: {} }, { path: '/b', component: {} }] })
    await router.push('/')
    const f = createFlash(router)
    f.show('移動先に出す', 'notice', { navigating: true })
    f.show('いまの画面に出す', 'error')
    const texts = () => f.state.items.map((i) => i.text)
    expect(texts()).toEqual(['移動先に出す', 'いまの画面に出す'])
    await router.push('/a')
    expect(texts()).toEqual(['移動先に出す']) // いまの画面の分は、移動で消える
    await router.push('/b')
    expect(texts()).toEqual([])
  })
  it('同じ文は 1 つにまとめる（同じ知らせが重ならない）', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }] })
    await router.push('/')
    const f = createFlash(router)
    f.show('同じ', 'notice')
    f.show('同じ', 'notice')
    expect(f.state.items).toHaveLength(1)
  })
})

describe('#R7（再々レビューで見直し）: 「もう一度読み込む」が 2 つ出たとき、それぞれが自分の読み込みをやり直す', () => {
  it('下のボタンは続きを読み直す。続きが読めても、先頭の読み直しの失敗の帯は（まだ古い一覧が出ているので）残る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(45, me)
    const ctx = await mountAt('/?sort=updated', { api })
    api.editBehindTheScenes(2)
    await ctx.press('さらに読み込む')
    api.networkDown(isHeadGet, { times: 1 })
    await ctx.press(/先頭から読み直す/) // 先頭の読み直しが失敗 → 帯（上）
    const before = titles(ctx).length
    expect(ctx.has('読み込めませんでした')).toBe(true)
    await ctx.press('さらに読み込む') // 続きは成功する
    expect(titles(ctx).length).toBeGreaterThan(before)
    // 古い一覧が出たまま知らせがなくなる、ということがない（先頭の読み直しに成功するまで帯は残る）
    expect(ctx.has('読み込めませんでした')).toBe(true)
    await ctx.press('もう一度読み込む') // 上の帯のボタン：先頭の読み直し（今度は成功）
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })
})

// ---- 再々レビュー（Sonnet・2 回目の直しの差分）の指摘（#RR1〜#RR5）----
describe('#RR1: 同じ文を出し直しても、残り回数は大きいほうを残す', () => {
  it('移動先に出す知らせを、同じ文でいまの画面用に出し直しても、移動先で消えない', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }, { path: '/a', component: {} }] })
    await router.push('/')
    const f = createFlash(router)
    f.show('もう一度ログインしてください', 'notice', { navigating: true })
    f.show('もう一度ログインしてください', 'notice') // 同じ文を、移動しない形で出し直す
    await router.push('/a')
    expect(f.state.items.map((i) => i.text)).toEqual(['もう一度ログインしてください'])
  })
})

describe('#RR2: 上限を超えて捨てるとき、残す必要のある知らせを捨てない', () => {
  it('移動先に出す知らせ（別アカウントの知らせなど）と赤の失敗は、いまの画面だけの注意から先に捨てる', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }] })
    await router.push('/')
    const f = createFlash(router)
    f.show('別アカウントの知らせ', 'notice', { navigating: true, navs: 2 })
    f.show('失敗', 'error')
    f.show('注意その 1', 'notice')
    f.show('注意その 2', 'notice')
    // 赤は上限（3 件）に数えない（2026-12-02、4-1 の画面の小さい C-F9）。注意を 3 件目まで足すと、上限を超えて、いまの画面だけの注意の古いほうから捨てる
    f.show('注意その 3', 'notice')
    const texts = f.state.items.map((i) => i.text)
    expect(texts).toContain('別アカウントの知らせ')
    expect(texts).toContain('失敗')
    expect(texts, 'いまの画面だけの注意の、いちばん古いものを捨てる').not.toContain('注意その 1')
    expect(texts).toEqual(['別アカウントの知らせ', '失敗', '注意その 2', '注意その 3'])
  })
  // 4-1 の画面の小さい C-F9（2026-12-02）：送っている間に離れた先の「保存できなかった・保存できたか分からない」の一言は、その一言にしか
  // 結果が残らない（落ちると、操作が黙って使われなかったことになる）。赤（失敗）は上限で捨てない。赤でない結果の一言は keep で出す
  it('赤（失敗）は上限で捨てない：4 つ重なっても全部残る。注意は今までどおり上限の 3 件に数える', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }] })
    await router.push('/')
    const f = createFlash(router)
    for (let i = 1; i <= 4; i++) f.show(`「レシピ${i}」は保存できたか確かめられませんでした`, 'error')
    f.show('注意その 1', 'notice')
    f.show('注意その 2', 'notice')
    f.show('注意その 3', 'notice')
    f.show('注意その 4', 'notice')
    const texts = f.state.items.map((i) => i.text)
    for (let i = 1; i <= 4; i++) expect(texts, `赤 ${i}`).toContain(`「レシピ${i}」は保存できたか確かめられませんでした`)
    expect(texts.filter((t) => t.startsWith('注意')), '注意は上限の 3 件まで').toEqual(['注意その 2', '注意その 3', '注意その 4'])
  })
})

describe('#RR3: 読み込み中に、同じレシピの削除の合図が来たとき', () => {
  it('開き直しの読み込みが、削除の前の内容を返しても、消えたレシピを出さず「見つかりませんでした」にする', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: 'レシピA' })
    const ctx = await mountAt(`/recipes/${a.id}`, { api, user: me })
    await ctx.press('削除する')
    const del = api.hold(isDelete)
    await ctx.press(frameDelete(ctx))
    await ctx.router.push('/')
    await settle()
    const preDelete = await (await api.fetch(`/api/recipes/${a.id}`)).json() // 削除の前の内容
    const get = api.hold((r) => r.method === 'GET' && r.path === `/api/recipes/${a.id}`)
    await ctx.router.push(`/recipes/${a.id}`) // 開き直す：読み込み中（返事はまだ）
    await settle()
    del.release() // 削除が成功する（合図が届く）
    await settle(6)
    get.respond(200, preDelete) // 読み込みの返事が、削除の前の内容で届く
    await settle(8)
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
    expect(ctx.has('レシピA')).toBe(false)
  })
})

describe('#RR5: 続けて届いた 2 件の削除の合図を取りこぼさない', () => {
  it('2 つのレシピの削除が続けて成功しても、その両方を開き直していた画面が読み直す（合図は番号の一覧）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: 'レシピA' })
    const b = api.seedRecipe({ author: me, title: 'レシピB' })
    const ctx = await mountAt(`/recipes/${a.id}`, { api, user: me })
    await ctx.press('削除する')
    const g1 = api.hold(isDelete, { times: 1 })
    await ctx.press(frameDelete(ctx)) // a の削除を送る
    await ctx.router.push(`/recipes/${b.id}`)
    await settle()
    await ctx.press('削除する')
    const g2 = api.hold(isDelete, { times: 1 })
    await ctx.press(frameDelete(ctx)) // b の削除を送る
    await ctx.router.push(`/recipes/${a.id}`) // a を開き直す
    await settle()
    g1.release()
    g2.release() // 2 つの返事が続けて届く（b の合図が、a の合図のすぐあとに来る）
    await settle(8)
    expect(ctx.pathname()).toBe(`/recipes/${a.id}`)
    expect(ctx.has('このレシピは見つかりませんでした')).toBe(true)
  })
})
