// 投稿・編集（PR③）で、実装のときに決めたこと・まれでも起きると困る場面のテスト。
// ①編集画面も削除の合図（cs.gone）を見る ②/recipes/abc/edit も「見つかりませんでした」
// ③預かった入力を戻すときも、預けた人とログイン中の人を比べる ④お知らせを並べても崩れない
// ⑤sessionStorage に書けなくても入力を黙って捨てない ⑥送っている間に離れたときの結果の知らせ（結果が分からない失敗は言い分ける）
// ⑦randomUUID が使えなくても番号札を作れる ⑧字数は前後の空白を取って数える ⑨見えない字の判定がサーバーと同じ
// ⑩読み込み中のログアウトで「編集できません」を出さない ⑪行を消したあとの入力の印 ⑫ドラッグの取り消しで並びを戻す
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, MemoryStorage, rowValues } from './testing/harness'
import { createFakeApi, networkError, type FakeApi, type FakeRequest, type Matcher } from './testing/fakeApi'
import { DRAFT_KEY, DRAFT_MISMATCH } from './draft'
import { makeRandomId } from './randomId'
import { checkRecipe, cleanText, RECIPE_MSG } from './validate'
import { readFileSync } from 'node:fs'

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT'
const isDelete = (r: FakeRequest) => r.method === 'DELETE'
const NEW_UNSURE = (t: string) => `「${t}」は保存できたか確かめられませんでした。一覧で確かめてください`
const EDIT_UNSURE = (t: string) => `「${t}」は保存できたか確かめられませんでした。レシピを開いて確かめてください`
const DELETE_UNSURE = (t: string) => `「${t}」は削除できたか確かめられませんでした。一覧で確かめてください`

/** go() を呼ぶまで止めておき、呼んだらサーバーで処理を済ませてから、返事だけを通信切れにする（返事が消えた場面） */
function lostLater(api: FakeApi, match: Matcher) {
  let go!: () => void
  const opened = new Promise<void>((r) => (go = r))
  api.intercept(
    match,
    async (_req, next) => {
      await opened
      await next()
      networkError()
    },
    { times: 1 },
  )
  return { go }
}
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
    // 記録を空にする前に、それまでの投稿が札切れで断られた 1 本だけだったことを確かめる（余分な 1 本を見のがさない）
    expect(api.calls.filter(isPost)).toHaveLength(1)
    expect(api.recipes).toHaveLength(0)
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

  // 通信切れ・時間切れ・5xx は、サーバーで保存が済んでいることがある（返事だけが消えた）。
  // 「保存できませんでした」と言うと、もう一度投稿して 2 件になるので、「確かめられませんでした」と言い分ける
  it('あとから通信切れが届いたら、「保存できませんでした」とは言わず「…は保存できたか確かめられませんでした。一覧で確かめてください」', async () => {
    const { ctx, gate } = await sendingThenLeave()
    gate.fail()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has(NEW_UNSURE('肉じゃが'))).toBe(true)
    expect(ctx.has('保存できませんでした')).toBe(false)
  })

  it('あとから 500 が届いたときも、「…は保存できたか確かめられませんでした」', async () => {
    const { ctx, gate } = await sendingThenLeave()
    gate.respond(500, { code: 'internal', detail: 'サーバーでエラーが起きました' })
    await settle(8)
    expect(ctx.has(NEW_UNSURE('肉じゃが'))).toBe(true)
    expect(ctx.has('保存できませんでした')).toBe(false)
  })

  it('あとから 400 が届いたら、保存されていないので「…は保存できませんでした」のまま', async () => {
    const { ctx, gate } = await sendingThenLeave()
    gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: { title: 'タイトルを入れてください' } })
    await settle(8)
    expect(ctx.has('「肉じゃが」は保存できませんでした')).toBe(true)
    expect(ctx.has('確かめられませんでした')).toBe(false)
  })

  it('保存は済んだのに返事が消えたとき、いまの一覧を読み直して、できたレシピが一覧に出る（「一覧で確かめて」が本当になる）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    const lost = lostLater(api, isPost)
    await ctx.press('投稿する')
    const nav = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav
    await settle(4)
    expect(ctx.count('肉じゃが')).toBe(0) // 移った時点では、まだ保存されていない
    lost.go()
    await settle(10)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.has(NEW_UNSURE('肉じゃが'))).toBe(true)
    expect(ctx.count('肉じゃが')).toBe(1) // 一覧に出ている
  })
})

