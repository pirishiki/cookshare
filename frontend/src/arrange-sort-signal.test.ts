// 一覧の「合図の番号」と競り合い：LS41〜LS50（screen-design-arrange.md 9 節の「合図の番号」の題と、状態の表 K14a〜K14c）
// 偽のサーバーの約束は frontend-test-contract.md 9 節。画面の実装は見ずに、設計書だけから書いた。
// 合図はどれも本物の道で起こす（投稿・削除を送っている間に一覧へ移り、そのあと返事を届ける。form-review.test.ts の ⑥-4 と同じ作り）。
// 偽のサーバーは子の数を数え直さないので、子の数が変わる場面は、返事を届ける前に setChildCount で仕込む。
// 並びごとに回すもの（LS43〜LS46・LS48〜LS50）は、テスト名に並び（新しい順・更新順・アレンジが多い順）を入れる。
//
// 【ブラウザ側（e2e）で確かめる。ここ（jsdom）では書かない】
//  色・暗い色でのコントラスト・360px で横スクロールなし・帯の高さ 44px・スクロール位置の見た目（帯が出ても見ているカードが動かない）
//  → screen-design-arrange.md 9 節の「通しの確認に足した場面」E1〜E6（`cd e2e && npm run e2e`）。
// ここで確かめるのは：要求の本数と sort・帯の有無と本数・一覧の件数と並び・印の文字。
//
// 「ない」を確かめるテスト（帯が出ない）は、先に「画面が動いたこと」（先頭の取り直しが送られた・一覧が読み進められている）を確かめ、
// 対の「ある」（LS41・LS43 など）を同じ場面に置く。待つのは時間でなく合図（hold・settle・偽の時計）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle } from './testing/harness'
import {
  SORTS, ALL_SORTS, NEW_AND_UPDATED, MORE,
  isHeadOf, isContOf, isDeleteOf, headCount,
  name, titles, numbered, cardText, bandButtons, hasBand,
  expectRead, seedNew, seedPattern, seedA45, makeChild, goTo, frameDelete,
  inFlightDelete, inFlightDeletes, inFlightArrangePost,
  type SortKey,
} from './testing/listScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const ARR = SORTS.arranged
const more = async (ctx: Awaited<ReturnType<typeof mountAt>>) => {
  await ctx.press(MORE)
  await settle(4)
}

// ================================================================ LS41・LS42：アレンジが多い順の合図の番号
describe('LS41: 合図の番号：親が、まだ読んでいない続きの中にいる（アレンジが多い順。ア 45・40 件読んだあと）', () => {
  it('LS41: id 3 を親にしたアレンジの投稿が成功 → 番号 [3] の合図。先頭は変わらないが帯「並びが変わりました。先頭から読み直す」が出る。一覧は 40 件のまま', async () => {
    const { api, me } = seedA45()
    const { ctx, gate } = await inFlightArrangePost(api, me, 3, ARR.url)
    expectRead(api, 'arranged')
    await more(ctx)
    expect(titles(ctx)).toEqual(numbered(45, 6))
    expect(hasBand(ctx, 'arranged'), '先に：届く前は帯なし').toBe(false)
    api.setChildCount(3, 1)
    const h = headCount(api, 'arranged')
    gate!.release()
    await settle(8)
    expect(headCount(api, 'arranged'), '先頭を取り直した').toBe(h + 1)
    expect(titles(ctx), '先頭は変わらず、一覧は 40 件のまま').toEqual(numbered(45, 6))
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
  })
  it('LS41: 帯を押さずに「さらに読み込む」を押すと、続きは id 5・4・2・1 の 4 件で、id 3 は出ない（読み終えた範囲へ動いたため。帯はこの飛ばしを知らせるために出す）。帯を押すと先頭 20 件に戻る', async () => {
    const { api, me } = seedA45()
    const { ctx, gate } = await inFlightArrangePost(api, me, 3, ARR.url)
    expectRead(api, 'arranged')
    await more(ctx)
    api.setChildCount(3, 1)
    gate!.release()
    await settle(8)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    await more(ctx)
    expect(titles(ctx).slice(40), 'id 3 は出ない').toEqual([name(5), name(4), name(2), name(1)])
    expect(titles(ctx)).not.toContain(name(3))
    expect(bandButtons(ctx, 'arranged'), '帯は残る').toHaveLength(1)
    await ctx.press(bandButtons(ctx, 'arranged')[0])
    await settle(6)
    expect(titles(ctx)).toEqual(numbered(45, 26))
    expect(hasBand(ctx, 'arranged')).toBe(false)
  })
})

