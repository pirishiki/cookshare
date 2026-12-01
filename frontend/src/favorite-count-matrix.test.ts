// 3-4 の画面：♡ の 204 のあとの数の読み直しを、画面に当てはめた確かめ（SC115。決まりの本体は docs/screen-design-social.md の 1 節「数の合わせ方」）。
// 届く順と離れたときの決まりそのもの（出来事の並びの全マス。流すのは 459）は src/toggleCount.test.ts が純粋な関数で確かめる。ここは、画面が
//   ①204 のたびに詳細を札なしで 1 回読み直す ②返事を台帳に入れる（成功・失敗・404・形が外れた値）③届く順を台帳に任せる
//   ④離れたら入れない・人が変わっても入れる（その場でログアウトの 12 マス。2026-11-28 にユーザーが決定）⑤押したら一言を消す
// を、本物の画面（DetailView の上の段）で確かめる。台帳に入れる行を消すと、ここが落ちる（共通の手順 3）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click, isDisabled, mountAt } from './testing/harness'
import { isDetailGet, isFavoriteChange } from './testing/fakeApi'
import { alertText, switchUser, urlOf, mineWorld, logoutInPlace } from './testing/mineScenes'
import { openFavorite, needFavBtn, isFavPressed, favCountText, favNoteShown, countText } from './testing/favoriteScenes'
import { FAVORITE_RECIPE_GONE } from './socialText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

/** ♡ を押して 204 を返し、そのあとの読み直しを止めた状態にする */
async function pressAndHoldReread(w: Awaited<ReturnType<typeof openFavorite>>, times = 1) {
  const reread = w.api.hold(isDetailGet(w.r1.id), { times })
  click(needFavBtn(w.ctx))
  await settle(8)
  expect(reread.pending, '前提：204 のあとの読み直しが止まっている').toBe(1)
  return reread
}

