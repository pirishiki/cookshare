// 投稿・編集（PR③）で、実装のときに決めたこと・まれでも起きると困る場面のテスト。
// ①編集画面も削除の合図（cs.gone）を見る ②/recipes/abc/edit も「見つかりませんでした」
// ③預かった入力を戻すときも、預けた人とログイン中の人を比べる ④お知らせを並べても崩れない
// ⑤sessionStorage に書けなくても入力を黙って捨てない ⑥送っている間に離れたときの結果の知らせ
import { describe, it, expect } from 'vitest'
import { mountAt, settle, MemoryStorage } from './testing/harness'
import { createFakeApi, type FakeRequest } from './testing/fakeApi'
import { DRAFT_KEY, DRAFT_MISMATCH } from './draft'

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isDelete = (r: FakeRequest) => r.method === 'DELETE'
const NOT_FOUND = 'このレシピは見つかりませんでした'
const CANNOT_EDIT = 'このレシピは編集できません'
const CONFIRM = '入力が消えます。移りますか？'

/** 自分のレシピの詳細で削除を送り（返事は止めておく）、その間に同じレシピの編集画面へ移ったところまで */
async function deletingThenEdit() {
  const api = createFakeApi()
  const me = api.seedUser()
  const r = api.seedRecipe({ author: me, title: '肉じゃが' })
  const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
  const gate = api.hold(isDelete)
  await ctx.press('削除する')
  await ctx.press('削除する') // 確認の枠の中の「削除する」
  expect(gate.pending).toBe(1)
  await ctx.router.push(`/recipes/${r.id}/edit`)
  await settle(4)
  expect(ctx.field('タイトル').value).toBe('肉じゃが')
  return { api, ctx, r, gate }
}

describe('① 編集画面も削除の合図を見る', () => {
  it('直していないなら、読み直して「このレシピは見つかりませんでした」になる', async () => {
    const { ctx, gate } = await deletingThenEdit()
    gate.release()
    await settle(8)
    expect(ctx.has(NOT_FOUND)).toBe(true)
    expect(ctx.find('保存する')).toBeNull()
  })

  it('直しかけがあるなら、読み直して入力を消さず、入力を残したまま「このレシピは削除されました」を出す', async () => {
    const { ctx, gate } = await deletingThenEdit()
    await ctx.fill({ title: '直している途中' })
    gate.release()
    await settle(8)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.field('タイトル').value).toBe('直している途中')
  })
})

describe('② 番号として読めない編集の URL', () => {
  it.each(['/recipes/abc/edit', '/recipes/0/edit', '/recipes/-1/edit', '/recipes/9007199254740993/edit'])(
    'ログインしていなくても %s はログイン画面へ回さず、サーバーにも聞かずに「このレシピは見つかりませんでした」と「← 一覧へ」',
    async (url) => {
      const api = createFakeApi()
      const ctx = await mountAt(url, { api })
      expect(ctx.pathname()).toBe(url)
      expect(ctx.has(NOT_FOUND)).toBe(true)
      expect(ctx.hrefOf(ctx.get('← 一覧へ'))).toBe('/')
      expect(api.calls.filter((c) => c.path.startsWith('/api/recipes'))).toHaveLength(0)
    },
  )

  it('ログイン中に開いても同じ（一覧へは飛ばない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/abc/edit', { api, user: me })
    expect(ctx.pathname()).toBe('/recipes/abc/edit')
    expect(ctx.has(NOT_FOUND)).toBe(true)
  })

  it('詳細も同じ判定（大きすぎて正確に表せない番号は、別のレシピに化けないよう「見つかりませんでした」）', async () => {
    const api = createFakeApi()
    const ctx = await mountAt('/recipes/9007199254740993', { api })
    expect(ctx.has(NOT_FOUND)).toBe(true)
    expect(api.calls.filter((c) => c.path.startsWith('/api/recipes/'))).toHaveLength(0)
  })
})

