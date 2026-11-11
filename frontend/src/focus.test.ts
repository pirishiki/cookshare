// 入力の印（フォーカス）が行き場を失わないこと（画面設計書 2.3 節・2.4 節。2026-11-11 にユーザーが「直す」と決定）。
// A：送っている間のボタンは disabled にせず aria-disabled（押せない見た目・読み上げは保つ）。印はボタンに残る
// B：確認の枠を開く・閉じる、押したボタンが消える読み直しのあとも、印を決めた場所へ移す
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, setValue } from './testing/harness'
import { createFakeApi, type FakeRequest } from './testing/fakeApi'

const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const isPut = (r: FakeRequest) => r.method === 'PUT'
const active = () => document.activeElement as HTMLElement | null

/** 印を置いてから押す（jsdom の click は印を動かさないので、本物のブラウザと同じく先に置く） */
function focusAndClick(el: HTMLElement) {
  el.focus()
  el.click()
}
function keyEsc(el: Element) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}
/** 読み込みを待っている間に、画面の何もない所をクリックした（印は body に戻る） */
function clickAway() {
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  ;(document.activeElement as HTMLElement | null)?.blur()
}

describe('A 送っている間のボタン：押せないが、印はボタンに残る', () => {
  it('投稿する：送っている間は aria-disabled と「送っています…」。disabled にはせず、印はボタンに残る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    const gate = api.hold(isPost)
    const btn = ctx.get('投稿する')
    focusAndClick(btn)
    await settle()
    expect(btn.textContent).toContain('送っています…')
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    expect(active()).toBe(btn)
    // もう一度押しても送らない（2 回押し）
    btn.click()
    await settle()
    expect(api.calls.filter(isPost)).toHaveLength(1)
    gate.release()
    await settle(6)
    expect(api.recipes).toHaveLength(1)
  })

  it('投稿する：入力欄で Enter を押して送ったときも、入力欄が押せなくなる前に、印を「送っています…」のボタンへ移す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが', ingredients: [['じゃがいも', '3 個']], steps: ['切る'] })
    api.hold(isPost)
    const title = ctx.field('タイトル')
    title.focus()
    ;(title.closest('form') as HTMLFormElement).requestSubmit()
    await settle()
    expect(active()).toBe(ctx.get(/送っています/))
  })

  it('保存する（編集）も同じ', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    api.hold(isPut)
    const btn = ctx.get('保存する')
    focusAndClick(btn)
    await settle()
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    expect(active()).toBe(btn)
  })

  it('保存する（編集）：入力欄で Enter を押したときも、印をボタンへ移す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '直した肉じゃが' })
    api.hold(isPut)
    const title = ctx.field('タイトル')
    title.focus()
    ;(title.closest('form') as HTMLFormElement).requestSubmit()
    await settle()
    expect(active()).toBe(ctx.get(/送っています/))
  })

  it('ログイン：送っている間も、印はボタンに残る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/login', { api })
    setValue(ctx.field('メールアドレス'), me.email)
    setValue(ctx.field('パスワード'), me.password)
    await settle()
    api.hold('POST /api/auth/login')
    const btn = ctx.get('ログイン', 1) // 上の帯にも「ログイン」があるので、フォームの中のほう
    expect(btn.closest('form')).not.toBeNull()
    focusAndClick(btn)
    await settle()
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    expect(active()).toBe(btn)
  })

  it('登録：送っている間も、印はボタンに残る', async () => {
    const api = createFakeApi()
    const ctx = await mountAt('/register', { api })
    setValue(ctx.field('メールアドレス'), 'hanako@example.com')
    setValue(ctx.field('ユーザー名'), 'hanako')
    setValue(ctx.field('表示名'), 'はなこ')
    setValue(ctx.field('パスワード'), 'password1')
    await settle()
    api.hold('POST /api/auth/register')
    const btn = ctx.get('登録する')
    focusAndClick(btn)
    await settle()
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect((btn as HTMLButtonElement).disabled).toBe(false)
    expect(active()).toBe(btn)
  })

  it('一覧の「さらに読み込む」：読み込んでいる間も印はボタンに残り、続きがなくなってボタンが消えたら、新しく出た最初のカードへ移す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(25, me)
    const ctx = await mountAt('/', { api })
    const gate = api.hold((r) => r.method === 'GET' && r.path === '/api/recipes' && 'before' in r.query)
    const btn = ctx.get('さらに読み込む')
    focusAndClick(btn)
    await settle()
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(active()).toBe(btn)
    gate.release()
    await settle(6)
    expect(ctx.find('さらに読み込む')).toBeNull()
    // 新しい順で 21 件目＝「レシピ05」
    expect(active()?.textContent).toContain('レシピ05')
  })
})

