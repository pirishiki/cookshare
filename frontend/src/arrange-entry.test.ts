// 詳細画面に足す入口の場面：FA1・FA10・FA11（画面設計書 screen-design-arrange.md 2 節・8.1 節。API の arrange 欄は api-design-arrange.md 4 節）
// 「アレンジ元」の行・「🔍 差分を見る」・「🌱 アレンジして作る」・「🌳 家系図」・元の作者だけの「N 人がアレンジしました」・削除の確認の「N 件のアレンジが残ります」
// 落ちるテストを先に書く（画面はまだない）。画面は arrange の欄を計算せず、仕込みのまま出す。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, squash, isHidden, type Ctx } from './testing/harness'
import { createFakeApi, diffBody, dRow, type FakeApi, type FakeRequest, type FakeRecipe, type FakeUser } from './testing/fakeApi'

const FRAME = 'このレシピを削除しますか？'
const ARRANGE_BTN = '🌱 アレンジして作る'
const DIFF_LINK = '🔍 差分を見る'
const FAMILY_N = (n: number) => `🌳 家系図（${n} 件）`
const FAMILY_CHILD = '🌳 家系図を見る'
const isGetOf = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}`
const active = () => document.activeElement as HTMLElement | null
const hrefs = (ctx: Ctx) => ctx.buttons(/./).map((l) => ctx.hrefOf(l))

/** 帯（role="status"）のうち、その文字をふくむもの */
function band(ctx: Ctx, text: string): HTMLElement | undefined {
  return Array.from(ctx.container.querySelectorAll<HTMLElement>('[role="status"]')).find(
    (e) => !isHidden(e) && squash(e.textContent ?? '').includes(squash(text)),
  )
}

type World = {
  api: FakeApi
  me: FakeUser // みどり：元のレシピの作者
  mio: FakeUser
  root: FakeRecipe // 肉じゃが（元。みどりの）
  kid: FakeRecipe // 鶏肉の肉じゃが（子。みおの）
}
function world(): World {
  const api = createFakeApi()
  const me = api.seedUser() // みどり
  const mio = api.seedUser({ displayName: 'みお' })
  const root = api.seedRecipe({
    author: me,
    title: '肉じゃが',
    arrange: { familySize: 6, familyAuthorCount: 4, childCount: 3 },
  })
  const kid = api.seedRecipe({
    author: mio,
    title: '鶏肉の肉じゃが',
    arrange: { parentRecipeId: root.id, parentTitle: '肉じゃが', rootRecipeId: root.id, generation: 1, childCount: 1 },
  })
  api.seedDiff(
    kid.id,
    diffBody({
      parent: { id: root.id, title: '肉じゃが', deleted: false },
      rows: [dRow('added', null, { name: '鶏もも肉', amount: '300g' })],
      counts: { added: 1, removed: 0, changed: 0 },
    }),
  )
  return { api, me, mio, root, kid }
}

describe('FA10: 「アレンジ元」の行と「🔍 差分を見る」（子にだけ）', () => {
  it('親が生きている子：「アレンジ元：」＋親のタイトルのリンク（親の詳細へ）。右に「🔍 差分を見る」（差分へ）', async () => {
    const { api, root, kid } = world()
    const ctx = await mountAt(`/recipes/${kid.id}`, { api })
    expect(ctx.has('アレンジ元：肉じゃが')).toBe(true)
    const parentLink = ctx.buttons(/肉じゃが/).find((l) => ctx.hrefOf(l) === `/recipes/${root.id}`)
    expect(parentLink).toBeTruthy()
    expect(ctx.hrefOf(ctx.get(DIFF_LINK))).toBe(`/recipes/${kid.id}/diff`)
  })

  it('「🔍 差分を見る」を押すと、差分の画面へ移って、内容が出る', async () => {
    const { api, kid } = world()
    const ctx = await mountAt(`/recipes/${kid.id}`, { api })
    await ctx.press(DIFF_LINK)
    expect(ctx.pathname()).toBe(`/recipes/${kid.id}/diff`)
    expect(ctx.has('アレンジ元の比べ')).toBe(true)
  })

  it('親のタイトルは、いまの親のタイトル（arrange.parentTitle）をそのまま出す', async () => {
    const { api, root, kid } = world()
    api.setArrange(kid.id, { parentTitle: '名前を変えた肉じゃが' })
    const ctx = await mountAt(`/recipes/${kid.id}`, { api })
    expect(ctx.has('アレンジ元：名前を変えた肉じゃが')).toBe(true)
    expect(ctx.buttons(/名前を変えた肉じゃが/).some((l) => ctx.hrefOf(l) === `/recipes/${root.id}`)).toBe(true)
  })

  it('親が削除済み（parentDeleted）：「アレンジ元：削除されたレシピ」（リンクなし）。差分への入口は残る', async () => {
    const { api, root, kid } = world()
    api.setArrange(kid.id, { parentDeleted: true, parentTitle: null })
    api.removeBehindTheScenes(root.id)
    const ctx = await mountAt(`/recipes/${kid.id}`, { api })
    expect(ctx.has('アレンジ元：削除されたレシピ')).toBe(true)
    expect(hrefs(ctx)).not.toContain(`/recipes/${root.id}`)
    expect(ctx.has('null')).toBe(false)
    expect(ctx.hrefOf(ctx.get(DIFF_LINK))).toBe(`/recipes/${kid.id}/diff`)
  })

  it('元のレシピには、「アレンジ元」の行も「差分を見る」も出さない', async () => {
    const { api, root, kid } = world()
    const child = await mountAt(`/recipes/${kid.id}`, { api }) // 対照：子には出る
    expect(child.has('アレンジ元：')).toBe(true)
    expect(child.find(DIFF_LINK)).not.toBeNull()
    child.dispose()
    const ctx = await mountAt(`/recipes/${root.id}`, { api })
    expect(ctx.has('アレンジ元')).toBe(false)
    expect(ctx.find(DIFF_LINK)).toBeNull()
  })

  it('arrange を持たない返事（第 1 段階までの形）でも、いつもどおり開けて、アレンジの入口は出ない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const old = api.seedRecipe({ author: me, title: '卵焼き' }) // arrange なし
    const ctx = await mountAt(`/recipes/${old.id}`, { api })
    expect(ctx.has('卵焼き')).toBe(true)
    expect(ctx.has('アレンジ元')).toBe(false)
    expect(ctx.find(DIFF_LINK)).toBeNull()
    expect(ctx.find(FAMILY_CHILD)).toBeNull()
    expect(ctx.buttons(/家系図/)).toHaveLength(0)
    expect(band(ctx, 'アレンジしました')).toBeUndefined()
  })
})

describe('FA10: 家系図の入口（元は familySize が 2 以上のときだけ。子はいつでも）', () => {
  it('元で familySize が 6：「🌳 家系図（6 件）」。押すと家系図へ', async () => {
    const { api, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api })
    expect(ctx.hrefOf(ctx.get(FAMILY_N(6)))).toBe(`/recipes/${root.id}/family`)
    expect(ctx.find(FAMILY_CHILD)).toBeNull() // 元に「家系図を見る」（子の形）は出さない
  })

  it('familySize がちょうど 2 でも出る（件数は仕込みのまま）', async () => {
    const { api, root } = world()
    api.setArrange(root.id, { familySize: 2 })
    const ctx = await mountAt(`/recipes/${root.id}`, { api })
    expect(ctx.find(FAMILY_N(2))).not.toBeNull()
  })

  it.each([
    ['1（元だけ）', 1],
    ['0', 0],
    ['null', null],
  ])('元で familySize が %s：家系図の入口は出さない（子がいないので見せるものがない）', async (_n, size) => {
    const { api, root } = world()
    const control = await mountAt(`/recipes/${root.id}`, { api }) // 対照：familySize 6 なら出る
    expect(control.find(FAMILY_N(6))).not.toBeNull()
    control.dispose()
    api.setArrange(root.id, { familySize: size, childCount: 0, familyAuthorCount: 0 })
    const ctx = await mountAt(`/recipes/${root.id}`, { api })
    expect(ctx.buttons(/家系図/)).toHaveLength(0)
  })

  it('子：familySize は null なので、件数なしの「🌳 家系図を見る」がいつも出る', async () => {
    const { api, kid } = world()
    const ctx = await mountAt(`/recipes/${kid.id}`, { api })
    const link = ctx.get(FAMILY_CHILD)
    expect(ctx.hrefOf(link)).toBe(`/recipes/${kid.id}/family`)
    expect(squash(link.textContent ?? '')).not.toMatch(/\d+件/)
    expect(ctx.find(/家系図（/)).toBeNull()
  })

  it('子の親が削除済みでも、「🌳 家系図を見る」は出る', async () => {
    const { api, root, kid } = world()
    api.setArrange(kid.id, { parentDeleted: true, parentTitle: null })
    api.removeBehindTheScenes(root.id)
    const ctx = await mountAt(`/recipes/${kid.id}`, { api })
    expect(ctx.find(FAMILY_CHILD)).not.toBeNull()
  })

  it('押すと、家系図の画面へ移る', async () => {
    const { api, kid, root } = world()
    api.seedFamily(kid.id, {
      rootId: root.id,
      rootDeleted: false,
      focusId: kid.id,
      total: 2,
      truncated: false,
      nodes: [
        { id: root.id, parentId: null, deleted: false, title: '肉じゃが', author: { id: 1, displayName: 'みどり' }, createdAt: '2026-11-01T00:00:00Z', generation: 0, childCount: 1, changes: [], moreChanges: 0, stepChanges: 0 },
        { id: kid.id, parentId: root.id, deleted: false, title: '鶏肉の肉じゃが', author: { id: 2, displayName: 'みお' }, createdAt: '2026-11-03T00:00:00Z', generation: 1, childCount: 0, changes: [], moreChanges: 0, stepChanges: 0 },
      ],
    })
    const ctx = await mountAt(`/recipes/${kid.id}`, { api })
    await ctx.press(FAMILY_CHILD)
    expect(ctx.pathname()).toBe(`/recipes/${kid.id}/family`)
    expect(ctx.has('家系図')).toBe(true)
  })
})

describe('FA1: 「🌱 アレンジして作る」', () => {
  it('ログイン中：他人のレシピにも自分のレシピにも出る。行き先は /recipes/new?parent=<そのレシピの番号>', async () => {
    const { api, me, root, kid } = world()
    const others = await mountAt(`/recipes/${kid.id}`, { api, user: me }) // みおのレシピ（他人）
    expect(others.hrefOf(others.get(ARRANGE_BTN))).toBe(`/recipes/new?parent=${kid.id}`)
    others.dispose()
    const mine = await mountAt(`/recipes/${root.id}`, { api, user: me }) // 自分のレシピ
    expect(mine.hrefOf(mine.get(ARRANGE_BTN))).toBe(`/recipes/new?parent=${root.id}`)
  })

  it('子をアレンジするときの親は、その子（元のレシピではない）', async () => {
    const { api, me, root, kid } = world()
    const ctx = await mountAt(`/recipes/${kid.id}`, { api, user: me })
    expect(ctx.hrefOf(ctx.get(ARRANGE_BTN))).not.toContain(`parent=${root.id}`)
  })

  it('arrange を持たないレシピ（第 1 段階までの形）にも出る', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const old = api.seedRecipe({ author: me, title: '卵焼き' })
    const ctx = await mountAt(`/recipes/${old.id}`, { api, user: me })
    expect(ctx.hrefOf(ctx.get(ARRANGE_BTN))).toBe(`/recipes/new?parent=${old.id}`)
  })

  it('ログインなしでも出る。押すとログイン画面へ移り（戻り先は /recipes/new?parent=<番号>）、ログインしたらそこへ戻る', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api })
    await ctx.press(ARRANGE_BTN)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(`/recipes/new?parent=${root.id}`)
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.query().parent).toBe(String(root.id))
  })

  it('ログインなしで、続けて 2 回押しても、戻り先は 1 つのまま（ログイン画面を戻り先にしない）', async () => {
    const { api, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api })
    const btn = ctx.get(ARRANGE_BTN)
    btn.click()
    btn.click()
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(`/recipes/new?parent=${root.id}`)
  })

  it('ログイン中でも札が切れていて取り直せないときは、ログイン画面へ移り、戻り先は同じ', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    api.revokeAllSessions()
    await ctx.press(ARRANGE_BTN)
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(`/recipes/new?parent=${root.id}`)
  })
})

describe('FA10: 「N 人がアレンジしました」（元の作者本人にだけ）', () => {
  it('元の作者本人がログイン中：「4 人がアレンジしました」の帯（role="status"）が出る。急かす赤の帯（alert）にはしない', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    expect(band(ctx, '4 人がアレンジしました')).toBeTruthy()
    const alerts = Array.from(ctx.container.querySelectorAll('[role="alert"]')).filter((e) => (e.textContent ?? '').includes('アレンジしました'))
    expect(alerts).toHaveLength(0)
  })

  it('スマホ幅でも、同じく出る', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me, viewport: 'mobile' })
    expect(band(ctx, '4 人がアレンジしました')).toBeTruthy()
  })

  it('人数は familyAuthorCount のとおり（familySize から引き算しない）', async () => {
    const { api, me, root } = world()
    api.setArrange(root.id, { familySize: 6, familyAuthorCount: 1 })
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    expect(band(ctx, '1 人がアレンジしました')).toBeTruthy()
    expect(band(ctx, '5 人がアレンジしました')).toBeUndefined()
  })

  it('他人（ログイン中）には出さない。数は API で見えても、画面では知らせにしない', async () => {
    const { api, me, mio, root } = world()
    const author = await mountAt(`/recipes/${root.id}`, { api, user: me }) // 対照：作者本人には出る
    expect(band(author, '4 人がアレンジしました')).toBeTruthy()
    author.dispose()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: mio })
    expect(ctx.has('アレンジしました')).toBe(false)
    expect(ctx.has('人がアレンジ')).toBe(false)
  })

  it('ログインなしには出さない', async () => {
    const { api, me, root } = world()
    const author = await mountAt(`/recipes/${root.id}`, { api, user: me }) // 対照：作者本人には出る
    expect(band(author, '4 人がアレンジしました')).toBeTruthy()
    author.dispose()
    const ctx = await mountAt(`/recipes/${root.id}`, { api })
    expect(ctx.has('人がアレンジ')).toBe(false)
  })

  it.each([
    ['0 人', 0],
    ['null', null],
  ])('familyAuthorCount が %s のときは出さない（作者本人でも）', async (_n, n) => {
    const { api, me, root } = world()
    const control = await mountAt(`/recipes/${root.id}`, { api, user: me }) // 対照：4 人なら出る
    expect(band(control, '4 人がアレンジしました')).toBeTruthy()
    control.dispose()
    api.setArrange(root.id, { familyAuthorCount: n })
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    expect(ctx.has('人がアレンジ')).toBe(false)
  })

  it('子の詳細には出さない（familyAuthorCount が null）。元の作者が子を開いても', async () => {
    const { api, me, root, kid } = world()
    const onRoot = await mountAt(`/recipes/${root.id}`, { api, user: me }) // 対照：元には出る
    expect(band(onRoot, '4 人がアレンジしました')).toBeTruthy()
    onRoot.dispose()
    const ctx = await mountAt(`/recipes/${kid.id}`, { api, user: me })
    expect(ctx.has('人がアレンジ')).toBe(false)
  })

  it('開いたままログアウトしたら帯が消え、別の人がログインして戻っても出ない。元の作者がログインし直すと、また出る', async () => {
    const { api, me, mio, root } = world()
    const detail = `/recipes/${root.id}`
    const ctx = await mountAt(detail, { api, user: me })
    expect(band(ctx, '4 人がアレンジしました')).toBeTruthy()

    await ctx.openMenu()
    await ctx.press('ログアウト')
    if (ctx.pathname() !== detail) await ctx.router.push(detail)
    await settle(6)
    expect(ctx.has('人がアレンジ')).toBe(false)

    await ctx.router.push(`/login?redirect=${encodeURIComponent(detail)}`)
    await ctx.logIn(mio)
    expect(ctx.pathname()).toBe(detail)
    expect(ctx.has('人がアレンジ')).toBe(false)

    await ctx.openMenu()
    await ctx.press('ログアウト')
    await ctx.router.push(`/login?redirect=${encodeURIComponent(detail)}`)
    await ctx.logIn(me)
    expect(ctx.pathname()).toBe(detail)
    expect(band(ctx, '4 人がアレンジしました')).toBeTruthy()
  })
})

describe('FA11: 削除の確認の「N 件のアレンジが残ります」', () => {
  const line = (n: number) => `${n} 件のアレンジが残ります（家系図には「削除されたレシピ」と出ます）`
  const frameButton = (ctx: Ctx, name: string) =>
    Array.from(ctx.box(FRAME)!.querySelectorAll('button')).find((b) => squash(b.textContent ?? '') === squash(name)) as HTMLElement

  it('childCount が 3：確認の枠に 1 行足す。「削除する」「やめる」は今までどおり', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    expect(ctx.has('アレンジが残ります')).toBe(false) // 枠を開くまでは出さない
    await ctx.press('削除する')
    expect(ctx.has(FRAME)).toBe(true)
    expect(squash(ctx.box(FRAME)!.textContent ?? '')).toContain(squash(line(3)))
    expect(frameButton(ctx, '削除する')).toBeTruthy()
    expect(frameButton(ctx, 'やめる')).toBeTruthy()
  })

  it('件数は arrange.childCount のとおり（1 件でも 12 件でも）', async () => {
    const { api, me, root } = world()
    for (const n of [1, 12]) {
      api.setArrange(root.id, { childCount: n })
      const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
      await ctx.press('削除する')
      expect(squash(ctx.box(FRAME)!.textContent ?? '')).toContain(squash(line(n)))
      ctx.dispose()
    }
  })

  it('childCount が 0 のとき、arrange を持たないときは、その 1 行を出さない', async () => {
    const { api, me, root } = world()
    const control = await mountAt(`/recipes/${root.id}`, { api, user: me }) // 対照：3 件なら出る
    await control.press('削除する')
    expect(control.has('アレンジが残ります')).toBe(true)
    control.dispose()
    api.setArrange(root.id, { childCount: 0 })
    const zero = await mountAt(`/recipes/${root.id}`, { api, user: me })
    await zero.press('削除する')
    expect(zero.has(FRAME)).toBe(true)
    expect(zero.has('アレンジが残ります')).toBe(false)
    zero.dispose()
    const old = api.seedRecipe({ author: me, title: '卵焼き' }) // arrange なし
    const none = await mountAt(`/recipes/${old.id}`, { api, user: me })
    await none.press('削除する')
    expect(none.has(FRAME)).toBe(true)
    expect(none.has('アレンジが残ります')).toBe(false)
  })

  it('「やめる」で閉じると 1 行も消え、印は元の「削除する」へ戻る。開いたときの印は枠の中のボタン', async () => {
    const { api, me, root } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    const opener = ctx.get('削除する')
    opener.focus()
    opener.click()
    await settle()
    expect(ctx.has('3 件のアレンジが残ります')).toBe(true)
    expect(ctx.box(FRAME)!.contains(active())).toBe(true)
    expect(active()).not.toBe(document.body)
    const cancel = frameButton(ctx, 'やめる')
    cancel.focus()
    cancel.click()
    await settle()
    expect(ctx.has('アレンジが残ります')).toBe(false)
    expect(active()).toBe(ctx.get('削除する'))
  })

  it('1 行が出ていても、枠の「削除する」で削除でき、一覧へ戻る（子は残る）', async () => {
    const { api, me, root, kid } = world()
    const ctx = await mountAt(`/recipes/${root.id}`, { api, user: me })
    await ctx.press('削除する')
    expect(ctx.has('3 件のアレンジが残ります')).toBe(true)
    await ctx.press(frameButton(ctx, '削除する'))
    await settle(6)
    expect(api.recipes.some((r) => r.id === root.id)).toBe(false)
    expect(api.recipes.some((r) => r.id === kid.id)).toBe(true)
    expect(ctx.pathname()).toBe('/')
  })

  it('子（アレンジ）自身の削除でも、その子に子がいれば 1 行が出る。いなければ出ない', async () => {
    const { api, mio, kid } = world() // kid の childCount は 1
    const withKids = await mountAt(`/recipes/${kid.id}`, { api, user: mio })
    await withKids.press('削除する')
    expect(squash(withKids.box(FRAME)!.textContent ?? '')).toContain(squash(line(1)))
    withKids.dispose()
    api.setArrange(kid.id, { childCount: 0 })
    const noKids = await mountAt(`/recipes/${kid.id}`, { api, user: mio })
    await noKids.press('削除する')
    expect(noKids.has('アレンジが残ります')).toBe(false)
  })
})

describe('FA10: 古い返事（別のレシピへ移ったあとに遅れて届く）', () => {
  it('前のレシピ（子）の返事が遅れて届いても、いまのレシピ（アレンジを持たない）に「アレンジ元」「差分」「家系図」を足さない', async () => {
    const { api, me, kid } = world()
    const plain = api.seedRecipe({ author: me, title: '卵焼き' }) // arrange なし
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isGetOf(kid.id))
    void ctx.router.push(`/recipes/${kid.id}`)
    await settle()
    expect(gate.pending).toBe(1)
    void ctx.router.push(`/recipes/${plain.id}`)
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe(`/recipes/${plain.id}`)
    expect(ctx.has('卵焼き')).toBe(true)
    expect(ctx.hrefOf(ctx.get(ARRANGE_BTN))).toBe(`/recipes/new?parent=${plain.id}`)
    expect(ctx.has('アレンジ元')).toBe(false)
    expect(ctx.find(DIFF_LINK)).toBeNull()
    expect(ctx.buttons(/家系図/)).toHaveLength(0)
    expect(ctx.has('鶏肉の肉じゃが')).toBe(false)
  })

  it('入口のリンクの行き先は、いま開いているレシピの番号（前のレシピの番号ではない）', async () => {
    const { api, root, kid } = world()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isGetOf(kid.id))
    void ctx.router.push(`/recipes/${kid.id}`)
    await settle()
    void ctx.router.push(`/recipes/${root.id}`)
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.hrefOf(ctx.get(ARRANGE_BTN))).toBe(`/recipes/new?parent=${root.id}`)
    expect(ctx.hrefOf(ctx.get(FAMILY_N(6)))).toBe(`/recipes/${root.id}/family`)
    expect(ctx.find(DIFF_LINK)).toBeNull()
  })

  it('前のレシピ（元の作者の「N 人」つき）の返事が遅れて届いても、いまのレシピに帯を出さない', async () => {
    const { api, me, root } = world()
    const plain = api.seedRecipe({ author: me, title: '卵焼き', arrange: {} })
    const ctx = await mountAt('/', { api, user: me })
    const gate = api.hold(isGetOf(root.id))
    void ctx.router.push(`/recipes/${root.id}`)
    await settle()
    void ctx.router.push(`/recipes/${plain.id}`)
    await settle(6)
    gate.release()
    await settle(8)
    expect(ctx.has('人がアレンジ')).toBe(false)
    expect(ctx.has('卵焼き')).toBe(true)
    expect(ctx.hrefOf(ctx.get(ARRANGE_BTN))).toBe(`/recipes/new?parent=${plain.id}`)
  })
})
