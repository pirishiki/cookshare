// 静かな読み直し（決まりの本体は docs/change-ledger.md の 5.2 節「静かな読み直し」。2026-11-30、再レビュー 1 回目の M2・ユーザー決定 A、2 回目の必須 1・推奨 1〜3・6）。
// 先頭から読み直す画面（コツ・マイ記録・人の一覧）は、共通の部品 useListReread（changeLedger.ts）で読み直す。
// 表 1：画面 3 × 読み直しの結果 5（500・通信切れ・形の壊れた 200・404・読めた）＝ 15 マス
//   500・通信切れ・形の壊れた 200：出している一覧を消さず「読み込めませんでした」も出さない（やり直しは表 2・部品の表）
//   404：今までどおり（コツ＝「このレシピは削除されました」・人の一覧＝「このユーザーは見つかりません」・マイ記録の一覧は 404 を返さないので失敗と同じ）
//   読めた：新しい中身
// 表 2：追い越し（読み直しの返事を止めている間にほかの操作が成功し、読み直し直しが 500）× 画面 2（マイ記録・コツ）：一覧は残り、5 秒後にやり直す
// 表 3：一言と印：コツの「消せたか分かりません」は、その行が消える読み直しで消える・マイ記録で行が消えても印は先頭（body）へ落ちない
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountAt, settle, type Ctx } from './testing/harness'
import { isMineChange, isMineGet, isPeopleGet, isThanksAny, isTipDelete, isTipsGet, json, type FakeApi, type FakeRequest } from './testing/fakeApi'
import { emitChange } from './changeLedger'
import { PHOTO_RETRY_WAITS_MS } from './photoRetry'
import { csOf, logoutInPlace, mineWorld, needMore, needRemoveBtn, seedMineList } from './testing/mineScenes'
import { MINE_MORE, MINE_MORE_FAIL } from './mineText'
import { tipsWorld, rowIds, needThanksBtn, needDeleteBtn, tipRow, byTestId } from './testing/tipsScenes'
import { followWorld, peopleUrl } from './testing/followScenes'
import { TIP_DELETE_UNSURE, TIPS_LOAD_FAIL, TIPS_MORE_FAIL, TIPS_RECIPE_GONE } from './tipText'
import { PEOPLE_EMPTY, PEOPLE_LOAD_FAIL, USER_GONE } from './followText'

type Screen = 'tips' | 'mine' | 'people'
type Result = 'e500' | 'down' | 'unreadable' | 'gone' | 'ok'
const cells = (['tips', 'mine', 'people'] as const).flatMap((screen) => (['e500', 'down', 'unreadable', 'gone', 'ok'] as const).map((result) => ({ screen, result })))