describe('⑥-2 編集の保存・詳細の削除でも、送っている間に離れたら、結果が分からない失敗は言い分ける', () => {
  async function editingThenLeave() {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    const gate = api.hold(isPut)
    await ctx.press('保存する')
    const nav = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav
    expect(ctx.pathname()).toBe('/')
    return { api, ctx, gate, r }
  }

  it('編集：通信切れなら「…は保存できたか確かめられませんでした」', async () => {
    const { ctx, gate } = await editingThenLeave()
    gate.fail()
    await settle(8)
    expect(ctx.has(EDIT_UNSURE('直した肉じゃが'))).toBe(true)
    expect(ctx.has('保存できませんでした')).toBe(false)
  })

  it('編集：503 でも「…は保存できたか確かめられませんでした」', async () => {
    const { ctx, gate } = await editingThenLeave()
    gate.respond(503, { code: 'unavailable', detail: 'しばらくしてからやり直してください' })
    await settle(8)
    expect(ctx.has(EDIT_UNSURE('直した肉じゃが'))).toBe(true)
  })

  it('編集：409・403・404 は保存されていないので「…は保存できませんでした」のまま', async () => {
    for (const status of [409, 403, 404]) {
      const { ctx, gate } = await editingThenLeave()
      gate.respond(status, { code: 'x', detail: 'だめでした' })
      await settle(8)
      expect(ctx.has('「直した肉じゃが」は保存できませんでした'), String(status)).toBe(true)
      expect(ctx.has('確かめられませんでした'), String(status)).toBe(false)
      ctx.dispose()
    }
  })

  it('編集：保存は済んだのに返事が消えたら、いまの一覧を読み直して、直したタイトルが一覧に出る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    const lost = lostLater(api, isPut)
    await ctx.press('保存する')
    const nav = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav
    await settle(4)
    expect(ctx.count('肉じゃが')).toBe(1)
    lost.go()
    await settle(10)
    expect(ctx.count('直した肉じゃが')).toBe(1)
    expect(ctx.count('肉じゃが')).toBe(0)
  })

  async function deletingThenLeave() {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    return { api, ctx, r }
  }
  async function pressDeleteAndLeave(ctx: Awaited<ReturnType<typeof mountAt>>) {
    await ctx.press('削除する')
    await ctx.press('削除する') // 確認の枠の中の「削除する」
    await ctx.router.push('/')
    await settle(4)
    expect(ctx.pathname()).toBe('/')
  }

  it('削除：通信切れなら「…の削除に失敗しました」ではなく「…は削除できたか確かめられませんでした。一覧で確かめてください」', async () => {
    const { api, ctx } = await deletingThenLeave()
    const gate = api.hold(isDelete)
    await pressDeleteAndLeave(ctx)
    gate.fail()
    await settle(8)
    expect(ctx.has(DELETE_UNSURE('肉じゃが'))).toBe(true)
    expect(ctx.has('削除に失敗しました')).toBe(false)
  })

  it('削除：500 でも「…は削除できたか確かめられませんでした」。403 は「…は削除できません」のまま', async () => {
    const a = await deletingThenLeave()
    const g1 = a.api.hold(isDelete)
    await pressDeleteAndLeave(a.ctx)
    g1.respond(500, { code: 'internal', detail: 'サーバーでエラーが起きました' })
    await settle(8)
    expect(a.ctx.has(DELETE_UNSURE('肉じゃが'))).toBe(true)
    a.ctx.dispose()

    const b = await deletingThenLeave()
    const g2 = b.api.hold(isDelete)
    await pressDeleteAndLeave(b.ctx)
    g2.respond(403, { code: 'forbidden', detail: 'この操作は許可されていません' })
    await settle(8)
    expect(b.ctx.has('「肉じゃが」は削除できません')).toBe(true)
    expect(b.ctx.has('確かめられませんでした')).toBe(false)
  })

  it('削除：削除は済んだのに返事が消えたら、いまの一覧を読み直して、消えたレシピを一覧から外す', async () => {
    const { api, ctx } = await deletingThenLeave()
    const lost = lostLater(api, isDelete)
    await pressDeleteAndLeave(ctx)
    expect(ctx.count('肉じゃが')).toBe(1) // 移った時点では、まだ消えていない
    lost.go()
    await settle(10)
    expect(api.recipes).toHaveLength(0)
    expect(ctx.has(DELETE_UNSURE('肉じゃが'))).toBe(true)
    expect(ctx.count('肉じゃが')).toBe(0)
  })
})