describe('♡ の数：204 のあとの読み直し', () => {
  it('204 のたびに、詳細を札なしでちょうど 1 回読み直し、ほかの人の分もふくめた数に入れかえる（ボタンの状態は変えない）', async () => {
    const w = await openFavorite({ init: 'off', others: 2 })
    expect(favCountText(w.ctx)).toBe(countText(2))
    w.api.clearCalls()
    const reread = await pressAndHoldReread(w)
    expect(reread.requests[0].headers['authorization'] ?? '', '読み直しに札を付けない（S12）').toBe('')
    w.api.seedMine('favorite', w.api.seedUser(), w.r1) // 読み直しまでの間に、別の人が付けた
    reread.release()
    await settle(6)
    expect(favCountText(w.ctx), '自分の分＋ほかの人 3 人').toBe(countText(4))
    expect(isFavPressed(w.ctx)).toBe(true)
    expect(w.api.callsTo(isDetailGet(w.r1.id))).toHaveLength(1)
    expect(favNoteShown(w.ctx)).toBe(false)
  })

  it('読み直しが失敗したら、数は前のまま「数を更新できませんでした」。ボタンは 204 の結果のまま。次に押すと一言が消える', async () => {
    const w = await openFavorite({ init: 'off', others: 2 })
    const reread = await pressAndHoldReread(w)
    reread.fail()
    await settle(6)
    expect(favCountText(w.ctx)).toBe(countText(2))
    expect(favNoteShown(w.ctx)).toBe(true)
    expect(isFavPressed(w.ctx), '204 の結果のまま').toBe(true)
    reread.remove()
    const gate = w.api.hold(isFavoriteChange())
    click(needFavBtn(w.ctx))
    await settle(4)
    expect(favNoteShown(w.ctx), '次に押すと消える').toBe(false)
    gate.releaseAll()
    await settle(8)
    expect(favCountText(w.ctx), '外したあとの読み直しの数').toBe(countText(2))
  })

  it('読み直しの数の形が外れていたら（読めない返事）、数は前のまま一言', async () => {
    const w = await openFavorite({ init: 'off', others: 1 })
    const reread = await pressAndHoldReread(w)
    reread.releaseMapped((b) => ({ ...b, favorites: '3' }))
    await settle(6)
    expect(favCountText(w.ctx)).toBe(countText(1))
    expect(favNoteShown(w.ctx)).toBe(true)
  })

  it('読み直しが 404（レシピが消えた）なら、数は前のまま、帯に「このレシピは削除されました」（数の一言は出さない）', async () => {
    const w = await openFavorite({ init: 'off', others: 1 })
    const reread = await pressAndHoldReread(w)
    reread.respond(404, { code: 'not_found', detail: '見つかりませんでした' })
    await settle(6)
    expect(favCountText(w.ctx)).toBe(countText(1))
    expect(alertText(w.ctx)).toContain(FAVORITE_RECIPE_GONE)
    expect(favNoteShown(w.ctx)).toBe(false)
  })

  it('届く順が入れかわる：あとに送った読み直しが先に届いたら、遅れて届いた前の読み直しの数で上書きしない', async () => {
    const w = await openFavorite({ init: 'off', others: 0 })
    const reread = await pressAndHoldReread(w, 2) // R1（付けたあと）。R2 も止める
    click(needFavBtn(w.ctx)) // 外す → 204 → R2
    await settle(8)
    expect(reread.pending, '前提：R1 と R2 の 2 本が止まっている').toBe(2)
    w.api.seedMine('favorite', w.api.seedUser(), w.r1)
    w.api.seedMine('favorite', w.api.seedUser(), w.r1)
    reread.releaseLast() // R2 が先に届く（このときのサーバーは 2 人）
    await settle(6)
    expect(favCountText(w.ctx)).toBe(countText(2))
    w.api.seedMine('favorite', w.me, w.r1) // R1 の返事は、別の数（3）にする
    reread.release() // R1 が遅れて届く
    await settle(6)
    expect(favCountText(w.ctx), '送った順がいちばんあとの R2 の数のまま').toBe(countText(2))
  })

  it('読み直しの間に離れた（別のレシピへ移った・別の人でログインし直して開き直した）ら、返事を入れない（移った先・開き直した画面の数を変えない。その場でログアウトは下の 12 マス）', async () => {
    const w = await openFavorite({ init: 'off', others: 1 })
    const reread = await pressAndHoldReread(w)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    reread.fail()
    await settle(6)
    expect(favNoteShown(w.ctx), '移った先に数の一言を出さない').toBe(false)
    expect(favCountText(w.ctx), '移った先の数は、移った先のレシピの数').toBe(countText(0))

    const v = await openFavorite({ init: 'off', others: 1 })
    const reread2 = await pressAndHoldReread(v)
    await switchUser(v.ctx, v.owner, urlOf(v.r1))
    await settle(6)
    reread2.fail()
    await settle(6)
    expect(favNoteShown(v.ctx), '新しい人の画面に、前の人の読み直しの一言を出さない').toBe(false)
    expect(isDisabled(needFavBtn(v.ctx))).toBe(false)
  })

  // ♡ を送っている間（204 の前）に離れた：204 が届いても、数を読み直さない（countStep の 204 は捨てる。toggleCount.test.ts の並びでは、L（離れる）が Q（204）より前のマス。
  // 2026-11-28、再レビュー 2 回目の R2：前は表で「204 なら必ず読み直す」として除いていた）。対：離れなければ 1 回読み直す
  it.each([
    ['離れた', 0, true],
    ['（対）この画面のまま', 1, false],
  ] as const)('♡ を送っている間に%s：204 が届いたあとの、前のレシピの詳細の読み直しは %s 回', async (_n, want, leave) => {
    const w = await openFavorite({ init: 'off', others: 1 })
    const gate = w.api.hold(isFavoriteChange())
    click(needFavBtn(w.ctx))
    await settle(4)
    expect(gate.pending, '前提：付ける要求が止まっている').toBe(1)
    if (leave) {
      await w.ctx.router.push(urlOf(w.r2))
      await settle(6)
    }
    w.api.clearCalls()
    gate.release()
    await settle(8)
    expect(w.api.callsTo(isDetailGet(w.r1.id))).toHaveLength(want)
    if (leave) expect(favNoteShown(w.ctx), '移った先に数の一言を出さない').toBe(false)
  })

  // A→B→A で戻った画面（作り直した部品）が、前の部品の ♡ の 204 を待っている間に、また離れた：204 が届いても読み直さない
  // （待つ道の読み直しも countStep を通す。2026-11-28、再レビュー 3 回目の小さい指摘）。対：戻った画面のままなら 1 回読み直す
  // （前の部品は外れているので、前の部品の 204 では読み直さない＝読み直すのは戻った画面の 1 回だけ）
  it.each([
    ['また離れた', 0, true],
    ['（対）戻った画面のまま', 1, false],
  ] as const)('A→B→A で戻った画面が前の ♡ を待っている間に%s：204 のあとの読み直しは %s 回', async (_n, want, leaveAgain) => {
    const w = await openFavorite({ init: 'off', others: 1 })
    const gate = w.api.hold(isFavoriteChange())
    click(needFavBtn(w.ctx))
    await settle(4)
    expect(gate.pending, '前提：付ける要求が止まっている').toBe(1)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    await w.ctx.router.push(urlOf(w.r1))
    await settle(8)
    expect(isDisabled(needFavBtn(w.ctx)), '前提：戻った画面は、前の ♡ が終わるまで押せない（待つ道）').toBe(true)
    if (leaveAgain) {
      await w.ctx.router.push(urlOf(w.r2))
      await settle(6)
    }
    w.api.clearCalls()
    gate.release()
    await settle(8)
    expect(w.api.callsTo(isDetailGet(w.r1.id))).toHaveLength(want)
  })

  // その場でログアウト（詳細の画面はそのまま）：数は札なしで読む、だれが見ても同じ値なので、人が変わっても入れる（2026-11-28 にユーザーが決定。
  // 最初のレビュー M1：前は「人が変わったら捨てる」で、数が知らせなしに古いまま残った）。押した状態・帯は前の人のものなので出さない。
  // 軸：止める所 2（204 のあとの読み直し・付ける要求そのもの）× 状況 2（ログアウトの通信の窓の中・終わったあと）× 返事 3（成功・失敗・404）＝ 12 マス。除くマスはない
  describe('その場でログアウトしても、数の読み直しは入れる（人によらない値）', () => {
    const cells = (['reread', 'put'] as const).flatMap((hold) =>
      (['window', 'after'] as const).flatMap((situation) => (['ok', 'fail', 'gone'] as const).map((reply) => ({ hold, situation, reply }))),
    )
    it('マスは 2 × 2 × 3 ＝ 12（ちょうど）', () => expect(cells).toHaveLength(12))
    it.each(cells.map((c) => [`${c.hold}／${c.situation}／${c.reply}`, c] as const))('%s', async (_n, c) => {
      const w = await openFavorite({ init: 'off', others: 1 })
      const reread = w.api.hold(isDetailGet(w.r1.id))
      const put = c.hold === 'put' ? w.api.hold(isFavoriteChange('PUT')) : null
      click(needFavBtn(w.ctx))
      await settle(8)
      if (put) expect(put.pending, '前提：付ける要求が止まっている').toBe(1)
      else expect(reread.pending, '前提：204 のあとの読み直しが止まっている').toBe(1)
      const logoutGate = w.api.hold('POST /api/auth/logout')
      await w.ctx.openMenu()
      click(w.ctx.get('ログアウト'))
      await settle(6)
      expect(logoutGate.pending, '前提：ログアウトの通信が止まっている').toBe(1)
      if (c.situation === 'after') {
        logoutGate.releaseAll()
        await settle(10)
      }
      expect(w.ctx.pathname(), '詳細の画面のまま').toBe(`/recipes/${w.r1.id}`)
      if (put) {
        // サーバーはログアウトの前に付け終わっていて、204 の返事だけが遅れて届く（偽のサーバーは放した時に中身を作るので、
        // ログアウトのあとに放すと札が無効で 401 になる。行を入れてから 204 を返して、本物の並びを作る）
        w.api.seedMine('favorite', w.me, w.r1)
        put.respond(204)
        await settle(8)
        expect(reread.pending, '人が変わっても、数の読み直しは送る').toBe(1)
      }
      w.api.seedMine('favorite', w.api.seedUser(), w.r1) // 読み直しまでの間に、別の人が付けた（サーバーは 自分＋2 人）
      if (c.reply === 'ok') reread.release()
      else if (c.reply === 'fail') reread.fail()
      else reread.respond(404, { code: 'not_found', detail: '見つかりませんでした' })
      await settle(8)
      logoutGate.releaseAll()
      await settle(8)
      expect(reread.requests.every((r) => (r.headers['authorization'] ?? '') === ''), '読み直しに札を付けない').toBe(true)
      if (c.reply === 'ok') {
        expect(favCountText(w.ctx), '新しい数を入れる').toBe(countText(3))
        expect(favNoteShown(w.ctx)).toBe(false)
      } else if (c.reply === 'fail') {
        expect(favCountText(w.ctx), '数は前のまま').toBe(countText(1))
        expect(favNoteShown(w.ctx), '数の一言は、だれが見ても本当なので出す').toBe(true)
      } else {
        expect(favCountText(w.ctx), '数は前のまま').toBe(countText(1))
        expect(favNoteShown(w.ctx)).toBe(false)
      }
      expect(isFavPressed(w.ctx), 'ログインなしは押していない').toBe(false)
      expect(alertText(w.ctx) ?? '', '前の人の帯を出さない').not.toContain(FAVORITE_RECIPE_GONE)
    })
  })

  // 読み直しが 2 本飛んでいる間に離れる・ログアウトする（2026-11-28、再レビュー 1 回目の F1：押下を済ませてから状況が変わる並び）。
  // 軸：状況 2（その場でログアウト・別のレシピへ移る）× 届く順 2（R2 が先・R1 が先）＝ 4 マス。除くマスはない
  describe('読み直しが 2 本飛んでいる間に、その場でログアウト・離れる', () => {
    const cells = (['logout', 'left'] as const).flatMap((s) => (['r2First', 'r1First'] as const).map((order) => ({ s, order })))
    it('マスは 2 × 2 ＝ 4（ちょうど）', () => expect(cells).toHaveLength(4))
    it.each(cells.map((c) => [`${c.s}／${c.order}`, c] as const))('%s', async (_n, c) => {
      const w = await openFavorite({ init: 'off', others: 0 })
      const reread = await pressAndHoldReread(w, 2) // R1（付けたあと）。R2 も止める
      click(needFavBtn(w.ctx)) // 外す → 204 → R2
      await settle(8)
      expect(reread.pending, '前提：R1 と R2 の 2 本が止まっている').toBe(2)
      if (c.s === 'logout') {
        await w.ctx.openMenu()
        click(w.ctx.get('ログアウト'))
        await settle(10)
        expect(w.ctx.pathname(), '詳細の画面のまま').toBe(`/recipes/${w.r1.id}`)
      } else {
        await w.ctx.router.push(urlOf(w.r2))
        await settle(6)
      }
      w.api.seedMine('favorite', w.api.seedUser(), w.r1) // サーバーは、ほかの人 1 人（自分は外した）
      if (c.order === 'r2First') {
        reread.releaseLast()
        await settle(6)
        w.api.seedMine('favorite', w.api.seedUser(), w.r1) // R1 の返事は、別の数（2）にする
        reread.release()
      } else {
        w.api.seedMine('favorite', w.api.seedUser(), w.r1)
        reread.release() // R1 が先（2 人）
        await settle(6)
        reread.release() // R2 があと（同じ 2 人）
      }
      await settle(8)
      if (c.s === 'logout') {
        // 数は札なしで読む値なので入れる。送った順がいちばんあとの R2 の数（R2 が先なら 1 人、R1 が先なら R2 も 2 人）
        expect(favCountText(w.ctx)).toBe(countText(c.order === 'r2First' ? 1 : 2))
        expect(isFavPressed(w.ctx), 'ログインなしは押していない').toBe(false)
        expect(favNoteShown(w.ctx)).toBe(false)
      } else {
        expect(favCountText(w.ctx), '移った先の数は、移った先のレシピの数のまま').toBe(countText(0))
        expect(favNoteShown(w.ctx)).toBe(false)
      }
    })
  })

  it('対：ログインしていなくても数は出る（札なしで読む）。押すとログイン画面へ（要求も読み直しも送らない）', async () => {
    const w = mineWorld()
    for (let i = 0; i < 3; i++) w.api.seedMine('favorite', w.api.seedUser(), w.r1)
    const ctx = await mountAt(urlOf(w.r1), { api: w.api }) // ログインしないで開く
    await settle(6)
    expect(favCountText(ctx)).toBe(countText(3))
    expect(isFavPressed(ctx), 'ログインなしは押していない').toBe(false)
    w.api.clearCalls()
    click(needFavBtn(ctx))
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じレシピ').toBe(`/recipes/${w.r1.id}`)
    expect(w.api.favoriteCalls(), '要求を送らない').toHaveLength(0)
    expect(w.api.callsTo(isDetailGet(w.r1.id)), '読み直しも送らない').toHaveLength(0)
  })

  // toggleCount.test.ts の決まり「押すのは、離れる・ログアウトする前」の確かめ（2026-11-28、再レビュー 5 回目の小さい指摘：前は、
  // 最初からログインしていない場面の題を指していた）。その場でログアウトしたあとに押しても、要求を送らずにログイン画面へ移る。対：ログアウト前は送る
  // 題は字面で書く（確かめの題を読む部品は、%s で作る題を読まない）
  it('その場でログアウトしたあとに押すと、要求を送らずログイン画面へ移る（数の読み直しも送らない）', async () => {
    const w = await openFavorite({ init: 'off', others: 1 })
    await logoutInPlace(w.ctx)
    w.api.clearCalls()
    click(needFavBtn(w.ctx))
    await settle(8)
    expect(w.api.favoriteCalls(), '要求を送らない').toHaveLength(0)
    expect(w.ctx.pathname()).toBe('/login')
    expect(w.api.callsTo(isDetailGet(w.r1.id)), '読み直しも送らない').toHaveLength(0)
  })
  it('（対）ログアウトしなければ、押すと要求を 1 回送る', async () => {
    const w = await openFavorite({ init: 'off', others: 1 })
    w.api.clearCalls()
    click(needFavBtn(w.ctx))
    await settle(8)
    expect(w.api.favoriteCalls()).toHaveLength(1)
  })
})