describe('③ 預かった入力を戻すときも、預けた人と比べる', () => {
  it('投稿画面：ログイン中の人とちがう人の預かりは戻さず、捨てて「…戻しませんでした」を出す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const other = api.seedUser({ displayName: 'たろう' })
    const ctx = await mountAt('/', { api, user: me })
    // ログインの手続きを通らずに、別の人の預かりが残っていた（ログインのときの確かめをすり抜けた場合）
    ctx.sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        userId: other.id,
        kind: 'new',
        idempotencyKey: 'key-other',
        form: { title: 'たろうの下書き', description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '' }], steps: ['焼く'] },
      }),
    )
    await ctx.router.push('/recipes/new')
    await settle()
    expect(ctx.field('タイトル').value).toBe('')
    expect(ctx.has(DRAFT_MISMATCH)).toBe(true)
    expect(ctx.sessionStorage.length).toBe(0)
    // 別の人の番号札も使わない
    await ctx.fill({ title: 'みどりの卵焼き', ingredients: [['卵', '']], steps: ['焼く'] })
    await ctx.press('投稿する')
    await settle(4)
    expect(api.calls.filter(isPost)[0].headers['idempotency-key']).not.toBe('key-other')
  })

  it('編集画面：ちがう人の預かりは戻さず、読んだ内容のまま', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const other = api.seedUser({ displayName: 'たろう' })
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt('/', { api, user: me })
    ctx.sessionStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({
        userId: other.id,
        kind: 'edit',
        recipeId: r.id,
        version: 1,
        form: { title: 'たろうの直し', description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '' }], steps: ['焼く'] },
      }),
    )
    await ctx.router.push(`/recipes/${r.id}/edit`)
    await settle(4)
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
    expect(ctx.has(DRAFT_MISMATCH)).toBe(true)
    expect(ctx.sessionStorage.length).toBe(0)
  })
})

describe('④ お知らせを並べても崩れない', () => {
  it('別の人がログインして他人の編集画面に戻ったとき、「このレシピは編集できません」と「…戻しませんでした」が両方、1 つずつ出る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const other = api.seedUser({ displayName: 'たろう' })
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直している途中' })
    api.revokeAllSessions()
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(other)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.count(CANNOT_EDIT)).toBe(1)
    expect(ctx.count(DRAFT_MISMATCH)).toBe(1)
    // 詳細の中身もふつうに出ている（帯が画面を押しのけて消さない）
    expect(ctx.has('肉じゃが')).toBe(true)
    // お知らせの帯は 3 つまで
    expect(ctx.container.querySelectorAll('main > .banner').length).toBeLessThanOrEqual(3)
    // 次に画面を移ったら、どちらも消える
    await ctx.router.push('/')
    await settle()
    await ctx.router.push(`/recipes/${r.id}`)
    await settle()
    expect(ctx.has(CANNOT_EDIT)).toBe(false)
    expect(ctx.has(DRAFT_MISMATCH)).toBe(false)
  })
})

describe('⑤ sessionStorage に書けなくても、入力を黙って捨てない', () => {
  class FullStorage extends MemoryStorage {
    setItem(k: string, v: string) {
      if (k === DRAFT_KEY) throw new DOMException('容量いっぱい', 'QuotaExceededError')
      super.setItem(k, v)
    }
  }
  it('ログインの期限切れでログイン画面へ移っても、同じ画面のままログインし直せば入力と番号札が戻る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me, sessionStorage: new FullStorage() })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    const key = ctx.randomIds[0]
    api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
    api.clearCalls()
    await ctx.press('投稿する')
    await settle(6)
    expect(api.calls.filter(isPost)[0].headers['idempotency-key']).toBe(key)
    expect(api.recipes).toHaveLength(1)
  })
})

describe('⑥ 送っている間に離れたとき', () => {
  async function sendingThenLeave() {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    // 送っている間は入力を変えられない（送った中身と画面がずれない）
    expect((ctx.container.querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true)
    const nav = ctx.router.push('/')
    await settle()
    expect(ctx.has(CONFIRM)).toBe(true)
    await ctx.press('移る')
    await nav
    expect(ctx.pathname()).toBe('/')
    return { api, ctx, gate }
  }

  it('あとから成功が届いたら、引き戻さず、いまの画面に「…を投稿しました」を出す（一覧も読み直す）', async () => {
    const { api, ctx, gate } = await sendingThenLeave()
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('「肉じゃが」を投稿しました')).toBe(true)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.count('肉じゃが')).toBe(1) // 一覧に出ている
  })

  it('あとから失敗が届いたら、黙らずに「…は保存できませんでした」を出す', async () => {
    const { ctx, gate } = await sendingThenLeave()
    gate.fail()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('「肉じゃが」は保存できませんでした')).toBe(true)
  })
})
