// 一覧（アレンジが多い順）の端の場面：LS24〜LS29・LS31・LS32（screen-design-arrange.md 9 節。壊れた値・失敗・戻る進む・A→B→A・閉じて開き直す）
// 偽のサーバーの約束は frontend-test-contract.md 9 節。画面の実装は見ずに、設計書だけから書いた。
//
// 【ブラウザ側（e2e）で確かめる。ここ（jsdom）では書かない】
//  色・暗い色でのコントラスト・360px で横スクロールなし・文字 200%・スクロール位置の見た目
//  → screen-design-arrange.md 9 節の「通しの確認に足した場面」E1〜E6（`cd e2e && npm run e2e`）。
// ここで確かめるのは：印の文字・並びの順・要求の本数と sort・before の値・帯と赤の文言と role・URL・aria-pressed・印（document.activeElement）。
// 「ない」を確かめるテストは、先に「画面が動いたこと」（要求の本数・sort の値）を確かめ、対の「ある」を同じ場面に置く。待つのは時間でなく合図（hold・settle・偽の時計）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, squash } from './testing/harness'
import { createFakeApi, json, MSG } from './testing/fakeApi'
import {
  SORTS, MORE, RETRY, LOAD_FAIL,
  isHeadOf, isContOf, headCount, contCalls,
  name, titles, numbered, cardText, bandButtons, hasBand, alertBoxes, moreButton,
  active, focusAndClick, expectRead, expectFocusOnCard,
  seedNew, seedPattern, inFlightDelete,
} from './testing/listScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const ARR = SORTS.arranged
const NEW_CHIP = SORTS.created.chip
const RED = ARR.red
const more = async (ctx: Awaited<ReturnType<typeof mountAt>>) => {
  await ctx.press(MORE)
  await settle(4)
}

// ================================================================ LS24：A→B→A
describe('LS24: 「アレンジが多い順 → 新しい順 → アレンジが多い順」と続けて押し、最初の arranged の返事が最後に届く', () => {
  it('LS24: 1 回目の arranged の返事（中身を差しかえて id 24 を子 1 件にしたもの）が最後に届いても、一覧は 2 回目の返事のまま（id 24 は「アレンジ 5 件」）。帯は出ない', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt('/', { api })
    api.clearCalls()
    const gA1 = api.hold(isHeadOf('arranged'))
    await ctx.press(ARR.chip)
    expect(gA1.pending, '1 回目の arranged の先頭を待たせている').toBe(1)
    await ctx.press(NEW_CHIP)
    expect(titles(ctx), '新しい順の先頭').toEqual(numbered(25, 6))
    const gA2 = api.hold(isHeadOf('arranged'))
    await ctx.press(ARR.chip)
    expect(gA2.pending, '2 回目の arranged の先頭').toBe(1)
    gA2.release()
    await settle(8)
    expect(titles(ctx).slice(0, 3)).toEqual([name(24), name(22), name(20)])
    expect(cardText(ctx, name(24))).toContain('アレンジ5件')
    // 1 回目の返事が、中身を差しかえて、最後に届く
    gA1.releaseMapped((b) => {
      b.items.find((i: any) => i.id === 24).childCount = 1
      return b
    })
    await settle(8)
    expect(cardText(ctx, name(24)), '2 回目の返事のまま').toContain('アレンジ5件')
    expect(cardText(ctx, name(24))).not.toContain('アレンジ1件')
    expect(hasBand(ctx, 'arranged')).toBe(false)
    expect(headCount(api, 'arranged'), '要求は arranged の先頭 2 本').toBe(2)
    expect(headCount(api, 'created'), '新しい順の先頭 1 本').toBe(1)
    expect(ctx.get(ARR.chip).getAttribute('aria-pressed')).toBe('true')
  })
  it('LS24（続きの形）: arranged で「さらに読み込む」の続きを待たせ、新しい順 → arranged と押してから続きを届けても、一覧は 20 件のまま（id 5〜1 が混ざらない）', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    const gC = api.hold(isContOf('arranged'))
    await ctx.press(MORE)
    expect(gC.pending, '続きを待たせている').toBe(1)
    await ctx.press(NEW_CHIP)
    await ctx.press(ARR.chip) // 同じ並び（arranged）に戻る。並びの名前が同じでも、前の操作の続きは使わない
    expect(titles(ctx)).toHaveLength(20)
    gC.release()
    await settle(8)
    expect(titles(ctx), '古い続きの 5 件が混ざらない').toHaveLength(20)
    expect(titles(ctx)).not.toContain(name(1))
    expect(hasBand(ctx, 'arranged')).toBe(false)
    expect(moreButton(ctx), '続きは、今の先頭の返事の目印で読める').not.toBeNull()
  })
})

