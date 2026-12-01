// ログアウトの窓（ログアウトを押してから通信が終わるまで）の再レビュー 1 回目の直しを縛るテスト：
//  - 推奨 1：ログインが要る画面を開くときのガード（createCookShare.ts の beforeEach・session.verify）。窓・済んだあとの 401 では、ログイン画面へは移すが
//    「もう一度ログインしてください」の一言は出さない。本物の札切れ（ログアウトしていない）では今までどおり出す（全マス：状況 3）。
//  - 推奨 6：投稿・編集の「預かれませんでした」の一言（navs）が、ログアウトの窓では 1 回ぶん（編集と同じ）。
//  - 任意 8 の整理：投稿・編集で、確認で「移る」を選んだあとに 401 が届く場合の今の動き（保存できませんでしたの一言・入力は預かりに残さない）を 1 マス固定。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, click } from './testing/harness'
import { MSG } from './testing/fakeApi'
import { mineWorld, urlOf } from './testing/mineScenes'
import { COOKSHARE, type CookShare } from './context'
import { SessionExpiredError } from './session'
import { leftSaveMessage } from './saveError'
import { PENDING_NOT_STORED } from './draft'
import type { Ctx } from './testing/harness'
import { stashInternals } from './stash'

const csOf = (ctx: Ctx): CookShare => (ctx.container as unknown as { __vue_app__: { _context: { provides: Record<symbol, CookShare> } } }).__vue_app__._context.provides[COOKSHARE as symbol]
const UNAUTH = { code: 'unauthorized', detail: MSG.unauthorized }
const LOGIN_AGAIN = 'もう一度ログインしてください'

// ====================================================================== 推奨 1：ログインが要る画面を開くときのガード
// windowOk＝確かめの返事が 200（成功）のまま、ログアウトの通信が窓の中。ガードは「確かめたあとにログイン中か」を見て、いまの人がいないのでログイン画面へ移す
// （一言は出さない。ログアウトを押した人に「もう一度ログインしてください」とは言わない）。ここでは「ログイン画面へ移り・一言なし」だけを確かめ、
// ログアウトが済んだあとの最終的な行き先（ログイン画面のまま）は、ガードの決める範囲ではないので、見ない
type Sit = 'window' | 'windowOk' | 'after' | 'none'
const SITS: readonly Sit[] = ['window', 'windowOk', 'after', 'none']
/** 期待：login＝ログイン画面へ移り、一言を出す（本物の札切れ）／quiet＝ログイン画面へ移すが、一言は出さない（ログアウトを押したあと） */
const GUARD_SPEC: Record<Sit, 'login' | 'quiet'> = { window: 'quiet', windowOk: 'quiet', after: 'quiet', none: 'login' }
describe('ログインが要る画面を開くときのガード：窓・済んだあとの返事（401・成功）は、ログイン画面へ移すが一言を出さない（状況 4 マス）', () => {
  it('期待の表は状況 4 行ちょうど（login 1・quiet 3）', () => {
    expect(SITS).toHaveLength(4)
    expect(Object.keys(GUARD_SPEC).sort()).toEqual([...SITS].sort())
    expect(Object.values(GUARD_SPEC).filter((v) => v === 'login')).toHaveLength(1)
  })
  it.each(SITS)('%s', async (sit) => {
    const w = mineWorld()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    const verify = w.api.hold('GET /api/auth/me')
    void ctx.router.push('/me') // ガードが札を確かめている間（verify の返事を止める）
    await settle(6)
    expect(verify.pending, '前提：確かめの要求が止まっている').toBe(1)
    const logoutGate = w.api.hold('POST /api/auth/logout')
    if (sit !== 'none') {
      await ctx.openMenu()
      click(ctx.get('ログアウト'))
      await settle(6)
      expect(logoutGate.pending, '前提：ログアウトの通信が止まっている').toBe(1)
      if (sit === 'after') {
        logoutGate.releaseAll()
        await settle(10)
      }
    } else {
      w.api.revokeAllSessions()
    }
    if (sit === 'windowOk') verify.releaseAll() // 確かめの返事は 200（サーバーでは札がまだ生きている）
    else verify.respond(401, UNAUTH)
    await settle(10)
    expect(ctx.pathname(), 'ログイン画面へ移す').toBe('/login')
    expect(ctx.query().redirect).toBe('/me')
    expect(ctx.has(LOGIN_AGAIN), GUARD_SPEC[sit] === 'login' ? '本物の札切れでは一言を出す' : 'ログアウトを押したあとは一言を出さない').toBe(GUARD_SPEC[sit] === 'login')
    logoutGate.releaseAll()
    await settle(8)
  })
})