type Opened = { api: FakeApi; ctx: Ctx; head: (r: FakeRequest) => boolean; key: string; rows: () => number; addBehind: () => void }
async function open(screen: Screen): Promise<Opened> {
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

/** 結果ごとの、終わりの行の数（1＝いまの一覧のまま・2＝新しい中身・0＝画面が「ない」に替わる） */
function expectedRows(screen: Screen, result: Result): number {
  if (result === 'ok') return 2
  if (result === 'gone') return screen === 'mine' ? 1 : 0
  return 1
}

describe('表 1：静かな読み直しの結果（M2・推奨 3）', () => {
  it('マスは 3 × 5 ＝ 15（ちょうど）', () => expect(cells).toHaveLength(15))
  it.each(cells.map((c) => [`${c.screen}・${c.result}`, c] as const))('%s', async (_n, c) => {
    const s = await open(c.screen)
    expect(s.rows(), '前提：一覧に 1 件出ている').toBe(1)
    s.addBehind() // サーバーでは 2 件になった（別の画面の変更の代わり）
    if (c.result === 'e500') s.api.replyError(s.head, 500, 'internal', 'x')
    else if (c.result === 'down') s.api.networkDown(s.head)
    else if (c.result === 'unreadable') s.api.intercept(s.head, () => json(200, {}), { times: 1 })
    else if (c.result === 'gone') s.api.replyError(s.head, 404, 'not_found', '見つかりませんでした')
    const before = s.api.callsTo(s.head).length
    emitChange(csOf(s.ctx), [s.key], 'changed')
    await settle(12)
    expect(s.api.callsTo(s.head).length - before, '合図で 1 回読み直した').toBe(1)
    expect(s.ctx.has('読み込めませんでした'), '「読み込めませんでした」は出さない').toBe(false)
    expect(s.rows(), '終わりの行の数').toBe(expectedRows(c.screen, c.result))
    if (c.result === 'gone' && c.screen === 'tips') expect(s.ctx.has(TIPS_RECIPE_GONE)).toBe(true)
    if (c.result === 'gone' && c.screen === 'people') expect(s.ctx.has(USER_GONE)).toBe(true)
  })
})

// 偽の時計の上で、画面の返事を流す（settle は本物の時計を待つので使わない）
const flush = async () => {
  for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(0)
}

// 表 2：画面 2 × 読み直し直しの結果 3（500・読めた・404）＝ 6 マス。500 は一覧を残して 5 秒後にやり直す・読めたらやり直さない・
// 404 はコツが「このレシピは削除されました」（やり直さない）、マイ記録の一覧は 404 を返さないので 500 と同じ
const redoCells = (['mine', 'tips'] as const).flatMap((screen) => (['e500', 'ok', 'gone'] as const).map((result) => ({ screen, result })))
describe('表 2：追い越されたあとの読み直し直しの結果（必須 1・再レビュー 3 回目の表の不足）', () => {
  it('マスは 2 × 3 ＝ 6（ちょうど）', () => expect(redoCells).toHaveLength(6))
  afterEach(() => vi.useRealTimers())
  it.each(redoCells.map((c) => [`${c.screen}・${c.result}`, c] as const))('%s', async (_n, { screen, result }) => {
    const s = await open(screen)
    s.addBehind()
    vi.useFakeTimers()
    const gate = s.api.hold(s.head) // 静かな読み直しの返事を止める
    emitChange(csOf(s.ctx), [s.key], 'changed')
    await flush()
    expect(gate.pending, '前提：静かな読み直しが止まっている').toBe(1)
    // 止めている間に、ほかの操作が成功する（一覧の成功の通し番号が進む＝止めた返事は追い越されて読み直し直しになる）
    if (screen === 'mine') {
      const ids = Array.from(s.ctx.container.querySelectorAll('[data-testid^="mine-row-wants-"]')).map((e) => Number(e.getAttribute('data-testid')!.split('-').pop()))
      needRemoveBtn(s.ctx, 'wants', ids[0]).click()
    } else {
      const id = rowIds(s.ctx)[0]
      needThanksBtn(s.ctx, id).click()
    }
    await flush()
    expect(s.api.callsTo(screen === 'mine' ? isMineChange('want') : isThanksAny).length, '前提：ほかの操作が送られた').toBe(1)
    if (result === 'e500') s.api.replyError(s.head, 500, 'internal', 'x')
    else if (result === 'gone') s.api.replyError(s.head, 404, 'not_found', '見つかりませんでした')
    const retries = result === 'e500' || (result === 'gone' && screen === 'mine')
    const before = s.api.callsTo(s.head).length
    gate.release()
    await flush()
    expect(s.api.callsTo(s.head).length - before, '読み直し直しを 1 回送った').toBe(1)
    expect(s.ctx.has('読み込めませんでした'), '一覧は消さない').toBe(false)
    if (result === 'gone' && screen === 'tips') expect(s.ctx.has(TIPS_RECIPE_GONE)).toBe(true)
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[0])
    await flush()
    expect(s.api.callsTo(s.head).length - before, '失敗のときだけ 5 秒後にやり直す').toBe(retries ? 2 : 1)
  })
})

