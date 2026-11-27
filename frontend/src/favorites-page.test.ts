// 3-4 の画面：お気に入りの一覧（`/me/favorites`。SC118。決まりの本体は docs/screen-design-social.md の 1 節「マイ記録に『♡ お気に入り』のタブは足さない」の箇条）。
// 入口はマイ記録の上のリンク「お気に入りしたレシピ」（タブにしない）。行の形・外す・戻す（8 秒）・読み進めは、自分の定番と同じ部品（MineTabPanel を tab="favorites" で使う）。
// 名前：行 data-testid="mine-row-favorites-{レシピ}"・外したあとの一言 data-testid="mine-note-favorites-{レシピ}"・一覧の入れ物 data-testid="favorites-panel"。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, controls, squash } from './testing/harness'
import { isFavoritesGet, type FakeApi } from './testing/fakeApi'
import { mineWorld } from './testing/mineScenes'
import { FAVORITES_TITLE, FAVORITES_EMPTY, FAVORITES_LOAD_FAIL, favoriteRemoved } from './socialText'
import { MINE_REMOVE, MINE_RESTORE, MINE_MORE, MINE_RETRY } from './mineText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const rowIds = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>('[data-testid^="mine-row-favorites-"]')].map((e) => Number(e.dataset.testid!.replace('mine-row-favorites-', '')))
const panel = (ctx: { container: HTMLElement }) => {
  const p = ctx.container.querySelector<HTMLElement>('[data-testid="favorites-panel"]')
  if (!p) throw new Error('前提：お気に入りの一覧（data-testid="favorites-panel"）が出ていない')
  return p
}
function seedFavorites(api: FakeApi, me: ReturnType<FakeApi['seedUser']>, n: number, owner: ReturnType<FakeApi['seedUser']>) {
  const rs = Array.from({ length: n }, (_v, i) => api.seedRecipe({ author: owner, title: `お気に入り${i}` }))
  rs.forEach((r, i) => api.seedMine('favorite', me, r, { atMs: Date.UTC(2026, 10, 1) + i * 1000 }))
  return rs
}

describe('お気に入りの一覧（/me/favorites）', () => {
  it('マイ記録の上にリンク「お気に入りしたレシピ」があり（タブではない）、押すと /me/favorites に一覧が新しい順で出る', async () => {
    const w = mineWorld()
    const rs = seedFavorites(w.api, w.me, 3, w.owner)
    const ctx = await mountAt('/me', { api: w.api, user: w.me })
    await settle(6)
    const links = controls(ctx.container, FAVORITES_TITLE).filter((e) => e.tagName === 'A')
    expect(links, 'リンクはちょうど 1 つ').toHaveLength(1)
    expect([...ctx.container.querySelectorAll('[role="tab"]')].some((t) => t.textContent?.includes(FAVORITES_TITLE)), 'タブにはしない').toBe(false)
    click(links[0])
    await settle(8)
    expect(ctx.pathname()).toBe('/me/favorites')
    expect(ctx.container.querySelector('h1')?.textContent).toBe(FAVORITES_TITLE)
    expect(rowIds(panel(ctx)), '新しい順').toEqual([rs[2].id, rs[1].id, rs[0].id])
    expect(ctx.container.querySelectorAll('[role="tablist"]'), 'この画面にタブの帯はない').toHaveLength(0)
    expect(panel(ctx).getAttribute('role'), 'タブの中身ではない（tabpanel にしない）').not.toBe('tabpanel')
  })

  it('ログインなしで開くとログイン画面へ（戻る先は /me/favorites）', async () => {
    const w = mineWorld()
    const ctx = await mountAt('/me/favorites', { api: w.api })
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe('/me/favorites')
  })

  it('0 件は「まだお気に入りはありません」・読めないときは「お気に入りを読み込めませんでした」と「もう一度読む」（読めたら一覧）', async () => {
    const w = mineWorld()
    const empty = await mountAt('/me/favorites', { api: w.api, user: w.me })
    await settle(6)
    expect(squash(panel(empty).textContent ?? '')).toContain(squash(FAVORITES_EMPTY))

    const v = mineWorld()
    const rs = seedFavorites(v.api, v.me, 1, v.owner)
    const gate = v.api.hold(isFavoritesGet)
    const ctx = await mountAt('/me/favorites', { api: v.api, user: v.me })
    await settle(4)
    gate.fail()
    await settle(6)
    expect(squash(panel(ctx).textContent ?? '')).toContain(squash(FAVORITES_LOAD_FAIL))
    expect(squash(panel(ctx).textContent ?? ''), '読めなかったのに「ない」と言わない').not.toContain(squash(FAVORITES_EMPTY))
    click(controls(panel(ctx), MINE_RETRY)[0])
    await settle(8)
    expect(rowIds(panel(ctx))).toEqual([rs[0].id])
  })

  it('外すと行が消え、「…をお気に入りから外しました」と「戻す」。戻すとサーバーにまた付く', async () => {
    const w = mineWorld()
    const [r] = seedFavorites(w.api, w.me, 1, w.owner)
    const ctx = await mountAt('/me/favorites', { api: w.api, user: w.me })
    await settle(6)
    const row = ctx.container.querySelector<HTMLElement>(`[data-testid="mine-row-favorites-${r.id}"]`)!
    click(controls(row, MINE_REMOVE)[0])
    await settle(8)
    expect(w.api.mineHas('favorite', w.me, r)).toBe(false)
    expect(w.api.favoriteCalls('DELETE')).toHaveLength(1)
    expect(rowIds(panel(ctx))).toEqual([])
    const note = ctx.container.querySelector<HTMLElement>(`[data-testid="mine-note-favorites-${r.id}"]`)
    expect(squash(note?.textContent ?? '')).toContain(squash(favoriteRemoved(r.title)))
    click(controls(note!, MINE_RESTORE)[0])
    await settle(8)
    expect(w.api.mineHas('favorite', w.me, r), '戻すと、また付く').toBe(true)
    expect(w.api.mineHas('want', w.me, r), 'ほかの種類（作りたい）には付けない').toBe(false)
  })

  it('21 件あると 20 件と「もっと見る」。押すと残りの 1 件', async () => {
    const w = mineWorld()
    const rs = seedFavorites(w.api, w.me, 21, w.owner)
    const ctx = await mountAt('/me/favorites', { api: w.api, user: w.me })
    await settle(6)
    expect(rowIds(panel(ctx))).toHaveLength(20)
    click(controls(panel(ctx), MINE_MORE)[0])
    await settle(8)
    expect(rowIds(panel(ctx))).toHaveLength(21)
    expect(rowIds(panel(ctx))[20]).toBe(rs[0].id)
  })

  it('作りたい・定番の一覧には、お気に入りの行が混ざらない（種類ごとの一覧）', async () => {
    const w = mineWorld()
    const [r] = seedFavorites(w.api, w.me, 1, w.owner)
    const ctx = await mountAt('/me?tab=wants', { api: w.api, user: w.me })
    await settle(6)
    expect(ctx.container.querySelector(`[data-testid="mine-row-wants-${r.id}"]`)).toBeNull()
  })
})
