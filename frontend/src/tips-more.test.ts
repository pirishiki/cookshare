// 第 3 段階 3-2 の PR ③（画面）：みんなのコツの「もっと見る」（20 件ずつ読み進め）。SC83。
// 実装が守る名前の一覧は src/testing/tipsScenes.ts の先頭。仕様：docs/screen-design-stage3.md の 2.1 節「読み進め」と 6 節の SC83。
// 確かめる部品は components/TipsSection.vue（もっと見る・先頭から読み直す）。
// 足した場面：20 件ずつ・ちょうど 20 件（対：21 件）・押している間は押せない・続きの失敗（すでに出した行は残る・同じ目印で読み直す）・
//   同じコツが 2 回出る・A→B→A・別のレシピへ移ったまま・開き直し。待たせた要求が本当に止まっているかを gate.pending で確かめる。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled, controls, type Ctx } from './testing/harness'
import { isTipsGet, type FakeRequest } from './testing/fakeApi'
import { tipsWorld, needSection, rowIds, byTestId, urlOf, tipsReads, TP, type TipsWorld } from './testing/tipsScenes'
import { TIPS_MORE, TIPS_MORE_FAIL, TIPS_RETRY, TIPS_RELOAD } from './tipText'
import { MINE_LOADING } from './mineText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const isCont = (r: FakeRequest) => isTipsGet(r) && r.query.before !== undefined
const moreBtn = (ctx: Ctx) => byTestId(ctx, TP.MORE)
const needMore = (ctx: Ctx): HTMLElement => {
  const b = moreBtn(ctx)
  if (!b) throw new Error('「もっと見る」（data-testid="tips-more"）が出ていない')
  return b
}
/** n 件のコツ（コツ 1〜n。なるほどは全部 0 なので、並びは番号の大きい順＝コツ n が先頭） */
const seedTips = (w: TipsWorld, n: number, recipe = w.r1) => Array.from({ length: n }, (_v, i) => w.api.seedTip({ user: w.other, recipe, body: `コツ${i + 1}` }).tipId)
const open = (w: TipsWorld, recipe = w.r1) => mountAt(urlOf(recipe), { api: w.api, user: w.me })
const firstPage = async (w: TipsWorld) => (await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json()) as { items: { id: number }[]; nextBefore: string | null }

describe('SC83：20 件ずつ読み進める', () => {
  it('45 件：20 → 40 → 45。続きの要求は、最初の返事の nextBefore をそのまま付ける。最後は「もっと見る」が消える', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45)
    const page1 = await firstPage(w)
    expect(page1.nextBefore, '前提：最初の返事に続きがある').not.toBeNull()
    const ctx = await open(w)
    expect(rowIds(ctx)).toEqual(ids.slice(-20).reverse())
    expect(needMore(ctx).textContent?.trim()).toBe(TIPS_MORE)
    w.api.clearCalls()
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-40).reverse())
    expect(tipsReads(w.api, w.r1)).toHaveLength(1)
    expect(tipsReads(w.api, w.r1)[0].query.before, '最初の返事の nextBefore のまま').toBe(page1.nextBefore)
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toEqual([...ids].reverse())
    expect(moreBtn(ctx), '続きがなければ「もっと見る」を出さない').toBeNull()
  })

  it('ちょうど 20 件なら「もっと見る」は出ない。対：21 件なら出る', async () => {
    const w = tipsWorld()
    seedTips(w, 20)
    const ctx = await open(w)
    expect(rowIds(ctx)).toHaveLength(20)
    expect(moreBtn(ctx)).toBeNull()
    const w2 = tipsWorld()
    seedTips(w2, 21)
    const ctx2 = await open(w2)
    expect(rowIds(ctx2)).toHaveLength(20)
    expect(moreBtn(ctx2)).not.toBeNull()
  })

  it('続きを読んでいる間は「もっと見る」を押せない（aria-disabled）。2 回押しても要求は 1 つ。返事のあと、行は 20 件ふえるだけ', async () => {
    const w = tipsWorld()
    seedTips(w, 45)
    const ctx = await open(w)
    const gate = w.api.hold(isCont)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending, '続きの要求が本当に止まっている').toBe(1)
    expect(isDisabled(needMore(ctx))).toBe(true)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending, '2 回押しても要求は 1 つ').toBe(1)
    gate.releaseAll()
    await settle(6)
    expect(rowIds(ctx)).toHaveLength(40)
    expect(isDisabled(needMore(ctx)), '返事のあとは、また押せる（対）').toBe(false)
  })

  it('同じコツが 2 回出ても 1 つにまとめる（続きの返事に、すでに出した行が混ざった）', async () => {
    const w = tipsWorld()
    seedTips(w, 45)
    const page1 = await firstPage(w)
    const dup = page1.items[page1.items.length - 1]
    const ctx = await open(w)
    const gate = w.api.hold(isCont)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    gate.releaseMapped((body) => ({ ...body, items: [...body.items, dup] }))
    await settle(6)
    const ids = rowIds(ctx)
    expect(ids).toHaveLength(40)
    expect(new Set(ids).size, '同じ番号は 1 つ').toBe(40)
  })
})