describe('表 3：一言と印（推奨 1・2）', () => {
  it('コツ：「消せたか分かりません」は、その行が消える静かな読み直しで消える', async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ' })
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(8)
    w.api.lostReply(isTipDelete) // サーバーでは消えたが、返事が消えた
    needDeleteBtn(ctx, mine.tipId).click()
    await settle(8)
    expect(ctx.has(TIP_DELETE_UNSURE), '前提：分かりませんの一言').toBe(true)
    expect(tipRow(ctx, mine.tipId), '前提：行は残る').not.toBeNull()
    emitChange(csOf(ctx), [`tips:${w.r1.id}`], 'changed') // 5 秒・15 秒の出し直しの代わり
    await settle(12)
    expect(tipRow(ctx, mine.tipId), '行は消えた').toBeNull()
    expect(ctx.has(TIP_DELETE_UNSURE), '行と一緒に一言も消える').toBe(false)
  })
  it('対：行が残る読み直しでは、一言は残る', async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ' })
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(8)
    w.api.networkDown(isTipDelete) // 届いていない（行は残る）
    needDeleteBtn(ctx, mine.tipId).click()
    await settle(8)
    emitChange(csOf(ctx), [`tips:${w.r1.id}`], 'changed')
    await settle(12)
    expect(tipRow(ctx, mine.tipId)).not.toBeNull()
    expect(ctx.has(TIP_DELETE_UNSURE)).toBe(true)
  })
  it('マイ記録：「続きを読めませんでした」は、静かな読み直しが失敗しても黙って消えない（S-d）', async () => {
    const w = mineWorld()
    seedMineList(w, 'want', 25)
    const ctx = await mountAt('/me?tab=wants', { api: w.api, user: w.me })
    await settle(8)
    w.api.networkDown((r) => isMineGet('want')(r) && r.query.before !== undefined)
    needMore(ctx).click()
    await settle(8)
    expect(ctx.has(MINE_MORE_FAIL), '前提：続きの失敗の一言').toBe(true)
    w.api.replyError((r) => isMineGet('want')(r) && r.query.before === undefined, 500, 'internal', 'x')
    emitChange(csOf(ctx), ['mine:wants'], 'changed')
    await settle(12)
    expect(ctx.has(MINE_MORE_FAIL), '静かな読み直しが失敗しても、続きの失敗の一言は残る').toBe(true)
    expect(ctx.container.querySelectorAll('[data-testid^="mine-row-wants-"]').length, '読み進めた 20 件は残る').toBe(20)
  })
  it('コツ：行がないと分かって捨てた一言は、あとの読み直しで行が戻っても生き返らない（再レビュー 3 回目の R-1）', async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ' })
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(8)
    w.api.networkDown(isTipDelete) // 届いていない（サーバーには行が残る）
    needDeleteBtn(ctx, mine.tipId).click()
    await settle(8)
    expect(ctx.has(TIP_DELETE_UNSURE), '前提：分かりませんの一言').toBe(true)
    // 1 回だけ、その行のない一覧が返る（行が一時的に一覧から外れた代わり）
    w.api.intercept(tipsHead, () => json(200, { items: [], nextBefore: null }), { times: 1 })
    emitChange(csOf(ctx), [`tips:${w.r1.id}`], 'changed')
    await settle(12)
    expect(tipRow(ctx, mine.tipId), '前提：行が一覧から外れた').toBeNull()
    expect(ctx.has(TIP_DELETE_UNSURE), '行のない一言は出さない').toBe(false)
    emitChange(csOf(ctx), [`tips:${w.r1.id}`], 'changed')
    await settle(12)
    expect(tipRow(ctx, mine.tipId), '前提：行が戻った').not.toBeNull()
    expect(ctx.has(TIP_DELETE_UNSURE), '捨てた一言は生き返らない').toBe(false)
  })
  it('コツ：人が変わると、前の人の帯の一言を出さない（再レビュー 3 回目の R-2）', async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ' })
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(8)
    w.api.networkDown(isTipDelete)
    needDeleteBtn(ctx, mine.tipId).click()
    await settle(8)
    expect(ctx.has(TIP_DELETE_UNSURE), '前提：分かりませんの一言').toBe(true)
    // 同じ画面のままログアウトする（ログイン画面を通ると欄が作り直され、人が変わったときの扱いを確かめられない）
    await logoutInPlace(ctx)
    await settle(12)
    expect(tipRow(ctx, mine.tipId), '前提：行は、ログインなしの一覧にも出る').not.toBeNull()
    expect(ctx.has(TIP_DELETE_UNSURE), '前の人の一言を出さない').toBe(false)
  })
  it('マイ記録：印のある行が静かな読み直しで消えても、印は先頭（body）へ落ちない', async () => {
    const w = mineWorld()
    w.api.seedMine('want', w.me, w.r1)
    w.api.seedMine('want', w.me, w.r2)
    const ctx = await mountAt('/me?tab=wants', { api: w.api, user: w.me })
    await settle(8)
    const btn = needRemoveBtn(ctx, 'wants', w.r1.id)
    btn.focus()
    expect(document.activeElement, '前提：印は「外す」にある').toBe(btn)
    w.api.removeMineBehindTheScenes('want', w.me, w.r1) // 別の所で外された
    emitChange(csOf(ctx), ['mine:wants'], 'changed')
    await settle(12)
    expect(ctx.container.querySelector(`[data-testid="mine-row-wants-${w.r1.id}"]`), '前提：行が消えた').toBeNull()
    expect(document.activeElement, '印は先頭へ落ちない').not.toBe(document.body)
    expect(ctx.container.contains(document.activeElement), '印はマイ記録の欄の中').toBe(true)
  })
})

