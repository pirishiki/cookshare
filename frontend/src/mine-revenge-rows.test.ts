// 第 3 段階 3-3 の ②-2（画面）：マイ記録（`/me`）の「リベンジ待ち」「物語」の入口・タブ・行の表示。SC106（入口・4 タブ・既定）・SC107（リベンジ待ちの行）・SC110（物語の行）。
// 決まりの本体は docs/screen-design-stage3.md の 2.3 節「タブ（4 つにする）」「リベンジ待ちの 1 行」「物語の 1 行」と、2.2 節（同じ部品・同じ決まり）。
// 全マスの表は mine-revenge-matrix.test.ts（一覧の読み込み）・mine-dismiss-matrix.test.ts（もう気にしない・戻す）。ここは、行の表示と端の場合（canRevenge が偽・diffRecipeId が null・R が消えた・0 件・同じ番号が 2 回・知らない ?tab=）。
// 名前と探し方の一覧（実装が守る）は src/testing/mineScenes.ts の「②-2」の節。実装がまだ無い間は、全部落ちる（落ちるテストを先に）。待つのは時間でなく合図で。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled, squash, localDate } from './testing/harness'
import { json, type FakeCook, type FakeRecipe } from './testing/fakeApi'
import { UNCERTAIN_KINDS } from './testing/cooksScenes'
import {
  mineWorld, openMe, ALL_ME_TABS, tabBtn, tabButtons, selectedTabs, mePanel, panelHas, meRows, everyMeTrace, needMeRow, rowText, needRemoveBtn, needRevengeCtl, describedBy, needTitle,
  storyDiffLink, seedTabList, isTabMoreRead, isTabGet, reloadBtn, moreBtn, needMore, retryBtns, byTestId, urlOf, tabReads, type MineTab,
} from './testing/mineScenes'
import { REASON_NAMES, lastLine } from './cookText'
import {
  MINE_DELETED_RECIPE, MINE_REVENGE_DISABLED_WHY, MINE_STORY_DIFF, MINE_STORY_DIFF_GONE, MINE_DISMISS, MINE_RETRY, mineEmpty, mineLoadFail, mineTabName, mineRevengeDate, mineRevengeNote,
  mineStoryFail, mineStorySuccess,
} from './mineText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const names = (codes: string[]) => lastLine(codes.map((c) => REASON_NAMES[c as keyof typeof REASON_NAMES]))
const dateOf = (c: FakeCook) => localDate(c.createdAt)

/** リベンジ待ちの世界：me の失敗の記録を、レシピごとに 1 件ずつ */
function waitingWorld() {
  const w = mineWorld()
  const recipe: FakeRecipe = w.api.seedRecipe({ author: w.owner, title: '肉じゃが' })
  return { w, recipe }
}