// ================================================================ LS25：壊れた値
describe('LS25: childCount・isArrangement が壊れている・欠けている', () => {
  type Row = { id: number; raw: Record<string, unknown>; count: number | null; version: boolean; label: string }
  const ROWS: Row[] = [
    { id: 9, label: 'childCount 欠け・isArrangement true', raw: { childCount: undefined, isArrangement: true }, count: null, version: true },
    { id: 8, label: 'childCount null・isArrangement "true"', raw: { childCount: null, isArrangement: 'true' }, count: null, version: false },
    { id: 7, label: 'childCount true（真偽）・isArrangement 1', raw: { childCount: true, isArrangement: 1 }, count: null, version: false },
    { id: 6, label: 'childCount "3"（文字列）・isArrangement null', raw: { childCount: '3', isArrangement: null }, count: null, version: false },
    { id: 5, label: 'childCount 1（境目）・isArrangement 欠け', raw: { childCount: 1, isArrangement: undefined }, count: 1, version: false },
    { id: 4, label: 'childCount 0', raw: { childCount: 0 }, count: null, version: false },
    { id: 3, label: 'childCount -1', raw: { childCount: -1 }, count: null, version: false },
    { id: 2, label: 'childCount 1.5（小数）', raw: { childCount: 1.5 }, count: null, version: false },
    { id: 1, label: 'childCount 2^53（9007199254740992）', raw: { childCount: 9007199254740992 }, count: null, version: false },
  ]
  it('LS25: 9 件ともカード（タイトル）は出て、並びは返事の順のまま。件数の印は childCount が 1 以上の安全な整数のときだけ、版の印は isArrangement が true のときだけ', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    api.seedMany(9, me)
    for (const r of ROWS) api.setListRaw(r.id, r.raw) // 並びは仕込んだ childCount（すべて 0）だけ＝id の大きい順
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    expect(titles(ctx), '9 件ともカードが出る・並びは返事の順（画面が壊れた値で並べ直さない）').toEqual(numbered(9, 1))
    for (const r of ROWS) {
      const t = cardText(ctx, name(r.id))
      if (r.count === null) expect(t, `${r.label}：件数の印なし`).not.toMatch(/アレンジ\d+件/)
      else expect(t, `${r.label}：「アレンジ ${r.count} 件」`).toContain(`アレンジ${r.count}件`)
      if (r.version) expect(t, `${r.label}：版の印あり`).toContain('アレンジ版')
      else expect(t, `${r.label}：版の印なし`).not.toContain('アレンジ版')
    }
    expect(ctx.has('アレンジ 0 件')).toBe(false)
  })

  /** 先頭の取り直しで、壊れた値がこう変わる（25 件。先頭 20 件は id 25〜6）。帯が出るか */
  async function refetchWith(id: number, from: unknown, to: unknown) {
    const { api } = seedNew(25)
    api.setListRaw(id, { childCount: from })
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    expect(titles(ctx)).toHaveLength(20)
    api.setListRaw(id, { childCount: to })
    const h = headCount(api, 'arranged')
    await more(ctx)
    expect(headCount(api, 'arranged'), '先頭を取り直した').toBe(h + 1)
    return ctx
  }
  it('LS25（帯の比べ）: "3"（0 として比べる）が 3 に変わった取り直しでは、帯が出る', async () => {
    const ctx = await refetchWith(25, '3', 3)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
  })
  it.each([
    ['null が欠けに変わる', null, undefined],
    ['小数 1.5 が 0 に変わる', 1.5, 0],
    ['文字列 "3" が "4" に変わる', '3', '4'],
    ['-1 が真偽 false に変わる', -1, false],
  ])('LS25（帯の比べ）: %s（どちらも 0 として比べる）取り直しでは、帯は出ない（先頭を取り直したうえで）', async (_n, from, to) => {
    const ctx = await refetchWith(24, from, to)
    expect(hasBand(ctx, 'arranged')).toBe(false)
    expect(titles(ctx)).toHaveLength(25)
  })
})

