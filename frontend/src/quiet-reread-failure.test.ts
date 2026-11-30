// 静かな読み直しが失敗したとき（決まりの本体は docs/change-ledger.md の 5.2 節「静かな読み直し」。2026-11-30、再レビュー 1 回目の M2・ユーザー決定 A）。
// 先頭から読み直す画面（コツ・マイ記録・人の一覧）は、合図による読み直しが 500・通信切れのとき、出している一覧を消さず「読み込めませんでした」も出さない
// （5 秒・10 秒のやり直しは useChangeReread の部品の表＝changeLedger-vue.test.ts）。対：読めたら新しい中身になる。
// 軸：画面 3 × 読み直しの結果 3（500・通信切れ・読めた）＝ 9 マス
import { describe, expect, it } from 'vitest'
import { mountAt, settle, type Ctx } from './testing/harness'
import { isMineGet, isPeopleGet, isTipsGet, type FakeApi, type FakeRequest } from './testing/fakeApi'
import { emitChange } from './changeLedger'
import { csOf, mineWorld } from './testing/mineScenes'
import { tipsWorld, rowIds } from './testing/tipsScenes'
import { followWorld, peopleUrl } from './testing/followScenes'

type Screen = 'tips' | 'mine' | 'people'
type Result = 'e500' | 'down' | 'ok'
const cells = (['tips', 'mine', 'people'] as const).flatMap((screen) => (['e500', 'down', 'ok'] as const).map((result) => ({ screen, result })))

/** 画面を開いて一覧を出し、「サーバーで 1 件ふえた」状態と、その画面の先頭からの GET・鍵・出ている行の数え方を返す */
async function open(screen: Screen): Promise<{ api: FakeApi; ctx: Ctx; head: (r: FakeRequest) => boolean; key: string; rows: () => number; addBehind: () => void }> {
  if (screen === 'tips') {
    const w = tipsWorld()
    w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ひとつめ' })
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(8)
    return {
      api: w.api,
      ctx,
      head: (r) => isTipsGet(r) && r.query.before === undefined,
      key: `tips:${w.r1.id}`,
      rows: () => rowIds(ctx).length,
      addBehind: () => void w.api.seedTip({ user: w.third, recipe: w.r1, body: 'ふたつめ' }),
    }
  }
  if (screen === 'mine') {
    const w = mineWorld()
    w.api.seedMine('want', w.me, w.r1)
    const ctx = await mountAt('/me?tab=wants', { api: w.api, user: w.me })
    await settle(8)
    return {
      api: w.api,
      ctx,
      head: (r) => isMineGet('want')(r) && r.query.before === undefined,
      key: 'mine:wants',
      rows: () => ctx.container.querySelectorAll('[data-testid^="mine-row-wants-"]').length,
      addBehind: () => w.api.seedMine('want', w.me, w.r2),
    }
  }
  const w = followWorld()
  w.api.seedFollow(w.me, w.t)
  const ctx = await mountAt(peopleUrl(w.me, 'following'), { api: w.api, user: w.me })
  await settle(8)
  return {
    api: w.api,
    ctx,
    head: (r) => isPeopleGet('following', w.me.id)(r) && r.query.before === undefined,
    key: `people:${w.me.id}`,
    rows: () => ctx.container.querySelectorAll('ul a').length,
    addBehind: () => w.api.seedFollow(w.me, w.t2),
  }
}

describe('静かな読み直しが失敗しても、出している一覧を消さない（M2）', () => {
  it('マスは 3 × 3 ＝ 9（ちょうど）', () => expect(cells).toHaveLength(9))
  it.each(cells.map((c) => [`${c.screen}・${c.result}`, c] as const))('%s', async (_n, c) => {
    const s = await open(c.screen)
    expect(s.rows(), '前提：一覧に 1 件出ている').toBe(1)
    s.addBehind() // サーバーでは 2 件になった（別の画面の変更の代わり）
    if (c.result === 'e500') s.api.replyError(s.head, 500, 'internal', 'x')
    else if (c.result === 'down') s.api.networkDown(s.head)
    const before = s.api.callsTo(s.head).length
    emitChange(csOf(s.ctx), [s.key], 'changed')
    await settle(12)
    expect(s.api.callsTo(s.head).length - before, '合図で 1 回読み直した').toBe(1)
    expect(s.ctx.has('読み込めませんでした'), '「読み込めませんでした」は出さない').toBe(false)
    expect(s.rows(), c.result === 'ok' ? '読めたら新しい中身（2 件）' : '読めなければ、いまの一覧のまま（1 件）').toBe(c.result === 'ok' ? 2 : 1)
  })
})
