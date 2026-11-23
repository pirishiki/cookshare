// 第 3 段階 3-2 の PR ③（画面）：元の投稿者の詳細の「届いたこと」（誰が作ってくれたか）。SC91。
// 実装が守る名前の一覧は src/testing/tipsScenes.ts の先頭。仕様：docs/screen-design-stage3.md の 2 節の 7・2.1 節「届いたこと」と 6 節の SC91。
// サーバーの決まり：docs/api-design-stage3.md の 4 節「届いたこと」（`GET /api/me/received?recipe=`）。
// 確かめる部品は components/ReceivedSection.vue（届いたことの欄。見出し「作ってくれた人」）。
// ※ 失敗の理由のまとめ（failReasons）は別の欄で、名前の取りちがえ（M1）の決着は実装の PR で決める。ここでは欄の見出しの文字を確かめない。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, localDate, squash } from './testing/harness'
import { UNCERTAIN_KINDS, switchUser } from './testing/cooksScenes'
import { isReceivedGet } from './testing/fakeApi'
import { tipsWorld, byTestId, receivedRows, urlOf, TP, type TipsWorld } from './testing/tipsScenes'
import { receivedLine, RECEIVED_LOAD_FAIL } from './tipText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const asOwner = (w: TipsWorld) => mountAt(urlOf(w.r1), { api: w.api, user: w.owner })
const receivedSection = (ctx: Awaited<ReturnType<typeof asOwner>>) => byTestId(ctx, TP.RECEIVED)
const needReceived = (ctx: Awaited<ReturnType<typeof asOwner>>): HTMLElement => {
  const el = receivedSection(ctx)
  if (!el) throw new Error('届いたことの欄（data-testid="received-section"）が出ていない')
  return el
}

describe('SC91：元の投稿者の詳細の「届いたこと」', () => {
  it('1 件：「{表示名}さんが作ってくれました（{日付}）」。そのレシピの分だけを、札つきで 1 回読む（?recipe=）', async () => {
    const w = tipsWorld()
    const c = w.api.seedCook({ user: w.other, recipe: w.r1, result: 'good' })
    const ctx = await asOwner(w)
    const section = needReceived(ctx)
    expect(squash(section.textContent ?? '')).toContain(squash(receivedLine(w.other.displayName, localDate(c.createdAt))))
    expect(receivedRows(ctx).map((e) => e.getAttribute('data-testid'))).toEqual([`received-${c.id}`])
    const reads = w.api.receivedGets()
    expect(reads).toHaveLength(1)
    expect(reads[0].query.recipe).toBe(String(w.r1.id))
    expect(reads[0].headers['authorization']).toMatch(/^Bearer /)
  })

  it('0 件は欄ごと出さない。対：1 件あれば出る。失敗の記録・自分の記録・ほかのレシピの記録では出ない', async () => {
    const w = tipsWorld()
    const r3 = w.api.seedRecipe({ author: w.owner, title: '別のレシピ' })
    w.api.seedCook({ user: w.other, recipe: w.r1, result: 'fail', reasons: ['taste'], note: 'メモ' })
    w.api.seedCook({ user: w.owner, recipe: w.r1, result: 'good' })
    w.api.seedCook({ user: w.other, recipe: r3, result: 'good' })
    const ctx = await asOwner(w)
    expect(w.api.receivedGets(), '作者の詳細では、読みに行っている').toHaveLength(1)
    expect(receivedSection(ctx), '0 件は欄ごと出さない').toBeNull()
    expect(receivedRows(ctx)).toHaveLength(0)

    const w2 = tipsWorld()
    w2.api.seedCook({ user: w2.other, recipe: w2.r1, result: 'good' })
    const ctx2 = await asOwner(w2)
    expect(receivedSection(ctx2)).not.toBeNull()
  })

  it('新しい順で、50 件まで（サーバーの返事のとおり。ちょうど 50 行）', async () => {
    const w = tipsWorld()
    const ids: number[] = []
    for (let i = 0; i < 55; i++) ids.push(w.api.seedCook({ user: i % 2 ? w.other : w.third, recipe: w.r1, result: 'good' }).id)
    const ctx = await asOwner(w)
    const shown = receivedRows(ctx).map((e) => Number((e.getAttribute('data-testid') ?? '').replace('received-', '')))
    expect(shown).toHaveLength(50)
    expect(shown).toEqual([...ids].reverse().slice(0, 50))
  })

  it.each(UNCERTAIN_KINDS)('読めない・通信切れ（$name）：欄の中に静かに「届いたことを読み込めませんでした」だけ。ボタン・催促は付けない', async ({ arm }) => {
    const w = tipsWorld()
    w.api.seedCook({ user: w.other, recipe: w.r1, result: 'good' })
    arm(w.api, isReceivedGet)
    const ctx = await asOwner(w)
    const section = needReceived(ctx)
    expect(section.textContent).toContain(RECEIVED_LOAD_FAIL)
    expect(section.querySelectorAll('button, a, [role="button"], input').length, 'ボタン・リンクを付けない').toBe(0)
    expect(section.textContent).not.toMatch(/もう一度|再読み込み|やり直/)
    expect(receivedRows(ctx)).toHaveLength(0)
    expect(w.api.receivedGets(), '勝手に読み直さない（1 回）').toHaveLength(1)
  })

  it('数の強調・新着の印・催促は出さない（role の帯・「N 件」・「新着」・感嘆符がない）。対：行そのものは出ている', async () => {
    const w = tipsWorld()
    w.api.seedCook({ user: w.other, recipe: w.r1, result: 'good' })
    w.api.seedCook({ user: w.third, recipe: w.r1, result: 'good' })
    const ctx = await asOwner(w)
    const section = needReceived(ctx)
    expect(receivedRows(ctx)).toHaveLength(2)
    expect(section.textContent).not.toMatch(/新着|NEW|new|未読|\d+\s*件|[!！]/)
    expect(section.querySelector('[role="alert"], [role="status"], [aria-live]'), '帯・読み上げの通知にしない').toBeNull()
  })

  it('失敗の記録の人の名前は、どこにも出ない（失敗の理由のまとめは名前を出さない）。対：成功した人の名前は届いたことに出る', async () => {
    const w = tipsWorld()
    w.api.seedCook({ user: w.other, recipe: w.r1, result: 'good' })
    w.api.seedCook({ user: w.third, recipe: w.r1, result: 'fail', reasons: ['moisture'], note: '水っぽい' })
    const ctx = await asOwner(w)
    expect(ctx.has(w.other.displayName)).toBe(true)
    expect(ctx.has(w.third.displayName), '失敗した人の名前を出さない').toBe(false)
    expect(ctx.has('水っぽい'), '失敗のメモを出さない').toBe(false)
  })
})

