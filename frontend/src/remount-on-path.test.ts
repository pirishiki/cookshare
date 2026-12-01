// 道の番号（URL のパスの値）が変わったら、画面の部品を必ず作り直す（2026-12-01、4-1 の C-F6 の再レビュー 2 回目の必須 F1・ユーザー決定 B）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」。状態を持つ：はい（預かり・送信中）。
// 受付の守りは「画面を離れた＝部品が外れた（leave）」を前提にする。前は App.vue の <RouterView /> に key がなく、
// 編集の画面は番号が変わっても部品を使い回して watch で読み直したので、/recipes/1/edit → 2 → 1 と戻っても書き手は「画面にいる」のままで、
// 1 で送った保存の古い成功が、戻って直した預かりを外していた（入力が黙って消える）。
// 1. 実物の通し：編集の 1 → 2 → 1 で、戻って直した入力が、古い保存の成功のあとも預かりに残る
// 2. 番号のある全部の道（ルーターの一覧から作る。足した道も入る）：番号が変わったら、画面の要素が別のもの（作り直し）になる。
//    同じパスの中の ? の切りかえ（一覧の ?sort・マイ記録の ?tab）は、この決まりの外（作り直さない。預かりの画面の口を持たない画面）。
//    投稿の画面は ?parent・?revenge で NewEntry が作り直す（NewEntry.vue の viewKey）
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountAt, settle, setValue } from './testing/harness'
import { createFakeApi } from './testing/fakeApi'

vi.setConfig({ testTimeout: 60000 })

const isPut = (r: { method: string; path: string }) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
type Inst = { uid: number; parent: Inst | null; type: { name?: string; __name?: string } }
/** 要素から、それを描いた部品を上へたどり、RouterView のすぐ下の部品（画面）の番号を返す（Vue が開発の版で要素に付ける印を読む） */
function routeComponentUid(el: Element | null): number | null {
  let i = (el as unknown as { __vueParentComponent?: Inst } | null)?.__vueParentComponent ?? null
  while (i && i.parent && i.parent.type.name !== 'RouterView') i = i.parent
  return i && i.parent ? i.uid : null
}
/** 要素から上へたどり、名前が name の部品の番号を返す（見つからなければ null） */
function componentUid(el: Element | null, name: string): number | null {
  for (let i = (el as unknown as { __vueParentComponent?: Inst } | null)?.__vueParentComponent ?? null; i; i = i.parent) {
    if (i.type.__name === name || i.type.name === name) return i.uid
  }
  return null
}
async function hide() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  Reflect.deleteProperty(document, 'visibilityState')
}