describe('LS42: 合図の番号：親が出ている（先頭より後ろ）・削除で子が減る（アレンジが多い順。ア 45・40 件読んだあと）', () => {
  it('LS42 ①: id 10（出ている・36 番目）を親にしたアレンジの投稿が成功 → 番号 [10]。先頭は変わらないが帯が出る。id 10 のカードの印は、押すまで出ていないまま', async () => {
    const { api, me } = seedA45()
    const { ctx, gate } = await inFlightArrangePost(api, me, 10, ARR.url)
    expectRead(api, 'arranged')
    await more(ctx)
    expect(titles(ctx)[35], 'id 10 は 36 番目').toBe(name(10))
    api.setChildCount(10, 1)
    const h = headCount(api, 'arranged')
    gate!.release()
    await settle(8)
    expect(headCount(api, 'arranged')).toBe(h + 1)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    expect(cardText(ctx, name(10)), '古い数を帯で知らせる（押すまで印は出ない）').not.toContain('アレンジ1件')
    expect(titles(ctx)).toHaveLength(40)
  })
  it('LS42 ②: id 7（id 30 のアレンジ）を削除して id 30 の子の数が 2→1 になる → 番号 [30]。帯が出る。一覧は 39 件（id 7 だけ外れる）', async () => {
    const { api, me } = seedA45()
    makeChild(api, 7, 30)
    const { ctx, gate } = await inFlightDelete(api, me, 7, ARR.url)
    expectRead(api, 'arranged')
    await more(ctx)
    expect(titles(ctx)).toHaveLength(40)
    expect(hasBand(ctx, 'arranged'), '先に：届く前は帯なし').toBe(false)
    api.setChildCount(30, 1)
    const h = headCount(api, 'arranged')
    gate.release()
    await settle(8)
    expect(headCount(api, 'arranged')).toBe(h + 1)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    expect(titles(ctx)).toHaveLength(39)
    expect(titles(ctx)).not.toContain(name(7))
  })
})

// ================================================================ LS43・LS44：新しい順・更新順の合図の番号
describe('LS43: 合図の番号：親が出ている（先頭より後ろ）・削除で子が減る（新しい順・更新順。新 25・25 件読んだあと）', () => {
  it.each(NEW_AND_UPDATED)('LS43: %s：レシピ02（レシピ03 のアレンジ）を削除し、レシピ03 の子の数を 1→0 → 番号 [3]。先頭は変わらないが、レシピ03 が出ているので帯「更新があります。先頭から読み直す」が出る。一覧は 24 件', async (_n, s) => {
    const { api, me } = seedNew(25)
    makeChild(api, 2, 3)
    api.setChildCount(3, 1)
    const { ctx, gate } = await inFlightDelete(api, me, 2, SORTS[s].url)
    expectRead(api, s)
    await more(ctx)
    expect(titles(ctx)).toHaveLength(25)
    expect(hasBand(ctx, s), '先に：届く前は帯なし').toBe(false)
    api.setChildCount(3, 0)
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '先頭を取り直した').toBe(h + 1)
    expect(bandButtons(ctx, s)).toHaveLength(1)
    expect(titles(ctx)).toHaveLength(24)
    expect(titles(ctx)).not.toContain(name(2))
    // 出ているレシピ03 の印は、押すまで古い数のまま（帯で知らせる）
    expect(cardText(ctx, name(3))).toContain('アレンジ1件')
  })
  it.each(NEW_AND_UPDATED)('LS43（対）: %s：親のないレシピ（レシピ04）を削除したときは、番号がなく先頭も変わらないので帯は出ない（一覧は 24 件）', async (_n, s) => {
    const { api, me } = seedNew(25)
    const { ctx, gate } = await inFlightDelete(api, me, 4, SORTS[s].url)
    expectRead(api, s)
    await more(ctx)
    expect(titles(ctx)).toHaveLength(25)
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '先頭を取り直した').toBe(h + 1)
    expect(hasBand(ctx, s)).toBe(false)
    expect(titles(ctx)).toHaveLength(24)
  })
})