const tipsHead = (r: FakeRequest) => isTipsGet(r) && r.query.before === undefined

// 表 4：再レビュー 3 回目（R-4・R-5・印・読めない返事・札切れ）。画面ごとに、静かな読み直しの失敗とやり直しを確かめる
// 失敗の回数 1〜3 × 画面 3 ＝ 9 マス：やり直しは 5 秒・10 秒の 2 回まで（合図の 1 回と合わせて読みは最大 3 回）。
// 3 回とも失敗したら一覧はそのまま（「読み込めませんでした」を出さない）、途中で読めたら新しい中身
const retryCells = (['tips', 'mine', 'people'] as const).flatMap((screen) => ([1, 2, 3] as const).map((failures) => ({ screen, failures })))
describe('表 4-1：直接の失敗から、5 秒・10 秒でやり直し、3 回目はしない（R-4）', () => {
  afterEach(() => vi.useRealTimers())
  it('マスは 3 × 3 ＝ 9（ちょうど）', () => expect(retryCells).toHaveLength(9))
  it.each(retryCells.map((c) => [`${c.screen}・失敗 ${c.failures} 回`, c] as const))('%s', async (_n, c) => {
    const s = await open(c.screen)
    s.addBehind()
    vi.useFakeTimers()
    s.api.replyError(s.head, 500, 'internal', 'x', undefined, { times: c.failures })
    const before = s.api.callsTo(s.head).length
    const reads = () => s.api.callsTo(s.head).length - before
    emitChange(csOf(s.ctx), [s.key], 'changed')
    await flush()
    expect(reads(), '合図で 1 回').toBe(1)
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[0])
    await flush()
    expect(reads(), '5 秒後にやり直す').toBe(2)
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[1])
    await flush()
    expect(reads(), '10 秒後のやり直しは、まだ失敗しているときだけ').toBe(c.failures >= 2 ? 3 : 2)
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(reads(), '3 回目のやり直しはしない').toBe(c.failures >= 2 ? 3 : 2)
    expect(s.ctx.has('読み込めませんでした'), '一覧は消さない').toBe(false)
    expect(s.rows(), '読めたら新しい中身、3 回とも失敗ならいまの一覧').toBe(c.failures >= 3 ? 1 : 2)
  })
})