// ====================================================================== SC106：入口・4 タブ・既定
describe('SC106 入口：?tab= なし・知らない値は「リベンジ待ち」で開く。4 つのタブが左から リベンジ待ち・自分の定番・作りたい・物語', () => {
  it('?tab= なしで開く：リベンジ待ちが選ばれ、そのタブの一覧だけを読む（自分の定番・作りたい・物語は、見せるまで読まない）', async () => {
    const w = mineWorld()
    seedTabList(w, 'revenge', 2)
    seedTabList(w, 'staples', 3)
    const ctx = await openMe(w)
    expect(ctx.pathname()).toBe('/me')
    expect(selectedTabs(ctx)).toEqual(['revenge'])
    expect(meRows(ctx, 'revenge')).toHaveLength(2)
    expect(w.api.revengeGets(), 'リベンジ待ちを 1 回読む').toHaveLength(1)
    expect(w.api.storiesGets(), '物語は読まない').toHaveLength(0)
    expect(w.api.mineGets('staple'), '自分の定番は読まない').toHaveLength(0)
    expect(w.api.mineGets('want'), '作りたいは読まない').toHaveLength(0)
    expect(meRows(ctx, 'staples'), '見えないタブの行は見えない').toEqual([])
  })

  it('タブは tablist の中の <button role="tab"> が 4 つ（左から リベンジ待ち・自分の定番・作りたい・物語）。aria-selected は "true"／"false" をいつも置き、ちょうど 1 つが "true"。見えている tabpanel はちょうど 1 つ', async () => {
    const w = mineWorld()
    const ctx = await openMe(w)
    const tabs = tabButtons(ctx)
    expect(tabs.map((e) => squash(e.textContent ?? ''))).toEqual(['リベンジ待ち', '自分の定番', '作りたい', '物語'].map(squash))
    expect(tabs.every((e) => e.tagName === 'BUTTON')).toBe(true)
    expect(tabs.map((e) => e.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false'])
    expect(mePanel(ctx), '見えている tabpanel がちょうど 1 つ（ちがえば例外）').not.toBeNull()
    expect(ALL_ME_TABS.map((t) => mineTabName(t))).toEqual(['リベンジ待ち', '自分の定番', '作りたい', '物語'])
  })

  it.each([
    ['?tab=（空）', '/me?tab='],
    ['大文字 Revenge', '/me?tab=Revenge'],
    ['大文字 STORIES', '/me?tab=STORIES'],
    ['単数形 story', '/me?tab=story'],
    ['知らない値 foo', '/me?tab=foo'],
    ['前後に空白 %20stories', '/me?tab=%20stories'],
    ['配列（tab が 2 回。先頭は stories）', '/me?tab=stories&tab=wants'],
    ['別のキー tab[]', '/me?tab[]=stories'],
  ] as const)('知らない値は「リベンジ待ち」で開く：%s。エラーの画面にしない', async (_name, url) => {
    const w = mineWorld()
    seedTabList(w, 'revenge', 2)
    seedTabList(w, 'stories', 3)
    const ctx = await mountAt(url, { api: w.api, user: w.me })
    expect(ctx.pathname(), 'エラーの画面にせず、/me のまま').toBe('/me')
    expect(selectedTabs(ctx)).toEqual(['revenge'])
    expect(meRows(ctx, 'revenge')).toHaveLength(2)
    expect(w.api.storiesGets(), '物語は読まない').toHaveLength(0)
  })

  it.each([
    ['revenge', 2],
    ['staples', 3],
    ['wants', 1],
    ['stories', 4],
  ] as const)('?tab=%s は、そのタブで開く（行 %i 件）。そのタブの一覧だけを 1 回読む', async (tab, n) => {
    const w = mineWorld()
    for (const [t, k] of [['revenge', 2], ['staples', 3], ['wants', 1], ['stories', 4]] as const) seedTabList(w, t, k)
    const ctx = await openMe(w, tab)
    expect(selectedTabs(ctx)).toEqual([tab])
    expect(meRows(ctx, tab)).toHaveLength(n)
    const total = ALL_ME_TABS.reduce((s, t) => s + tabReads(w.api, t).length, 0)
    expect(total, '読んだのは、見えているタブの一覧 1 回だけ').toBe(1)
    expect(tabReads(w.api, tab)).toHaveLength(1)
  })

  it('ログインなしは、ログイン画面へ（戻る先は同じ /me・/me?tab=stories）。ログイン前に一覧を読まない。ログインしたら、そのタブで開く', async () => {
    for (const [url, tab] of [['/me', 'revenge'], ['/me?tab=stories', 'stories']] as const) {
      const w = mineWorld()
      seedTabList(w, tab, 2)
      const ctx = await mountAt(url, { api: w.api })
      expect(ctx.pathname()).toBe('/login')
      expect(ctx.query().redirect, '戻る先は同じ URL（?tab= つき）').toBe(url)
      expect(w.api.revengeGets().length + w.api.storiesGets().length, 'ログイン前に一覧を読まない').toBe(0)
      await ctx.logIn(w.me)
      await settle(8)
      expect(ctx.path()).toBe(url)
      expect(selectedTabs(ctx)).toEqual([tab])
      expect(meRows(ctx, tab)).toHaveLength(2)
    }
  })

  it('タブを押すと、そのタブになる（?tab= を置きかえ・aria-selected・見えるパネル）。見せたとき初めて、そのタブの一覧を読む。戻るボタン 1 回で、タブを往復せず /me を出る', async () => {
    const w = mineWorld()
    const rev = seedTabList(w, 'revenge', 2)
    const sto = seedTabList(w, 'stories', 3)
    const ctx = await openMe(w)
    click(tabBtn(ctx, 'stories'))
    await settle(8)
    expect(selectedTabs(ctx)).toEqual(['stories'])
    expect(ctx.query().tab).toBe('stories')
    expect(meRows(ctx, 'stories')).toEqual(sto.ids)
    expect(meRows(ctx, 'revenge'), 'リベンジ待ちの行は見えない').toEqual([])
    expect(w.api.storiesGets(), '見せたとき、物語の一覧を読む').toHaveLength(1)
    click(tabBtn(ctx, 'revenge'))
    await settle(8)
    expect(ctx.query().tab, '既定のタブへ替えても、?tab= を置く').toBe('revenge')
    expect(meRows(ctx, 'revenge')).toEqual(rev.ids)
    expect(w.api.storiesGets(), '物語を、もう一度は読まない（タブごとに状態を持つ）').toHaveLength(1)
    ctx.router.back()
    await settle(8)
    expect(ctx.pathname(), '戻るボタン 1 回で、タブを往復せず /me を出る').not.toBe('/me')
  })
})

// ====================================================================== SC107：リベンジ待ちの行
describe('SC107 リベンジ待ちの行（普通）：題（詳細へのリンク）・「{日付} の記録」・前回の一言・前回のメモ・「🔁 リベンジ版を作る」・「もう気にしない」', () => {
  it('普通の行：題は詳細へのリンク・日付は端末の日付・前回は理由の名前を「・」でつなぐ・メモがあれば「前回のメモ：…」。「🔁」は /recipes/new?parent=<レシピ>&revenge=<記録> へのリンク。「もう気にしない」は押せる', async () => {
    const { w, recipe } = waitingWorld()
    const cook = w.api.seedCook({ user: w.me, recipe, result: 'fail', reasons: ['moisture', 'heat'], note: '水っぽかった' })
    const ctx = await openMe(w)
    expect(meRows(ctx, 'revenge')).toEqual([cook.id])
    const row = needMeRow(ctx, 'revenge', cook.id)
    const title = needTitle(ctx, 'revenge', cook.id)
    expect(title.textContent).toBe('肉じゃが')
    expect(ctx.hrefOf(title), '題は詳細へのリンクの中').toBe(urlOf(recipe))
    const text = rowText(ctx, 'revenge', cook.id)
    expect(text).toContain(squash(mineRevengeDate(dateOf(cook))))
    expect(text).toContain(squash(names(['moisture', 'heat'])))
    expect(text).toContain(squash('前回は水分・火加減が気になりました'))
    expect(text).toContain(squash(mineRevengeNote('水っぽかった')))
    const ctl = needRevengeCtl(ctx, cook.id)
    expect(ctl.tagName, '押せるときはリンク').toBe('A')
    expect(ctx.hrefOf(ctl)).toBe(`/recipes/new?parent=${recipe.id}&revenge=${cook.id}`)
    expect(row.contains(ctl)).toBe(true)
    expect(describedBy(ctx, ctl), '押せるときは、押せない理由を出さない').toBeNull()
    expect(text).not.toContain(squash(MINE_REVENGE_DISABLED_WHY))
    const dismiss = needRemoveBtn(ctx, 'revenge', cook.id)
    expect(dismiss.tagName).toBe('BUTTON')
    expect(isDisabled(dismiss)).toBe(false)
    expect(squash(dismiss.textContent ?? '')).toBe(squash(MINE_DISMISS))
    // 催促・数の強調・期限の表示はしない
    for (const w2 of ['期限', '日以内', 'あと', '催促', 'まだ作っていません']) expect(text, w2).not.toContain(w2)
  })

  it('メモがない行は「前回のメモ」を出さない（対）。理由が 0 件の行は「前回は…」を出さない（（決め）詳細の画面と同じ）', async () => {
    const { w, recipe } = waitingWorld()
    const withNote = w.api.seedCook({ user: w.me, recipe: w.api.seedRecipe({ author: w.owner, title: 'A' }), result: 'fail', reasons: ['taste'], note: 'メモあり' })
    const bare = w.api.seedCook({ user: w.me, recipe, result: 'fail', reasons: [] })
    const ctx = await openMe(w)
    expect(rowText(ctx, 'revenge', withNote.id)).toContain(squash(mineRevengeNote('メモあり')))
    expect(rowText(ctx, 'revenge', bare.id)).not.toContain('前回のメモ')
    expect(rowText(ctx, 'revenge', bare.id)).not.toContain('前回は')
    expect(rowText(ctx, 'revenge', withNote.id)).not.toContain('前回のメモ：メモあり前回のメモ')
  })

  it('ユーザーが書いた文（題・メモ）は、改行を残し、長い英数字は折り返す。HTML のような題・メモは字として出す', async () => {
    const w = mineWorld()
    const long = `${'a'.repeat(200)}<b>太字</b>`
    const recipe = w.api.seedRecipe({ author: w.owner, title: long })
    const cook = w.api.seedCook({ user: w.me, recipe, result: 'fail', reasons: ['taste'], note: `${'b'.repeat(200)}\n<i>斜体</i>` })
    const ctx = await openMe(w)
    const title = needTitle(ctx, 'revenge', cook.id)
    expect(title.textContent).toBe(long)
    expect(title.querySelector('b'), 'HTML として解釈しない').toBeNull()
    expect(getComputedStyle(title).whiteSpace).toBe('pre-wrap')
    expect(getComputedStyle(title).overflowWrap).toBe('anywhere')
    const memo = byTestId(ctx, `mine-memo-revenge-${cook.id}`)
    expect(memo, 'メモの要素（mine-memo-revenge-{記録の番号}）がある').not.toBeNull()
    expect(memo!.textContent).toContain(`${'b'.repeat(200)}\n<i>斜体</i>`)
    expect(memo!.querySelector('i'), 'HTML として解釈しない').toBeNull()
    expect(getComputedStyle(memo!).whiteSpace).toBe('pre-wrap')
    expect(getComputedStyle(memo!).overflowWrap).toBe('anywhere')
  })

  it('同じレシピの失敗は、最新の 1 件だけが 1 行（サーバーの決め）。画面は返された行をそのまま出す。並びは記録の新しい順。自分の記録だけ（他人の記録・成功の記録は出ない）', async () => {
    const w = mineWorld()
    const r1 = w.api.seedRecipe({ author: w.owner, title: '肉じゃが' })
    const r2 = w.api.seedRecipe({ author: w.owner, title: '卵焼き' })
    w.api.seedCook({ user: w.me, recipe: r1, result: 'fail' })
    const c2 = w.api.seedCook({ user: w.me, recipe: r1, result: 'fail' })
    const c3 = w.api.seedCook({ user: w.me, recipe: r2, result: 'fail' })
    w.api.seedCook({ user: w.me, recipe: r2, result: 'good' })
    w.api.seedCook({ user: w.other, recipe: r2, result: 'fail' })
    const ctx = await openMe(w)
    expect(meRows(ctx, 'revenge')).toEqual([c3.id, c2.id])
  })

  it('同じ記録の番号が 2 回出たら 1 つにまとめる（続きの返事に、前のページと同じ記録が混ざっても 2 行にしない）', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 25)
    const first = w.api.revengeBody(w.me).items[19]
    w.api.intercept(
      isTabMoreRead('revenge'),
      async (_req, next) => {
        const body = await (await next()).clone().json()
        return json(200, { ...body, items: [first, ...body.items] })
      },
      { times: 1 },
    )
    const ctx = await openMe(w)
    click(needMore(ctx))
    await settle(8)
    expect(meRows(ctx, 'revenge'), '同じ番号は 1 つ').toEqual(list.ids)
    expect(new Set(meRows(ctx, 'revenge')).size).toBe(25)
  })
})

