// 詳細の静かな読み直しの全マス（決まりの本体は docs/change-ledger.md の 5.2 節「受け方（読む画面）」・6 節「画面ごとの静かな読み直し」）。
// 場面：作ってみた（😋）を送っている間に別のレシピへ移って戻る（A→B→A）。戻った詳細の GET は、サーバーが作ってみたより先に読んだ形
// （releaseMapped で作った人の数を送る前の数にする）。作ってみたの返事のあとの台帳の合図で、戻った詳細が静かに読み直す。
// 軸（9 節「全マスの表の軸」の DetailView の分）：
//   届く順 2：loading＝戻った詳細の GET の返事が、作ってみたの返事のあと（読み込み中に合図）／ready＝前（表示中に合図）
//   作ってみたの結果 4：ok＝成功・lost＝返事だけ消えた（サーバーには保存済み）・down＝通信切れ（届いていない）・bad＝400（確かな失敗）
//   詳細の状態 5：plain＝何もしていない・want＝作りたいを送っている最中・wantBand・favBand＝作りたい・♡ の「分かりません」の帯を出している・
//     writing＝😅 のメモを書きかけ（どれも読み直しの返事を待つ間に作る）
//   読み直しの結果 3：ok＝読めた・e500＝500・gone＝404（裏で消えた）
// 除くマスはない（bad は合図が出ないので読み直しがなく、読み直しの結果の軸は「読み直しを送らない」ことを確かめる）
import { describe, expect, it } from 'vitest'
import { isDisabled, mountAt, settle } from './testing/harness'
import { isCookPost, isDetailGet, isFavoriteChange, isMineChange } from './testing/fakeApi'
import { needFavBtn } from './testing/favoriteScenes'
import { CK, byTestId, countText, failForm, seedCookers, urlOf, world } from './testing/cooksScenes'
import { UNSURE_WORD, csOf, isMinePressed, needMineBtn } from './testing/mineScenes'
import { emitChange } from './changeLedger'

type Order = 'loading' | 'ready'
type Outcome = 'ok' | 'lost' | 'down' | 'bad'
type State = 'plain' | 'want' | 'wantBand' | 'favBand' | 'writing'
type Reread = 'ok' | 'e500' | 'gone'
const cells: { order: Order; outcome: Outcome; state: State; reread: Reread }[] = []
for (const order of ['loading', 'ready'] as const)
  for (const outcome of ['ok', 'lost', 'down', 'bad'] as const)
    for (const state of ['plain', 'want', 'wantBand', 'favBand', 'writing'] as const)
      for (const reread of ['ok', 'e500', 'gone'] as const) cells.push({ order, outcome, state, reread })

const MEMO = '火が強すぎた'
const BEFORE = 2 // 戻った詳細の GET の作った人の数（作ってみたより先に読んだ）

// 2026-11-30、再レビュー 1 回目の R2：静かな読み直しで札を確かめられない（取り直しが 500）とき、その人向けの欄（前回の一言）を一言なしで消さない。
// 対：札切れ（取り直しもだめ＝ログアウトの状態）なら、札なしで読み直して反映する（その人向けの欄は出さない）
describe('静かな読み直しで札を確かめられない・札切れ', () => {
  it.each([
    ['取り直しが 500（ログインのまま）：前回の一言は残る', 'unavailable', true],
    ['札切れ（取り直しもだめ）：札なしで読み直し、前回の一言は出さない', 'expired', false],
  ] as const)('%s', async (_n, how, kept) => {
    const { api, me, r1 } = world()
    api.seedCook({ user: me, recipe: r1, result: 'fail', reasons: ['taste'] })
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await settle(6)
    expect(byTestId(ctx, 'cook-last'), '前提：前回の一言が出ている').not.toBeNull()
    api.expireAccessTokens()
    if (how === 'unavailable') api.replyError((r) => r.path === '/api/auth/refresh', 500, 'server_error', '調子が悪いようです', undefined, { times: 1 })
    else api.revokeAllSessions()
    emitChange(csOf(ctx), [`recipe:${r1.id}`], 'changed')
    await settle(12)
    expect(byTestId(ctx, 'cook-last') !== null, '前回の一言').toBe(kept)
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })
})

