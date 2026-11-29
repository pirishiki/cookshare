// 第 3 段階 3-2 の PR ③（画面）：自分のコツを消す・コツを送ったあとの読み直し。SC89・SC90。
// 実装が守る名前の一覧は src/testing/tipsScenes.ts の先頭。仕様：docs/screen-design-stage3.md の 2.1 節（コツを消す・コツを送ったあと）と 6 節の SC89・SC90。
// サーバーの決まり：docs/api-design-stage3.md の 4 節（DELETE /api/cooks/{id}/tip・一覧の cookId）。
// 確かめる部品は components/TipsSection.vue（みんなのコツの欄・「消す」ボタン）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled, type Ctx } from './testing/harness'
import { isTipDelete, isTipPut, isTipsGet } from './testing/fakeApi'
import { UNCERTAIN_KINDS, CK, alertText } from './testing/cooksScenes'
import { tipsWorld, needDeleteBtn, deleteBtn, rowIds, tipRow, urlOf, tipsReads, rowText, needSection, type TipsWorld } from './testing/tipsScenes'
import { TIP_DELETED, TIP_ALREADY_GONE, TIP_DELETE_UNSURE, deleteLeftMessage } from './tipText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const open = (w: TipsWorld) => mountAt(urlOf(w.r1), { api: w.api, user: w.me })
const myTip = (w: TipsWorld, thankedBy = [w.other, w.third]) => w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ', thankedBy })

describe('SC89：自分のコツを「消す」', () => {
  it('確認の質問なしで、すぐ DELETE /api/cooks/{一覧の cookId}/tip を送る。204 で行を外し、一言。記録は残り、もらった「なるほど」は消える', async () => {
    const w = tipsWorld()
    const keep = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ほかの人のコツ' })
    const t = myTip(w)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const ctx = await open(w)
    const gate = w.api.hold(isTipDelete)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending, '確認の質問を挟まず、すぐ送っている（要求が本当に止まっている）').toBe(1)
    expect(confirm, 'window.confirm を使わない').not.toHaveBeenCalled()
    expect(ctx.container.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]'), '確認の枠も出ない').toBeNull()
    expect(gate.requests[0].path).toBe(`/api/cooks/${t.cook.id}/tip`)
    expect(gate.requests[0].method).toBe('DELETE')
    gate.releaseAll()
    await settle(6)
    expect(tipRow(ctx, t.tipId), '行を外す').toBeNull()
    expect(rowIds(ctx)).toEqual([keep.tipId])
    expect(ctx.has(TIP_DELETED)).toBe(true)
    expect(alertText(ctx)).toBe('')
    expect(w.api.tipIdOf(t.cook), 'サーバーでコツが消えている').toBeNull()
    expect(w.api.thankedBy(t.tipId), 'もらった「なるほど」も消えている').toEqual([])
    expect(w.api.cooks.some((c) => c.id === t.cook.id), '記録そのものは残る').toBe(true)
  })

  it('消す道には、コツのある記録の番号を使う（同じレシピに、あとから別の記録をしていても、いちばん新しい記録ではない）', async () => {
    const w = tipsWorld()
    const t = myTip(w)
    const later = w.api.seedCook({ user: w.me, recipe: w.r1, result: 'good' }) // あとの記録（コツなし）
    expect(later.id).toBeGreaterThan(t.cook.id)
    const ctx = await open(w)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(6)
    expect(w.api.tipDeleteCalls().map((c) => c.path)).toEqual([`/api/cooks/${t.cook.id}/tip`])
    expect(tipRow(ctx, t.tipId)).toBeNull()
  })

  it('2 回押しは 1 回だけ送る。送っている間は押せない', async () => {
    const w = tipsWorld()
    const t = myTip(w)
    const ctx = await open(w)
    const gate = w.api.hold(isTipDelete)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(4)
    click(needDeleteBtn(ctx, t.tipId))
    click(needDeleteBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    expect(isDisabled(needDeleteBtn(ctx, t.tipId))).toBe(true)
    gate.releaseAll()
    await settle(6)
    expect(w.api.tipDeleteCalls()).toHaveLength(1)
    expect(tipRow(ctx, t.tipId)).toBeNull()
  })

  it('別のタブで先に消されていた（404）：行を外し、「すでに消えていました」（同じ状態に落ち着く。エラーの帯は出さない）', async () => {
    const w = tipsWorld()
    const t = myTip(w)
    const ctx = await open(w)
    w.api.removeTipBehindTheScenes(t.cook.id)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(6)
    expect(tipRow(ctx, t.tipId)).toBeNull()
    expect(ctx.has(TIP_ALREADY_GONE)).toBe(true)
    expect(ctx.has(TIP_DELETED), '消したとは言わない').toBe(false)
    expect(alertText(ctx)).toBe('')
  })

  it.each(UNCERTAIN_KINDS)('結果が分からない（$name）：行を残し、「消せたか分かりません（もう一度押せます）」。押し直せて、消えたら行が外れる', async ({ saved, arm }) => {
    const w = tipsWorld()
    const t = myTip(w)
    const ctx = await open(w)
    arm(w.api, isTipDelete)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(6)
    expect(tipRow(ctx, t.tipId), '行は残す').not.toBeNull()
    expect(alertText(ctx)).toContain(TIP_DELETE_UNSURE)
    expect(isDisabled(needDeleteBtn(ctx, t.tipId)), '押し直せる').toBe(false)
    // 対：押し直す。返事だけ消えた（saved）ときは、すでに消えているので 404 の「すでに消えていました」。そうでなければ「消しました」
    click(needDeleteBtn(ctx, t.tipId))
    await settle(6)
    expect(tipRow(ctx, t.tipId)).toBeNull()
    expect(ctx.has(saved ? TIP_ALREADY_GONE : TIP_DELETED)).toBe(true)
    expect(alertText(ctx)).toBe('')
    expect(w.api.tipIdOf(t.cook)).toBeNull()
  })
})

