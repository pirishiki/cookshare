// 3-4 の画面：「♡ お気に入り」の付ける・外すの全マスの表（SC114・SC116。全マスの本体は docs/screen-design-social.md の 1 節「♡ を付ける・外すの全マスの表」）。
// 雛形は mine-toggle-matrix.test.ts（作りたい・定番）。ちがいは、状況に A→B→A（送っている間に離れて戻る）を足したことと、204 のあとの数の読み直し。
// 軸の直積 → 設計書の表と 1 つずつ突き合わせ → 各マスを行の表のちょうど 1 行に当てる → ありえない行は理由つきで実行しない → 残りを画面で実行する。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { settle, click, isDisabled, squash } from './testing/harness'
import { FAVORITE_LIMIT_DETAIL, MSG, isFavoriteChange, isDetailGet } from './testing/fakeApi'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { describeNeverProofs } from './testing/neverProofs'
import { alertText, switchUser, urlOf, BAD_VALUES, UNSURE_WORD } from './testing/mineScenes'
import {
  openFavorite, needFavBtn, isFavPressed, favCountText, countText, shownFavMessages, favRequests, TITLE_R1, type FavInit,
} from './testing/favoriteScenes'
import { FAVORITE_RECIPE_GONE, favoriteUnsure, favoriteLeftMessage } from './socialText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-social.md`, 'utf8')
const sec1 = sectionOf(doc, '## 1. ')

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const AXES = {
  最初の状態: ['off', 'on', 'bad', 'nokey'],
  出来事: ['put', 'delete'],
  結果: ['204', 'unsure', '429', '404', '401r', '401n'],
  状況: ['here', 'left', 'changed', 'back', 'login'],
} as const
const DOC_HEAD: Record<keyof typeof AXES, readonly string[]> = {
  最初の状態: ['押していない', '押している', '形が外れた値', 'キーなし'],
  出来事: ['付ける', '外す'],
  結果: ['204', '結果が分からない', '429', '404', '401（取り直せる）', '401（取り直せない）'],
  状況: ['この画面にいる同じ人', '離れた', '人が変わった', 'A→B→A', '同じ画面のまま別の人がログイン'],
}

const PLAY = ['here', 'left', 'changed', 'back']
const ROWS: Row[] = [
  {
    name: 'ありえない：同じ画面のまま別の人がログイン',
    m: { 状況: ['login'] },
    impossible: '製品にない道：ログインはログイン画面（別のルート）で行うので、部品が外れる＝「離れた」。同じ画面のままログインする道はない（時点：送っている間でも返事のあとでも、同じ画面のままではログインできない）（確かめ：「押すとログイン画面へ（要求も読み直しも送らない）」・「別の人なら、引き継がずログイン画面へ」）',
  },
  {
    name: 'ありえない：押している（on）のに付ける',
    m: { 状況: PLAY, 出来事: ['put'], 最初の状態: ['on'] },
    impossible: '定義上ない：押している（aria-pressed が真）ボタンを押すと、外す側（DELETE）を送る。出来事（付ける・外す）は最初の状態で決まる（時点：最初の状態は押した時点の状態。状況は返事が届く時点のことで、この組み合わせには関わらない）',
  },
  {
    name: 'ありえない：押していない（off・bad・nokey）のに外す',
    m: { 状況: PLAY, 出来事: ['delete'], 最初の状態: ['off', 'bad', 'nokey'] },
    impossible: '定義上ない：形が外れた値・キーなしは「押していない」扱いなので、押すと付ける側（PUT）を送る。出来事は最初の状態で決まる（時点：最初の状態は押した時点の状態。状況は返事が届く時点のことで、この組み合わせには関わらない）',
  },
  {
    name: 'ありえない：外すの 429',
    m: { 状況: PLAY, 出来事: ['delete'], 最初の状態: ['on'], 結果: ['429'] },
    impossible: '返らない：外す道は上限で断らない（api-design-stage3.md の 5 節。偽のサーバーの changeMine の DELETE もいつも 204＝fakeApi-social.test.ts）（時点：外すの返事は、届く時点の状況によらず、上限で断る形にならない）',
    never: { road: 'DELETE /api/recipes/{id}/favorite', status: [429] },
  },
  ...AXES.結果.map((r): Row => ({ name: `付ける×${r}`, m: { 状況: PLAY, 出来事: ['put'], 最初の状態: ['off', 'bad', 'nokey'], 結果: [r] } })),
  ...AXES.結果.filter((r) => r !== '429').map((r): Row => ({ name: `外す×${r}`, m: { 状況: PLAY, 出来事: ['delete'], 最初の状態: ['on'], 結果: [r] } })),
]
const label = (c: Cell) => `${c.出来事}×${c.結果}×${c.状況}×${c.最初の状態}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況'], untimed: ['最初の状態', '出来事', '結果'] }) // 状況＝付け外しの返事が届く時点の状況
const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const realCells = cells.filter((c) => !impossible.has(label(c)))
// 「返らない」の主張は、本物のサーバーの一覧（backend/testdata/road_statuses.json）と突き合わせる（条件なしなので、偽のサーバーで流す分はない）
describeNeverProofs('お気に入りの全マスの表', ROWS, {})
const runs =realCells.flatMap((c) =>
  c.最初の状態 === 'bad' ? BAD_VALUES.map((v) => ({ name: `${label(c)}（${JSON.stringify(v)}）`, c, v })) : [{ name: label(c), c, v: undefined as unknown }],
)

describe('♡ の全マスの表：軸と行', () => {
  it('設計書の軸の表（4 つの軸）と、ここの軸の値が、1 つずつ同じ', () => {
    const axes = matrixAxesAfter(sec1, '♡ を付ける・外すの全マスの表')
    expect(Object.keys(axes), '軸の名前と並び').toEqual(Object.keys(AXES))
    for (const axis of Object.keys(AXES) as (keyof typeof AXES)[]) {
      expect(axes[axis], `軸「${axis}」の値の数`).toHaveLength(AXES[axis].length)
      axes[axis].forEach((v, i) => expect(v.startsWith(DOC_HEAD[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」`).toBe(true))
    }
    expect(axes.最初の状態[2]).toContain('null・文字・数・配列')
  })

  it('240 マス。どのマスもちょうど 1 行に当たる。ありえない 148・確かめる 92・実行 164 回（ちょうど）', () => {
    expect(cells).toHaveLength(4 * 2 * 6 * 5)
    expect(result.unmatched.map(label), '表にないマス').toEqual([])
    expect(result.multi.map((m) => label(m.cell)), '2 行に当たるマス').toEqual([])
    expect(result.unusedRows, '使われない行').toEqual([])
    // ありえない：login 48 ＋ 押している×付ける 24 ＋ 押していない×外す 72 ＋ 外す×429 4 ＝ 148
    expect(result.byRow.get('ありえない：同じ画面のまま別の人がログイン')).toHaveLength(48)
    expect(result.byRow.get('ありえない：押している（on）のに付ける')).toHaveLength(24)
    expect(result.byRow.get('ありえない：押していない（off・bad・nokey）のに外す')).toHaveLength(72)
    expect(result.byRow.get('ありえない：外すの 429')).toHaveLength(4)
    expect(impossible.size).toBe(148)
    // 確かめる：付ける 3 最初の状態 × 6 結果 × 4 状況 ＝ 72 ＋ 外す 5 結果 × 4 状況 ＝ 20 ＝ 92。形が外れた値の 24 マスは 4 つの値ずつ：92 − 24 + 96 ＝ 164
    expect(realCells).toHaveLength(92)
    expect(runs).toHaveLength(164)
  })
})