describe('⑥-3 送っている間に離れ、2xx なのに本文が読めない返事（途中の機械が HTML を返した）が来たとき', () => {
  // サーバーは処理を済ませたが、途中のプロキシ・無料 Wi-Fi のログイン画面などが、本文を HTML に差しかえた場面
  function htmlLater(api: FakeApi, match: Matcher, status = 200) {
    let go!: () => void
    const opened = new Promise<void>((r) => (go = r))
    api.intercept(
      match,
      async (_req, next) => {
        await opened
        await next()
        return new Response('<html><body>ログインしてください</body></html>', { status, headers: { 'Content-Type': 'text/html' } })
      },
      { times: 1 },
    )
    return { go }
  }

  it('投稿：「保存できませんでした」とは言わず「確かめられませんでした」。一覧を読み直して、できたレシピが出る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    const html = htmlLater(api, isPost, 201)
    await ctx.press('投稿する')
    const nav = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav
    await settle(4)
    html.go()
    await settle(10)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.has(NEW_UNSURE('肉じゃが'))).toBe(true)
    expect(ctx.has('保存できませんでした')).toBe(false)
    expect(ctx.count('肉じゃが')).toBe(1)
  })

  // 2xx でも、途中の機械が返した HTML なら、サーバーに届いていないこともある。「保存しました」「削除しました」とは言わない
  it('編集：「…を保存しました」とは言わず「確かめられませんでした」。一覧を読み直して、本当の状態（ここでは保存済み）が出る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    const html = htmlLater(api, isPut)
    await ctx.press('保存する')
    const nav = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav
    await settle(4)
    html.go()
    await settle(10)
    expect(ctx.has(EDIT_UNSURE('直した肉じゃが'))).toBe(true)
    expect(ctx.has('を保存しました')).toBe(false)
    expect(ctx.has('保存できませんでした')).toBe(false)
    expect(ctx.count('直した肉じゃが')).toBe(1)
  })

  it('削除：「削除しました」とは言わず「確かめられませんでした」。一覧を読み直して、本当の状態（ここでは削除済み）が出る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    const html = htmlLater(api, isDelete)
    await ctx.press('削除する')
    await ctx.press('削除する')
    await ctx.router.push('/')
    await settle(4)
    html.go()
    await settle(10)
    expect(api.recipes).toHaveLength(0)
    expect(ctx.has(DELETE_UNSURE('肉じゃが'))).toBe(true)
    expect(ctx.has('削除に失敗しました')).toBe(false)
    expect(ctx.count('肉じゃが')).toBe(0)
  })

  it('途中の機械が返しただけで、サーバーに届いていない（無料 Wi-Fi のログイン画面）：編集は保存されておらず、「保存しました」と言わない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    api.intercept(isPut, () => new Response('<html>Wi-Fi</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }), { times: 1 })
    await ctx.press('保存する')
    await settle(8)
    // 同じ画面のまま：入力は残り、成功の移動はしない
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.field('タイトル').value).toBe('直した肉じゃが')
    expect(api.recipes[0].title).toBe('肉じゃが')
  })

  it('編集：2xx で JSON だが、このレシピが入っていない（{}）ときも「確かめられませんでした」', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    const gate = api.hold(isPut)
    await ctx.press('保存する')
    const nav = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav
    gate.respond(200, {})
    await settle(8)
    expect(ctx.has(EDIT_UNSURE('直した肉じゃが'))).toBe(true)
  })

  it('同じ形：返事の本文が JSON でも recipe がない（{}）ときも、投稿は「確かめられませんでした」', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    const nav = ctx.router.push('/')
    await settle()
    await ctx.press('移る')
    await nav
    gate.respond(201, {})
    await settle(8)
    expect(ctx.has(NEW_UNSURE('肉じゃが'))).toBe(true)
  })
})

