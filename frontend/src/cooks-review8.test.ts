// 第 3 段階 3-1・作ってみた（画面）：Sonnet の再レビューの指摘 1〜5 と、ユーザーが決めた指摘 3 の A（2026-11-21。docs/screen-design-stage3.md 6 節の SC75〜SC79）。
// 実装を直す前に書いた落ちるテスト。
// - SC75（指摘 1）：「記録 N に書いていたコツ」の一言は 1 つにまとめ、ほかの一言の上限で押し出さない（文がどこにも残らなくなるため）
// - SC76（指摘 2）：一言の帯は、利用者の文の改行を残し、長い英数字を折り返す（UserText と同じ。見た目は e2e）
// - SC77（指摘 3・A）：前の送信の結果が分からない札 K があるとき、札切れ（401）・確かな失敗（400・429）でも K と「送った」を残す。
//   😋 のときの 😅 の書きかけは、同じ札 K で預ける（送り直して 😋 が返れば F2 の「中身がちがう」の一言の流れ）
// - SC78（指摘 4）：壊れたコツの預かり（v2 の tips）は知らせて捨てる（読める記録のコツは残す）。一言は 1 回だけ。長い文・HTML のような文もそのまま出す
// - SC79（指摘 5）：記録を送っている間に開いた画面（詳細の myLast が古い）は、送っている間はコツの成功の画面を開かず、返事のあと、いまの記録で開き直す
import { afterEach, describe, it, expect, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mountAt, settle, click, MemoryStorage, type Ctx } from './testing/harness'
import { isCookPost } from './testing/fakeApi'
import { CK, world, urlOf, panel, failForm } from './testing/cooksScenes'
import { PENDING_COOK_KEY } from './cookStore'
import { DRAFT_UNREADABLE, PENDING_RESTORED } from './draft'
import { tipOtherRecord, tipsOtherRecords } from './cookText'
import { createFlash } from './flash'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
function pendingOf(ctx: Ctx, userId: number, recipeId: number): any {
  const raw = ctx.sessionStorage.getItem(PENDING_COOK_KEY)
  return raw ? JSON.parse(raw)[`${userId}:${recipeId}`] ?? null : null
}
function seed(s: MemoryStorage, userId: number, recipeId: number, entry: Record<string, unknown>) {
  s.setItem(PENDING_COOK_KEY, JSON.stringify({ [`${userId}:${recipeId}`]: { v: 2, userId, recipeId, savedAt: Date.now(), ...entry } }))
}
const go = async (ctx: Ctx, url: string) => {
  await ctx.router.push(url)
  await settle(6)
}
async function relogin(ctx: Ctx, u: { email: string; password: string }, url: string) {
  await ctx.openMenu()
  await ctx.press('ログアウト')
  await settle(4)
  await ctx.router.push(`/login?redirect=${encodeURIComponent(url)}`)
  await ctx.logIn(u)
  await settle(6)
}
/** 画面の一言の帯（App.vue の知らせ） */
const flashes = (ctx: Ctx) => Array.from(ctx.container.querySelectorAll<HTMLElement>('.banner')).map((e) => e.textContent ?? '')
const count = (ctx: Ctx, text: string) => flashes(ctx).filter((t) => t.includes(text)).length