describe('表 4-2：続きの失敗の一言は、静かな読み直しが失敗しても黙って消えない（R-5。マイ記録は表 3）', () => {
  it('コツ', async () => {
    const w = tipsWorld()
    for (let i = 0; i < 25; i++) w.api.seedTip({ user: w.api.seedUser(), recipe: w.r1, body: `コツ${i}` })
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(8)
    w.api.networkDown((r) => isTipsGet(r) && r.query.before !== undefined)
    byTestId(ctx, 'tips-more')!.click()
    await settle(8)
    expect(ctx.has(TIPS_MORE_FAIL), '前提：続きの失敗の一言').toBe(true)
    const shown = rowIds(ctx).length
    w.api.replyError(tipsHead, 500, 'internal', 'x')
    emitChange(csOf(ctx), [`tips:${w.r1.id}`], 'changed')
    await settle(12)
    expect(ctx.has(TIPS_MORE_FAIL), '続きの失敗の一言は残る').toBe(true)
    expect(rowIds(ctx).length, '出していた行は残る').toBe(shown)
  })
  it('人の一覧', async () => {
    const w = followWorld()
    for (let i = 0; i < 25; i++) w.api.seedFollow(w.me, w.api.seedUser({ displayName: `人${i}` }))
    const ctx = await mountAt(peopleUrl(w.me, 'following'), { api: w.api, user: w.me })
    await settle(8)
    w.api.networkDown((r) => isPeopleGet('following', w.me.id)(r) && r.query.before !== undefined)
    await ctx.press(ctx.get(MINE_MORE))
    await settle(8)
    expect(ctx.has(MINE_MORE_FAIL), '前提：続きの失敗の一言').toBe(true)
    const shown = ctx.container.querySelectorAll('ul a').length
    w.api.replyError((r) => isPeopleGet('following', w.me.id)(r) && r.query.before === undefined, 500, 'internal', 'x')
    emitChange(csOf(ctx), [`people:${w.me.id}`], 'changed')
    await settle(12)
    expect(ctx.has(MINE_MORE_FAIL), '続きの失敗の一言は残る').toBe(true)
    expect(ctx.container.querySelectorAll('ul a').length, '出していた行は残る').toBe(shown)
  })
})

describe('表 4-3：印のある行が静かな読み直しで消えても、印は先頭（body）へ落ちない（マイ記録は表 3）', () => {
  it('コツ', async () => {
    const w = tipsWorld()
    const gone = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'きえる' })
    w.api.seedTip({ user: w.third, recipe: w.r1, body: 'のこる' })
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(8)
    const btn = needThanksBtn(ctx, gone.tipId)
    btn.focus()
    expect(document.activeElement, '前提：印は「なるほど」にある').toBe(btn)
    w.api.removeTipBehindTheScenes(gone.cook.id)
    emitChange(csOf(ctx), [`tips:${w.r1.id}`], 'changed')
    await settle(12)
    expect(tipRow(ctx, gone.tipId), '前提：行が消えた').toBeNull()
    expect(document.activeElement, '印は先頭へ落ちない').not.toBe(document.body)
  })
  it('人の一覧', async () => {
    const w = followWorld()
    w.api.seedFollow(w.me, w.t)
    w.api.seedFollow(w.me, w.t2)
    const ctx = await mountAt(peopleUrl(w.me, 'following'), { api: w.api, user: w.me })
    await settle(8)
    const link = ctx.container.querySelector<HTMLElement>(`ul a[href="/users/${w.t.id}"]`)!
    link.focus()
    expect(document.activeElement, '前提：印は行のリンクにある').toBe(link)
    w.api.removeFollowBehindTheScenes(w.me, w.t)
    emitChange(csOf(ctx), [`people:${w.me.id}`], 'changed')
    await settle(12)
    expect(ctx.container.querySelector(`ul a[href="/users/${w.t.id}"]`), '前提：行が消えた').toBeNull()
    expect(document.activeElement, '印は先頭へ落ちない').not.toBe(document.body)
    expect(ctx.container.contains(document.activeElement), '印は画面の中').toBe(true)
  })
})

describe('表 4-4：人の一覧の、最初の読み込みが読めない 200（推奨 3 の静かでない道）', () => {
  it('「まだいません」にせず「読み込めませんでした」', async () => {
    const w = followWorld()
    w.api.seedFollow(w.me, w.t)
    w.api.intercept((r) => isPeopleGet('following', w.me.id)(r), () => json(200, {}), { times: 1 })
    const ctx = await mountAt(peopleUrl(w.me, 'following'), { api: w.api, user: w.me })
    await settle(8)
    expect(ctx.has(PEOPLE_LOAD_FAIL)).toBe(true)
    expect(ctx.has(PEOPLE_EMPTY), '0 人に見せない').toBe(false)
  })
})