async function assertCell(c: Cell, bad: unknown) {
  const putting = c.出来事 === 'put'
  const init = c.最初の状態 as FavInit
  const startedOn = init === 'on'
  const w = await openFavorite({ init, bad, ownerHas: !putting })
  const { api, ctx, me, owner, r1, r2 } = w
  const before = api.favoritesOf(r1)
  expect(isFavPressed(ctx), `前提：最初の状態（${init}）`).toBe(startedOn)
  expect(favCountText(ctx), '前提：開いたときの数').toBe(countText(before))
  if (c.結果 === '401n') api.revokeAllSessions()

  const gate = api.hold(isFavoriteChange())
  api.clearCalls()
  click(needFavBtn(ctx))
  await settle(4)
  expect(gate.pending, '要求が本当に止まっている').toBe(1)
  expect(gate.requests[0].method).toBe(putting ? 'PUT' : 'DELETE')
  expect(gate.requests[0].path).toBe(`/api/recipes/${r1.id}/favorite`)
  expect(isFavPressed(ctx), '押した瞬間に次の状態').toBe(putting)
  expect(isDisabled(needFavBtn(ctx)), '送っている間は押せない').toBe(true)
  expect(favCountText(ctx), '押しただけでは数を足し引きしない').toBe(countText(before))

  if (c.状況 === 'left' || c.状況 === 'back') {
    await ctx.router.push(urlOf(r2))
    await settle(6)
  } else if (c.状況 === 'changed') {
    await switchUser(ctx, owner, urlOf(r1))
    await settle(6)
  }
  if (c.状況 === 'back') {
    await ctx.router.push(urlOf(r1))
    await settle(6)
    // 401（取り直せない）は、押す前に札を全部無効にしてある。戻った詳細の読み込みで札切れになり、ログアウトの状態で戻るので、
    // 「同じ人の送っている最中」ではない（押すとログイン画面へ。下で、2 本目を送らないことだけを確かめる）
    if (c.結果 !== '401n') expect(isDisabled(needFavBtn(ctx)), '戻った画面も、送っている間は押せない').toBe(true)
  }
  switch (c.結果) {
    case 'unsure':
      gate.fail()
      break
    case '429':
      gate.respond(429, { code: 'collection_limit', detail: FAVORITE_LIMIT_DETAIL })
      break
    case '404':
      gate.respond(404, { code: 'not_found', detail: MSG.notFound })
      break
    case '401r':
    case '401n':
      gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
      break
    case '204':
      if (c.状況 === 'changed') gate.respond(204)
      else gate.release()
      break
  }
  await settle(10)

  const requests = favRequests(api)
  const nowOn = api.mineHas('favorite', me, r1)
  const succeeded = c.結果 === '204' || c.結果 === '401r'
  const serverAfter = succeeded ? putting : startedOn
  const afterCount = api.favoritesOf(r1)

  if (c.状況 === 'changed') {
    expect(requests, '新しい人の札で送り直さない').toBe(1)
    expect(api.mineHas('favorite', owner, r1), '新しい人の ♡ は変わらない').toBe(!putting)
    expect(shownFavMessages(ctx), '前の人の一言を出さない').toEqual([])
    expect(alertText(ctx)).toBe('')
    expect(isFavPressed(ctx), '新しい人の状態のまま').toBe(!putting)
    return
  }
  if (c.状況 === 'left') {
    expect(ctx.pathname()).toBe(`/recipes/${r2.id}`)
    expect(isFavPressed(ctx), '移った先の ♡ は押していない').toBe(false)
    expect(api.mineHas('favorite', me, r2)).toBe(false)
    const want = c.結果 === 'unsure' ? [favoriteLeftMessage('unsure', TITLE_R1)] : c.結果 === '404' ? [favoriteLeftMessage('gone', TITLE_R1)] : c.結果 === '429' ? [FAVORITE_LIMIT_DETAIL] : []
    expect(shownFavMessages(ctx), `離れた先の一言（${c.結果}）`).toEqual(want)
    expect(requests).toBe(c.結果 === '401r' ? 2 : 1)
    expect(nowOn).toBe(serverAfter)
    expect(api.callsTo(isDetailGet(r1.id)).length, '離れたあとは、前のレシピの数を読み直さない').toBe(0)
    return
  }
  if (c.状況 === 'back') {
    expect(ctx.pathname()).toBe(`/recipes/${r1.id}`)
    expect(requests, '戻った画面から 2 本目を送らない').toBe(c.結果 === '401r' ? 2 : 1)
    expect(nowOn).toBe(serverAfter)
    if (c.結果 === '401n') {
      expect(isFavPressed(ctx), 'ログアウトの状態の画面は「押していない」').toBe(false)
      expect(shownFavMessages(ctx), '前の操作の一言を出さない').toEqual([])
      return
    }
    // 戻った画面の状態：結果が分かったとき（204・404）は結果に、分からない・失敗のときは戻った詳細の中身（送る前のサーバー）のまま
    const shown = c.結果 === '404' ? false : succeeded ? putting : startedOn && init === 'on'
    expect(isFavPressed(ctx), `戻った画面の状態（${c.結果}）`).toBe(shown)
    expect(isDisabled(needFavBtn(ctx)), '返事のあとは押せる').toBe(false)
    if (succeeded) expect(favCountText(ctx), '結果のあとの数（読み直した数）').toBe(countText(afterCount))
    return
  }
  // ここから：この画面にいる同じ人
  if (c.結果 === '401n') {
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(`/recipes/${r1.id}`)
    expect(requests).toBe(1)
    expect(nowOn).toBe(startedOn)
    return
  }
  expect(ctx.pathname()).toBe(`/recipes/${r1.id}`)
  expect(requests).toBe(c.結果 === '401r' ? 2 : 1)
  expect(nowOn).toBe(serverAfter)
  const btn = needFavBtn(ctx)
  switch (c.結果) {
    case '204':
    case '401r':
      expect(isFavPressed(ctx), '204 で確定').toBe(putting)
      expect(isDisabled(btn)).toBe(false)
      expect(alertText(ctx)).toBe('')
      expect(favCountText(ctx), '204 のあと、読み直した数（ほかの人の分も入る）').toBe(countText(afterCount))
      expect(api.callsTo(isDetailGet(r1.id)).length, '読み直しはちょうど 1 回').toBe(1)
      break
    case 'unsure':
      expect(isFavPressed(ctx), '押す前の状態に戻す').toBe(startedOn)
      expect(isDisabled(btn)).toBe(false)
      expect(shownFavMessages(ctx)).toEqual([favoriteUnsure(putting)])
      expect(alertText(ctx)).not.toContain('できませんでした')
      expect(favCountText(ctx), '数は変えない').toBe(countText(before))
      break
    case '429':
      expect(isFavPressed(ctx)).toBe(startedOn)
      expect(alertText(ctx)).toContain(squash(FAVORITE_LIMIT_DETAIL))
      expect(alertText(ctx)).not.toContain(UNSURE_WORD)
      expect(favCountText(ctx)).toBe(countText(before))
      break
    case '404':
      expect(isFavPressed(ctx), '付いていないに落ち着く').toBe(false)
      expect(alertText(ctx)).toContain(FAVORITE_RECIPE_GONE)
      expect(alertText(ctx)).not.toContain(UNSURE_WORD)
      break
  }
}

describe('♡ の全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(runs.map((r) => [r.name, r] as const))('%s', async (_name, r) => {
    await assertCell(r.c, r.v)
  })
})