describe('⑥-4 時間切れ（30 秒）のときは、サーバーがまだ処理の途中のことがあるので、少しあとにも一覧を読み直す', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** match の要求は、返事を返さずに時間切れを待つ。時間切れのあと delay ミリ秒たってから、サーバーで処理が済む */
  async function slowServer(url: string, match: (method: string, path: string) => boolean, delay = 1000, extra = 0) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    // 一覧を読み進める場面のために、あとから作ったレシピを足す（レシピ01〜。新しい順では肉じゃがより上）
    if (extra > 0) api.seedMany(extra, me)
    const ctx = await mountAt(url.replace(':id', String(r.id)), { api, user: me })
    const real = api.fetch
    api.fetch = ((input: string, init: RequestInit) => {
      const path = new URL(input, 'http://localhost').pathname
      if (!match((init?.method ?? 'GET').toUpperCase(), path)) return real(input, init)
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'))
          // 画面は時間切れであきらめたが、サーバーは少しあとで処理を済ませる
          // eslint-disable-next-line no-restricted-globals -- 理由：偽の時計（vi.useFakeTimers）の上で「サーバーの処理が delay ミリ秒遅れて済む」ことを作る。本物の時間は待たない
          setTimeout(() => void real(input, { ...init, signal: undefined }), delay)
        })
      })
    }) as any
    await ctx.reload()
    return { api, ctx, r }
  }
  async function leaveTo(ctx: Awaited<ReturnType<typeof mountAt>>, confirm: boolean) {
    const nav = ctx.router.push('/')
    await settle()
    if (confirm) await ctx.press('移る')
    await nav
    await settle(4)
  }

  it('投稿：時間切れの直後はまだ一覧にないが、少しあとの読み直しで出る', async () => {
    const { api, ctx } = await slowServer('/recipes/new', (m, p) => m === 'POST' && p === '/api/recipes')
    await ctx.fill({ title: '鶏のさっぱり煮', ingredients: [['鶏肉', '300g']], steps: ['煮る'] })
    await ctx.press('投稿する')
    await leaveTo(ctx, true)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(6)
    expect(ctx.has(NEW_UNSURE('鶏のさっぱり煮'))).toBe(true)
    expect(ctx.count('鶏のさっぱり煮')).toBe(0) // まだ保存の途中
    await vi.advanceTimersByTimeAsync(15_000)
    await settle(6)
    expect(api.recipes).toHaveLength(2)
    expect(ctx.count('鶏のさっぱり煮')).toBe(1)
  })

  it('編集：少しあとの読み直しで、直したタイトルが一覧に出る', async () => {
    const { ctx } = await slowServer('/recipes/:id/edit', (m) => m === 'PUT')
    await ctx.fill({ title: '直した肉じゃが' })
    await ctx.press('保存する')
    await leaveTo(ctx, true)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(6)
    expect(ctx.has(EDIT_UNSURE('直した肉じゃが'))).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    await settle(6)
    expect(ctx.count('直した肉じゃが')).toBe(1)
  })

  it('削除：少しあとの読み直しで、一覧から消える', async () => {
    const { ctx } = await slowServer('/recipes/:id', (m) => m === 'DELETE')
    await ctx.press('削除する')
    await ctx.press('削除する')
    await leaveTo(ctx, false)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(6)
    expect(ctx.has(DELETE_UNSURE('肉じゃが'))).toBe(true)
    expect(ctx.count('肉じゃが')).toBe(1) // まだ削除の途中
    await vi.advanceTimersByTimeAsync(15_000)
    await settle(6)
    expect(ctx.count('肉じゃが')).toBe(0)
  })

  it('画面（アプリ）を外したあとは、残っていた読み直しをしない（古いタイマーが動かない）', async () => {
    const { api, ctx } = await slowServer('/recipes/new', (m, p) => m === 'POST' && p === '/api/recipes', 0)
    await ctx.fill({ title: '鶏のさっぱり煮', ingredients: [['鶏肉', '300g']], steps: ['煮る'] })
    await ctx.press('投稿する')
    await leaveTo(ctx, true)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(6)
    ctx.dispose()
    api.clearCalls()
    await vi.advanceTimersByTimeAsync(60_000)
    await settle(4)
    expect(api.calls.filter((c) => c.method === 'GET' && c.path === '/api/recipes')).toHaveLength(0)
  })

  const cards = (ctx: Awaited<ReturnType<typeof mountAt>>) => ctx.container.querySelectorAll('.cards li').length
  const UPDATED = '更新があります。先頭から読み直す'

  it('一覧を読み進めていたら、遅れた読み直しで、出ている分を先頭 1 ページに置きかえない（変わっていれば「更新があります」）', async () => {
    const { ctx } = await slowServer('/recipes/new', (m, p) => m === 'POST' && p === '/api/recipes', 1000, 25)
    await ctx.fill({ title: '鶏のさっぱり煮', ingredients: [['鶏肉', '300g']], steps: ['煮る'] })
    await ctx.press('投稿する')
    await leaveTo(ctx, true)
    expect(cards(ctx)).toBe(20)
    await ctx.press('さらに読み込む')
    await settle(6)
    expect(cards(ctx)).toBe(26)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(6)
    expect(ctx.has(NEW_UNSURE('鶏のさっぱり煮'))).toBe(true)
    expect(cards(ctx)).toBe(26) // すぐの読み直しでも、読み進めた分は消えない
    await vi.advanceTimersByTimeAsync(15_000)
    await settle(6)
    expect(cards(ctx)).toBe(26) // 遅れた読み直しでも消えない
    expect(ctx.has(UPDATED)).toBe(true) // 先頭が変わったことは知らせる
    expect(ctx.count('鶏のさっぱり煮')).toBe(0)
    await ctx.press(UPDATED)
    await settle(6)
    expect(ctx.count('鶏のさっぱり煮')).toBe(1)
  })

  it('「さらに読み込む」の返事を待っている間に遅れた読み直しが来ても、その返事を捨てず、出ている分も置きかえない', async () => {
    const { api, ctx } = await slowServer('/recipes/new', (m, p) => m === 'POST' && p === '/api/recipes', 1000, 25)
    await ctx.fill({ title: '鶏のさっぱり煮', ingredients: [['鶏肉', '300g']], steps: ['煮る'] })
    await ctx.press('投稿する')
    await leaveTo(ctx, true)
    // 投稿の時間切れ（30 秒）のあとに押す。先に押すと、続きの要求も 30 秒で時間切れになり、本物では返事が届かない場面になる
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(6)
    const more = api.hold((r) => r.method === 'GET' && r.path === '/api/recipes' && 'before' in r.query)
    await ctx.press('さらに読み込む')
    await settle()
    expect(more.pending).toBe(1)
    await vi.advanceTimersByTimeAsync(15_000) // 5 秒・15 秒の遅れた読み直し（続きの要求は 15 秒しか待っていない）
    await settle(6)
    expect(cards(ctx)).toBe(20)
    more.release()
    await settle(6)
    expect(cards(ctx)).toBe(26) // 続きの返事は捨てられていない
    expect(ctx.has(UPDATED)).toBe(true)
  })

  it('遅れた読み直しが失敗しても、赤の帯を勝手に出さない（出ている一覧はそのまま）', async () => {
    const { api, ctx } = await slowServer('/recipes/new', (m, p) => m === 'POST' && p === '/api/recipes')
    await ctx.fill({ title: '鶏のさっぱり煮', ingredients: [['鶏肉', '300g']], steps: ['煮る'] })
    await ctx.press('投稿する')
    await leaveTo(ctx, true)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(6)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    api.networkDown('GET /api/recipes', { times: Infinity })
    await vi.advanceTimersByTimeAsync(15_000)
    await settle(6)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(ctx.count('肉じゃが')).toBe(1)
  })

  it('同じ形：削除が成功した合図（すぐの読み直し）でも、読み進めた分は消さず、消えたレシピだけ外す', async () => {
    vi.useRealTimers()
    const api = createFakeApi()
    const me = api.seedUser()
    const all = api.seedMany(25, me)
    const target = all[2] // レシピ03（2 ページ目にある）
    const ctx = await mountAt(`/recipes/${target.id}`, { api, user: me })
    const gate = api.hold((r) => r.method === 'DELETE')
    await ctx.press('削除する')
    await ctx.press('削除する')
    await ctx.router.push('/')
    await settle(4)
    await ctx.press('さらに読み込む')
    await settle(6)
    expect(cards(ctx)).toBe(25)
    gate.release()
    await settle(8)
    expect(ctx.has('削除しました')).toBe(true)
    expect(cards(ctx)).toBe(24) // 消えた 1 件だけ外れ、読み進めた分は残る
    expect(ctx.count('レシピ03')).toBe(0)
    expect(ctx.count('レシピ01')).toBe(1)
  })

  it('通信切れ（時間切れではない）のときは、すぐの読み直しだけ（あとからは読みに行かない）', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    const gate = api.hold(isPost)
    await ctx.press('投稿する')
    await leaveTo(ctx, true)
    gate.fail()
    await settle(8)
    api.clearCalls()
    await vi.advanceTimersByTimeAsync(60_000)
    await settle(4)
    expect(api.calls.filter((c) => c.method === 'GET' && c.path === '/api/recipes')).toHaveLength(0)
  })
})