describe('B 確認の枠・消えるボタンのあとの印', () => {
  async function ownDetail() {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    return { api, ctx, r }
  }
  const box = (ctx: Awaited<ReturnType<typeof mountAt>>) => ctx.container.querySelector('.confirm') as HTMLElement

  it('削除：確認の枠を開いたら、枠の中の最初のボタンへ印を移す', async () => {
    const { ctx } = await ownDetail()
    focusAndClick(ctx.get('削除する'))
    await settle()
    expect(box(ctx)).not.toBeNull()
    expect(active()).toBe(box(ctx).querySelector('button'))
  })

  it('削除：「やめる」で閉じたら、元の「削除する」へ印を戻す', async () => {
    const { ctx } = await ownDetail()
    focusAndClick(ctx.get('削除する'))
    await settle()
    focusAndClick(ctx.get('やめる'))
    await settle()
    expect(box(ctx)).toBeNull()
    expect(active()).toBe(ctx.get('削除する'))
  })

  it('削除：Esc で閉じたときも、元の「削除する」へ印を戻す', async () => {
    const { ctx } = await ownDetail()
    focusAndClick(ctx.get('削除する'))
    await settle()
    keyEsc(active()!)
    await settle()
    expect(box(ctx)).toBeNull()
    expect(active()).toBe(ctx.get('削除する'))
  })

  it('削除：送っている間は枠の中のボタンは aria-disabled で、印は残る。Esc でも閉じない', async () => {
    const { api, ctx } = await ownDetail()
    focusAndClick(ctx.get('削除する'))
    await settle()
    api.hold((r) => r.method === 'DELETE')
    const del = box(ctx).querySelector('button') as HTMLButtonElement
    focusAndClick(del)
    await settle()
    expect(del.getAttribute('aria-disabled')).toBe('true')
    expect(del.disabled).toBe(false)
    expect(active()).toBe(del)
    keyEsc(del)
    ctx.get('やめる').click()
    await settle()
    expect(box(ctx)).not.toBeNull() // 送っている間は閉じない
  })

  it('削除：403 で枠が閉じたときも、元の「削除する」へ印を戻す', async () => {
    const { api, ctx } = await ownDetail()
    focusAndClick(ctx.get('削除する'))
    await settle()
    api.replyError((r) => r.method === 'DELETE', 403, 'forbidden', 'この操作は許可されていません')
    focusAndClick(box(ctx).querySelector('button') as HTMLButtonElement)
    await settle(6)
    expect(box(ctx)).toBeNull()
    expect(active()).toBe(ctx.get('削除する'))
  })

  it('離れる確認：「このまま書く」で閉じたら、確認を出す前に押したボタン（やめる）へ印を戻す。Esc でも同じ', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが' })
    const cancel = ctx.get('やめる')
    focusAndClick(cancel)
    await settle()
    expect(active()).toBe(ctx.get('このまま書く'))
    focusAndClick(ctx.get('このまま書く'))
    await settle()
    expect(ctx.find('このまま書く')).toBeNull()
    expect(active()).toBe(cancel)

    focusAndClick(cancel)
    await settle()
    keyEsc(active()!)
    await settle()
    expect(ctx.find('このまま書く')).toBeNull()
    expect(active()).toBe(cancel)
  })

  it('詳細の「もう一度読み込む」：読み込めたら、消えたボタンの代わりにレシピの見出しへ印を移す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    api.networkDown('GET /api/recipes/:id')
    const ctx = await mountAt(`/recipes/${r.id}`, { api })
    focusAndClick(ctx.get('もう一度読み込む'))
    await settle(6)
    expect(active()?.tagName).toBe('H1')
    expect(active()?.textContent).toBe('肉じゃが')
  })

  it('編集の「もう一度読み込む」：読み込めたら、見出しへ印を移す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt('/', { api, user: me })
    api.networkDown('GET /api/recipes/:id')
    await ctx.router.push(`/recipes/${r.id}/edit`)
    await settle(6)
    focusAndClick(ctx.get('もう一度読み込む'))
    await settle(6)
    expect(active()?.tagName).toBe('H1')
  })

  it('一覧の「もう一度読み込む」（最初の読み込みの失敗）：読み込めたら、選んでいる並びのチップへ印を移す', async () => {
    const api = createFakeApi()
    api.seedMany(3)
    api.networkDown('GET /api/recipes')
    const ctx = await mountAt('/', { api })
    focusAndClick(ctx.get('もう一度読み込む'))
    await settle(6)
    expect(active()?.textContent).toBe('新しい順')
  })

  it('一覧の「更新があります。先頭から読み直す」：押してボタンが消えたら、選んでいる並びのチップへ印を移す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const all = api.seedMany(25, me)
    const ctx = await mountAt('/?sort=updated', { api })
    api.editBehindTheScenes(all[0].id, { title: '直した' })
    await ctx.press('さらに読み込む')
    await settle(6)
    focusAndClick(ctx.get('更新があります。先頭から読み直す'))
    await settle(6)
    expect(ctx.find('更新があります。先頭から読み直す')).toBeNull()
    expect(active()?.textContent).toBe('更新順')
  })

  it('離れる確認：枠の外をクリックして印が外れたあとに「このまま書く」を押したら、印は動かさない（押した時点で枠の中になかった）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: '肉じゃが' })
    focusAndClick(ctx.get('やめる'))
    await settle()
    clickAway()
    ctx.get('このまま書く').click() // Safari などは、押しても印をボタンに置かない
    await settle()
    expect(active()).toBe(document.body)
  })

  it('ログアウト：メニューのボタンが消えたら、上の帯の「ログイン」へ印を移す', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me })
    await ctx.openMenu()
    focusAndClick(ctx.get('ログアウト'))
    await settle(6)
    expect(active()?.textContent?.trim()).toBe('ログイン')
  })
})