// ================================================================ LS26・LS27：失敗
describe('LS26: sort=arranged の最初の読み込みの失敗（通信切れ）', () => {
  it('LS26: 画面いっぱいの「読み込めませんでした」＋「もう一度読み込む」。URL は ?sort=arranged・チップは aria-pressed="true"。押すと sort=arranged・目印なしで 1 本。また失敗 → 印は出し直した「もう一度読み込む」。読めたら 20 件・印はチップ', async () => {
    const { api } = seedPattern(25)
    api.networkDown(isHeadOf('arranged'))
    const ctx = await mountAt(ARR.url, { api })
    expect(headCount(api, 'arranged'), 'sort=arranged で読んだ').toBe(1)
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    expect(titles(ctx)).toHaveLength(0)
    expect(ctx.path()).toContain('sort=arranged')
    expect(ctx.get(ARR.chip).getAttribute('aria-pressed')).toBe('true')
    api.networkDown(isHeadOf('arranged'))
    focusAndClick(ctx.get(RETRY))
    await settle(6)
    expect(headCount(api, 'arranged'), '押すと 1 本').toBe(2)
    const second = api.calls.filter(isHeadOf('arranged')).pop()!
    expect(second.query.sort).toBe('arranged')
    expect(second.query.before, '目印なし').toBeUndefined()
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    expect(active(), '印は出し直した「もう一度読み込む」').toBe(ctx.get(RETRY))
    focusAndClick(ctx.get(RETRY))
    await settle(6)
    expect(titles(ctx)).toHaveLength(20)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(squash(active()?.textContent ?? '')).toBe(squash(ARR.chip))
    expect(ctx.path()).toContain('sort=arranged')
  })
})

describe('LS27: sort=arranged の続きの失敗（500）', () => {
  it('LS27: 出ている 20 件はそのまま。一覧の下に「読み込めませんでした」＋「もう一度読み込む」。印は出てきたボタン。この回の取り直しの結果では帯も赤も出ない（取り直しで先頭が変わる仕込みでも）。押すと、続きは同じ目印 0-6 で 1 本・先頭の取り直しも 1 本。読めたら 25 件', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    api.replyError(isContOf('arranged'), 500, 'server_error', MSG.server)
    api.setChildCount(1, 4) // 取り直しなら先頭が変わって見える
    const h = headCount(api, 'arranged')
    focusAndClick(ctx.get(MORE))
    await settle(8)
    expect(contCalls(api, 'arranged'), '続きを送った').toHaveLength(1)
    expect(headCount(api, 'arranged'), '先頭の取り直しも送った').toBe(h + 1)
    expect(titles(ctx), '出ている 20 件はそのまま').toHaveLength(20)
    expect(ctx.containing(LOAD_FAIL)).toHaveLength(1)
    const retry = ctx.get(RETRY)
    const lastCard = ctx.exact(titles(ctx)[19])[0]
    expect(lastCard.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING, '一覧の下').toBeTruthy()
    expect(active(), '印は出てきた「もう一度読み込む」').toBe(retry)
    expect(hasBand(ctx, 'arranged'), '失敗した回の取り直しの結果は使わない').toBe(false)
    expect(alertBoxes(ctx, RED)).toHaveLength(0)
    api.setChildCount(1, 0) // 押し直しの取り直しでは先頭が同じ
    focusAndClick(retry)
    await settle(8)
    const conts = contCalls(api, 'arranged')
    expect(conts, '続きは 1 本ずつ').toHaveLength(2)
    expect(conts[1].query.before, '同じ目印').toBe('0-6')
    expect(conts[1].query.before).toBe(conts[0].query.before)
    expect(headCount(api, 'arranged'), '押し直したときも、先頭の取り直しが 1 本').toBe(h + 2)
    expect(titles(ctx)).toHaveLength(25)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(hasBand(ctx, 'arranged')).toBe(false)
  })
})