// 2026-11-30、再レビュー 1 回目の S3：静かな読み直しで分かった子の数は、確認の枠が閉じていれば、次に開いたときの「開いた時点の数」になる
describe('静かな読み直しの子の数と、削除の確認の枠', () => {
  it('一度開いて閉じた（0 件と分かった）あと、読み直しで子の数が 2 → 開き直したときの読み直しが通信切れでも「2 件のアレンジが残ります」', async () => {
    const { api, owner, r1 } = world()
    api.setArrange(r1.id, { childCount: 0 })
    const ctx = await mountAt(urlOf(r1), { api, user: owner })
    await settle(6)
    await ctx.press('削除する') // 開くと読み直して 0 件と分かる（覚えた数）
    await settle(6)
    await ctx.press('やめる')
    await settle(4)
    api.setArrange(r1.id, { childCount: 2 }) // 別の所で 2 件アレンジされた
    emitChange(csOf(ctx), [`kidcount:${r1.id}`], 'changed')
    await settle(10)
    api.networkDown(isDetailGet(r1.id)) // 枠を開いたときの読み直しは届かない
    await ctx.press('削除する')
    await settle(6)
    expect(ctx.has('2 件のアレンジが残ります'), '静かな読み直しで分かった数').toBe(true)
  })
})

describe('対：同じ画面のまま作ってみたが成功した', () => {
  it('詳細は読み直さない（作ってみたの欄が返事の数を自分で出す。5.1 節「自分で結果を当てた画面は受けない」）', async () => {
    const { api, me, r1 } = world()
    seedCookers(api, r1, BEFORE)
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const gets = api.callsTo(isDetailGet(r1.id)).length
    await ctx.press(CK.GOOD)
    await settle(10)
    expect(countText(ctx)).toBe(CK.count(BEFORE + 1).replace(/\s+/g, ''))
    expect(api.callsTo(isDetailGet(r1.id)).length - gets, '詳細の GET は増えない').toBe(0)
  })
})