describe('C 待っている間に別の場所をクリックしたら、終わったときに印を奪わない。印を移すときは画面を動かさない（preventScroll）', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('「さらに読み込む」：待っている間にクリックで印が外れたら、続きが出ても印を動かさない', async () => {
    const api = createFakeApi()
    api.seedMany(25)
    const ctx = await mountAt('/', { api })
    const gate = api.hold((r) => r.method === 'GET' && r.path === '/api/recipes' && 'before' in r.query)
    focusAndClick(ctx.get('さらに読み込む'))
    await settle()
    clickAway()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })

  it('「先頭から読み直す」：待っている間にクリックで印が外れたら、チップへ動かさない', async () => {
    const api = createFakeApi()
    const all = api.seedMany(25)
    const ctx = await mountAt('/?sort=updated', { api })
    api.editBehindTheScenes(all[0].id, { title: '直した' })
    await ctx.press('さらに読み込む')
    await settle(6)
    const gate = api.hold((r) => r.method === 'GET' && r.path === '/api/recipes' && !('before' in r.query))
    focusAndClick(ctx.get('更新があります。先頭から読み直す'))
    await settle()
    clickAway()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })

  it('詳細の「もう一度読み込む」：待っている間にクリックで印が外れたら、見出しへ動かさない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    api.networkDown('GET /api/recipes/:id')
    const ctx = await mountAt(`/recipes/${r.id}`, { api })
    const gate = api.hold('GET /api/recipes/:id')
    focusAndClick(ctx.get('もう一度読み込む'))
    await settle()
    clickAway()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })

  it('編集の「もう一度読み込む」も同じ', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt('/', { api, user: me })
    api.networkDown('GET /api/recipes/:id')
    await ctx.router.push(`/recipes/${r.id}/edit`)
    await settle(6)
    const gate = api.hold('GET /api/recipes/:id')
    focusAndClick(ctx.get('もう一度読み込む'))
    await settle()
    clickAway()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })

  it('削除の 403：待っている間にクリックで印が外れたら、「削除する」へ動かさない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    focusAndClick(ctx.get('削除する'))
    await settle()
    const gate = api.hold((q) => q.method === 'DELETE')
    focusAndClick(ctx.container.querySelector('.confirm button') as HTMLElement)
    await settle()
    clickAway()
    gate.respond(403, { code: 'forbidden', detail: 'この操作は許可されていません' })
    await settle(6)
    expect(ctx.container.querySelector('.confirm')).toBeNull()
    expect(active()).toBe(document.body)
  })

  it('ログアウト：待っている間にクリックで印が外れたら、「ログイン」へ動かさない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me })
    await ctx.openMenu()
    const gate = api.hold('POST /api/auth/logout')
    focusAndClick(ctx.get('ログアウト'))
    await settle()
    clickAway()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })

  it('印を移すときは、どこでも preventScroll を付ける（画面が飛ばない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    api.seedMany(25, me)
    api.networkDown('GET /api/recipes/:id')
    const ctx = await mountAt(`/recipes/${r.id}`, { api, user: me })
    const spy = vi.spyOn(HTMLElement.prototype, 'focus')
    const press = async (el: HTMLElement) => {
      el.focus()
      spy.mockClear()
      el.click()
      await settle(6)
      for (const call of spy.mock.calls) expect(call[0], el.textContent ?? '').toEqual({ preventScroll: true })
      return spy.mock.calls.length
    }
    // 詳細の「もう一度読み込む」→ 見出しへ
    expect(await press(ctx.get('もう一度読み込む'))).toBeGreaterThan(0)
    // 削除の確認の枠を開く → 枠の中へ、「やめる」→ 元の「削除する」へ
    expect(await press(ctx.get('削除する'))).toBeGreaterThan(0)
    expect(await press(ctx.get('やめる'))).toBeGreaterThan(0)
    // 一覧の「さらに読み込む」→ 新しいカードへ
    await ctx.router.push('/')
    await settle(6)
    expect(await press(ctx.get('さらに読み込む'))).toBeGreaterThan(0)
    // 投稿画面：行を消す → 入力欄へ、離れる確認 → 「このまま書く」へ、閉じる → 「やめる」へ
    await ctx.router.push('/recipes/new')
    await settle(6)
    await ctx.setRows('手順', [['切る'], ['焼く']])
    expect(await press(ctx.get('手順 2 を消す'))).toBeGreaterThan(0)
    expect(await press(ctx.get('やめる'))).toBeGreaterThan(0)
    expect(await press(ctx.get('このまま書く'))).toBeGreaterThan(0)
    // 書きかけがあるので、一覧へは確認の「移る」で移る
    ctx.get('やめる').click()
    await settle()
    ctx.get('移る').click()
    await settle(6)
    expect(ctx.pathname()).toBe('/')
    // ログアウト → 「ログイン」へ
    await ctx.openMenu()
    expect(await press(ctx.get('ログアウト'))).toBeGreaterThan(0)
    // 画面をいくつも開くので、既定の 5 秒では足りない（Windows はタイマーが粗い）
  }, 30_000)
})