// 表 4-5：静かな読み直しが札切れ（401 で取り直しもだめ）。期待は静かでない先頭からの札切れと同じ（screen-design-stage3.md の 2.1 節・マイ記録の節）。
// 人の一覧は札を付けずに読む（screen-design-social.md の「人の一覧」）ので、札切れは起きない（ありえない組み合わせ）
describe('表 4-5：静かな読み直しの札切れ', () => {
  afterEach(() => vi.useRealTimers())
  it('コツ：ログアウトの状態になり「みんなのコツを読み込めませんでした」、読み直しを繰り返さない', async () => {
    const s = await open('tips')
    vi.useFakeTimers()
    s.api.expireAccessTokens()
    s.api.expireRefreshTokens()
    const before = s.api.callsTo(s.head).length
    emitChange(csOf(s.ctx), [s.key], 'changed')
    await flush()
    expect(s.ctx.has(TIPS_LOAD_FAIL)).toBe(true)
    expect(csOf(s.ctx).session.state.user, 'ログアウトの状態').toBeNull()
    const after = s.api.callsTo(s.head).length
    expect(after - before, '合図で読んだ').toBeGreaterThanOrEqual(1)
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()
    expect(s.api.callsTo(s.head).length, '5 秒・10 秒のやり直しをしない').toBe(after)
  })
  it('マイ記録：ログイン画面へ', async () => {
    const s = await open('mine')
    s.api.expireAccessTokens()
    s.api.expireRefreshTokens()
    emitChange(csOf(s.ctx), [s.key], 'changed')
    await settle(12)
    expect(s.ctx.pathname()).toBe('/login')
  })
})

// 表 4-6：見ている対象が替わったら、前の対象のやり直しの待ちをやめる（再レビュー 3 回目の R-9。changeLedger.ts の useListReread の restart）
describe('表 4-6：対象が替わったあと、前の対象の 5 秒・10 秒のやり直しで読まない', () => {
  afterEach(() => vi.useRealTimers())
  it('人の一覧：:id が替わる', async () => {
    const w = followWorld()
    w.api.seedFollow(w.me, w.t)
    w.api.seedFollow(w.t, w.t2)
    const ctx = await mountAt(peopleUrl(w.me, 'following'), { api: w.api, user: w.me })
    await settle(8)
    vi.useFakeTimers()
    w.api.replyError((r) => isPeopleGet('following', w.me.id)(r), 500, 'internal', 'x')
    emitChange(csOf(ctx), [`people:${w.me.id}`], 'changed')
    await flush()
    await ctx.router.push(peopleUrl(w.t, 'following'))
    await flush()
    const next = (r: FakeRequest) => isPeopleGet('following', w.t.id)(r)
    const reads = w.api.callsTo(next).length
    expect(reads, '前提：移った先を読んだ').toBe(1)
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[0] + PHOTO_RETRY_WAITS_MS[1])
    await flush()
    expect(w.api.callsTo(next).length, '前の人のやり直しで、移った先を読まない').toBe(reads)
  })
  it('コツ：人が替わる', async () => {
    const w = tipsWorld()
    w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ひとつめ' })
    const ctx = await mountAt(`/recipes/${w.r1.id}`, { api: w.api, user: w.me })
    await settle(8)
    // 偽の時計は合図の前に入れる（やり直しの待ちを偽の時計で始めないと、進めても待ちが終わらず、直しがなくても通ってしまう）
    vi.useFakeTimers()
    w.api.replyError(tipsHead, 500, 'internal', 'x')
    emitChange(csOf(ctx), [`tips:${w.r1.id}`], 'changed')
    await flush()
    // 同じ画面のままログアウトする（ログイン画面を通ると欄が作り直され、前の読み手が外れてしまう）。settle は本物の時計を待つので使わない
    await csOf(ctx).session.logout()
    await flush()
    expect(w.api.callsTo(tipsHead).length, '前提：ログインなしで読み直した').toBeGreaterThan(0)
    const reads = w.api.callsTo(tipsHead).length
    await vi.advanceTimersByTimeAsync(PHOTO_RETRY_WAITS_MS[0] + PHOTO_RETRY_WAITS_MS[1])
    await flush()
    expect(w.api.callsTo(tipsHead).length, '前の人のやり直しで、もう一度読まない').toBe(reads)
  })
})
