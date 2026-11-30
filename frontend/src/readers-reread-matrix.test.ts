// 差分・家系図・ユーザー・人の一覧の台帳の合図（決まりの本体は docs/change-ledger.md の 4 節・6 節）。
// 場面：変える道を送っている間に、その画面へ移る。移った画面の GET は、サーバーが変更より先に読む（返事だけ遅れて届く。lateReply）。
// 変更の返事のあとの合図で、その画面が静かに読み直す（読み直しの本数で確かめる）。
// 軸：画面 4（diff＝親 X を編集して子 Y の差分・family＝X を編集して X の家系図・user＝ほかの人をフォローして自分のユーザーの画面・
//   people＝ほかの人をフォローして自分のフォロー中の一覧）× 届く順 2 × 結果 4 ＝32 マス。除くマスはない
import { describe, expect, it } from 'vitest'
import { mountAt, settle, type Ctx } from './testing/harness'
import { createFakeApi, diffBody, famNode, familyBody, isFollowChange, isPeopleGet, isUserGet, type FakeApi, type FakeRequest, type Matcher } from './testing/fakeApi'
import { followWorld, needFollowBtn, peopleUrl, userUrl } from './testing/followScenes'
import { WRITE_OUTCOMES, controlledWrite, lateReply, signalsBy, type WriteOutcome } from './testing/ledgerScenes'
import { csOf } from './testing/mineScenes'
import { emitChange } from './changeLedger'

type Screen = 'diff' | 'family' | 'user' | 'people'
type Order = 'loading' | 'ready'
const cells: { screen: Screen; order: Order; outcome: WriteOutcome }[] = []
for (const screen of ['diff', 'family', 'user', 'people'] as const)
  for (const order of ['loading', 'ready'] as const) for (const outcome of WRITE_OUTCOMES) cells.push({ screen, order, outcome })

/** 変える道を送り、止めたところまで（移る先の URL と、移った画面の GET の見分け方を返す） */
async function start(screen: Screen): Promise<{ api: FakeApi; ctx: Ctx; write: ReturnType<typeof controlledWrite>; to: string; get: Matcher }> {
  if (screen === 'user' || screen === 'people') {
    const w = followWorld()
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    await settle(6)
    const write = controlledWrite(w.api, isFollowChange('PUT'))
    needFollowBtn(ctx).click()
    await settle(4)
    return screen === 'user'
      ? { api: w.api, ctx, write, to: userUrl(w.me), get: isUserGet(w.me.id) }
      : { api: w.api, ctx, write, to: peopleUrl(w.me, 'following'), get: (r: FakeRequest) => isPeopleGet('following', w.me.id)(r) && r.query.before === undefined }
  }
  const api = createFakeApi()
  const me = api.seedUser()
  const x = api.seedRecipe({ author: me, title: '肉じゃが', arrange: {} })
  const y = api.seedRecipe({ author: me, title: '子の肉じゃが', arrange: { parentRecipeId: x.id, parentTitle: '肉じゃが', rootRecipeId: x.id, generation: 1 } })
  // 差分・家系図の返事は、偽のサーバーが計算しないので仕込む（frontend-test-contract.md 8 節）
  api.seedDiff(y.id, diffBody({ parent: { id: x.id, title: '肉じゃが', deleted: false } }))
  api.seedFamily(x.id, familyBody([famNode({ id: x.id, title: '肉じゃが' }), famNode({ id: y.id, parentId: x.id, title: '子の肉じゃが', generation: 1 })], { rootId: x.id, focusId: x.id }))
  const ctx = await mountAt(`/recipes/${x.id}/edit`, { api, user: me })
  await ctx.fill({ title: '直した肉じゃが' })
  const write = controlledWrite(api, (r: FakeRequest) => r.method === 'PUT' && r.path === `/api/recipes/${x.id}`)
  await ctx.press('保存する')
  await settle(4)
  return screen === 'diff'
    ? { api, ctx, write, to: `/recipes/${y.id}/diff`, get: (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${y.id}/diff` }
    : { api, ctx, write, to: `/recipes/${x.id}/family`, get: (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${x.id}/family` }
}

// 2026-11-30、再レビュー 1 回目の R6：ユーザーの画面で、ログアウトのあとの読み直しが失敗しても画面を残す道（G15）では、
// 台帳の読み手も表示中のまま（このあとの合図を受ける）。前は読み手が「読み込めない」になり、合図を受けなかった
describe('ユーザーの画面：画面を残す失敗（G15）のあとも、合図を受ける', () => {
  it('ログアウト → 読み直しが 500 → 合図で静かに 1 回読み直す', async () => {
    const w = followWorld()
    const ctx = await mountAt(userUrl(w.t), { api: w.api, user: w.me })
    await settle(6)
    w.api.replyError(isUserGet(w.t.id), 500, 'internal', 'x')
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(ctx.pathname(), '前提：同じ画面のまま').toBe(userUrl(w.t))
    expect(ctx.has('このユーザーは見つかりません'), '前提：画面は残っている').toBe(false)
    const before = w.api.callsTo(isUserGet(w.t.id)).length
    emitChange(csOf(ctx), [`user:${w.t.id}`], 'changed')
    await settle(10)
    expect(w.api.callsTo(isUserGet(w.t.id)).length - before).toBe(1)
  })
})

describe('差分・家系図・ユーザー・人の一覧：送っている間に移った画面が、合図で読み直す', () => {
  it('マスは 4 × 2 × 4 ＝ 32（ちょうど）', () => expect(cells).toHaveLength(32))
  it.each(cells.map((c) => [`${c.screen}・${c.order}・${c.outcome}`, c] as const))('%s', async (_n, c) => {
    const s = await start(c.screen)
    expect(s.write.arrived, '前提：変更が止まっている').toBe(true)
    const get = lateReply(s.api, s.get)
    const nav = s.ctx.router.push(s.to)
    await settle()
    if (s.ctx.has('移る')) await s.ctx.press('移る')
    await nav
    await settle(6)
    expect(get.arrived, '前提：移った画面の GET はサーバーに読まれ、返事が止まっている').toBe(true)
    const before = s.api.callsTo(s.get).length
    if (c.order === 'loading') {
      s.write.finish(c.outcome)
      await settle(6)
      get.deliver()
    } else {
      get.deliver()
      await settle(6)
      s.write.finish(c.outcome)
    }
    await settle(12)
    expect(s.api.callsTo(s.get).length - before, '合図が出たときだけ 1 回静かに読み直す').toBe(signalsBy(c.outcome) ? 1 : 0)
    expect(s.ctx.has('読み込めませんでした'), '帯は出ない').toBe(false)
  })
})
