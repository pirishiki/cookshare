// 外す・戻す（もう気にしない・戻す）を送っている間に離れて戻り（A→B→A）、戻った画面の最初の読み込みが、前の画面の操作より先にサーバーで
// 読まれた並び（2026-11-28、再レビュー 1 回目の時点の見直しで見つけた。定番・作りたいは src/mine-remove.test.ts の同じ題の describe）。
// 同じ部品（MineTabPanel）を使うリベンジ待ちとお気に入りの一覧でも、戻った画面がサーバーと同じになること（変わったものの台帳の合図。docs/change-ledger.md。前は mineChanged.ts）。
// 軸：画面 2（リベンジ待ち・お気に入り）× 操作 2（外す・戻す）× 届く順 4（成功が読み込みのあと・読み込みの前・読み込みの最中〔読み込みの返事は古い中身〕・
// 読み込みのあとに「結果が分からない」〔実はサーバーで済んでいた〕）＝ 16 マス。除くマスはない（最中と分からないは、2026-11-28 の再レビュー 2 回目の R4・R7）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, click, controls } from './testing/harness'
import { isFavoriteChange, isFavoritesGet, type FakeApi } from './testing/fakeApi'
import { mineWorld, seedTabList, openMe, mePath, meRows, isTabHeadRead, tabHead, pressDismissHeld, pressUndoHeld, dismissRow, urlOf } from './testing/mineScenes'
import { MINE_REMOVE, MINE_RESTORE } from './mineText'

type Order = 'successAfterRead' | 'successBeforeRead' | 'successDuringRead' | 'unsureAfterRead'
const CELLS = (['revenge', 'favorites'] as const).flatMap((screen) =>
  (['remove', 'restore'] as const).flatMap((op) => (['successAfterRead', 'successBeforeRead', 'successDuringRead', 'unsureAfterRead'] as Order[]).map((order) => ({ screen, op, order }))),
)

const favIds = (ctx: Awaited<ReturnType<typeof mountAt>>) =>
  [...ctx.container.querySelectorAll<HTMLElement>('[data-testid^="mine-row-favorites-"]')].map((e) => Number(e.dataset.testid!.replace('mine-row-favorites-', '')))
const favRow = (ctx: Awaited<ReturnType<typeof mountAt>>, id: number) => ctx.container.querySelector<HTMLElement>(`[data-testid="mine-row-favorites-${id}"]`)!
const favNote = (ctx: Awaited<ReturnType<typeof mountAt>>, id: number) => ctx.container.querySelector<HTMLElement>(`[data-testid="mine-note-favorites-${id}"]`)!
const favHead = (api: FakeApi, user: Parameters<FakeApi['mineIds']>[1]) => api.mineIds('favorite', user).slice(0, 20)

describe('A→B→A：前の画面の外す・戻すと、戻った画面の最初の読み込みの順番（リベンジ待ち・お気に入り）', () => {
  it('マスは 2 × 2 × 4 ＝ 16（ちょうど）', () => expect(CELLS).toHaveLength(16))
  it.each(CELLS.map((c) => [`${c.screen}／${c.op}／${c.order}`, c] as const))('%s：戻った画面はサーバーと同じになる', async (_n, c) => {
    const w = mineWorld()
    let ctx: Awaited<ReturnType<typeof mountAt>>
    let target: number
    let gate: ReturnType<FakeApi['hold']>
    let head: () => ReturnType<FakeApi['hold']>
    let back: () => Promise<unknown>
    let shown: () => number[]
    let server: () => number[]
    let oldBody: () => unknown // いまのサーバーの先頭の中身（外す・戻すの前に控える）
    let applyBehind: () => void // サーバーで外す・戻すを済ませる（返事は届かない）
    if (c.screen === 'revenge') {
      const seeded = seedTabList(w, 'revenge', 3)
      ctx = await openMe(w, 'revenge')
      target = seeded.ids[0]
      if (c.op === 'restore') await dismissRow(ctx, target)
      gate = c.op === 'remove' ? await pressDismissHeld(ctx, w.api, target) : await pressUndoHeld(ctx, w.api, target)
      head = () => w.api.hold(isTabHeadRead('revenge'))
      back = () => ctx.router.push(mePath('revenge'))
      shown = () => meRows(ctx, 'revenge')
      server = () => tabHead(w.api, 'revenge', w.me)
      oldBody = () => w.api.revengeBody(w.me)
      applyBehind = () => w.api.dismissBehindTheScenes(target, c.op === 'remove')
    } else {
      const rs = Array.from({ length: 3 }, (_v, i) => w.api.seedRecipe({ author: w.owner, title: `お気に入り${i}` }))
      rs.forEach((r, i) => w.api.seedMine('favorite', w.me, r, { atMs: Date.UTC(2026, 10, 1) + i * 1000 }))
      ctx = await mountAt('/me/favorites', { api: w.api, user: w.me })
      await settle(6)
      target = rs[2].id
      if (c.op === 'restore') {
        click(controls(favRow(ctx, target), MINE_REMOVE)[0])
        await settle(8)
      }
      gate = w.api.hold(isFavoriteChange(c.op === 'remove' ? 'DELETE' : 'PUT'))
      click(c.op === 'remove' ? controls(favRow(ctx, target), MINE_REMOVE)[0] : controls(favNote(ctx, target), MINE_RESTORE)[0])
      await settle(4)
      expect(gate.pending, '前提：外す・戻すが止まっている').toBe(1)
      head = () => w.api.hold((r) => isFavoritesGet(r) && r.query.before === undefined)
      back = () => ctx.router.push('/me/favorites')
      shown = () => favIds(ctx)
      server = () => favHead(w.api, w.me)
      const recipe = rs[2]
      oldBody = () => w.api.mineBody('favorite', w.me)
      applyBehind = () => (c.op === 'remove' ? w.api.removeMineBehindTheScenes('favorite', w.me, recipe) : w.api.seedMine('favorite', w.me, recipe))
    }
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    if (c.order === 'successBeforeRead') {
      gate.release()
      await settle(6)
    }
    const h = head()
    await back()
    await settle(6)
    expect(h.pending, '前提：戻った画面の最初の読み込みが止まっている').toBe(1)
    if (c.order === 'successAfterRead' || c.order === 'unsureAfterRead') {
      h.releaseAll() // サーバーはまだ外す・戻すの前
      await settle(8)
      if (c.order === 'successAfterRead') gate.release() // 前の画面の成功が、あとから届く
      else {
        applyBehind() // サーバーでは済んだが、返事は届かない（通信切れ）
        gate.fail()
      }
    } else if (c.order === 'successDuringRead') {
      const old = oldBody()
      gate.release() // 前の画面の成功（合図）が、読み込みの最中に届く
      await settle(8)
      h.releaseMapped(() => old) // 最初の読み込みの返事は、外す・戻すの前の古い中身
    } else {
      h.releaseAll()
    }
    await settle(12)
    expect(shown(), 'サーバーと同じ並び（外した行は出ない・戻した行は出る）').toEqual(server())
  })
})