describe('SC89・SC90：成功の画面のコツ欄とみんなのコツ', () => {
  const TIP = '水を少なめに'
  const send = async (ctx: Ctx, text: string) => {
    await ctx.type(CK.TIP_LABEL, text)
    await ctx.press(CK.TIP_SEND)
  }
  async function recorded() {
    const w = tipsWorld()
    const other = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ほかの人のコツ' })
    const ctx = await open(w)
    await ctx.press(CK.GOOD)
    return { w, ctx, other }
  }

  it('SC90：成功の画面のコツ欄から送って 204 になると、みんなのコツを先頭から読み直し、自分の行が出る（読み直しは 1 回・目印なし）。置きかえなら、同じ行の文が変わる', async () => {
    const { w, ctx, other } = await recorded()
    w.api.clearCalls()
    await send(ctx, TIP)
    expect(w.api.tipCalls()).toHaveLength(1)
    const reads = tipsReads(w.api, w.r1)
    expect(reads, '204 のあと、先頭から 1 回読み直す').toHaveLength(1)
    expect(reads[0].query.before, '先頭から（目印なし）').toBeUndefined()
    const mineId = w.api.tipIdOf(w.api.cooks[w.api.cooks.length - 1])!
    expect(rowIds(ctx).sort()).toEqual([other.tipId, mineId].sort())
    expect(rowText(ctx, mineId)).toContain(TIP)
    expect(deleteBtn(ctx, mineId), '自分の行（消すがある）').not.toBeNull()
    // 置きかえ
    await send(ctx, '直したコツ')
    expect(rowIds(ctx).sort(), '同じ行のまま').toEqual([other.tipId, mineId].sort())
    expect(rowText(ctx, mineId)).toContain('直したコツ')
    expect(rowText(ctx, mineId)).not.toContain(TIP)
    expect(tipsReads(w.api, w.r1)).toHaveLength(2)
  })

  // 2026-11-30：台帳へ移して決まりを変えた（docs/change-ledger.md の 5 節。前は「分からないときは読み直さない」）。
  // 分からない返事でもサーバーは保存していることがあるので、すぐ 1 回読み直す（5 秒・15 秒の出し直しは changeLedger-vue.test.ts で確かめる）
  it('SC90：結果が分からないときも 1 回読み直し、保存されていれば自分の行が出る。対：押し直して 204 になれば、また読み直す', async () => {
    const { w, ctx } = await recorded()
    w.api.clearCalls()
    w.api.lostReply(isTipPut)
    await send(ctx, TIP)
    expect(tipsReads(w.api, w.r1), '分からないときも、すぐ 1 回読み直す').toHaveLength(1)
    const mineId = w.api.tipIdOf(w.api.cooks[w.api.cooks.length - 1])!
    expect(rowText(ctx, mineId), '返事は消えたが保存されていたコツが出る').toContain(TIP)
    await ctx.press(CK.TIP_SEND)
    expect(tipsReads(w.api, w.r1), '204 になったら、また読み直す').toHaveLength(2)
  })

  it('SC89：消したあと、成功の画面のコツ欄の文字は残る。もう一度送ると新しいコツとして付く（なるほどは戻らない）', async () => {
    const { w, ctx } = await recorded()
    await send(ctx, TIP)
    const cook = w.api.cooks[w.api.cooks.length - 1]
    const oldId = w.api.tipIdOf(cook)!
    w.api.thankBehindTheScenes(oldId, w.third, true) // 別のタブで、ほかの人が「なるほど」を付けた（この画面の数は古いまま）
    expect(w.api.thanksCount(oldId)).toBe(1)
    click(needDeleteBtn(ctx, oldId))
    await settle(6)
    expect(tipRow(ctx, oldId)).toBeNull()
    expect(ctx.field(CK.TIP_LABEL).value, '欄の文字は残る').toBe(TIP)
    await ctx.press(CK.TIP_SEND)
    const newId = w.api.tipIdOf(cook)!
    expect(newId, '新しい番号のコツ').not.toBe(oldId)
    expect(w.api.thanksCount(newId), 'なるほどは戻らない').toBe(0)
    expect(rowIds(ctx)).toContain(newId)
    expect(rowIds(ctx)).not.toContain(oldId)
    expect(needSection(ctx).textContent).toContain(TIP)
  })
})