describe('⑥-5 4xx でも、本物のサーバーの形（JSON で code あり）でない返事は、サーバーが断ったとは言わない', () => {
  // 途中の機械（プロキシの 403・404、ログイン画面の 404 など）が返した HTML。サーバーには届いていない
  const html = (status: number) => () => new Response('<html>Not Found</html>', { status, headers: { 'Content-Type': 'text/html' } })
  // 結果が分からない失敗の帯の 1 行目（画面設計書 2.2 節・2026-11-13 に変更）
  const FAIL = '保存できたか分かりません。入力は残してあります。'

  it('削除：HTML の 404 は「すでに削除されています」にせず、詳細に残して赤の帯。押し直せば消せる', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    api.intercept(isDelete, html(404), { times: 1 })
    await ctx.press('削除する')
    await ctx.press('削除する')
    await settle(6)
    expect(ctx.has('すでに削除されています')).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('通信が途中で切れました。削除できたか分かりません。もう一度「削除する」を押してください')).toBe(true) // 4 節の表（2026-11-13）
    expect(api.recipes).toHaveLength(1)
    await ctx.press('削除する')
    await settle(6)
    expect(api.recipes).toHaveLength(0)
    expect(ctx.has('削除しました')).toBe(true)
  })

  it('削除：送っている間に離れたときも、HTML の 404・403 は「確かめられませんでした」', async () => {
    for (const status of [404, 403]) {
      const api = createFakeApi()
      const me = api.seedUser()
      const r = api.seedRecipe({ author: me, title: '肉じゃが' })
      const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
      const gate = api.hold(isDelete)
      await ctx.press('削除する')
      await ctx.press('削除する')
      await ctx.router.push('/')
      await settle(4)
      gate.respond(status, '<html></html>' as any)
      await settle(8)
      expect(ctx.has(DELETE_UNSURE('肉じゃが')), String(status)).toBe(true)
      expect(ctx.has('すでに削除されています'), String(status)).toBe(false)
      expect(ctx.has('は削除できません'), String(status)).toBe(false)
      ctx.dispose()
    }
  })

  it.each([404, 403, 409])('編集：HTML の %s は、削除・編集できない・別の場所で変更、のどれにもせず、入力を残して赤の帯。押し直せば保存できる', async (status) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    api.intercept(isPut, html(status), { times: 1 })
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has('このレシピは削除されました')).toBe(false)
    expect(ctx.has('このレシピは編集できません')).toBe(false)
    expect(ctx.has('ほかの画面で先に変更されました')).toBe(false)
    expect(ctx.has(FAIL)).toBe(true)
    expect(ctx.field('タイトル').value).toBe('直した肉じゃが')
    await ctx.press('保存する')
    await settle(6)
    expect(api.recipes[0].title).toBe('直した肉じゃが')
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('投稿：HTML の 404 は「前の投稿は削除された」にせず、番号札も変えない（押し直しは同じ札）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    api.intercept(isPost, html(404), { times: 1 })
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.has('前の投稿は削除されたので')).toBe(false)
    expect(ctx.has(FAIL)).toBe(true)
    await ctx.press('投稿する')
    await settle(6)
    const posts = api.calls.filter(isPost)
    expect(posts).toHaveLength(2)
    expect(posts[1].headers['idempotency-key']).toBe(posts[0].headers['idempotency-key'])
    expect(api.recipes).toHaveLength(1)
  })

  it('JSON でも code のない 404（{ detail } だけ）は、本物のサーバーの返事ではないので同じ扱い', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    api.replyWith(isPut, 404, { detail: 'Not Found' })
    await ctx.press('保存する')
    await settle(6)
    expect(ctx.has('このレシピは削除されました')).toBe(false)
    expect(ctx.has(FAIL)).toBe(true)
  })

  it('同じ形：札の取り直しが HTML の 401 でも、札を捨ててログアウトにしない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    api.expireAccessTokens()
    api.intercept('POST /api/auth/refresh', html(401), { times: 1 })
    await ctx.press('投稿する')
    await settle(8)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.localStorage.holds(api.issued.refresh[0])).toBe(true)
    // 直ったあとは、同じ札で取り直して投稿できる
    await ctx.press('投稿する')
    await settle(8)
    expect(api.recipes).toHaveLength(1)
  })

  it('同じ形：HTML の 401（札を付けた要求）でも、ログイン画面へ回さない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    api.intercept(isPost, html(401), { times: 1 })
    await ctx.press('投稿する')
    await settle(8)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(FAIL)).toBe(true)
  })

  it('本物のサーバーの断り（JSON で code あり）は、今までどおり：削除の 404 は「すでに削除されています」', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    api.removeBehindTheScenes(r.id)
    await ctx.press('削除する')
    await ctx.press('削除する')
    await settle(6)
    expect(ctx.has('すでに削除されています')).toBe(true)
  })
})