describe('LS44: 合図の番号：親が出ていない（新しい順・更新順。新 45・40 件読んだあと）', () => {
  it.each(NEW_AND_UPDATED)('LS44: %s：レシピ01（レシピ02 のアレンジ）を削除し、レシピ02 の子の数を 1→0 → 番号 [2]。レシピ02 は出ていないので帯は出ない。続きを読むと、レシピ02 は新しい数（印なし）で出る', async (_n, s) => {
    const { api, me } = seedNew(45)
    makeChild(api, 1, 2)
    api.setChildCount(2, 1)
    const { ctx, gate } = await inFlightDelete(api, me, 1, SORTS[s].url)
    expectRead(api, s)
    await more(ctx)
    expect(titles(ctx)).toEqual(numbered(45, 6))
    api.setChildCount(2, 0)
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '先頭を取り直した').toBe(h + 1)
    expect(hasBand(ctx, s), '「ない」の対は LS43').toBe(false)
    await more(ctx)
    expect(titles(ctx).slice(40)).toEqual([name(5), name(4), name(3), name(2)])
    expect(cardText(ctx, name(2)), '新しい数（印なし）').not.toContain('アレンジ')
  })
})

// ================================================================ LS45：古い返事との競り合い
describe('LS45: 古い返事との競り合い：合図の時点で続きを待っている（3 つの並び）', () => {
  it.each(NEW_AND_UPDATED)('LS45: %s：続き 1 回目を待たせたまま、レシピ01（レシピ10 のアレンジ）を削除し、レシピ10 の子の数を 1→0 → 番号 [10]。続きを届けると、その中にレシピ10 がいるので帯。待っていた続きは捨てずに付く（40 件）', async (_n, s) => {
    const { api, me } = seedNew(45)
    makeChild(api, 1, 10)
    api.setChildCount(10, 1)
    const { ctx, gate } = await inFlightDelete(api, me, 1, SORTS[s].url)
    expectRead(api, s)
    const gC = api.hold(isContOf(s))
    await ctx.press(MORE)
    expect(gC.pending, '続きを待たせている').toBe(1)
    api.setChildCount(10, 0)
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '合図で先頭を取り直した').toBe(h + 1)
    expect(hasBand(ctx, s), '続きの返事が来るまでは、レシピ10 は出ていない（先頭の 20 件だけ）').toBe(false)
    gC.release()
    await settle(8)
    expect(titles(ctx), '待っていた続きは捨てずに付く').toEqual(numbered(45, 6))
    expect(bandButtons(ctx, s), 'その中にレシピ10 がいるので帯').toHaveLength(1)
  })
  it.each(NEW_AND_UPDATED)('LS45（対）: %s：レシピ01 の親がレシピ02（2 回目の続きの中）なら、続きを届けても帯は出ない', async (_n, s) => {
    const { api, me } = seedNew(45)
    makeChild(api, 1, 2)
    api.setChildCount(2, 1)
    const { ctx, gate } = await inFlightDelete(api, me, 1, SORTS[s].url)
    expectRead(api, s)
    const gC = api.hold(isContOf(s))
    await ctx.press(MORE)
    expect(gC.pending).toBe(1)
    api.setChildCount(2, 0)
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '合図で先頭を取り直した').toBe(h + 1)
    gC.release()
    await settle(8)
    expect(titles(ctx), '続きは付いた').toEqual(numbered(45, 6))
    expect(hasBand(ctx, s)).toBe(false)
  })
  it('LS45: アレンジが多い順：番号があれば K14a で、続きの返事を待たずに帯が先に出ている。待っていた続きは捨てずに付く（40 件）', async () => {
    const { api, me } = seedA45()
    makeChild(api, 1, 10)
    api.setChildCount(10, 1)
    const { ctx, gate } = await inFlightDelete(api, me, 1, ARR.url)
    expectRead(api, 'arranged')
    const gC = api.hold(isContOf('arranged'))
    await ctx.press(MORE)
    expect(gC.pending, '続きを待たせている').toBe(1)
    expect(hasBand(ctx, 'arranged'), '先に：届く前は帯なし').toBe(false)
    api.setChildCount(10, 0)
    gate.release()
    await settle(8)
    expect(bandButtons(ctx, 'arranged'), '続きの返事より先に帯が出る').toHaveLength(1)
    gC.release()
    await settle(8)
    expect(titles(ctx)).toEqual(numbered(45, 6))
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
  })
})

