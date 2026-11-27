// 送っている間に離れて戻る（A→B→A）で、戻った画面が押せず、返事のあとに結果の状態になる（3-4 の画面の準備の手順 5c。
// 決まりの本体は docs/screen-design-social.md の 1 節「送っている間に離れて戻る」：送信中の旗はアプリ全体で持つ）。
// 標準の場面（standardScenes.ts）の A→B→A は、戻った画面で「もう一度押す」と「離れている間に返事が届く」だけを見ていて、
// 「送っている間に戻って、何も押さずに待つ」を見ていなかった：戻った詳細は送る前の中身（付いていない）で開き、
// 返事で付いたのに、画面は「付いていない」のまま黙る（データと画面のずれ）。作りたい（詳細の上の段）で確かめる。
// 定番は成功の画面の中にあり、戻ったあと成功の画面を開き直すには 😋 を押し直す（記録が増える）ので、ここでは扱わない（同じ部品 mineToggle.ts）。
import { describe, it, expect } from 'vitest'
import { isDisabled, settle } from './testing/harness'
import { isMineChange, isDetailGet, isFavoriteChange } from './testing/fakeApi'
import { openMine, needMineBtn, isMinePressed, alertText, urlOf, switchUserTo, goodScreen } from './testing/mineScenes'
import { openFavorite, needFavBtn, isFavPressed, favCountText, countText } from './testing/favoriteScenes'
import { FAVORITE_RECIPE_GONE } from './socialText'
import { MINE_RECIPE_GONE } from './mineText'

describe.each([
  { name: '付ける', init: 'off' as const, putting: true },
  { name: '外す', init: 'on' as const, putting: false },
])('作りたいを$nameのを送っている間に離れて戻る（A→B→A）', ({ init, putting }) => {
  it('戻った画面は、送っている間は押せない（2 本目を送らない）。204 が届くと、押した結果の状態になる', async () => {
    const w = await openMine({ kind: 'want', init, ownerHas: false })
    const gate = w.api.hold(isMineChange('want', putting ? 'PUT' : 'DELETE'))
    needMineBtn(w.ctx, 'want').click()
    await settle(4)
    expect(gate.pending, '1 回目が本当に止まっている').toBe(1)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    await w.ctx.router.push(urlOf(w.r1))
    await settle(6)
    // 戻った詳細は、送る前の中身で開いている（サーバーはまだ変わっていない）
    expect(isDisabled(needMineBtn(w.ctx, 'want')), '戻った画面でも、送っている間は押せない').toBe(true)
    needMineBtn(w.ctx, 'want').click()
    await settle(4)
    expect(w.api.mineCalls('want'), '戻った画面で押しても 2 本目を送らない').toHaveLength(1)
    gate.releaseAll()
    await settle(6)
    expect(w.api.mineHas('want', w.me, w.r1), '前提：サーバーは押した結果').toBe(putting)
    expect(isMinePressed(w.ctx, 'want'), '戻った画面も、押した結果の状態になる（送る前の古い状態のまま黙らない）').toBe(putting)
    expect(isDisabled(needMineBtn(w.ctx, 'want')), '返事のあとは押せる').toBe(false)
    expect(alertText(w.ctx)).toBe('')
  })

  it('対：送っている間に戻らなければ（離れたまま返事が届けば）、戻った画面は返事のあとの中身で開く', async () => {
    const w = await openMine({ kind: 'want', init, ownerHas: false })
    const gate = w.api.hold(isMineChange('want', putting ? 'PUT' : 'DELETE'))
    needMineBtn(w.ctx, 'want').click()
    await settle(4)
    await w.ctx.router.push(urlOf(w.r2))
    gate.releaseAll()
    await settle(6)
    await w.ctx.router.push(urlOf(w.r1))
    await settle(6)
    expect(isMinePressed(w.ctx, 'want')).toBe(putting)
    expect(isDisabled(needMineBtn(w.ctx, 'want'))).toBe(false)
  })
})