describe('⑦ crypto.randomUUID が使えない場所（HTTPS でも localhost でもない）でも、番号札を作れる', () => {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

  it('randomUUID がないときは getRandomValues で、UUID の形の札を作る（続けて作っても重ならない）', () => {
    const c = { getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a) }
    const make = makeRandomId(c)
    const a = make()
    const b = make()
    expect(a).toMatch(UUID_RE)
    expect(b).toMatch(UUID_RE)
    expect(a).not.toBe(b)
  })

  it('randomUUID があれば、それを使う', () => {
    const make = makeRandomId({ randomUUID: () => '11111111-2222-4333-8444-555555555555', getRandomValues: (a: any) => a })
    expect(make()).toBe('11111111-2222-4333-8444-555555555555')
  })

  it('randomUUID も getRandomValues もない crypto（{}）でも、1000 個作って全部ちがい、全部 UUID 第 4 版の形', () => {
    const make = makeRandomId({})
    const ids = Array.from({ length: 1000 }, () => make())
    expect(new Set(ids).size).toBe(1000)
    for (const id of ids) expect(id).toMatch(UUID_RE)
  })

  it('getRandomValues で作った札も、1000 個作って全部ちがう', () => {
    const make = makeRandomId({ getRandomValues: (a: Uint8Array<ArrayBuffer>) => globalThis.crypto.getRandomValues(a) })
    const ids = Array.from({ length: 1000 }, () => make())
    expect(new Set(ids).size).toBe(1000)
    for (const id of ids) expect(id).toMatch(UUID_RE)
  })

  it('crypto そのものがなくても、例外にせず札を作る（投稿画面が開かなくならない）', () => {
    const make = makeRandomId(undefined)
    const a = make()
    const b = make()
    expect(a).toMatch(UUID_RE)
    expect(a).not.toBe(b)
  })
})

describe('⑧ 字数の表示は、送るときと同じく前後の空白を取ってから数える', () => {
  it('タイトル・説明・手順：前後の空白は字数に入れない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '  肉じゃが　', description: '\n説明\n\n', steps: ['  切る  '] })
    // has は部分一致なので、文字がちょうどの要素で確かめる
    expect(ctx.exact('4 / 100')).toHaveLength(1)
    expect(ctx.exact('7 / 100')).toHaveLength(0)
    expect(ctx.exact('2 / 1000')).toHaveLength(1)
    expect(ctx.exact('2 / 500')).toHaveLength(1)
  })

  it('材料：50 字の名前のうしろに空白があっても、超えたことにしない（字数も赤い印も出さない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['あ'.repeat(50) + '   ', 'い'.repeat(30) + ' ']], steps: ['切る'] })
    expect(ctx.exact('53 / 50')).toHaveLength(0)
    expect(ctx.exact('31 / 30')).toHaveLength(0)
    expect(ctx.exact('50 / 50')).toHaveLength(0) // 超えていないので、材料の字数は出さない
    expect(ctx.field('材料 1 の名前').getAttribute('aria-invalid')).toBeNull()
    expect(ctx.field('材料 1 の量').getAttribute('aria-invalid')).toBeNull()
    expect(ctx.field('タイトル').getAttribute('aria-invalid')).toBeNull()
  })

  it('見えない字だけのタイトルは、送るときと同じく 0 字と数える', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: String.fromCodePoint(0x200b, 0x200b, 0x3000) })
    // has は部分一致（説明の「0 / 1000」にも当たる）ので、文字がちょうどの要素で確かめる
    expect(ctx.exact('0 / 100')).toHaveLength(1)
    expect(ctx.exact('3 / 100')).toHaveLength(0)
  })
})