describe('SC75（指摘 1）：ほかの記録のコツの一言は 1 つにまとめ、押し出さない', () => {
  it('記録 1・2・3 のコツの預かりで、いまの記録が 4：3 つの文が全部、1 つの一言に出る（戻しましたと並んでも消えない）', async () => {
    const { api, me, r1 } = world()
    const ids = [1, 2, 3, 4].map(() => api.seedCook({ user: me, recipe: r1 }).id)
    const s = new MemoryStorage()
    seed(s, me.id, r1.id, { tips: { [ids[0]]: 'コツ1', [ids[1]]: 'コツ2', [ids[2]]: 'コツ3', [ids[3]]: 'いまのコツ' } })
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    const msg = tipsOtherRecords([
      { cookId: ids[0], body: 'コツ1' },
      { cookId: ids[1], body: 'コツ2' },
      { cookId: ids[2], body: 'コツ3' },
    ])
    expect(count(ctx, msg), '1 つの一言').toBe(1)
    expect(ctx.has(PENDING_RESTORED)).toBe(true)
    expect(pendingOf(ctx, me.id, r1.id)?.tips).toEqual({ [ids[3]]: 'いまのコツ' })
  })
  it('知らせの上限（3 件）を超えるほかの一言が出ても、コツの文の一言は押し出さない', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }] })
    await router.push('/')
    const f = createFlash(router)
    const msg = tipOtherRecord(1, 'コツ1')
    f.show(msg, 'notice', { keep: true })
    for (const t of ['a', 'b', 'c', 'd']) f.show(t, 'notice')
    expect(f.state.items.map((i) => i.text)).toContain(msg)
  })
  it('clear したあとは keep の印が残らない：同じ文を keep なしで出し直せば、上限で捨てられる（hide・画面移動と同じ）', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: {} }] })
    await router.push('/')
    const f = createFlash(router)
    const msg = tipOtherRecord(1, 'コツ1')
    f.show(msg, 'notice', { keep: true })
    f.clear()
    f.show(msg, 'notice') // keep なし：ふつうの知らせ（いちばん古いので、上限を超えると捨てられる）
    for (const t of ['a', 'b', 'c']) f.show(t, 'notice')
    expect(f.state.items.map((i) => i.text)).not.toContain(msg)
  })
})

describe('SC76（指摘 2）：一言の帯は、改行を残し長い英数字を折り返す', () => {
  it('知らせの帯に white-space: pre-wrap と overflow-wrap: anywhere', async () => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    api.seedCook({ user: me, recipe: r1 })
    const s = new MemoryStorage()
    const long = 'a'.repeat(200)
    seed(s, me.id, r1.id, { tips: { [c1]: long } })
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    const el = Array.from(ctx.container.querySelectorAll<HTMLElement>('.banner')).find((e) => (e.textContent ?? '').includes(long))
    expect(el, '一言がある').toBeDefined()
    const st = getComputedStyle(el!)
    expect(st.whiteSpace).toBe('pre-wrap')
    expect(st.overflowWrap).toBe('anywhere')
  })
})

describe('SC77（指摘 3・A）：前の送信の結果が分からない札 K は、札切れ・確かな失敗でも残す', () => {
  /** 😋 を結果の分からない失敗にして、札 K（「送った」）を作る */
  async function uncertainGood(ctx: Ctx, api: ReturnType<typeof world>['api'], me: { id: number }, r1: { id: number }) {
    api.networkDown(isCookPost)
    await ctx.press(CK.GOOD)
    await settle(4)
    const p = pendingOf(ctx, me.id, r1.id)?.cook
    expect(p?.sent, '（準備）K は「送った」').toBe(true)
    return p.key as string
  }
  it('札切れ・😋 のときに 😅 の書きかけ：書きかけを同じ札 K・「送った」で預ける', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const k = await uncertainGood(ctx, api, me, r1)
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await relogin(ctx, me, urlOf(r1))
    gate.release()
    await settle(8)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: k, sent: true, result: 'fail', note: MEMO })
  })
  it('確かな失敗（429）・😋 だけ：K の預かりを外さず「送った」のまま', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const k = await uncertainGood(ctx, api, me, r1)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: k, sent: true })
  })
  it('確かな失敗（429）・😅 の書きかけ：同じ札 K で、「送った」を下げない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD)
    await settle(4)
    const k = pendingOf(ctx, me.id, r1.id)?.cook?.key
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: k, sent: true, note: MEMO })
  })
  it('ログアウトしたまま確かな失敗・😋 だけ：K の預かりを外さない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const k = await uncertainGood(ctx, api, me, r1)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key: k, sent: true })
  })
  it('対：前の送信がない札の確かな失敗・😋 だけ：預かりを外す（今までどおり）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD))
    await settle(4)
    gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(6)
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })
})