// 送っている間に出た詳細の GET が、204 のあとに古い中身で届く（2026-11-28、3-4 の画面の最初のレビュー M2）。
// サーバーが GET を PUT より先に読むと、GET の返事は押す前の中身。204 で送信中の記録が消えたあとに届くと、戻った画面は
// 「押していない」・古い数で開き、もう一度押すと付けたものを外してしまう。決まり：読み込みを送った時点より後に終わった操作の結果は、
// 読み込みの中身より正しい（mineToggle.ts の judgeToggleStart）。軸：種類 2（作りたい・♡）× 向き 2（付ける・外す）× 届く順 2
// （GET が 204 のあと＝古い中身・GET を 204 のあとに送る＝新しい中身）＝ 8 マス。除くマスはない
describe('送っている間に出た詳細の GET が、204 のあとに届く', () => {
  const cells = (['want', 'favorite'] as const).flatMap((kind) =>
    [true, false].flatMap((putting) => (['getBefore204', 'getAfter204'] as const).map((order) => ({ kind, putting, order }))),
  )
  it('マスは 2 × 2 × 2 ＝ 8（ちょうど）', () => expect(cells).toHaveLength(8))
  it.each(cells.map((c) => [`${c.kind}／${c.putting ? '付ける' : '外す'}／${c.order}`, c] as const))('%s', async (_n, c) => {
    const fav = c.kind === 'favorite'
    const w = fav
      ? await openFavorite({ init: c.putting ? 'off' : 'on', others: 1 })
      : await openMine({ kind: 'want', init: c.putting ? 'off' : 'on', ownerHas: false })
    const btn = () => (fav ? needFavBtn(w.ctx) : needMineBtn(w.ctx, 'want'))
    const pressed = () => (fav ? isFavPressed(w.ctx) : isMinePressed(w.ctx, 'want'))
    const change = w.api.hold(fav ? isFavoriteChange(c.putting ? 'PUT' : 'DELETE') : isMineChange('want', c.putting ? 'PUT' : 'DELETE'))
    btn().click()
    await settle(4)
    expect(change.pending, '前提：付け外しが止まっている').toBe(1)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    if (c.order === 'getAfter204') {
      change.releaseAll()
      await settle(6)
    }
    const get = w.api.hold(isDetailGet(w.r1.id))
    await w.ctx.router.push(urlOf(w.r1))
    await settle(6)
    expect(get.pending, '前提：戻った詳細の GET が止まっている').toBe(1)
    if (c.order === 'getBefore204') {
      change.releaseAll()
      await settle(6)
    }
    // サーバーが GET を付け外しより先に読んだ形：押す前の中身で返す（getAfter204 は、放した時点の本当の中身）
    const stale = (b: Record<string, unknown>) =>
      fav ? { ...b, favoritedByMe: !c.putting, favorites: c.putting ? 1 : 2 } : { ...b, myWant: !c.putting }
    if (c.order === 'getBefore204') get.releaseMapped(stale)
    else get.release()
    await settle(10)
    expect(pressed(), '押した結果の状態（古い中身で「押す前」に戻さない）').toBe(c.putting)
    expect(isDisabled(btn()), '返事のあとは押せる').toBe(false)
    if (fav) expect(favCountText(w.ctx), '数も、付け外しのあとの数').toBe(countText(c.putting ? 2 : 1))
    expect(alertText(w.ctx)).toBe('')
  })
})

// 送信中の記録は人ごと（2026-11-28、再レビュー 1 回目の F2：記録の名前に人がなく、別の人の押下が前の人の記録を上書きした。
// 終わった記録も残すようにしたので、上書きされる期間が長くなっていた）
describe('送信中の記録は人ごと：別の人の押下で、前の人の送信中の記録を上書きしない', () => {
  it.each(['want', 'favorite'] as const)('%s：A が送っている間に B に替わって B が押し、A に戻ると、A の画面は A の送信が終わるまで押せない', async (kind) => {
    const fav = kind === 'favorite'
    const w = fav ? await openFavorite({ init: 'off', others: 0 }) : await openMine({ kind: 'want', init: 'off', ownerHas: false })
    const btn = () => (fav ? needFavBtn(w.ctx) : needMineBtn(w.ctx, 'want'))
    const isA = (r: { headers: Record<string, string> }) => (r.headers['authorization'] ?? '') !== ''
    const changeA = w.api.hold(fav ? isFavoriteChange('PUT') : isMineChange('want', 'PUT'), { times: 1 })
    btn().click()
    await settle(4)
    expect(changeA.pending, '前提：A の付けるが止まっている').toBe(1)
    await switchUserTo(w.ctx, w.owner, urlOf(w.r1)) // B（作者）に替わる
    await settle(6)
    btn().click() // B が押す（止めない）
    await settle(8)
    expect(isA(changeA.requests[0]), '前提：止めたのは札つきの要求').toBe(true)
    await switchUserTo(w.ctx, w.me, urlOf(w.r1)) // A に戻る
    await settle(6)
    expect(isDisabled(btn()), 'A の送信はまだ終わっていないので、押せない（2 本目を送らない）').toBe(true)
    changeA.releaseAll()
    await settle(8)
    expect(isDisabled(btn()), '返事のあとは押せる').toBe(false)
  })
})