describe('⑨ 見えない字の判定がサーバー（backend/validate.go）と同じ', () => {
  it('前後から取られない見えない字ではさんだ U+0085 も、サーバーと同じく「見えない字」（空と同じ）', () => {
    const s = String.fromCodePoint(0xe0001, 0x85, 0xe0001)
    expect(cleanText(s)).toBe('')
    const r = checkRecipe({ title: s, description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '' }], steps: ['焼く'] })
    expect(r.errors.title).toBe('タイトルを入れてください')
  })
})

describe('⑨-2 レシピの文言が、本物のサーバー（backend/recipes.go）・画面・偽のサーバーで同じ', () => {
  // 本物のサーバーの文言を、ソースから読む（食いちがえば、ここで落ちる）
  const goSrc = readFileSync(`${__dirname}/../../backend/recipes.go`, 'utf8')
  const SERVER = {
    titleEmpty: 'タイトルを入れてください',
    titleLong: 'タイトルは100文字以内で入力してください',
    descriptionLong: '説明は1000文字以内で入力してください',
    ingredientNameEmpty: '材料の名前を入れてください',
    ingredientNameLong: '材料の名前は50文字以内で入力してください',
    ingredientAmountLong: '材料の量は30文字以内で入力してください',
    ingredientsEmpty: '材料を1行以上入れてください',
    ingredientsTooMany: '材料は30行までです',
    stepLong: '手順は1つ500文字以内で入力してください',
    stepsEmpty: '手順を1つ以上入れてください',
    stepsTooMany: '手順は20個までです',
    minutesBad: '調理時間は1〜1440分の整数で入力してください',
    servingsBad: '何人分かは1〜100の整数で入力してください',
  } as const

  it('ここに書いた文言は、すべて backend/recipes.go にある', () => {
    for (const [k, v] of Object.entries(SERVER)) expect(goSrc.includes(`"${v}"`), k).toBe(true)
  })

  it('画面の文言（RECIPE_MSG）は、本物のサーバーと同じ', () => {
    for (const [k, v] of Object.entries(SERVER)) expect(RECIPE_MSG[k as keyof typeof RECIPE_MSG], k).toBe(v)
  })

  /** 偽のサーバーに投稿を送って、返ってきた fields を読む */
  async function fakeFields(body: Record<string, unknown>) {
    const api = createFakeApi()
    const me = api.seedUser()
    const login = await api.fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: me.email, password: me.password }),
    })
    const { accessToken } = await login.json()
    const res = await api.fetch('/api/recipes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ title: '肉じゃが', ingredients: [{ name: '卵', amount: '' }], steps: ['焼く'], ...body }),
    })
    return ((await res.json()).fields ?? {}) as Record<string, string>
  }

  it.each([
    ['タイトルが空', { title: '' }, 'title', SERVER.titleEmpty],
    ['タイトルが 101 字', { title: 'あ'.repeat(101) }, 'title', SERVER.titleLong],
    ['説明が 1001 字', { description: 'あ'.repeat(1001) }, 'description', SERVER.descriptionLong],
    ['名前が空で量だけ', { ingredients: [{ name: '', amount: '1 個' }] }, 'ingredients', SERVER.ingredientNameEmpty],
    ['名前が 51 字', { ingredients: [{ name: 'あ'.repeat(51), amount: '' }] }, 'ingredients', SERVER.ingredientNameLong],
    ['量が 31 字', { ingredients: [{ name: '卵', amount: 'あ'.repeat(31) }] }, 'ingredients', SERVER.ingredientAmountLong],
    ['材料が 0 行', { ingredients: [] }, 'ingredients', SERVER.ingredientsEmpty],
    ['材料が 31 行', { ingredients: Array.from({ length: 31 }, () => ({ name: '卵', amount: '' })) }, 'ingredients', SERVER.ingredientsTooMany],
    ['手順が 501 字', { steps: ['あ'.repeat(501)] }, 'steps', SERVER.stepLong],
    ['手順が 0 個', { steps: [] }, 'steps', SERVER.stepsEmpty],
    ['手順が 21 個', { steps: Array.from({ length: 21 }, () => '焼く') }, 'steps', SERVER.stepsTooMany],
    ['調理時間が 0', { cookingMinutes: 0 }, 'cookingMinutes', SERVER.minutesBad],
    ['人数分が 101', { servings: 101 }, 'servings', SERVER.servingsBad],
  ] as const)('偽のサーバーも同じ文言：%s', async (_n, body, field, want) => {
    expect((await fakeFields(body as Record<string, unknown>))[field]).toBe(want)
  })
})

describe('⑩ 編集画面の読み込み中にログアウトしたら、まちがった「編集できません」を出さない', () => {
  it('読み込みの返事より先にログアウトした：何も言わず、詳細へ戻る（「読み込んでいます…」のまま止まらない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt('/', { api, user: me })
    const read = api.hold('GET /api/recipes/:id')
    const out = api.hold('POST /api/auth/logout')
    await ctx.router.push(`/recipes/${r.id}/edit`)
    await settle(4)
    expect(read.pending).toBe(1)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    read.release()
    await settle(6)
    expect(ctx.has(CANNOT_EDIT)).toBe(false)
    out.release()
    await settle(6)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has(CANNOT_EDIT)).toBe(false)
    expect(ctx.has('読み込んでいます')).toBe(false)
    expect(ctx.has('肉じゃが')).toBe(true) // 詳細が出ている
  })
})