// ================================================================ LS46：先頭だけ出しているときの番号つきの合図
describe('LS46: 先頭だけ出しているときの番号つきの合図（K12。3 つの並び）', () => {
  it.each(ALL_SORTS)('LS46: %s：先頭から読み直し（先頭の要求 1 本・目印なし）、番号のレシピが先頭にいれば新しい数の印で出る。帯は出ない', async (_n, s) => {
    const parent = s === 'arranged' ? 21 : 25 // 先頭 20 件の中にいる親
    const { api, me } = s === 'arranged' ? seedPattern(25) : seedNew(25)
    makeChild(api, 2, parent)
    const { ctx, gate } = await inFlightDelete(api, me, 2, SORTS[s].url)
    expectRead(api, s)
    expect(titles(ctx)).toHaveLength(20)
    expect(cardText(ctx, name(parent))).not.toContain('アレンジ1件')
    api.setChildCount(parent, 1)
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '先頭の要求 1 本').toBe(h + 1)
    const last = api.calls.filter(isHeadOf(s)).pop()!
    expect(last.query.before, '目印なし').toBeUndefined()
    expect(cardText(ctx, name(parent)), '新しい数の印').toContain('アレンジ1件')
    expect(hasBand(ctx, s)).toBe(false)
    expect(titles(ctx)).toHaveLength(20)
  })
})

// ================================================================ LS47：番号つきの listCheck
describe('LS47: 番号つきの listCheck（時間切れのあと。新しい順。新 45）', () => {
  /** レシピ01 の削除が 30 秒の時間切れ（サーバーは時間切れの 1 秒あとに済ませる）。先頭 20 件を出した状態まで */
  async function timedOutDelete(parentOfOne: number | null) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me } = seedNew(45)
    if (parentOfOne !== null) {
      makeChild(api, 1, parentOfOne)
      api.setChildCount(parentOfOne, 1)
    }
    const ctx = await mountAt('/recipes/1', { api, user: me })
    await ctx.press('削除する')
    api.hangUntilTimeout(isDeleteOf(1), { processAfterMs: 1000 })
    await ctx.press(frameDelete(ctx))
    await goTo(ctx, '/')
    expectRead(api, 'created')
    expect(titles(ctx)).toEqual(numbered(45, 26))
    return { api, ctx }
  }
  it('LS47: すぐの合図で先頭を読み直す（帯なし）。サーバーが済ませる前に「さらに読み込む」で続きを読む（レシピ10 は古い「アレンジ 1 件」）。サーバーが済んだあと（レシピ10 を 1→0）、5 秒の listCheck（番号 [10]）で、レシピ10 が出ているので帯が出る。15 秒の listCheck のあとも帯は 1 つ', async () => {
    const { api, ctx } = await timedOutDelete(10)
    const h = headCount(api, 'created')
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(headCount(api, 'created'), 'すぐの合図で先頭を読み直す').toBe(h + 1)
    expect(hasBand(ctx, 'created')).toBe(false)
    expect(api.recipes.some((r) => r.id === 1), 'サーバーはまだ削除していない').toBe(true)
    await more(ctx) // サーバーが済ませる前に続き（レシピ25〜06）を読む
    expect(titles(ctx)).toEqual(numbered(45, 6))
    await vi.advanceTimersByTimeAsync(1_000) // サーバーが削除を済ませる
    expect(api.recipes.some((r) => r.id === 1)).toBe(false)
    api.setChildCount(10, 0)
    expect(hasBand(ctx, 'created')).toBe(false)
    const h2 = headCount(api, 'created')
    await vi.advanceTimersByTimeAsync(4_000) // 時間切れから 5 秒
    await settle(8)
    expect(headCount(api, 'created'), '5 秒の listCheck').toBe(h2 + 1)
    expect(bandButtons(ctx, 'created'), 'レシピ10 が出ているので帯').toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10_000) // 時間切れから 15 秒
    await settle(8)
    expect(headCount(api, 'created'), '15 秒の listCheck').toBe(h2 + 2)
    expect(bandButtons(ctx, 'created'), '帯は 1 つ').toHaveLength(1)
    // サーバーが済ませる前に読んだ、レシピ10 の古い数（「アレンジ 1 件」）のまま（帯で知らせる）
    expect(cardText(ctx, name(10)), '古い数').toContain('アレンジ1件')
  })
  it('LS47（対）: 親のないレシピ（番号なし）の削除なら、5 秒・15 秒の listCheck のあとも、先頭は変わらないので帯は出ない', async () => {
    const { api, ctx } = await timedOutDelete(null)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    await more(ctx)
    expect(titles(ctx)).toEqual(numbered(45, 6))
    await vi.advanceTimersByTimeAsync(1_000)
    const h2 = headCount(api, 'created')
    await vi.advanceTimersByTimeAsync(4_000)
    await settle(8)
    expect(headCount(api, 'created'), '5 秒の listCheck を送った').toBe(h2 + 1)
    await vi.advanceTimersByTimeAsync(10_000)
    await settle(8)
    expect(headCount(api, 'created'), '15 秒の listCheck を送った').toBe(h2 + 2)
    expect(hasBand(ctx, 'created')).toBe(false)
  })
})