describe('SC83：続きの失敗', () => {
  it('続きの読み込みが失敗しても、すでに出した行は消さない。欄の下に一言と「もう一度読む」。押すと同じ目印で読み直し、行がふえて、一言は消える', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45)
    const page1 = await firstPage(w)
    const ctx = await open(w)
    w.api.networkDown(isCont)
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx), 'すでに出した行は残る').toEqual(ids.slice(-20).reverse())
    expect(needSection(ctx).textContent).toContain(TIPS_MORE_FAIL)
    const retry = controls(needSection(ctx), TIPS_RETRY)
    expect(retry).toHaveLength(1)
    w.api.clearCalls()
    click(retry[0])
    await settle(6)
    expect(tipsReads(w.api, w.r1)).toHaveLength(1)
    expect(tipsReads(w.api, w.r1)[0].query.before, '同じ目印で読み直す').toBe(page1.nextBefore)
    expect(rowIds(ctx)).toEqual(ids.slice(-40).reverse())
    expect(needSection(ctx).textContent).not.toContain(TIPS_MORE_FAIL)
  })
})

describe('SC83：別のレシピへ移る・戻る・開き直す（古い続きの返事を混ぜない）', () => {
  it('A→B→A：続きを待っている間に別のレシピへ行って戻ると、戻った画面は最初の 20 件。古い続きの返事が届いても、混ぜない', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45)
    const ctx = await open(w)
    const gate = w.api.hold(isCont)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending, '古い続きの要求が本当に止まっている').toBe(1)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    await ctx.router.push(urlOf(w.r1))
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-20).reverse())
    gate.releaseAll() // 古い続きの返事がここで届く
    await settle(6)
    expect(rowIds(ctx), '古い続きの返事を、いまの一覧に混ぜない').toEqual(ids.slice(-20).reverse())
    // 対：戻った画面で押す続きは、ふつうに読める
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-40).reverse())
  })

  it('別のレシピへ移ったまま古い続きが届いても、そのレシピの一覧には混ざらない', async () => {
    const w = tipsWorld()
    seedTips(w, 45)
    const r2tips = seedTips(w, 3, w.r2)
    const ctx = await open(w)
    const gate = w.api.hold(isCont)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    gate.releaseAll()
    await settle(6)
    expect(rowIds(ctx)).toEqual([...r2tips].reverse())
  })

  it('続きを待っている間に開き直す（再読み込み）：開き直した画面は最初の 20 件。古い続きの返事は混ざらない', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45)
    const ctx = await open(w)
    const gate = w.api.hold(isCont)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    await ctx.reload()
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-20).reverse())
    gate.releaseAll()
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-20).reverse())
  })

  // 2026-11-23 に足した（③の実装の担当）：同じ部品のまま、続きを待っている間に人が変わる・先頭からの読み直しが重なる。
  // 部品が作り直されないので、続きの返事の確かめ（読み始めの一覧の番号札・人）だけが守る（A→B→A の変異では落ちなかった抜け）
  it('同じ画面のまま、続きを待っている間にログアウトした（人が変わった）：先頭から読み直した一覧に、前の人の古い続きの返事を混ぜない', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45)
    const ctx = await open(w)
    const gate = w.api.hold(isCont)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending, '古い続きの要求が本当に止まっている').toBe(1)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(ctx.pathname(), '詳細はログインなしでも読めるので、同じ画面のまま').toBe(`/recipes/${w.r1.id}`)
    expect(rowIds(ctx), '人が変わったので、先頭から読み直した').toEqual(ids.slice(-20).reverse())
    // 前の人の続きの返事（成功の 200）が、ここで届く。そのまま通すと、ログアウトで札が使えず 401 になって成功の返事を確かめられないので、
    // 本物の 2 ページ目の中身を、止めていた要求の返事として返す
    const page1 = await firstPage(w)
    const page2 = await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips?before=${page1.nextBefore}`)).json()
    expect(page2.items, '前提：2 ページ目に 20 件ある').toHaveLength(20)
    gate.respond(200, page2)
    await settle(6)
    expect(rowIds(ctx), '前の人の続きの返事を混ぜない').toEqual(ids.slice(-20).reverse())
  })

  it('同じ画面のまま、続きを待っている間に「先頭から読み直す」を押した（読み直しが重なる）：古い続きの返事を混ぜない。対：そのあとの「もっと見る」はふつうに読める', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45)
    const ctx = await open(w)
    const gate = w.api.hold(isCont, { times: 1 })
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    click(needReload(ctx))
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-20).reverse())
    gate.releaseAll()
    await settle(6)
    expect(rowIds(ctx), '古い続きの返事を混ぜない').toEqual(ids.slice(-20).reverse())
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-40).reverse())
  })
})

const reloadBtn = (ctx: Ctx) => byTestId(ctx, TP.RELOAD)
function needReload(ctx: Ctx): HTMLElement {
  const b = reloadBtn(ctx)
  if (!b) throw new Error('「先頭から読み直す」（data-testid="tips-reload"）が出ていない')
  return b
}
const isHead = (r: FakeRequest) => isTipsGet(r) && r.query.before === undefined

describe('SC83：一覧の下の「先頭から読み直す」（2026-11-23 にユーザーが A で決定）', () => {
  it.each([0, 5, 45])('コツ %i 件：一覧の下に、いつも出る（名前は「先頭から読み直す」）。押せる', async (n) => {
    const w = tipsWorld()
    seedTips(w, n)
    const ctx = await open(w)
    expect(needReload(ctx).textContent?.trim()).toBe(TIPS_RELOAD)
    expect(isDisabled(needReload(ctx))).toBe(false)
    // 一覧の下（行・「もっと見る」より後ろ）にある
    const sec = needSection(ctx)
    const all = Array.from(sec.querySelectorAll('[data-testid]'))
    const at = all.indexOf(needReload(ctx))
    expect(all.slice(at + 1).filter((e) => /^tip-\d+$/.test(e.getAttribute('data-testid') ?? '')), '行より後ろ').toEqual([])
  })

  it('読めない（最初の読み込みの失敗）・レシピごと消えたときは出さない（そのときは「もう一度読む」・削除の一言）', async () => {
    const w = tipsWorld()
    seedTips(w, 3)
    w.api.networkDown(isTipsGet)
    const ctx = await open(w)
    expect(reloadBtn(ctx)).toBeNull()
    expect(controls(needSection(ctx), TIPS_RETRY)).toHaveLength(1)
  })

  it('押すと先頭から 1 回読み直し（目印なし）、読み進めた分は閉じる（40 件 → 20 件）。「もっと見る」はまた出る', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45)
    const ctx = await open(w)
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toHaveLength(40)
    w.api.clearCalls()
    click(needReload(ctx))
    await settle(6)
    const reads = tipsReads(w.api, w.r1)
    expect(reads).toHaveLength(1)
    expect(reads[0].query.before, '先頭から（目印なし）').toBeUndefined()
    expect(rowIds(ctx), '読み進めた分は閉じる').toEqual(ids.slice(-20).reverse())
    expect(moreBtn(ctx)).not.toBeNull()
  })

  it('読んでいる間は押せない（aria-disabled）。2 回押しても要求は 1 つ。読み終えたら、また押せる', async () => {
    const w = tipsWorld()
    seedTips(w, 25)
    const ctx = await open(w)
    const gate = w.api.hold(isHead)
    click(needReload(ctx))
    await settle(4)
    expect(gate.pending, '読み直しの要求が本当に止まっている').toBe(1)
    expect(isDisabled(needReload(ctx))).toBe(true)
    // 読んでいる間は文言も変える（4-1 の画面の小さい C-F7）
    expect(needReload(ctx).textContent?.trim()).toBe(MINE_LOADING)
    click(needReload(ctx))
    click(needReload(ctx))
    await settle(4)
    expect(gate.pending, '2 回押しても要求は 1 つ').toBe(1)
    gate.releaseAll()
    await settle(6)
    expect(tipsReads(w.api, w.r1).filter((r) => r.query.before === undefined), '最初の 1 回＋読み直しの 1 回').toHaveLength(2)
    expect(isDisabled(needReload(ctx))).toBe(false)
    expect(needReload(ctx).textContent?.trim(), '読み終えたら元の文言').toBe(TIPS_RELOAD)
  })

  it('取り戻せる：読み進めている間に、まだ出していないコツに「なるほど」が付いて目印より上へ動くと、ページ送りでは出ない。「先頭から読み直す」で出る', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45) // なるほどは全部 0。1 ページ目はコツ 45〜26
    const ctx = await open(w)
    const lost = ids[0] // コツ 1（3 ページ目にあるはずのもの）
    w.api.thankBehindTheScenes(lost, w.third, true) // 別の人が付けた：数 1 で先頭へ動く（目印 0-26 より上）
    click(needMore(ctx))
    await settle(6)
    click(needMore(ctx))
    await settle(6)
    expect(moreBtn(ctx), '前提：最後まで読み進めた').toBeNull()
    expect(rowIds(ctx), '前提：ページ送りでは、動いたコツは出ない').not.toContain(lost)
    expect(rowIds(ctx)).toHaveLength(44)
    click(needReload(ctx))
    await settle(6)
    expect(rowIds(ctx)[0], '先頭から読み直すと、いちばん上に出る').toBe(lost)
  })

  it('失敗：読み直しが通信切れなら、欄は「読み込めませんでした」と「もう一度読む」（読み進めた行を、古いまま出し続けない）', async () => {
    const w = tipsWorld()
    seedTips(w, 25)
    const ctx = await open(w)
    w.api.networkDown(isHead)
    click(needReload(ctx))
    await settle(6)
    expect(controls(needSection(ctx), TIPS_RETRY)).toHaveLength(1)
    expect(rowIds(ctx)).toEqual([])
  })
})

// 2026-11-23（再レビュー 3 回目の推奨 4）：「もう一度読む」を押して読み込んでいる間に人が変わった。人が変わったための読み直しでも、
// 押した時点の印の控えを捨てない（「もう一度読む」は読み込み中に消えるので、印がページの先頭へ落ちない）
describe('SC82：「もう一度読む」の読み込み中に人が変わった', () => {
  it('人が変わったための先頭からの読み直しのあと、印は見出しへ（ページの先頭に落ちない）', async () => {
    const w = tipsWorld()
    seedTips(w, 3)
    w.api.networkDown(isTipsGet)
    const ctx = await open(w)
    const retry = controls(needSection(ctx), TIPS_RETRY)[0]
    retry.focus()
    const head = w.api.hold((r) => isTipsGet(r) && r.query.before === undefined)
    click(retry)
    await settle(4)
    expect(head.pending).toBe(1)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    head.respond(200, await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json())
    await settle(10)
    expect(rowIds(ctx)).toHaveLength(3)
    expect(document.activeElement, '印は見出しへ').toBe(needSection(ctx).querySelector('h2'))
  })
})

// 2026-11-23（再レビュー 2 回目）：読み直しの重なりの穴と、古い続きの返事のあとの印
describe('SC83：先頭から読み直している間の「もっと見る」・古い続きの返事のあとの印', () => {
  it('必須 1：先頭から読み直している間は「もっと見る」を押せない（aria-disabled）。押しても続きを送らず、読み終えたあとの続きは抜けない', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 45)
    const ctx = await open(w)
    const gHead = w.api.hold((r) => isTipsGet(r) && r.query.before === undefined)
    const gMore = w.api.hold(isCont)
    click(needReload(ctx))
    await settle(4)
    expect(gHead.pending).toBe(1)
    expect(isDisabled(needMore(ctx)), '読み直している間は押せない').toBe(true)
    click(needMore(ctx))
    await settle(4)
    expect(gMore.pending, '続きを送らない').toBe(0)
    w.api.thankBehindTheScenes(ids[0], w.third) // いちばん古いコツが、裏で先頭へ動く
    gHead.releaseAll()
    await settle(8)
    gMore.remove()
    click(needMore(ctx))
    await settle(6)
    const got = rowIds(ctx)
    expect(got, '40 件・同じ番号なし').toHaveLength(40)
    expect(new Set(got).size).toBe(40)
    expect(got[0], '動いたコツがいちばん上').toBe(ids[0])
    expect(got, '20 番目の次のコツも出る（抜けない）').toContain(ids[45 - 21])
  })

  it('推奨 1：続きを待っている間になるほどの成功が確定し、続きの返事を捨てて先頭から読み直したとき、「もっと見る」が消えたら印を見出しへ移す（押した時点の控えを渡す）', async () => {
    const w = tipsWorld()
    const ids = seedTips(w, 21)
    const ctx = await open(w)
    const btn = needMore(ctx)
    btn.focus()
    const gMore = w.api.hold(isCont)
    click(btn)
    await settle(4)
    expect(gMore.pending).toBe(1)
    // 読んでいる間に、1 ページ目のコツに「なるほど」を付けて成功させる（押しても印は動かさない＝el.click は印を移さない）。
    // あわせて 1 件を裏で消し、読み直したら 20 件ちょうど（「もっと見る」が消える）にする
    w.api.removeTipBehindTheScenes(w.api.cooks.find((c) => w.api.tipIdOf(c) === ids[0])!.id)
    click(ctx.container.querySelector<HTMLElement>(`[data-testid="tip-thanks-${ids[20]}"]`))
    await settle(6)
    expect(document.activeElement, '前提：印は「もっと見る」のまま').toBe(btn)
    gMore.releaseAll()
    await settle(10)
    expect(moreBtn(ctx), '読み直したら続きがない').toBeNull()
    const heading = needSection(ctx).querySelector('h2')
    expect(document.activeElement, '押したボタンが消えたので、印は見出しへ').toBe(heading)
  })
})
