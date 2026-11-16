// 詳細に足す入口の追加の場面：削除の確認の「N 件のアレンジが残ります」を枠を開くとき新しくする（FA11）、家系図の「🌱 アレンジ」の印（FA13）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, squash } from './testing/harness'
import { createFakeApi, MSG, famNode, familyBody, type FakeRequest, type FakeApi } from './testing/fakeApi'

const FRAME = 'このレシピを削除しますか？'
const line = (n: number) => `${n} 件のアレンジが残ります（家系図には「削除されたレシピ」と出ます）`
const isGetOf = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}`
const active = () => document.activeElement as HTMLElement | null

function world() {
  const api = createFakeApi()
  const me = api.seedUser()
  const root = api.seedRecipe({ author: me, title: '肉じゃが', arrange: { familySize: 4, familyAuthorCount: 2, childCount: 3 } })
  return { api, me, root }
}

describe('FA11: 削除の確認の枠を開くとき、アレンジの件数を静かに読み直す', () => {
  it('開いている間に別のタブでアレンジが増えていたら、枠の数が新しくなる（枠は開いたまま）', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 5 })
    await ctx.press('削除する')
    await settle(4)
    expect(ctx.has(FRAME)).toBe(true)
    expect(squash(ctx.box(FRAME)!.textContent ?? '')).toContain(squash(line(5)))
    expect(ctx.has(line(3))).toBe(false)
  })

  it('読み直しの間、枠は読み込んだ数ですぐ開いている。入力の印は枠の中のボタンのまま動かない', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 5 })
    const gate = api.hold(isGetOf(root.id))
    const opener = ctx.get('削除する')
    opener.focus()
    opener.click()
    await settle()
    expect(ctx.has(line(3))).toBe(true)
    const inFrame = active()
    expect(ctx.box(FRAME)!.contains(inFrame)).toBe(true)
    gate.release()
    await settle(6)
    expect(ctx.has(line(5))).toBe(true)
    expect(active()).toBe(inFrame)
  })

  it('数が 0 に減っていたら、1 行は消える', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 0 })
    await ctx.press('削除する')
    await settle(4)
    expect(ctx.has(FRAME)).toBe(true)
    expect(ctx.has('アレンジが残ります')).toBe(false)
  })

  it('返事が届く前に枠を閉じたら、何も起きない（枠は閉じたまま）', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 7 })
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    await ctx.press('やめる')
    gate.release()
    await settle(6)
    expect(ctx.has(FRAME)).toBe(false)
    expect(ctx.has('アレンジが残ります')).toBe(false)
  })

  it('返事が届く前に別のレシピへ移ったら、移った先に何も出さない', async () => {
    const { api, me, root } = world()
    const other = api.seedRecipe({ author: me, title: '卵焼き', arrange: {} })
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.setArrange(root.id, { childCount: 7 })
    const gate = api.hold(isGetOf(root.id))
    await ctx.press('削除する')
    await ctx.router.push(`/recipes/${other.id}`)
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.has('卵焼き')).toBe(true)
    expect(ctx.has('アレンジが残ります')).toBe(false)
    expect(ctx.has(FRAME)).toBe(false)
    await ctx.press('削除する') // 移った先で枠を開いても、前のレシピの数は出ない
    await settle(4)
    expect(ctx.has('アレンジが残ります')).toBe(false)
  })

  it('読み直しが 500：今の数のまま。枠は残り、失敗の帯も出さない', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.replyError(isGetOf(root.id), 500, 'server_error', MSG.server)
    await ctx.press('削除する')
    await settle(6)
    expect(ctx.has(FRAME)).toBe(true)
    expect(ctx.has(line(3))).toBe(true)
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(0)
  })

  it('読み直しが通信切れでも、同じ', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.networkDown(isGetOf(root.id))
    await ctx.press('削除する')
    await settle(6)
    expect(ctx.has(line(3))).toBe(true)
    expect(ctx.container.querySelectorAll('[role="alert"]')).toHaveLength(0)
  })
})

describe('FA13: 家系図の「🌱 アレンジ」の印（元以外の実在の節だけ）', () => {
  function family(api: FakeApi) {
    const me = api.users[0] ?? api.seedUser()
    const root = api.seedRecipe({ author: me, title: '元の肉じゃが' })
    const kid = api.seedRecipe({ author: me, title: '鶏肉の肉じゃが' })
    const nodes = [
      famNode({ id: root.id, title: '元の肉じゃが', generation: 0, childCount: 2 }),
      famNode({ id: kid.id, parentId: root.id, title: '鶏肉の肉じゃが', generation: 1 }),
      famNode({ id: 900, parentId: root.id, deleted: true, generation: 1 }), // 場所取り
    ]
    api.seedFamily(root.id, familyBody(nodes, { focusId: root.id }))
    return { root, kid }
  }

  it('元以外の実在の節には付く。元には付かず「（元）」のまま。場所取りには付かない', async () => {
    const api = createFakeApi()
    const { root, kid } = family(api)
    const ctx = await mountAt(`/recipes/${root.id}/family`, { api })
    const text = squash(ctx.text())
    expect(text.split('🌱アレンジ').length - 1).toBe(1)
    expect(text).toContain('🌱アレンジ鶏肉の肉じゃが')
    expect(text).not.toContain('🌱アレンジ元の肉じゃが')
    expect(text).toContain('（元）')
    expect(text).not.toContain('🌱アレンジ削除されたレシピ')
    expect(ctx.hrefOf(ctx.get(/鶏肉の肉じゃが/))).toBe(`/recipes/${kid.id}`)
  })
})