describe('編集：1 → 2 → 1 と戻って直した入力は、1 で送った保存の古い成功で消えない', () => {
  // 返事の軸（2026-12-01、C-F6 の再レビュー 3 回目の推奨 6：前は成功だけだった）：成功は外す道、確かな失敗（400・409）は送る前に戻す・
  // 送っていない書きかけとして残す道、403 は空にする道、結果が分からない（通信切れ・500）は書かない道。どれも戻って直した入力を消さない
  // 409 は本物の形（いまの詳細 recipe つき。backend/recipes.go の conflictBody）で、送った中身と同じ（前の送信で保存されていた＝成功と同じ）と
  // ちがう（食いちがい）の 2 つ（2026-12-01、C-F6 の再レビュー 4 回目の推奨 4）
  type G = { release: () => void; respond: (s: number, b?: unknown) => void; fail: () => void; requests: { body: unknown }[] }
  type Api = ReturnType<typeof createFakeApi>
  const conflict = (g: G, api: Api, id: number, same: boolean) => {
    const now = api.detailOf(id) as Record<string, unknown>
    const recipe = same ? { ...now, ...(g.requests[0]?.body as object), id, version: Number(now.version) + 1 } : { ...now, title: '先に保存された別の中身', version: Number(now.version) + 1 }
    g.respond(409, { code: 'conflict', detail: 'ほかの画面で先に変更されました。開き直してください', recipe })
  }
  it.each([
    ['成功（200）', (g: G) => g.release()],
    ['確かな失敗（400）', (g: G) => g.respond(400, { code: 'validation', detail: '入力にまちがいがあります', fields: { title: '長すぎます' } })],
    ['409・送った中身と同じ（前の送信で保存されていた）', (g: G, api: Api, id: number) => conflict(g, api, id, true)],
    ['409・ちがう中身（食いちがい）', (g: G, api: Api, id: number) => conflict(g, api, id, false)],
    ['編集できない（403）', (g: G) => g.respond(403, { code: 'forbidden', detail: 'このレシピは編集できません' })],
    ['通信切れ', (g: G) => g.fail()],
    ['サーバーの失敗（500）', (g: G) => g.respond(500, { code: 'internal', detail: 'サーバーで問題が起きました' })],
  ] as const)('%s', async (_n, finish) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r1 = api.seedRecipe({ author: me, title: '肉じゃが' })
    const r2 = api.seedRecipe({ author: me, title: 'カレー' })
    const ctx = await mountAt(`/recipes/${r1.id}/edit`, { api, user: me })
    await settle(6)
    setValue(ctx.field('タイトル'), '送った中身')
    await settle(2)
    const gate = api.hold(isPut)
    await ctx.press('保存する')
    await settle(2)
    await hide() // 送っている間に隠れる：送った中身を預かりに書く
    for (const id of [r2.id, r1.id]) {
      const nav = ctx.router.push(`/recipes/${id}/edit`)
      await settle()
      if (ctx.has('入力は預かってあります。移りますか？')) await ctx.press('移る')
      await nav
      await settle(6)
    }
    expect(ctx.pathname()).toBe(`/recipes/${r1.id}/edit`)
    setValue(ctx.field('タイトル'), '戻って直した中身')
    await settle(3)
    expect(ctx.sessionStorage.holds('戻って直した中身'), '前提：戻った画面の直しが預かりに入った').toBe(true)
    finish(gate, api, r1.id)
    await settle(8)
    expect(ctx.sessionStorage.holds('戻って直した中身'), '古い成功が、戻って直した預かりを外さない').toBe(true)
    expect(ctx.field('タイトル').value).toBe('戻って直した中身')
  })
})

