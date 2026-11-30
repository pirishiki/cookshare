// 合図が押し出されたとき（決まりの本体は docs/change-ledger.md の 5.2 節の表「合図が多すぎて、古い鍵が押し出された」。2026-11-30、再レビュー 1 回目の R4 の G9）。
// 合図は最大 200 件までしか覚えないので、1 回の間に 201 件以上積まれると、どの鍵が来たか全部は分からない。読む画面は、重なったものとして 1 回読み直す（安全側）。
// 対：200 件ちょうどで、どれも重ならなければ読み直さない。軸：画面 3（詳細・コツ・マイ記録）× 件数 2（201＝押し出し・200＝押し出しなし）＝ 6 マス
import { describe, expect, it } from 'vitest'
import { mountAt, settle, type Ctx } from './testing/harness'
import { isDetailGet, isMineGet, isTipsGet, type FakeApi, type FakeRequest } from './testing/fakeApi'
import { CHANGE_KEEP, raiseChange } from './changeLedger'
import { csOf, mineWorld } from './testing/mineScenes'
import { tipsWorld } from './testing/tipsScenes'

type Screen = 'detail' | 'tips' | 'mine'
const cells = (['detail', 'tips', 'mine'] as const).flatMap((screen) => [CHANGE_KEEP + 1, CHANGE_KEEP].map((n) => ({ screen, n })))

async function open(screen: Screen): Promise<{ api: FakeApi; ctx: Ctx; read: (r: FakeRequest) => boolean }> {
  if (screen === 'mine') {
    const w = mineWorld()
    w.api.seedMine('want', w.me, w.r1)
    const ctx = await mountAt('/me?tab=wants', { api: w.api, user: w.me })
    await settle(8)
    return { api: w.api, ctx, read: (r) => isMineGet('want')(r) && r.query.before === undefined }
  }
  const w = tipsWorld()
  const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
  await settle(8)
  return { api: w.api, ctx, read: screen === 'detail' ? isDetailGet(w.r1.id) : (r) => isTipsGet(r) && r.query.before === undefined }
}

describe('合図が押し出されたら、重なったものとして 1 回読み直す', () => {
  it('マスは 3 × 2 ＝ 6（ちょうど）', () => expect(cells).toHaveLength(6))
  it.each(cells.map((c) => [`${c.screen}・${c.n} 件`, c] as const))('%s', async (_n, c) => {
    const s = await open(c.screen)
    const before = s.api.callsTo(s.read).length
    const changes = csOf(s.ctx).changes
    // 1 回の間に、どの画面とも重ならない鍵の合図を n 件積む（同じ時点で積むので、画面の受け取りは 1 回にまとまる）
    for (let i = 0; i < c.n; i++) raiseChange(changes, { keys: [`nothing:${i}`], owner: null })
    await settle(12)
    expect(s.api.callsTo(s.read).length - before, c.n > CHANGE_KEEP ? '押し出された：1 回だけ読み直す' : '押し出されていない・重ならない：読み直さない').toBe(c.n > CHANGE_KEEP ? 1 : 0)
    expect(s.ctx.has('読み込めませんでした')).toBe(false)
  })
})