describe('⑪ 行を「✕」で消して 1 行だけ残ったら、入力の印をその行の入力欄に移す（押せない「✕」へ送って、印を失わない）', () => {
  it.each([
    ['材料', '材料 2 を消す', '材料 1 の名前'],
    ['手順', '手順 2 を消す', '手順 1'],
  ] as const)('%s', async (name, button, field) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.setRows(name, name === '材料' ? [['卵', '1 個'], ['塩', '']] : [['切る'], ['焼く']])
    await ctx.press(button)
    await settle()
    expect(document.activeElement).toBe(ctx.field(field))
  })

  it('3 行のうち 1 行を消したときは、今までどおり同じ位置の行の「✕」に移す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.setRows('手順', [['切る'], ['焼く'], ['盛る']])
    await ctx.press('手順 2 を消す')
    await settle()
    expect(document.activeElement).toBe(ctx.get('手順 2 を消す'))
  })
})

describe('⑫ ドラッグの途中で Esc（または落とせない所で離した）なら、並びを元に戻す', () => {
  // jsdom には DragEvent がないので、ふつうの Event に dataTransfer を付けて送る
  function drag(el: Element, type: string, dropEffect = 'move') {
    const e = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(e, 'dataTransfer', {
      value: { effectAllowed: 'all', dropEffect, setData() {}, setDragImage() {} },
    })
    el.dispatchEvent(e)
  }
  async function draggedDown() {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.setRows('手順', [['切る'], ['焼く'], ['盛る']])
    const rows = () => Array.from(ctx.container.querySelectorAll('.step-row'))
    const grip = rows()[0].querySelector('.grip')!
    drag(grip, 'dragstart')
    drag(rows()[2], 'dragover')
    await settle()
    expect(rowValues(ctx.section('手順'))).toEqual([['焼く'], ['盛る'], ['切る']])
    return { ctx, grip }
  }

  it('落とさずに終わった（Esc・落とせない所で離した）なら、つかむ前の並びに戻す', async () => {
    const { ctx, grip } = await draggedDown()
    drag(grip, 'dragend', 'none')
    await settle()
    expect(rowValues(ctx.section('手順'))).toEqual([['切る'], ['焼く'], ['盛る']])
  })

  it('行の上に落としたなら、動かした並びのまま', async () => {
    const { ctx, grip } = await draggedDown()
    drag(ctx.container.querySelectorAll('.step-row')[2], 'drop')
    drag(grip, 'dragend', 'move')
    await settle()
    expect(rowValues(ctx.section('手順'))).toEqual([['焼く'], ['盛る'], ['切る']])
  })

  it('落としたのに dragend の dropEffect が none になるブラウザ（Safari など）でも、戻さない（並びが黙って消えない）', async () => {
    const { ctx, grip } = await draggedDown()
    drag(ctx.container.querySelectorAll('.step-row')[2], 'drop', 'none')
    drag(grip, 'dragend', 'none')
    await settle()
    expect(rowValues(ctx.section('手順'))).toEqual([['焼く'], ['盛る'], ['切る']])
  })

  it('行と行のすき間（一覧の中）で落としても、動かした並びのまま', async () => {
    const { ctx, grip } = await draggedDown()
    drag(ctx.container.querySelectorAll('.step-row')[0].parentElement!, 'drop', 'none')
    drag(grip, 'dragend', 'none')
    await settle()
    expect(rowValues(ctx.section('手順'))).toEqual([['焼く'], ['盛る'], ['切る']])
  })

  it('材料の行は、手順の一覧に落としても「落とした」にならない（つかむ前に戻る）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.setRows('材料', [['卵', ''], ['塩', '']])
    const ing = () => Array.from(ctx.container.querySelectorAll('.ing-row'))
    const grip = ing()[0].querySelector('.grip')!
    drag(grip, 'dragstart')
    drag(ing()[1], 'dragover')
    await settle()
    drag(ctx.container.querySelectorAll('.step-row')[0], 'drop', 'none')
    drag(grip, 'dragend', 'none')
    await settle()
    expect(rowValues(ctx.section('材料'))).toEqual([['卵', ''], ['塩', '']])
  })

  it('落としたあと、次のドラッグを取り消したら、その 2 回目をつかむ前の並びに戻す（前の「落とした」を引きずらない）', async () => {
    const { ctx, grip } = await draggedDown()
    drag(ctx.container.querySelectorAll('.step-row')[2], 'drop')
    drag(grip, 'dragend', 'move')
    await settle()
    const rows = () => Array.from(ctx.container.querySelectorAll('.step-row'))
    const g2 = rows()[0].querySelector('.grip')!
    drag(g2, 'dragstart')
    drag(rows()[1], 'dragover')
    await settle()
    expect(rowValues(ctx.section('手順'))).toEqual([['盛る'], ['焼く'], ['切る']])
    drag(g2, 'dragend', 'none')
    await settle()
    expect(rowValues(ctx.section('手順'))).toEqual([['焼く'], ['盛る'], ['切る']])
  })
})