// ================================================================ LS48：番号が続けて 2 回来る
describe('LS48: 番号が続けて 2 回来ても取りこぼさない（3 つの並び。新 45・ア 45）', () => {
  /** 2 つの削除（レシピ A・B。親はそれぞれ pa・pb）を送っている間に一覧へ移り、40 件まで読んだ状態 */
  async function twoDeletes(s: SortKey, a: [number, number], b: [number, number]) {
    const { api, me } = s === 'arranged' ? seedA45() : seedNew(45)
    for (const [child, parent] of [a, b]) {
      makeChild(api, child, parent)
      api.setChildCount(parent, 1)
    }
    const { ctx, gates } = await inFlightDeletes(api, me, [a[0], b[0]], SORTS[s].url)
    expectRead(api, s)
    await more(ctx)
    expect(titles(ctx)).toHaveLength(40)
    api.setChildCount(a[1], 0)
    api.setChildCount(b[1], 0)
    return { api, ctx, gates }
  }
  // テスト名の 2 つめの %s は「どちらの番号だけが出ているか」（並びの名前は 1 つめ）。並びの鍵は 3 つめ
  type Case = [string, string, SortKey, [number, number], [number, number]]
  const cases: Case[] = ALL_SORTS.flatMap(([n, s]): Case[] => [
    [n, '出ている親が 2 回目の番号だけ', s, [1, 2], [3, 10]],
    [n, '出ている親が 1 回目の番号だけ', s, [3, 10], [1, 2]],
  ])
  it.each(cases)(
    'LS48: %s：2 つの削除の返事を続けて届ける（合図が 2 回）。%s（親 2 は出ていない・親 10 は出ている）でも帯が出る',
    async (_n, _which, s, a, b) => {
      const { api, ctx, gates } = await twoDeletes(s, a, b)
      const h = headCount(api, s)
      gates[0].release()
      gates[1].release()
      await settle(10)
      // 2 回の合図が、一覧の 1 回の受け取りにまとまった（先頭の取り直しが 1 本だけ増える）ことを確かめる。
      // まとまっていないと、「最後の 1 件しか見ない」作りでも、合図ごとに見て帯が出てしまい、取りこぼしを確かめられない（2026-11-19 に足した）
      expect(headCount(api, s), '2 回の合図は 1 回の受け取りにまとまった（取り直しは 1 本）').toBe(h + 1)
      expect(bandButtons(ctx, s)).toHaveLength(1)
      expect(titles(ctx)).toHaveLength(40)
    },
  )
  it.each(NEW_AND_UPDATED)('LS48（対）: %s：2 回とも、出ていない親（2 と 4）の番号なら、帯は出ない', async (_n, s) => {
    const { api, ctx, gates } = await twoDeletes(s, [1, 2], [3, 4])
    // 親 2・4 は出ていない（40 件は 45〜6）
    expect(titles(ctx)).not.toContain(name(2))
    expect(titles(ctx)).not.toContain(name(4))
    const h = headCount(api, s)
    gates[0].release()
    gates[1].release()
    await settle(10)
    expect(headCount(api, s), '合図ごとに先頭を取り直した').toBeGreaterThan(h)
    expect(hasBand(ctx, s)).toBe(false)
    expect(titles(ctx)).toHaveLength(40)
  })
})

