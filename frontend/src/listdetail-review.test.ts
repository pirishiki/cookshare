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