describe('SC107 リベンジ待ちの行（元のレシピが削除された：canRevenge が偽）', () => {
  async function deletedRow() {
    const { w, recipe } = waitingWorld()
    const cook = w.api.seedCook({ user: w.me, recipe, result: 'fail', reasons: ['heat'], note: '焦げた' })
    w.api.removeBehindTheScenes(recipe.id)
    const ctx = await openMe(w)
    return { w, recipe, cook, ctx }
  }

  it('題は「削除されたレシピ」（リンクにしない。写しの題「肉じゃが」は出さない）。日付・前回・メモは、普通の行と同じに出る', async () => {
    const { cook, ctx } = await deletedRow()
    const title = needTitle(ctx, 'revenge', cook.id)
    expect(title.textContent).toBe(MINE_DELETED_RECIPE)
    expect(ctx.hrefOf(title), 'リンクにしない').toBeNull()
    expect(rowText(ctx, 'revenge', cook.id), '写しの題を出さない（G1）').not.toContain('肉じゃが')
    expect(rowText(ctx, 'revenge', cook.id)).toContain(squash(mineRevengeDate(dateOf(cook))))
    expect(rowText(ctx, 'revenge', cook.id)).toContain(squash(names(['heat'])))
    expect(rowText(ctx, 'revenge', cook.id)).toContain(squash(mineRevengeNote('焦げた')))
  })

  it('「🔁 リベンジ版を作る」は押せない（aria-disabled="true"・リンクにしない）。理由「元のレシピが削除されたため、リベンジ版は作れません」を行の中に出し、aria-describedby で結ぶ。押しても何も起きない', async () => {
    const { w, cook, ctx } = await deletedRow()
    const ctl = needRevengeCtl(ctx, cook.id)
    expect(ctl.getAttribute('aria-disabled')).toBe('true')
    expect(ctl.tagName, 'リンクにしない（href を持たない）').toBe('BUTTON')
    expect(ctl.getAttribute('href')).toBeNull()
    expect(describedBy(ctx, ctl)).toBe(squash(MINE_REVENGE_DISABLED_WHY))
    // aria-describedby は、押せない理由と題（指摘 7）の 2 つの id を空白で並べる。どちらの要素も、同じ行の中にある
    const ids = (ctl.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((x) => x !== '')
    expect(ids, '押せない理由と題の 2 つ').toHaveLength(2)
    for (const id of ids) expect(needMeRow(ctx, 'revenge', cook.id).querySelector(`[id="${id}"]`), `説明の要素 ${id} は、同じ行の中`).not.toBeNull()
    expect(rowText(ctx, 'revenge', cook.id)).toContain(squash(MINE_REVENGE_DISABLED_WHY))
    w.api.clearCalls()
    click(ctl)
    await settle(6)
    expect(ctx.pathname(), '押しても移らない').toBe('/me')
    expect(w.api.calls, '押しても要求を送らない').toEqual([])
    expect(ctx.has('/recipes/new')).toBe(false)
  })

  it('対：「もう気にしない」は押せる（削除済みのレシピの行でも、外せる）', async () => {
    const { cook, ctx } = await deletedRow()
    expect(isDisabled(needRemoveBtn(ctx, 'revenge', cook.id))).toBe(false)
  })
})

describe('SC107 リベンジ待ちの一覧：0 件・読めない・端の場合', () => {
  it('0 件は「リベンジ待ちはありません」。行は出ない。「先頭から読み直す」は 0 件でも出る。対：1 件あれば、その一言は出ない', async () => {
    const w = mineWorld()
    const ctx = await openMe(w)
    expect(panelHas(ctx, mineEmpty('revenge'))).toBe(true)
    expect(meRows(ctx, 'revenge')).toEqual([])
    expect(reloadBtn(ctx), '一覧の下の「先頭から読み直す」は、0 件でもいつでも出る').not.toBeNull()
    expect(moreBtn(ctx)).toBeNull()
    expect(retryBtns(ctx)).toHaveLength(0)
    expect(panelHas(ctx, mineLoadFail('revenge')), '読めたので失敗の一言は出ない').toBe(false)
    const w2 = mineWorld()
    seedTabList(w2, 'revenge', 1)
    const ctx2 = await openMe(w2)
    expect(panelHas(ctx2, mineEmpty('revenge')), '1 件あれば「ない」と言わない').toBe(false)
  })

  it.each(UNCERTAIN_KINDS)('読めない・通信切れ・時間切れでない読めない返事（$name）：パネルの中に「リベンジ待ちを読み込めませんでした」と「もう一度読む」がちょうど 1 つ。「リベンジ待ちはありません」とは言わない。タブの帯は出たまま', async ({ arm }) => {
    const w = mineWorld()
    seedTabList(w, 'revenge', 3)
    arm(w.api, isTabGet('revenge'))
    const ctx = await openMe(w)
    expect(panelHas(ctx, mineLoadFail('revenge'))).toBe(true)
    expect(panelHas(ctx, mineEmpty('revenge')), '読めなかったのに「ない」と言わない').toBe(false)
    expect(retryBtns(ctx)).toHaveLength(1)
    expect(squash(retryBtns(ctx)[0].textContent ?? '')).toBe(squash(MINE_RETRY))
    expect(meRows(ctx, 'revenge')).toEqual([])
    expect(selectedTabs(ctx), 'タブの帯は出ている').toEqual(['revenge'])
  })
})

// ====================================================================== SC110：物語の行
describe('SC110 物語の行：失敗 → 成功を 1 行に。題（詳細へのリンク）・失敗の日付（理由）・メモ・成功の日付・「差分を見る」。ボタンはない', () => {
  async function oneStory(o: { note?: string; reasons?: string[]; removeVersion?: boolean; removeRecipe?: boolean } = {}) {
    const w = mineWorld()
    const recipe = w.api.seedRecipe({ author: w.owner, title: '肉じゃが' })
    const s = w.api.seedStory({ user: w.me, recipe, reasons: o.reasons ?? ['moisture', 'heat'], note: o.note })
    if (o.removeVersion) w.api.removeBehindTheScenes(s.version.id)
    if (o.removeRecipe) w.api.removeBehindTheScenes(recipe.id)
    const ctx = await openMe(w, 'stories')
    return { w, recipe, s, ctx, id: s.goodCook.id }
  }

  it('普通の行：題は R の詳細へのリンク・「失敗 {日付}（水分・火加減）」・メモ（あれば）・「成功 {日付}」・「差分を見る」は /recipes/<V>/diff へのリンク。行の番号は goodCook.id', async () => {
    const { s, recipe, ctx, id } = await oneStory({ note: '水っぽかった' })
    expect(meRows(ctx, 'stories')).toEqual([id])
    const title = needTitle(ctx, 'stories', id)
    expect(title.textContent).toBe('肉じゃが')
    expect(ctx.hrefOf(title)).toBe(urlOf(recipe))
    const text = rowText(ctx, 'stories', id)
    expect(text).toContain(squash(mineStoryFail(localDate(s.failCook.createdAt), ['水分', '火加減'])))
    expect(text).toContain(squash('水っぽかった'))
    expect(text).toContain(squash(mineStorySuccess(localDate(s.goodCook.createdAt))))
    const link = storyDiffLink(ctx, id)
    expect(link, '「差分を見る」のリンクがある').not.toBeNull()
    expect(ctx.hrefOf(link)).toBe(`/recipes/${s.version.id}/diff`)
    expect(text).not.toContain(squash(MINE_STORY_DIFF_GONE))
  })

  it('読むだけの一覧：行の中にボタンがない（もう気にしない・外す・戻す・リベンジ版を作る も出ない）。メモがなければメモを出さない（対）', async () => {
    const { ctx, id } = await oneStory()
    const row = needMeRow(ctx, 'stories', id)
    expect(row.querySelectorAll('button'), '行にボタンはない').toHaveLength(0)
    expect(rowText(ctx, 'stories', id)).not.toContain(squash(MINE_DISMISS))
    expect(rowText(ctx, 'stories', id)).not.toContain('外す')
    expect(rowText(ctx, 'stories', id)).not.toContain('リベンジ版を作る')
    expect(rowText(ctx, 'stories', id)).not.toContain('メモ')
  })

  it('リベンジ版 V が削除された（diffRecipeId が null）：リンクを出さず「リベンジ版は削除されました」の一言。物語の行は消さない（題・失敗・成功は出る）', async () => {
    const { s, ctx, id } = await oneStory({ removeVersion: true })
    expect(meRows(ctx, 'stories'), '行は消さない').toEqual([id])
    expect(storyDiffLink(ctx, id), 'リンクを出さない').toBeNull()
    expect(needMeRow(ctx, 'stories', id).querySelector('a[href$="/diff"]')).toBeNull()
    expect(rowText(ctx, 'stories', id)).toContain(squash(MINE_STORY_DIFF_GONE))
    expect(rowText(ctx, 'stories', id)).toContain(squash(mineStorySuccess(localDate(s.goodCook.createdAt))))
    expect(needTitle(ctx, 'stories', id).textContent).toBe('肉じゃが')
  })

  it('R が削除された：題は「削除されたレシピ」（リンクにしない。写しの題は出さない）。差分のリンクは出る（V が残っていれば）', async () => {
    const { s, ctx, id } = await oneStory({ removeRecipe: true })
    const title = needTitle(ctx, 'stories', id)
    expect(title.textContent).toBe(MINE_DELETED_RECIPE)
    expect(ctx.hrefOf(title), 'リンクにしない').toBeNull()
    expect(rowText(ctx, 'stories', id), '写しの題を出さない').not.toContain('肉じゃが')
    expect(ctx.hrefOf(storyDiffLink(ctx, id))).toBe(`/recipes/${s.version.id}/diff`)
  })

  it('R も V も削除された：題は「削除されたレシピ」・「リベンジ版は削除されました」。行は残り、失敗・成功の日付は出る', async () => {
    const { s, ctx, id } = await oneStory({ removeRecipe: true, removeVersion: true })
    expect(meRows(ctx, 'stories')).toEqual([id])
    expect(needTitle(ctx, 'stories', id).textContent).toBe(MINE_DELETED_RECIPE)
    expect(rowText(ctx, 'stories', id)).toContain(squash(MINE_STORY_DIFF_GONE))
    expect(rowText(ctx, 'stories', id)).toContain(squash(mineStoryFail(localDate(s.failCook.createdAt), ['水分', '火加減'])))
    expect(storyDiffLink(ctx, id)).toBeNull()
  })

  it('理由が 0 件の物語は「失敗 {日付}」だけ（（決め）。（）を付けない）', async () => {
    const { s, ctx, id } = await oneStory({ reasons: [] })
    expect(rowText(ctx, 'stories', id)).toContain(squash(mineStoryFail(localDate(s.failCook.createdAt), [])))
    expect(rowText(ctx, 'stories', id)).not.toContain('（')
  })

  it('並びは goodCook.id の大きい順のまま（失敗の記録の順や題の順に並べかえない）。同じ物語（goodCook.id）が 2 回出たら 1 つにまとめる', async () => {
    const w = mineWorld()
    const ra = w.api.seedRecipe({ author: w.owner, title: 'A' })
    const rb = w.api.seedRecipe({ author: w.owner, title: 'B' })
    // 失敗は A→B の順、成功は B→A の順（goodCook.id は A のほうが大きい）
    const failA = w.api.seedCook({ user: w.me, recipe: ra, result: 'fail' })
    const failB = w.api.seedCook({ user: w.me, recipe: rb, result: 'fail' })
    const va = w.api.seedRecipe({ author: w.me, title: 'A2' })
    const vb = w.api.seedRecipe({ author: w.me, title: 'B2' })
    w.api.seedRevengeLink({ failCook: failA, version: va })
    w.api.seedRevengeLink({ failCook: failB, version: vb })
    const goodB = w.api.seedCook({ user: w.me, recipe: vb, result: 'good' })
    const goodA = w.api.seedCook({ user: w.me, recipe: va, result: 'good' })
    const ctx = await openMe(w, 'stories')
    expect(meRows(ctx, 'stories')).toEqual([goodA.id, goodB.id])
    // 続きの返事に前と同じ物語が混ざっても 2 行にしない
    const w2 = mineWorld()
    const list = seedTabList(w2, 'stories', 25)
    const first = w2.api.storiesBody(w2.me).items[19]
    w2.api.intercept(
      isTabMoreRead('stories'),
      async (_req, next) => {
        const body = await (await next()).clone().json()
        return json(200, { ...body, items: [first, ...body.items] })
      },
      { times: 1 },
    )
    const ctx2 = await openMe(w2, 'stories')
    click(needMore(ctx2))
    await settle(8)
    expect(meRows(ctx2, 'stories')).toEqual(list.ids)
  })

  it('0 件は「まだ物語はありません（リベンジ版で成功すると、ここに残ります）」。読めないときは「物語を読み込めませんでした」と「もう一度読む」（「まだ物語はありません」とは言わない）', async () => {
    const w = mineWorld()
    const ctx = await openMe(w, 'stories')
    expect(panelHas(ctx, mineEmpty('stories'))).toBe(true)
    expect(meRows(ctx, 'stories')).toEqual([])
    expect(reloadBtn(ctx), '0 件でも「先頭から読み直す」は出る').not.toBeNull()
    const w2 = mineWorld()
    seedTabList(w2, 'stories', 3)
    w2.api.networkDown(isTabGet('stories'))
    const ctx2 = await openMe(w2, 'stories')
    expect(panelHas(ctx2, mineLoadFail('stories'))).toBe(true)
    expect(panelHas(ctx2, mineEmpty('stories')), '読めなかったのに「ない」と言わない').toBe(false)
    expect(retryBtns(ctx2)).toHaveLength(1)
  })

  it('自分の物語だけ：ほかの人の物語は出ない。リベンジ待ちの行・自分の定番の行は、物語のタブに混ざらない', async () => {
    const w = mineWorld()
    const mine = seedTabList(w, 'stories', 2)
    seedTabList(w, 'stories', 3, { user: w.other })
    seedTabList(w, 'revenge', 2)
    seedTabList(w, 'staples', 2)
    const ctx = await openMe(w, 'stories')
    expect(meRows(ctx, 'stories')).toEqual(mine.ids)
    expect(everyMeTrace(ctx).every((t) => t.startsWith('mine-row-stories-'))).toBe(true)
  })
})