describe('SC78（指摘 4）：壊れたコツの預かり・一言の回数・文の中身', () => {
  it.each([
    ['配列', [1, 2]],
    ['番号でないキー abc', { abc: 'x' }],
    ['0', { 0: 'x' }],
    ['01', { '01': 'x' }],
    ['17 桁', { '12345678901234567': 'x' }],
    ['文でない値', { '5': 3 }],
  ] as const)('tips が壊れている（%s）：「読み取れなかった」の一言を出し、読める記録のコツは残す', async (_n, bad) => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    const s = new MemoryStorage()
    // 読める 1 つ（いまの記録 c1）と、壊れたもの。配列のときは tips 全体が壊れている
    const tips = Array.isArray(bad) ? bad : { [c1]: '読めるコツ', ...bad }
    seed(s, me.id, r1.id, { tips })
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    expect(ctx.has(DRAFT_UNREADABLE)).toBe(true)
    if (!Array.isArray(bad)) {
      expect((ctx.field(CK.TIP_LABEL) as HTMLInputElement).value).toBe('読めるコツ')
      expect(pendingOf(ctx, me.id, r1.id)?.tips).toEqual({ [c1]: '読めるコツ' })
    } else expect(panel(ctx)).toBeNull()
  })
  it('A→B→A と開き直しが重なっても、ほかの記録のコツの一言は 1 回だけ', async () => {
    const { api, me, r1, r2 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    api.seedCook({ user: me, recipe: r1 })
    const s = new MemoryStorage()
    seed(s, me.id, r1.id, { tips: { [c1]: 'コツ1' } })
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    const msg = tipOtherRecord(c1, 'コツ1')
    expect(count(ctx, msg)).toBe(1)
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(count(ctx, msg), '戻っても、もう出ない（外したので）').toBe(0)
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })
  it('長い文・改行・HTML のような文も、そのまま字として出す', async () => {
    const { api, me, r1 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    api.seedCook({ user: me, recipe: r1 })
    const s = new MemoryStorage()
    const body = '<b>太字</b>\n2 行目' + '🍙'.repeat(190)
    seed(s, me.id, r1.id, { tips: { [c1]: body } })
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: s })
    expect(count(ctx, tipOtherRecord(c1, body))).toBe(1)
    expect(ctx.container.querySelector('.banner b'), 'HTML として読まない').toBeNull()
  })
})

describe('SC79（指摘 5）：記録を送っている間に開いた画面（myLast が古い）', () => {
  async function scene(how: 'ok' | 'certain') {
    const { api, me, r1, r2 } = world()
    const c1 = api.seedCook({ user: me, recipe: r1 }).id
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.GOOD)) // 記録 2 を送っている
    await settle(4)
    await go(ctx, urlOf(r2))
    // 別のタブなどで預けた、記録 1 のコツ
    ctx.sessionStorage.setItem(PENDING_COOK_KEY, JSON.stringify({ ...JSON.parse(ctx.sessionStorage.getItem(PENDING_COOK_KEY) ?? '{}'), [`${me.id}:${r1.id}`]: { ...(pendingOf(ctx, me.id, r1.id) ?? {}), v: 2, userId: me.id, recipeId: r1.id, savedAt: Date.now(), tips: { [c1]: 'コツ1' } } }))
    await go(ctx, urlOf(r1)) // 詳細の myLast は記録 1（記録 2 はまだ）
    expect(panel(ctx), '送っている間は、いまの記録が決まらないので開かない').toBeNull()
    if (how === 'ok') gate.release()
    else gate.respond(429, { code: 'write_rate', detail: 'しばらくしてから、もう一度記録してください' })
    await settle(8)
    return { ctx, c1, me, r1 }
  }
  it('記録 2 が成功：記録 1 はいまの記録ではないので、文を添えて一言を出して外す（成功の画面に開かない）', async () => {
    const { ctx, c1, me, r1 } = await scene('ok')
    expect(panel(ctx)).toBeNull()
    expect(ctx.has(tipOtherRecord(c1, 'コツ1'))).toBe(true)
    expect(pendingOf(ctx, me.id, r1.id)?.tips ?? null).toBeNull()
  })
  it('記録 2 が確かな失敗：いまの記録は記録 1 のまま。記録 1 のコツを成功の画面に開く', async () => {
    const { ctx } = await scene('certain')
    expect(panel(ctx)).not.toBeNull()
    expect((ctx.field(CK.TIP_LABEL) as HTMLInputElement).value).toBe('コツ1')
    expect(failForm(ctx)).toBeNull()
  })
})