// 2026-11-23（最初のレビューの必須 1）：「消す」を送っている間に一覧を先頭から読み直すと、成功が捨てられて行が残り、2 本目の DELETE を送れた
describe('SC89：「消す」を送っている間に一覧を読み直した', () => {
  it('読み直した行の「消す」も押せないまま（2 本目を送らない）。204 で読み直した一覧から行が外れ、「コツを消しました」', async () => {
    const w = tipsWorld()
    const keep = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ほかの人のコツ' })
    const t = myTip(w)
    const ctx = await open(w)
    const gate = w.api.hold(isTipDelete)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending).toBe(1)
    click(ctx.container.querySelector<HTMLElement>('[data-testid="tips-reload"]'))
    await settle(6)
    expect(tipRow(ctx, t.tipId), '前提：サーバーではまだ消えていないので、読み直した一覧にもある').not.toBeNull()
    expect(isDisabled(needDeleteBtn(ctx, t.tipId)), '読み直した行も押せない').toBe(true)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending, '2 本目を送らない').toBe(1)
    gate.releaseAll()
    await settle(6)
    expect(tipRow(ctx, t.tipId), '読み直した一覧から行が外れる').toBeNull()
    expect(rowIds(ctx)).toEqual([keep.tipId])
    expect(ctx.has(TIP_DELETED)).toBe(true)
    expect(w.api.tipDeleteCalls()).toHaveLength(1)
    expect(alertText(ctx)).toBe('')
  })
})