// ================================================================ LS49：合図が来ない変化
describe('LS49: 合図が来ない変化（既知の限界の確かめ。3 つの並び）', () => {
  it.each(ALL_SORTS)('LS49: %s：偽のサーバーの裏で出ているレシピの childCount を変える → 一覧の要求は 0 本のまま・帯なし・印は古いまま。チップで並びを切りかえて戻すと、新しい数で出る', async (_n, s) => {
    vi.useFakeTimers() // 定期的に見に行く作りなら、ここで捕まえられる（F20 と同じ作り）
    const { api } = s === 'arranged' ? seedPattern(25) : seedNew(25)
    if (s !== 'arranged') api.setChildCount(24, 5)
    const ctx = await mountAt(SORTS[s].url, { api })
    expectRead(api, s)
    expect(cardText(ctx, name(24))).toContain('アレンジ5件')
    const n = api.calls.filter((c) => c.method === 'GET' && c.path === '/api/recipes').length
    api.setChildCount(24, 9) // 別のタブ・別の人の代わり
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    await settle(6)
    expect(api.calls.filter((c) => c.method === 'GET' && c.path === '/api/recipes').length, '一覧の要求は 0 本のまま').toBe(n)
    expect(hasBand(ctx, s)).toBe(false)
    expect(cardText(ctx, name(24)), '印は古いまま').toContain('アレンジ5件')
    vi.useRealTimers()
    const other = s === 'created' ? SORTS.updated.chip : SORTS.created.chip
    await ctx.press(other)
    await ctx.press(SORTS[s].chip)
    await settle(4)
    expect(cardText(ctx, name(24)), '切りかえて戻すと新しい数').toContain('アレンジ9件')
  })
})

// ================================================================ LS50：帯の寿命
describe('LS50: 番号で出た帯は、あとの取り直しが「同じ」でも消えない（3 つの並び）', () => {
  it.each(ALL_SORTS)('LS50: %s：番号で帯が出たあと、先頭が変わっていない取り直し（もう 1 つの削除の合図・「さらに読み込む」）が届いても、帯は 1 つのまま残る', async (_n, s) => {
    const { api, me } = s === 'arranged' ? seedA45() : seedNew(45)
    // 番号つきの削除（レシピ01。親は 10＝出ている）と、番号なしの削除（レシピ04。親なし）を、続けて送っている
    makeChild(api, 1, 10)
    api.setChildCount(10, 1)
    const { ctx, gates } = await inFlightDeletes(api, me, [1, 4], SORTS[s].url)
    expectRead(api, s)
    await more(ctx)
    expect(titles(ctx)).toHaveLength(40)
    expect(hasBand(ctx, s), '先に：届く前は帯なし').toBe(false)
    api.setChildCount(10, 0)
    gates[0].release()
    await settle(8)
    expect(bandButtons(ctx, s), '番号で帯が出た').toHaveLength(1)
    const h = headCount(api, s)
    gates[1].release() // 番号なしの合図：先頭を取り直すが、先頭は変わっていない
    await settle(8)
    expect(headCount(api, s), '先頭を取り直した').toBe(h + 1)
    expect(bandButtons(ctx, s), '同じでも帯は消えない').toHaveLength(1)
    const h2 = headCount(api, s)
    await more(ctx) // 「さらに読み込む」の取り直し（新しい順は取り直さない）
    expect(titles(ctx).length).toBeGreaterThan(40)
    if (s !== 'created') expect(headCount(api, s), '更新順・アレンジが多い順は取り直す').toBe(h2 + 1)
    expect(bandButtons(ctx, s), '「さらに読み込む」のあとも 1 つのまま').toHaveLength(1)
  })
})