describe('LS28: LS9 に足りない 2 通り（先頭の取り直しの失敗）', () => {
  it('LS28: JSON でも code もない 403（HTML）：赤「並びを確かめられませんでした」が 1 つ出て、続きは読める（25 件）。「更新を確かめられませんでした」は出ない', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    api.replyHtml(isHeadOf('arranged'), 403)
    const h = headCount(api, 'arranged')
    await more(ctx)
    expect(headCount(api, 'arranged'), '先頭の取り直しを送った').toBe(h + 1)
    expect(alertBoxes(ctx, RED)).toHaveLength(1)
    expect(ctx.has('更新を確かめられませんでした')).toBe(false)
    expect(titles(ctx)).toHaveLength(25)
  })
  it('LS28: 時間切れ（30 秒）：続きの返事が届いた時点で、30 秒を待たずに続きが出て、「さらに読み込む」が消え、印は id 5 のカードへ移る。30 秒たつと赤が 1 つ出る', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    api.hangUntilTimeout(isHeadOf('arranged'))
    const h = headCount(api, 'arranged')
    focusAndClick(ctx.get(MORE))
    await settle(8)
    expect(headCount(api, 'arranged'), '先頭の取り直しを送った（返事は来ない）').toBe(h + 1)
    expect(titles(ctx), '30 秒を待たずに、続きが出る').toHaveLength(25)
    expect(moreButton(ctx)).toBeNull()
    expectFocusOnCard(ctx, name(5)) // 印は新しく出た最初のカード
    expect(alertBoxes(ctx, RED), '30 秒たつまでは赤は出ない').toHaveLength(0)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(alertBoxes(ctx, RED)).toHaveLength(1)
    expect(ctx.has('更新を確かめられませんでした')).toBe(false)
    expect(titles(ctx)).toHaveLength(25)
  })
})

// ================================================================ LS29：戻る・進む
describe('LS29: ブラウザの戻る・進む（アレンジが多い順）', () => {
  it('LS29: /?sort=arranged で開き「新しい順」を押してから戻る → ?sort=arranged に戻り、sort=arranged・目印なしの先頭が 1 本読まれ、チップが aria-pressed="true"。進む → 新しい順の先頭（id 25〜6）', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    await ctx.press(NEW_CHIP)
    expect(ctx.path()).not.toContain('sort=')
    const h = headCount(api, 'arranged')
    ctx.router.back()
    await settle(8)
    expect(ctx.path()).toContain('sort=arranged')
    expect(headCount(api, 'arranged'), '先頭が 1 本読まれた').toBe(h + 1)
    expect(api.calls.filter(isHeadOf('arranged')).pop()!.query.before).toBeUndefined()
    expect(ctx.get(ARR.chip).getAttribute('aria-pressed')).toBe('true')
    expect(ctx.get(NEW_CHIP).getAttribute('aria-pressed')).not.toBe('true')
    expect(titles(ctx).slice(0, 3)).toEqual([name(24), name(22), name(20)])
    ctx.router.forward()
    await settle(8)
    expect(ctx.path()).not.toContain('sort=')
    expect(titles(ctx)).toEqual(numbered(25, 6))
    expect(ctx.get(NEW_CHIP).getAttribute('aria-pressed')).toBe('true')
  })
  it('LS29: 戻る・進むで ?sort= だけが変わったときは、チップを押したときと同じ：帯が消え、待っている返事は捨てる', async () => {
    const { api } = seedPattern(45)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    api.setChildCount(24, 6)
    await more(ctx)
    expect(bandButtons(ctx, 'arranged'), '先に「ある」：帯が出ている').toHaveLength(1)
    await ctx.press(NEW_CHIP)
    expect(hasBand(ctx, 'arranged')).toBe(false)
    const gate = api.hold(isHeadOf('arranged'))
    ctx.router.back()
    await settle(6)
    expect(gate.pending, '戻って読み直している').toBe(1)
    ctx.router.forward() // 返事を待つ間にまた進む
    await settle(8)
    expect(titles(ctx)).toEqual(numbered(45, 26))
    gate.release() // 戻ったときの arranged の返事が、進んだあとで届く
    await settle(8)
    expect(titles(ctx), '待っていた返事は捨てる').toEqual(numbered(45, 26))
    expect(hasBand(ctx, 'arranged')).toBe(false)
  })
  it('LS29: 詳細から戻る：25 件まで読み、カードを押して詳細へ、ブラウザの戻る → ?sort=arranged のまま先頭 20 件（読み進めた 5 件は出ない）', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    await more(ctx)
    expect(titles(ctx)).toHaveLength(25)
    const link = Array.from(ctx.container.querySelectorAll('a')).find((a) => a.getAttribute('href') === '/recipes/5')!
    expect(link, 'レシピ05 のカードのリンク').toBeTruthy()
    link.click()
    await settle(8)
    expect(ctx.pathname()).toBe('/recipes/5')
    const h = headCount(api, 'arranged')
    ctx.router.back()
    await settle(8)
    expect(ctx.path()).toContain('sort=arranged')
    expect(headCount(api, 'arranged'), '先頭から読み直した').toBe(h + 1)
    expect(titles(ctx), '読み進めた分は戻らない').toHaveLength(20)
    expect(titles(ctx)).not.toContain(name(1))
  })
  it('LS29: 詳細の「← 一覧へ」は、今のとおり /（新しい順）へ戻る', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    const link = Array.from(ctx.container.querySelectorAll('a')).find((a) => a.getAttribute('href') === '/recipes/24')!
    link.click()
    await settle(8)
    expect(ctx.pathname()).toBe('/recipes/24')
    await ctx.press(/一覧へ/)
    await settle(6)
    expect(ctx.path()).toBe('/')
    expect(ctx.get(NEW_CHIP).getAttribute('aria-pressed')).toBe('true')
  })
})