describe('詳細の静かな読み直し（作ってみた → 戻った詳細）', () => {
  it('マスは 2 × 4 × 5 × 3 ＝ 120（ちょうど）', () => expect(cells).toHaveLength(120))
  it.each(cells.map((c) => [`${c.order}・${c.outcome}・${c.state}・${c.reread}`, c] as const))('%s', async (_n, c) => {
    const { api, me, r1, r2 } = world()
    seedCookers(api, r1, BEFORE)
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    const post = api.hold(isCookPost)
    await ctx.press(CK.GOOD)
    expect(post.pending, '前提：作ってみたが止まっている').toBe(1)
    await ctx.router.push(urlOf(r2))
    await settle(6)
    const first = api.hold(isDetailGet(r1.id))
    await ctx.router.push(urlOf(r1))
    await settle(6)
    expect(first.pending, '前提：戻った詳細の GET が止まっている').toBe(1)
    const getsBefore = api.callsTo(isDetailGet(r1.id)).length
    // サーバーが GET を作ってみたより先に読んだ形
    const stale = (b: Record<string, unknown>) => ({ ...b, cookers: BEFORE, myLast: null })
    const finishPost = () => {
      if (c.outcome === 'ok') post.release()
      else if (c.outcome === 'lost') {
        api.seedCook({ user: me, recipe: r1, result: 'good' }) // サーバーは保存した
        post.fail() // 返事だけ消えた
      } else if (c.outcome === 'down') post.fail()
      else post.respond(400, { code: 'invalid_input', detail: '入力を確かめてください' })
    }
    let reread!: ReturnType<typeof api.hold>
    if (c.order === 'loading') {
      finishPost()
      await settle(6)
      reread = api.hold(isDetailGet(r1.id))
      first.releaseMapped(stale)
    } else {
      first.releaseMapped(stale)
      await settle(6)
      reread = api.hold(isDetailGet(r1.id))
      finishPost()
    }
    await settle(8)
    expect(countText(ctx), '前提：戻った詳細は古い数で出ている').toBe(CK.count(BEFORE).replace(/\s+/g, ''))
    const rereads = c.outcome === 'bad' ? 0 : 1
    expect(reread.pending, '読み直しは、変わった（かもしれない）ときだけ 1 本').toBe(rereads)
    // getsBefore は、止めてある戻った GET をもう数えている（偽のサーバーは届いた時点で記録する）
    expect(api.callsTo(isDetailGet(r1.id)).length - getsBefore, '戻ったあとの詳細の GET の本数（読み直しの分）').toBe(rereads)
    // 読み直しの返事を待つ間に、詳細の状態を作る
    let want: ReturnType<typeof api.hold> | null = null
    let bandBefore = ''
    const topText = () => (ctx.container.querySelector('.detail-top-actions')?.textContent ?? '').replace(/\s+/g, '')
    if (c.state === 'want') {
      want = api.hold(isMineChange('want', 'PUT'))
      needMineBtn(ctx, 'want').click()
      await settle(4)
      expect(want.pending, '前提：作りたいが止まっている').toBe(1)
    } else if (c.state === 'wantBand' || c.state === 'favBand') {
      const fav = c.state === 'favBand'
      const w = api.hold(fav ? isFavoriteChange('PUT') : isMineChange('want', 'PUT'))
      ;(fav ? needFavBtn(ctx) : needMineBtn(ctx, 'want')).click()
      await settle(4)
      w.respond(500, { code: 'internal', detail: '' })
      await settle(6)
      bandBefore = topText()
      expect(bandBefore, '前提：作りたい・♡ の「分かりません」の帯が出ている').toContain(UNSURE_WORD)
    } else if (c.state === 'writing') {
      await ctx.press(CK.FAIL)
      await ctx.type(CK.MEMO_LABEL, MEMO)
      expect(failForm(ctx), '前提：😅 のフォームが開いている').not.toBeNull()
    }
    if (rereads === 1) {
      if (c.reread === 'gone') api.removeBehindTheScenes(r1.id)
      if (c.reread === 'e500') reread.respond(500, { code: 'internal', detail: '' })
      else reread.release()
      await settle(10)
    }
    const saved = c.outcome === 'ok' || c.outcome === 'lost'
    if (rereads === 1 && c.reread === 'gone') {
      expect(ctx.has('このレシピは見つかりませんでした'), '読み直しが 404：削除の合図と同じ（見つかりませんでした）').toBe(true)
      return
    }
    // 読めたら、サーバーの数。読めない（500）・読み直さない（400）なら、今の表示のまま
    const shown = rereads === 1 && c.reread === 'ok' && saved ? BEFORE + 1 : BEFORE
    expect(countText(ctx), '作った人の数').toBe(CK.count(shown).replace(/\s+/g, ''))
    expect(ctx.has('読み込めませんでした'), '静かな読み直しは帯を出さない').toBe(false)
    expect(ctx.has('読み込んでいます'), '静かな読み直しは「読み込んでいます」を出さない').toBe(false)
    if (c.state === 'want') {
      expect(isDisabled(needMineBtn(ctx, 'want')), '送っている最中の作りたいは、読み直しで作り直さない（押せないまま）').toBe(true)
      want!.releaseAll()
      await settle(6)
      expect(isMinePressed(ctx, 'want'), '作りたいの返事のあと、押した状態').toBe(true)
      expect(api.mineCalls('want'), '作りたいは 1 本だけ').toHaveLength(1)
    }
    if (c.state === 'wantBand' || c.state === 'favBand') {
      expect(topText(), '出している帯は、読み直しで消さない').toBe(bandBefore)
    }
    if (c.state === 'writing') {
      expect(failForm(ctx), '😅 のフォームは開いたまま').not.toBeNull()
      const memo = byTestId(ctx, 'cook-fail-form')?.querySelector('textarea')
      expect(memo?.value, '書きかけのメモは消えない').toBe(MEMO)
    }
  })
})