// 2026-11-23（再レビューの必須 1。ユーザーが A で決定）：読み直しの要求を出したあとに「消す」が成功した。古い返事で行を生き返らせない
describe('SC89：読み直しの返事が、消すの成功よりあとに届いた', () => {
  it('古い返事（消した行がまだある）は使わず、読み直し直す。消した行は出ない', async () => {
    const w = tipsWorld()
    const keep = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ほかの人のコツ' })
    const t = myTip(w)
    const ctx = await open(w)
    const del = w.api.hold(isTipDelete)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(4)
    const head = w.api.hold((r) => isTipsGet(r) && r.query.before === undefined)
    click(ctx.container.querySelector<HTMLElement>('[data-testid="tips-reload"]'))
    await settle(4)
    expect(head.pending).toBe(1)
    const stale = await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json()
    expect(stale.items.map((i: { id: number }) => i.id), '前提：古い中身には消す行がある').toContain(t.tipId)
    del.releaseAll()
    await settle(6)
    head.respond(200, stale)
    await settle(8)
    expect(rowIds(ctx), '消した行を生き返らせない').toEqual([keep.tipId])
    expect(ctx.has(TIP_DELETED)).toBe(true)
  })
})

// 2026-11-23 にユーザーが A で決定（設計書の 2.1 節「コツを消す」・SC89）：送っている間に別のレシピへ移った（離れた画面）。
// 成功（204）・すでに消えていた（404）は一言なし。分からない・失敗だけ、移った先に deleteLeftMessage。離れた先の一覧には何も混ぜない
describe('SC89：「消す」を送っている間に別のレシピへ移った（離れた画面）', () => {
  type Reply = { name: string; arm: (w: TipsWorld, cookId: number) => void; answer: (g: ReturnType<TipsWorld['api']['hold']>) => void; message: boolean; deleted: boolean }
  const REPLIES: Reply[] = [
    { name: '成功（204）', arm: () => {}, answer: (g) => g.release(), message: false, deleted: true },
    { name: 'すでに消えていた（404）', arm: (w, id) => w.api.removeTipBehindTheScenes(id), answer: (g) => g.release(), message: false, deleted: true },
    { name: '通信切れ（分からない）', arm: () => {}, answer: (g) => g.fail(), message: true, deleted: false },
    { name: '500（分からない）', arm: () => {}, answer: (g) => g.respond(500, { code: 'internal', detail: '調子が悪いようです' }), message: true, deleted: false },
    { name: 'code のある 400（確かな失敗）', arm: () => {}, answer: (g) => g.respond(400, { code: 'invalid', detail: 'x' }), message: true, deleted: false },
  ]
  it.each(REPLIES)('$name：一言は、分からない・失敗のときだけ（「「肉じゃが」のコツは、消せたか確かめられませんでした」）。離れた先の一覧には混ぜない', async (c) => {
    const w = tipsWorld()
    const t = myTip(w)
    const r2tip = w.api.seedTip({ user: w.other, recipe: w.r2, body: '別のレシピのコツ' })
    const ctx = await open(w)
    c.arm(w, t.cook.id)
    const gate = w.api.hold(isTipDelete)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(4)
    expect(gate.pending, '要求が本当に止まっている').toBe(1)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    c.answer(gate)
    await settle(8)
    const msg = deleteLeftMessage('肉じゃが')
    expect(ctx.has(msg), c.message ? '分からない・失敗は、移った先に一言' : '成功・404 は一言なし').toBe(c.message)
    expect(ctx.has(TIP_DELETED), '離れた画面に「消しました」は出さない').toBe(false)
    expect(ctx.has(TIP_ALREADY_GONE), '離れた画面に「すでに消えていました」は出さない').toBe(false)
    expect(needSection(ctx).textContent, '離れた先の欄に、前のレシピの一言を混ぜない').not.toContain(TIP_DELETE_UNSURE)
    expect(rowIds(ctx), '離れた先の一覧は、そのレシピのコツだけ').toEqual([r2tip.tipId])
    expect(w.api.tipIdOf(t.cook) === null, 'サーバーで消えたか').toBe(c.deleted)
  })

  it('対：離れずに同じ画面で通信切れなら、欄の帯に「消せたか分かりません」（離れた画面の一言は出さない）', async () => {
    const w = tipsWorld()
    const t = myTip(w)
    const ctx = await open(w)
    w.api.networkDown(isTipDelete)
    click(needDeleteBtn(ctx, t.tipId))
    await settle(6)
    expect(alertText(ctx)).toContain(TIP_DELETE_UNSURE)
    expect(ctx.has(deleteLeftMessage('肉じゃが'))).toBe(false)
  })
})