// ====================================================================== 推奨 6：投稿・編集の「預かれませんでした」の navs
describe('ログアウトの窓の「入力を預かれませんでした」の一言は、ログアウトのあとの 1 回の移動だけ出す（投稿も編集と同じ）', () => {
  const INPUT = { title: '肉じゃが', description: '説明', minutes: 30, servings: 2, ingredients: [['じゃがいも', '3 個']] as [string, string][], steps: ['切る'] }
  /** 預かりの書きこみを失敗させる（sessionStorage が満杯のとき） */
  const fillUp = (ctx: Ctx) => {
    const realSet = ctx.sessionStorage.setItem.bind(ctx.sessionStorage)
    ctx.sessionStorage.setItem = (k: string, v: string) => {
      if (k.startsWith('cookshare.draft') || k.startsWith('cookshare.pending')) throw new Error('いっぱい')
      realSet(k, v)
    }
  }
  // 全マス：画面 2（投稿・編集）× 状況 2（窓・済んだあと）= 4 マス
  const NAV_CELLS = (['投稿', '編集'] as const).flatMap((kind) => (['window', 'after'] as const).map((when) => ({ kind, when })))
  it('マスは 2 × 2 = 4 ちょうど', () => {
    expect(NAV_CELLS).toHaveLength(4)
  })
  it.each(NAV_CELLS.map((c) => [`${c.kind}／${c.when}`, c] as const))('%s：401 が届く → ログアウトが済んで一覧へ移った先に一言が出る。もう 1 回移ると消える（navs は 1）', async (_n, { kind, when }) => {
    const w = mineWorld()
    const mine = w.api.seedRecipe({ author: w.me, title: '自分のレシピ' })
    const ctx = await mountAt(kind === '投稿' ? '/recipes/new' : `/recipes/${mine.id}/edit`, { api: w.api, user: w.me })
    if (kind === '投稿') await ctx.fill(INPUT)
    else await ctx.fill({ title: '直したタイトル' })
    fillUp(ctx)
    const gate = w.api.hold((r) => r.method === (kind === '投稿' ? 'POST' : 'PUT') && r.path === (kind === '投稿' ? '/api/recipes' : `/api/recipes/${mine.id}`))
    await ctx.press(kind === '投稿' ? '投稿する' : '保存する')
    await settle(6)
    const logoutGate = w.api.hold('POST /api/auth/logout')
    await ctx.openMenu()
    click(ctx.get('ログアウト'))
    await settle(6)
    if (when === 'after') {
      // ログアウトの通信が済んでから 401 が届く（ヘッダーの一覧への移動は、書きかけの確認で待たされることがある）
      logoutGate.releaseAll()
      await settle(10)
    }
    gate.respond(401, UNAUTH)
    await settle(10)
    logoutGate.releaseAll()
    await settle(12)
    if (ctx.find('移る')) await ctx.press('移る') // 書きかけの確認が残っていれば「移る」を選んで、ログアウトのあとの一覧への移動を終える
    await settle(8)
    expect(ctx.pathname(), 'ログイン画面へは動かない・ログアウトのあとは一覧').toBe('/')
    expect(ctx.has(PENDING_NOT_STORED), '移った先に一言が出ている').toBe(true)
    await ctx.router.push(urlOf(w.r1))
    await settle(8)
    expect(ctx.has(PENDING_NOT_STORED), 'もう 1 回移ると消える（navs 1）').toBe(false)
  })
})

// ====================================================================== 任意 8 の整理：確認で「移る」を選んだあとの 401（今の動きを固定）
describe('投稿・編集：送っている間に確認で「移る」を選び、そのあと本物の札切れ（401）が届く：「保存できませんでした」の一言を出し、ログイン画面へは動かさず、入力は預かりに残さない', () => {
  const INPUT = { title: '肉じゃが', description: '説明', minutes: 30, servings: 2, ingredients: [['じゃがいも', '3 個']] as [string, string][], steps: ['切る'] }
  it.each(['投稿', '編集'] as const)('%s', async (kind) => {
    const w = mineWorld()
    const mine = w.api.seedRecipe({ author: w.me, title: '自分のレシピ' })
    const ctx = await mountAt(kind === '投稿' ? '/recipes/new' : `/recipes/${mine.id}/edit`, { api: w.api, user: w.me })
    const title = kind === '投稿' ? INPUT.title : '直したタイトル'
    if (kind === '投稿') await ctx.fill(INPUT)
    else await ctx.fill({ title })
    const gate = w.api.hold((r) => r.method === (kind === '投稿' ? 'POST' : 'PUT') && r.path === (kind === '投稿' ? '/api/recipes' : `/api/recipes/${mine.id}`))
    await ctx.press(kind === '投稿' ? '投稿する' : '保存する')
    await settle(6)
    void ctx.router.push('/') // 書きかけの確認が出る
    await settle(6)
    expect(ctx.find('移る'), '前提：確認が出ている').not.toBeNull()
    await ctx.press('移る')
    await settle(6)
    expect(ctx.pathname()).toBe('/')
    w.api.revokeAllSessions() // 取り直しもだめ（本物の札切れ）
    gate.respond(401, UNAUTH)
    await settle(10)
    expect(ctx.pathname(), 'ログイン画面へは動かさない').toBe('/')
    expect(ctx.has(leftSaveMessage(new SessionExpiredError(), title, kind === '投稿' ? 'new' : 'edit')), '「保存できませんでした」の一言').toBe(true)
    expect(stashInternals(csOf(ctx).stash).writer().draft.peek(), '入力は預かりに残さない').toBeNull()
  })
})
