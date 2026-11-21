// 第 3 段階 3-1・作ってみた（画面）：タブが隠れた（visibilitychange が hidden）ときにも、書きかけを預かりに書く。
// 理由（PR #39 の見直しレビュー 2-2）：スマホでは、アプリを切りかえたあと OS がタブを殺すとき、pagehide が来ないことがある。
// 預かりを持っていない間（まだ送っていない書きかけ・成功のあとに残した入力）は、離れる・pagehide でしか書かれず、その窓で入力が消える。
// 隠れたときに書けば、殺されても書きかけが残る。同じ札は上書きなので、何回書いても 2 件にならない。
// 書く中身は pagehide と同じ（stashUnsent。何を書くかは cookPlan.ts が決める）。場面は docs/screen-design-stage3.md の SC80・SC81。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, type Ctx } from './testing/harness'
import { isCookPost, isTipPut } from './testing/fakeApi'
import { CK, world, urlOf } from './testing/cooksScenes'
import { PENDING_COOK_KEY } from './cookStore'

vi.setConfig({ testTimeout: 30000 })

const MEMO = '塩が多かった'
const TIP = '水を少なめに'

// jsdom の document.visibilityState は 'visible' 固定なので、テストの間だけ書きかえる
function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}
afterEach(() => {
  // 書きかえを元に戻す（ほかのテストに残さない）
  Reflect.deleteProperty(document, 'visibilityState')
})
async function visibilityChange(state: 'hidden' | 'visible') {
  setVisibility(state)
  document.dispatchEvent(new Event('visibilitychange'))
  await settle(2)
}

/** 預かり（cookshare.pendingCook）の 1 件を読む */
function pendingOf(ctx: Ctx, userId: number, recipeId: number): any {
  const raw = ctx.sessionStorage.getItem(PENDING_COOK_KEY)
  return raw ? JSON.parse(raw)[`${userId}:${recipeId}`] ?? null : null
}
const entryCount = (ctx: Ctx) => {
  const raw = ctx.sessionStorage.getItem(PENDING_COOK_KEY)
  return raw ? Object.keys(JSON.parse(raw)).length : 0
}

describe('タブが隠れたとき（visibilitychange）にも、書きかけを預かりに書く', () => {
  it('😅：まだ送っていない書きかけ（預かりなし）→ 隠れると、メモ・理由が預かりに書かれる', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.press(CK.REASONS.taste)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    expect(pendingOf(ctx, me.id, r1.id), '（準備）まだ預かりにない').toBeNull()
    await visibilityChange('hidden')
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ result: 'fail', note: MEMO, reasons: ['taste'] })
  })

  it('コツ：成功の画面で文を書いただけ（まだ送らない）→ 隠れると、コツの文が預かりに書かれる', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    await visibilityChange('hidden')
    expect(Object.values(pendingOf(ctx, me.id, r1.id)?.tips ?? {})).toEqual([TIP])
  })

  it('何回隠れても、預かりは 1 件のまま・中身は同じ（同じ札は上書き）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    await visibilityChange('hidden')
    const first = JSON.stringify(pendingOf(ctx, me.id, r1.id))
    await visibilityChange('visible')
    await visibilityChange('hidden')
    await visibilityChange('hidden')
    expect(entryCount(ctx)).toBe(1)
    expect(JSON.stringify(pendingOf(ctx, me.id, r1.id))).toBe(first)
  })

  it('隠れたあと、同じ画面に戻って直す → 預かりが追いつく（直した分も消えない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    await visibilityChange('hidden')
    await visibilityChange('visible')
    await ctx.type(CK.MEMO_LABEL, MEMO + '。直した')
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.note).toBe(MEMO + '。直した')
  })

  it('送っている間に隠れても、送る直前の札のまま（2 件にならない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    const key = pendingOf(ctx, me.id, r1.id)?.cook?.key
    expect(key, '（準備）送る直前に札が預かりにある').toBeTruthy()
    await visibilityChange('hidden')
    expect(entryCount(ctx)).toBe(1)
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.key).toBe(key)
  })

  it('「隠れた」でないとき（visible）の通知では、何も書かない（「ある」の対）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    await visibilityChange('visible')
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })

  it('コツを送っている間（結果待ち）に隠れても、預かりが 1 件のまま', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await visibilityChange('hidden')
    expect(entryCount(ctx)).toBe(1)
  })

  it('送っている間に入力を直して隠れる → 同じ札・直した入力で「送った」に書き直す（A1）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    const key = pendingOf(ctx, me.id, r1.id)?.cook?.key
    expect(pendingOf(ctx, me.id, r1.id)?.cook?.sent, '（準備）送る直前は「送っていない」').toBe(false)
    await ctx.type(CK.MEMO_LABEL, MEMO + '。直した')
    await visibilityChange('hidden')
    expect(pendingOf(ctx, me.id, r1.id)?.cook).toMatchObject({ key, note: MEMO + '。直した', sent: true })
  })

  it('画面を離れたあとに隠れても、外れた画面は預かりを書かない（リスナーを外している）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.FAIL)
    await ctx.type(CK.MEMO_LABEL, MEMO)
    await ctx.router.push('/')
    await settle(4)
    expect(pendingOf(ctx, me.id, r1.id)?.cook, '（準備）離れるときに書かれた').toMatchObject({ note: MEMO })
    // 預かりを空にしてから隠れる：外れた画面のリスナーが残っていれば、古い入力で書き直してしまう
    ctx.sessionStorage.removeItem(PENDING_COOK_KEY)
    await visibilityChange('hidden')
    expect(pendingOf(ctx, me.id, r1.id)).toBeNull()
  })

  // ※別の画面が送っている間（inFlightElsewhere）に隠れる・ログアウトだけ・別の人がログインしている場合は、
  //   どれも stashUnsent の同じ分岐を通る（pagehide と同じ関数）。分岐ごとの結果は cooks-matrix.test.ts（planCook の全マス）が見る。
  //   ログアウト・別の人は、画面を離れる操作が先に預かりを書き、外れた画面には visibilitychange が届かないので、この経路では起こせない。
})