// ================================================================ LS31・LS32
describe('LS31: 続きが全部すでに出ているレシピだった（件数が増えない）あとに listVersion（アレンジが多い順）', () => {
  it('LS31: 続きの items を先頭の 20 件と同じ id に差しかえる → 一覧は 20 件のまま。そのあと listVersion → 「読み進めた」として扱い、先頭の読み直し（差しかえ）はせず、そっと取り直し 1 本。次の「さらに読み込む」の目印は続きの返事の nextBefore', async () => {
    const { api, me } = seedPattern(45)
    const { ctx, gate } = await inFlightDelete(api, me, 3, ARR.url) // 親のないレシピの削除（番号なしの合図）
    expectRead(api, 'arranged')
    const firstHead = titles(ctx)
    expect(firstHead).toHaveLength(20)
    const headIds = firstHead.map((t) => Number(t.slice(3, 5)))
    let contNext: string | null = null
    api.intercept(
      isContOf('arranged'),
      async (_req, next) => {
        const data: any = await (await next()).json()
        contNext = data.nextBefore
        data.items = headIds.map((id) => api.listItemOf(id)) // すでに出ている 20 件が、続きにもう一度出た（nextBefore はそのまま）
        return json(200, data)
      },
      { times: 1 },
    )
    await more(ctx)
    expect(contNext, '続きの返事の nextBefore がある').not.toBeNull()
    expect(titles(ctx), '件数が増えない').toEqual(firstHead)
    const h = headCount(api, 'arranged')
    const gH = api.hold(isHeadOf('arranged'))
    gate.release()
    await settle(8)
    expect(gH.pending, 'そっと取り直し 1 本').toBe(1)
    expect(headCount(api, 'arranged')).toBe(h + 1)
    const btn = moreButton(ctx)!
    expect(btn, '読み直し中の押せない形ではない（「さらに読み込む」のまま）').not.toBeNull()
    expect(btn.getAttribute('aria-disabled')).not.toBe('true')
    gH.release()
    await settle(8)
    expect(titles(ctx)).toEqual(firstHead)
    await ctx.press(MORE)
    expect(contCalls(api, 'arranged').pop()!.query.before, '先頭の返事の目印 0-29 に戻らない').toBe(contNext)
    expect(contNext, 'ア広 45 の続き 1 回目の最後は id 6').toBe('0-6')
  })
})

describe('LS32: 閉じて開き直す（K18。アレンジが多い順）', () => {
  it('LS32: 続きと取り直しを待たせたまま詳細へ移り、一覧へ戻ってから両方を届けても、戻った一覧は ?sort=arranged の先頭 20 件で帯なし（離れる前の返事を使わない）。戻ったときの先頭の要求は 1 本', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    const gH = api.hold(isHeadOf('arranged'))
    const gC = api.hold(isContOf('arranged'))
    focusAndClick(ctx.get(MORE))
    await settle(6)
    expect(gH.pending).toBe(1)
    expect(gC.pending).toBe(1)
    await ctx.router.push('/recipes/5')
    await settle(8)
    expect(ctx.pathname()).toBe('/recipes/5')
    const h = headCount(api, 'arranged')
    await ctx.router.push(ARR.url)
    await settle(8)
    expect(headCount(api, 'arranged'), '戻ったときの先頭の要求は 1 本').toBe(h + 1)
    expect(ctx.path()).toContain('sort=arranged')
    expect(titles(ctx)).toHaveLength(20)
    api.setChildCount(1, 4) // 離れる前の取り直しなら、先頭が変わって見える
    gH.release()
    gC.release()
    await settle(8)
    expect(titles(ctx), '離れる前の返事は使わない').toHaveLength(20)
    expect(titles(ctx)).not.toContain(name(2))
    expect(hasBand(ctx, 'arranged')).toBe(false)
    expect(alertBoxes(ctx, RED)).toHaveLength(0)
  })
})