// 付け外しが 404 で終わり（送っている間にレシピが消えた）、戻った詳細の GET はそれより先に読まれて、消える前の中身で届く（2026-11-28、再レビュー 1 回目の F10：
// 決め方の表では endedOff に入るが、画面で確かめていなかった）。押していない状態になり、レシピが消えたことを帯で知らせる（♡ は数の読み直しの 404 の帯・作りたいは付け外しの 404 の帯）
describe('送っている間に出た詳細の GET が、付け外しの 404 のあとに届く', () => {
  it.each(['want', 'favorite'] as const)('%s：押していない状態になる。帯は「削除されました」', async (kind) => {
    const fav = kind === 'favorite'
    const w = fav ? await openFavorite({ init: 'off', others: 1 }) : await openMine({ kind: 'want', init: 'off', ownerHas: false })
    const btn = () => (fav ? needFavBtn(w.ctx) : needMineBtn(w.ctx, 'want'))
    const pressed = () => (fav ? isFavPressed(w.ctx) : isMinePressed(w.ctx, 'want'))
    const change = w.api.hold(fav ? isFavoriteChange('PUT') : isMineChange('want', 'PUT'))
    btn().click()
    await settle(4)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    const get = w.api.hold(isDetailGet(w.r1.id))
    await w.ctx.router.push(urlOf(w.r1))
    await settle(6)
    expect(get.pending, '前提：戻った詳細の GET が止まっている').toBe(1)
    // GET が読まれたときの中身（消える前・付ける前）を、本物と同じ道で作っておく
    const before = (await (await w.api.fetch(`/api/recipes/${w.r1.id}`)).json()) as Record<string, unknown>
    w.api.removeBehindTheScenes(w.r1.id) // GET が読まれたあとで、レシピが消えた
    change.respond(404, { code: 'not_found', detail: '見つかりませんでした' })
    await settle(6)
    get.respond(200, { ...before, myWant: false, favoritedByMe: false }) // 消える前の中身
    await settle(10)
    expect(pressed(), '押していない状態').toBe(false)
    if (fav) expect(alertText(w.ctx), '数の読み直しが 404：削除されました').toContain(FAVORITE_RECIPE_GONE.replace(/\s+/g, ''))
    else expect(alertText(w.ctx) ?? '', '作りたいは、離れていた間の 404 なので帯を出さない（移った先の一言は前の画面が出した）').not.toContain(MINE_RECIPE_GONE.replace(/\s+/g, ''))
  })
})

// 定番（成功の画面の中の ⭐。CookSection が作る部品）にも、詳細の GET を送った番号が渡る（2026-11-28、再レビュー 1 回目の F10：
// 定番は 😋 を押し直さないと成功の画面が開かないので、ほかのマスでは流していなかった。押し直すと記録が 1 件増えるが、⭐ の状態は記録によらない）
describe('定番：送っている間に出た詳細の GET が、204 のあとに古い中身で届く', () => {
  it('戻った画面で成功の画面を開き直すと、⭐ は押した結果の状態（古い中身で押す前に戻さない）', async () => {
    const w = await openMine({ kind: 'staple', init: 'off', ownerHas: false })
    const change = w.api.hold(isMineChange('staple', 'PUT'))
    needMineBtn(w.ctx, 'staple').click()
    await settle(4)
    expect(change.pending, '前提：⭐ の付けるが止まっている').toBe(1)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    const get = w.api.hold(isDetailGet(w.r1.id))
    await w.ctx.router.push(urlOf(w.r1))
    await settle(6)
    expect(get.pending, '前提：戻った詳細の GET が止まっている').toBe(1)
    change.releaseAll()
    await settle(6)
    get.releaseMapped((b: Record<string, unknown>) => ({ ...b, myStaple: false })) // サーバーが GET を先に読んだ形
    await settle(10)
    await goodScreen(w.ctx)
    expect(isMinePressed(w.ctx, 'staple'), '押した結果の状態').toBe(true)
  })
})