describe('SC91：作者でない人・ログインなし・人が変わる', () => {
  it('作者でない人・ログインなしには出さず、読みにも行かない。対：作者は読みに行く', async () => {
    const w = tipsWorld()
    w.api.seedCook({ user: w.other, recipe: w.r1, result: 'good' })
    const asMe = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    expect(receivedSection(asMe)).toBeNull()
    expect(w.api.receivedGets(), '作者でない人は読みに行かない').toHaveLength(0)
    const anon = await mountAt(urlOf(w.r1), { api: w.api })
    expect(receivedSection(anon)).toBeNull()
    expect(w.api.receivedGets(), 'ログインなしも読みに行かない').toHaveLength(0)
    await asOwner(w)
    expect(w.api.receivedGets()).toHaveLength(1)
  })

  it('作者から別の人に変わったら、欄を消す（前の人の「届いたこと」が残らない）。対：作者に変わったら、読み直して出す', async () => {
    const w = tipsWorld()
    w.api.seedCook({ user: w.other, recipe: w.r1, result: 'good' })
    const ctx = await asOwner(w)
    expect(receivedSection(ctx)).not.toBeNull()
    await switchUser(ctx, w.me, urlOf(w.r1))
    await settle(6)
    expect(receivedSection(ctx), '作者でなくなったので消す').toBeNull()
    expect(ctx.has(w.other.displayName), '前の人の画面の名前が残らない').toBe(false)
    await switchUser(ctx, w.owner, urlOf(w.r1))
    await settle(6)
    expect(receivedSection(ctx), '作者に戻ったので、読み直して出す').not.toBeNull()
    expect(ctx.has(w.other.displayName)).toBe(true)
  })

  it('読み込みの途中で人が変わったら、前の返事は混ぜない（作者の返事が、作者でなくなった画面に出ない）', async () => {
    const w = tipsWorld()
    w.api.seedCook({ user: w.other, recipe: w.r1, result: 'good' })
    const ctx = await mountAt(urlOf(w.r2), { api: w.api, user: w.owner })
    const gate = w.api.hold(isReceivedGet)
    await ctx.router.push(urlOf(w.r1))
    await settle(4)
    expect(gate.pending, '届いたことの要求が本当に止まっている').toBe(1)
    await switchUser(ctx, w.me, urlOf(w.r1))
    await settle(6)
    gate.releaseAll()
    await settle(6)
    expect(receivedSection(ctx), '作者でない人の画面に、前の人の返事を出さない').toBeNull()
    expect(ctx.has(w.other.displayName)).toBe(false)
  })
})
