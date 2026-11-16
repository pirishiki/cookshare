// 「もう一度読み込む」を続けて 2 回押しても、読み込みは 1 回だけ送る（詳細・編集・一覧。差分・家系図は diff.test.ts・family.test.ts）
import { describe, it, expect } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { createFakeApi, type FakeRequest } from './testing/fakeApi'

const isRecipeGet = (r: FakeRequest) => r.method === 'GET' && /^\/api\/recipes\/\d+$/.test(r.path)
const isListGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/recipes'

describe('「もう一度読み込む」の 2 回押し', () => {
  it('詳細：読み込みは 1 回だけ送る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '卵焼き', steps: ['焼く'] })
    api.networkDown(isRecipeGet)
    const ctx = await mountAt(`/recipes/${r.id}`, { api })
    const gate = api.hold(isRecipeGet)
    const retry = ctx.get('もう一度読み込む')
    retry.click()
    retry.click()
    await settle(6)
    expect(api.callsTo(isRecipeGet)).toHaveLength(2) // 最初の 1 回＋読み直し 1 回
    gate.releaseAll()
    await settle(6)
    expect(ctx.has('焼く')).toBe(true)
  })

  it('編集：読み込みは 1 回だけ送る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '卵焼き', steps: ['焼く'] })
    api.networkDown(isRecipeGet)
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    const gate = api.hold(isRecipeGet)
    const retry = ctx.get('もう一度読み込む')
    retry.click()
    retry.click()
    await settle(6)
    expect(api.callsTo(isRecipeGet)).toHaveLength(2)
    gate.releaseAll()
    await settle(6)
    expect(ctx.field('タイトル').value).toBe('卵焼き')
  })

  it('一覧：読み込みは 1 回だけ送る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedRecipe({ author: me, title: '卵焼き' })
    api.networkDown(isListGet)
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isListGet)
    const retry = ctx.get('もう一度読み込む')
    retry.click()
    retry.click()
    await settle(6)
    expect(api.callsTo(isListGet)).toHaveLength(2)
    gate.releaseAll()
    await settle(6)
    expect(ctx.has('卵焼き')).toBe(true)
  })
})