// 2026-12-01、C-F6 の再レビュー 4 回目の小さい S-6：投稿（アレンジ）の A → B → A の通し。前は編集だけで、投稿は「作り直す」ことしか見ていなかった
describe('投稿：アレンジ A → B → A と戻って直した入力は、A で送った投稿の古い返事で消えない', () => {
  const isPost = (r: { method: string; path: string }) => r.method === 'POST' && r.path === '/api/recipes'
  type G = { release: () => void; respond: (s: number, b?: unknown, h?: Record<string, string>) => void; respondRaw: (s: number, t: string, c?: string) => void; fail: () => void }
  type Api = ReturnType<typeof createFakeApi>
  // 返事は表 2（left-hidden-matrix の投稿の 13）と同じ軸（2026-12-01、再レビュー 5 回目の小さい S3：前は 6 つだった）。時間切れは偽の時計で進める
  afterEach(() => {
    vi.useRealTimers()
  })
  it.each([
    ['成功（201）', (g: G) => g.release()],
    [
      '200 の中身ちがい（別のレシピへ引き継ぎ）',
      (g: G) => g.respond(200, { recipe: { id: 999, title: '先に保存された別の中身', description: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'], version: 1 } }),
    ],
    ['消えた（404）', (g: G) => g.respond(404, { code: 'not_found', detail: '見つかりませんでした' })],
    [
      '札切れ',
      (g: G, api: Api) => {
        api.expireRefreshTokens()
        g.respond(401, { code: 'unauthorized', detail: 'ログインし直してください' })
      },
    ],
    ['502（途中の機械）', (g: G) => g.respondRaw(502, '<html><body>502 Bad Gateway</body></html>', 'text/html')],
    ['読めない 2xx', (g: G) => g.respondRaw(200, '{ 読めない', 'application/json')],
    ['code のない 4xx', (g: G) => g.respondRaw(400, '<html><body>400 Bad Request</body></html>', 'text/html')],
    ['時間切れ', null],
    ['確かな失敗（400）', (g: G) => g.respond(400, { code: 'validation', detail: '入力にまちがいがあります', fields: { title: '長すぎます' } })],
    [
      '番号札の食いちがい（409）',
      (g: G) => g.respond(409, { code: 'conflict', detail: 'この番号札は、別のレシピの操作ですでに使われています。もう一度、やり直してください', fields: { idempotencyKey: '番号札が別のレシピで使われています' } }),
    ],
    ['上限（429）', (g: G) => g.respond(429, { code: 'post_rate', detail: '短い間に、たくさん投稿されました。しばらくしてから、もう一度投稿してください' }, { 'Retry-After': '120' })],
    ['通信切れ', (g: G) => g.fail()],
    ['サーバーの失敗（500）', (g: G) => g.respond(500, { code: 'internal', detail: 'サーバーで問題が起きました' })],
  ] as const)('%s', async (_n, finish) => {
    if (finish === null) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const api = createFakeApi()
    const me = api.seedUser()
    const other = api.seedUser()
    const a = api.seedRecipe({ author: other, title: '肉じゃが' })
    const b = api.seedRecipe({ author: other, title: 'カレー' })
    const ctx = await mountAt(`/recipes/new?parent=${a.id}`, { api, user: me })
    await settle(8)
    setValue(ctx.field('タイトル'), '送った中身')
    await settle(2)
    const gate = finish === null ? null : api.hold(isPost)
    if (finish === null) api.hangUntilTimeout(isPost)
    await ctx.press('投稿する')
    await settle(2)
    await hide() // 送っている間に隠れる：送った中身を預かりに書く
    for (const id of [b.id, a.id]) {
      const nav = ctx.router.push(`/recipes/new?parent=${id}`)
      await settle()
      if (ctx.has('移りますか？')) await ctx.press('移る')
      await nav
      await settle(8)
    }
    expect(ctx.router.currentRoute.value.fullPath).toBe(`/recipes/new?parent=${a.id}`)
    expect(ctx.field('タイトル').value, '前提：戻った画面に、送った中身の預かりが戻った').toBe('送った中身')
    setValue(ctx.field('タイトル'), '戻って直した中身')
    await settle(3)
    expect(ctx.sessionStorage.holds('戻って直した中身'), '前提：戻った画面の直しが預かりに入った').toBe(true)
    if (finish !== null && gate) finish(gate, api)
    else {
      await vi.advanceTimersByTimeAsync(30_001)
      expect(api.calls.filter(isPost).some((r) => r.signal?.aborted), '前提：古い画面の送信が、時間切れで中止された').toBe(true)
    }
    await settle(8)
    expect(ctx.sessionStorage.holds('戻って直した中身'), '古い返事が、戻って直した預かりを外さない・書きかえない').toBe(true)
    expect(ctx.field('タイトル').value).toBe('戻って直した中身')
  })
})

// 預かりの画面の口を持つ部品（NewView・CookSection・EditView）は、それぞれ「何の預かりか」が変わったら作り直す。
// 画面の口を持つ部品の一覧は screen-stash-branches-static.test.ts の「依頼書を出すファイル」と同じ（afterLogin.ts は部品でない）
describe('預かりの画面の口を持つ部品：何の預かりかが変わったら作り直す', () => {
  it.each([
    // 投稿：?parent・?revenge が変わる（NewEntry.vue の viewKey）。field で探す欄は、どの形の投稿画面にもある「タイトル」
    ['NewView', 'アレンジ A → アレンジ B', (a: number) => `/recipes/new?parent=${a}`, (b: number) => `/recipes/new?parent=${b}`],
    ['NewView', 'アレンジ → ふつうの投稿', (a: number) => `/recipes/new?parent=${a}`, () => '/recipes/new'],
    ['NewView', 'ふつうの投稿 → アレンジ', () => '/recipes/new', (b: number) => `/recipes/new?parent=${b}`],
    ['EditView', '編集 A → 編集 B', (a: number) => `/recipes/${a}/edit`, (b: number) => `/recipes/${b}/edit`],
  ] as const)('%s：%s', async (name, _n, from, to) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const a = api.seedRecipe({ author: me, title: '肉じゃが' })
    const b = api.seedRecipe({ author: me, title: 'カレー' })
    const ctx = await mountAt(from(a.id), { api, user: me })
    await settle(8)
    const before = componentUid(ctx.field('タイトル'), name)
    expect(before, `前提：${name} が見つかる`).not.toBeNull()
    const nav = ctx.router.push(to(b.id))
    await settle()
    if (ctx.has('移りますか？')) await ctx.press('移る')
    await nav
    await settle(8)
    expect(ctx.pathname() + (ctx.router.currentRoute.value.fullPath.includes('?') ? '?' + ctx.router.currentRoute.value.fullPath.split('?')[1] : '')).toBe(to(b.id))
    const after = componentUid(ctx.field('タイトル'), name)
    expect(after, `前提：移ったあとも ${name} が見つかる`).not.toBeNull()
    expect(after, `${name} を作り直す（使い回さない）`).not.toBe(before)
  })
  it('CookSection：詳細 A → 詳細 B（DetailView の :key="recipe.id"）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const other = api.seedUser()
    const a = api.seedRecipe({ author: other, title: '肉じゃが' })
    const b = api.seedRecipe({ author: other, title: 'カレー' })
    const ctx = await mountAt(`/recipes/${a.id}`, { api, user: me })
    await settle(8)
    const cookEl = () => ctx.container.querySelector('section.cook-section h2')
    const before = componentUid(cookEl(), 'CookSection')
    expect(before, '前提：CookSection が見つかる').not.toBeNull()
    await ctx.router.push(`/recipes/${b.id}`)
    await settle(8)
    const after = componentUid(cookEl(), 'CookSection')
    expect(after, '前提：移ったあとも CookSection が見つかる').not.toBeNull()
    expect(after, 'CookSection を作り直す（使い回さない）').not.toBe(before)
  })
})

describe('番号のある全部の道：番号が変わったら画面を作り直す', () => {
  it('道の一覧を読めている（0 件で緑にしない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me })
    const paths = ctx.router.getRoutes().map((r: { path: string }) => r.path).filter((p: string) => p.includes(':id'))
    expect(paths.length).toBeGreaterThanOrEqual(7)
  })
  it('各道で、番号 A → B に移ると、画面の要素が別のものになる', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const other = api.seedUser()
    const a = api.seedRecipe({ author: me, title: '肉じゃが' })
    const b = api.seedRecipe({ author: me, title: 'カレー' })
    const probe = await mountAt('/', { api, user: me })
    const paths = probe.router.getRoutes().map((r: { path: string }) => r.path).filter((p: string) => p.includes(':id'))
    probe.dispose()
    const failed: string[] = []
    for (const p of paths) {
      const ids = p.startsWith('/users/') ? [me.id, other.id] : [a.id, b.id]
      const ctx = await mountAt(p.replace(':id', String(ids[0])), { api, user: me })
      await settle(6)
      // 画面の部品（RouterView のすぐ下の部品）の番号。要素で比べると、読み込み中と読めたあとで一番外の要素が切りかわる画面
      // （編集）が、使い回しても「別の要素」になり偽の合格になる（2026-12-01 に実際に起きた）ので、部品そのものを比べる
      const page = () => routeComponentUid(ctx.container.querySelector('main.page')?.lastElementChild ?? null)
      const before = page()
      if (before === null) {
        failed.push(`${p}：画面の要素が見つからない`)
        ctx.dispose()
        continue
      }
      const nav = ctx.router.push(p.replace(':id', String(ids[1])))
      await settle()
      if (ctx.has('移りますか？')) await ctx.press('移る')
      await nav
      await settle(6)
      if (ctx.pathname() !== p.replace(':id', String(ids[1]))) failed.push(`${p}：移れていない（${ctx.pathname()}）`)
      else if (page() === null) failed.push(`${p}：移ったあとの画面の部品が見つからない`)
      else if (page() === before) failed.push(`${p}：画面を使い回した（作り直していない）`)
      ctx.dispose()
    }
    expect(failed).toEqual([])
  })
})
