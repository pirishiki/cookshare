// 第 3 段階 3-3 の ②-1（画面）：マイ記録（`/me`）の「自分の定番」「作りたい」。SC98（入口・タブ）・SC99（一覧の読み込み）・SC100（読み進め）・SC104（ヘッダーの「マイ記録」）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「マイ記録の『自分の定番』『作りたい』（`/me`）」。外す・戻す（SC101〜SC103）は src/mine-remove.test.ts、
// 全マスの表は src/mine-list-matrix.test.ts（一覧）・src/mine-remove-matrix.test.ts（外す・戻す）、標準の場面は src/mine-page-standard-scenes.test.ts。
// 名前と探し方の一覧（実装担当が守る）は src/testing/mineScenes.ts の「`/me` 側」の節。遅れた返事の確かめは src/tipsLoadGuard.ts（ここでは画面から確かめる）。
// 実装の画面（`/me`・ヘッダーのリンク）がまだ無い間は、全部落ちる（落ちるテストを先に）。待つのは時間でなく合図（gate）で。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { sectionOf, scRows } from './testing/tipsDoc'
import { mountAt, settle, click, isDisabled, controls, squash } from './testing/harness'
import { MSG, isMineGet, MINE_KINDS, type MineKind } from './testing/fakeApi'
import { UNCERTAIN_KINDS } from './testing/cooksScenes'
import {
  mineWorld, seedMineList, newestFirst, openMe, mePath, ME_TABS, kindOfTab, kindName, tabList, tabButtons, tabBtn, selectedTabs, mePanel, panelHas, meRows, everyMeTrace, needMeRow,
  needRemoveBtn, rowText, moreBtn, needMore, reloadBtn, needReload, retryBtns, isHeadRead, isMoreRead, byTestId, urlOf, alertText, loginInPlace, headerLink, addedLine, serverHead,
  strayMeMessages, meTraceCount, TITLE_R2, type MineTab,
  seedTabList, isTabHeadRead,
} from './testing/mineScenes'
import { MINE_MORE, MINE_MORE_FAIL, MINE_RELOAD, MINE_LOADING, MINE_REMOVE, MINE_HEADER_LINK, mineEmpty, mineLoadFail, mineTabName, type MineKindTab } from './mineText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
describe('設計書の SC98〜SC105 の行（場面の表）と、この場面の対応', () => {
  it('SC98〜SC105 が表にちょうど 8 行あり、設計書が名指しする全マスのテストのファイルが実在する（空でない）。決まりの本体（2.2 節）を指す', () => {
    const sc = scRows(doc)
    const nums = [...sc.keys()].map((k) => Number(k.slice(2))).filter((n) => n >= 98 && n <= 105)
    expect(nums.sort((a, b) => a - b)).toEqual([98, 99, 100, 101, 102, 103, 104, 105])
    const sec = sectionOf(doc, '## 2.2 ')
    for (const f of ['mine-list-matrix.test.ts', 'mine-remove-matrix.test.ts']) {
      expect(sec, `2.2 節が ${f} を指している`).toContain(f)
      expect(readFileSync(`${__dirname}/${f}`, 'utf8').length, `${f} が実在し、空でない`).toBeGreaterThan(0)
    }
    for (const f of ['mine-page.test.ts', 'mine-remove.test.ts', 'mine-page-standard-scenes.test.ts']) {
      expect(readFileSync(`${__dirname}/${f}`, 'utf8').length, `${f} が実在し、空でない`).toBeGreaterThan(0)
    }
    expect(sc.get('SC102')!.expect).toContain('mine-remove-matrix.test.ts')
  })
})

const kindsOf = (tab: MineKindTab): MineKind => kindOfTab(tab)
/** 両方のタブに、見分けのつく一覧を入れた世界。定番 3・作りたい 2（題の頭が「定番」「作りたい」） */
function twoLists() {
  const w = mineWorld()
  const staples = seedMineList(w, 'staple', 3)
  const wants = seedMineList(w, 'want', 2)
  return { w, staples, wants }
}

// ====================================================================== SC98：入口・タブ
describe('SC98 入口：ログインなしはログイン画面へ（戻る先は同じ /me?tab=…）。ログインすると同じタブで開く', () => {
  // ②-2（2026-11-25）で直した：「/me」（?tab= なし）の既定は「リベンジ待ち」（設計書 2.3 節）。リベンジ待ちの一覧は 0 件の世界なので、行は 0 件
  it.each([
    ['/me?tab=wants', 'wants', 2],
    ['/me?tab=staples', 'staples', 3],
    ['/me', 'revenge', 0],
  ] as const)('%s：/login?redirect=<同じ URL>。ログイン前に一覧を読まない。ログインしたら、そのタブの一覧が出る', async (url, tab, n) => {
    const { w } = twoLists()
    const ctx = await mountAt(url, { api: w.api })
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じ URL（?tab= つき）').toBe(url)
    for (const kind of MINE_KINDS) expect(w.api.mineGets(kind), `${kind}：ログイン前に一覧を読まない`).toHaveLength(0)
    expect(w.api.revengeGets(), 'リベンジ待ちも、ログイン前に読まない').toHaveLength(0)
    await ctx.logIn(w.me)
    await settle(8)
    expect(ctx.path(), 'ログインしたら、同じ URL に戻る').toBe(url)
    expect(selectedTabs(ctx)).toEqual([tab])
    expect(meRows(ctx, tab)).toHaveLength(n)
  })

  it('対：ログイン中なら、ログイン画面を経由せずに /me が開く', async () => {
    const { w } = twoLists()
    const ctx = await openMe(w, 'wants')
    expect(ctx.pathname()).toBe('/me')
    expect(selectedTabs(ctx)).toEqual(['wants'])
  })
})

// ②-2（2026-11-25）で直した：?tab= なし・知らない値の既定は「リベンジ待ち」。そちらの確かめは mine-revenge-rows.test.ts の SC106（ここは、自分の定番・作りたいのタブの確かめだけ残す）
describe('SC98 開くタブ：staples・wants（?tab= なし・知らない値は、リベンジ待ちで開く）', () => {
  it.each([
    ['staples', 'staples'],
    ['wants', 'wants'],
  ] as const)('?tab=%s は「%s」のタブで開く。見えているタブの一覧だけを読む（もう一方のタブは、見せるまで読まない）', async (raw, tab) => {
    const { w } = twoLists()
    const ctx = await openMe(w, raw)
    expect(selectedTabs(ctx)).toEqual([tab])
    const kind = kindsOf(tab)
    const other = kind === 'want' ? 'staple' : 'want'
    expect(meRows(ctx, tab)).toHaveLength(tab === 'staples' ? 3 : 2)
    expect(w.api.mineGets(kind), '見えているタブの一覧を 1 回読む').toHaveLength(1)
    expect(w.api.mineGets(other), 'もう一方のタブは読まない').toHaveLength(0)
    expect(meRows(ctx, tab === 'staples' ? 'wants' : 'staples'), 'もう一方のタブの行は見えない').toEqual([])
  })

  it.each([
    ['?tab=（空）', '/me?tab='],
    ['大文字 Wants', '/me?tab=Wants'],
    ['大文字 WANTS', '/me?tab=WANTS'],
    ['大文字 STAPLES', '/me?tab=STAPLES'],
    ['知らない値 foo', '/me?tab=foo'],
    ['単数形 want', '/me?tab=want'],
    ['前後に空白 %20wants', '/me?tab=%20wants'],
    ['配列（tab が 2 回。先頭は wants）', '/me?tab=wants&tab=staples'],
    ['配列（tab が 2 回。同じ値）', '/me?tab=wants&tab=wants'],
    ['別のキー tab[]', '/me?tab[]=wants'],
  ] as const)('知らない値は「リベンジ待ち」で開く（②-2 で既定が変わった）：%s', async (_name, url) => {
    const { w } = twoLists()
    const ctx = await mountAt(url, { api: w.api, user: w.me })
    expect(ctx.pathname(), 'エラーの画面にせず、/me のまま').toBe('/me')
    expect(selectedTabs(ctx)).toEqual(['revenge'])
    expect(meRows(ctx, 'staples'), '自分の定番は見えない').toEqual([])
    expect(w.api.mineGets('staple'), '自分の定番は読まない').toHaveLength(0)
    expect(w.api.mineGets('want'), '作りたいは読まない').toHaveLength(0)
    expect(w.api.revengeGets(), 'リベンジ待ちを 1 回読む').toHaveLength(1)
  })
})

describe('SC98 タブの作り：role="tablist"・"tab"（aria-selected）・"tabpanel"', () => {
  it('tablist は 1 つ・tab は左から「リベンジ待ち」「自分の定番」「作りたい」「物語」の <button> が 4 つ（②-2 で 2 つから 4 つに）。aria-selected は "true"／"false" をいつも置き、ちょうど 1 つが "true"。見えている tabpanel はちょうど 1 つ', async () => {
    const { w } = twoLists()
    const ctx = await openMe(w, 'staples')
    expect(tabList(ctx)).not.toBeNull()
    const tabs = tabButtons(ctx)
    expect(tabs.map((e) => squash(e.textContent ?? ''))).toEqual(['revenge', 'staples', 'wants', 'stories'].map((t) => squash(mineTabName(t as MineTab))))
    expect(tabs.every((e) => e.tagName === 'BUTTON')).toBe(true)
    expect(tabs.map((e) => e.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false', 'false'])
    expect(mePanel(ctx), '見えている tabpanel がちょうど 1 つ（ちがえば例外）').not.toBeNull()
    // 一覧の行は、見えているタブパネルの中にある
    for (const id of meRows(ctx, 'staples')) expect(mePanel(ctx).contains(needMeRow(ctx, 'staples', id))).toBe(true)
  })

  it('対：作りたいのタブで開くと、aria-selected が入れかわり、見えているタブパネルは作りたいの行だけを持つ', async () => {
    const { w, wants } = twoLists()
    const ctx = await openMe(w, 'wants')
    expect(tabButtons(ctx).map((e) => e.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true', 'false'])
    expect(meRows(ctx, 'wants')).toEqual(newestFirst(wants))
    expect(everyMeTrace(ctx).every((t) => t.startsWith('mine-row-wants-')), '見えている行・一言は作りたいのものだけ').toBe(true)
  })

  it('タブを押すと、そのタブになる（aria-selected・見えるパネル・一覧が入れかわる）。もう一方のタブの行は見えなくなる。もう一方のタブは、見せたとき初めて読む', async () => {
    const { w, staples, wants } = twoLists()
    const ctx = await openMe(w, 'staples')
    expect(w.api.mineGets('want')).toHaveLength(0)
    click(tabBtn(ctx, 'wants'))
    await settle(8)
    expect(selectedTabs(ctx)).toEqual(['wants'])
    expect(meRows(ctx, 'wants')).toEqual(newestFirst(wants))
    expect(meRows(ctx, 'staples'), '定番の行は見えない').toEqual([])
    expect(w.api.mineGets('want'), '見せたとき、作りたいの一覧を読む').toHaveLength(1)
    click(tabBtn(ctx, 'staples'))
    await settle(8)
    expect(selectedTabs(ctx)).toEqual(['staples'])
    expect(meRows(ctx, 'staples'), 'もどしたら、定番の一覧がまた出る').toEqual(newestFirst(staples))
    expect(meRows(ctx, 'wants')).toEqual([])
  })

  it('タブを替えると ?tab= を置きかえる（router.replace）：戻るボタンでタブを往復せず、/me を出る。選んだタブが既定のときも ?tab= を置く', async () => {
    const { w } = twoLists()
    const ctx = await openMe(w, 'staples')
    click(tabBtn(ctx, 'wants'))
    await settle(6)
    expect(ctx.pathname()).toBe('/me')
    expect(ctx.query().tab).toBe('wants')
    click(tabBtn(ctx, 'staples'))
    await settle(6)
    expect(ctx.query().tab, '「自分の定番」へ替えても、?tab= を置く（②-2 で既定は「リベンジ待ち」に変わった。選んだタブは、既定でなくても置く）').toBe('staples')
    click(tabBtn(ctx, 'wants'))
    await settle(6)
    expect(ctx.query().tab).toBe('wants')
    ctx.router.back()
    await settle(8)
    expect(ctx.pathname(), '戻るボタン 1 回で、タブを往復せず /me を出る（タブの切りかえは履歴に積まない）').not.toBe('/me')
  })

  it('対：/me を開く前に別の画面にいれば、戻るボタンでその画面へ戻る（置きかえは /me の 1 件だけ）', async () => {
    const { w } = twoLists()
    const ctx = await openMe(w, 'staples')
    await ctx.router.push('/')
    await settle(6)
    await ctx.router.push('/me?tab=staples')
    await settle(6)
    click(tabBtn(ctx, 'wants'))
    await settle(6)
    click(tabBtn(ctx, 'staples'))
    await settle(6)
    ctx.router.back()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
  })
})

// ====================================================================== SC99：一覧の読み込み
describe.each(ME_TABS)('SC99 一覧の読み込み（%s）', (tab) => {
  const kind = kindsOf(tab)
  const name = kindName(kind)

  it(`0 件は「${tab === 'staples' ? 'まだ定番はありません' : 'まだ作りたいレシピはありません'}」。行は出ない。「先頭から読み直す」は 0 件でも出る。対：1 件あれば、その一言は出ない`, async () => {
    const w = mineWorld()
    const ctx = await openMe(w, tab)
    expect(panelHas(ctx, mineEmpty(tab))).toBe(true)
    expect(meRows(ctx, tab)).toEqual([])
    expect(reloadBtn(ctx), '一覧の下の「先頭から読み直す」は、0 件でもいつでも出る').not.toBeNull()
    expect(moreBtn(ctx)).toBeNull()
    expect(retryBtns(ctx)).toHaveLength(0)
    expect(panelHas(ctx, mineLoadFail(tab)), '読めたので失敗の一言は出ない').toBe(false)
    expect(w.api.mineGets(kind)).toHaveLength(1)

    const w2 = mineWorld()
    const rs = seedMineList(w2, kind, 1)
    const ctx2 = await openMe(w2, tab)
    expect(meRows(ctx2, tab)).toEqual([rs[0].id])
    expect(panelHas(ctx2, mineEmpty(tab)), '1 件あれば「ない」と言わない').toBe(false)
  })

  it.each([1, 2, 19, 20])(`%i 件：全部の行が、サーバーの並び（付けた日時の新しい順）のまま出る。「もっと見る」は出ない。「先頭から読み直す」は出る`, async (n) => {
    const w = mineWorld()
    const rs = seedMineList(w, kind, n)
    const ctx = await openMe(w, tab)
    expect(meRows(ctx, tab)).toEqual(newestFirst(rs))
    expect(meRows(ctx, tab)).toEqual(serverHead(w.api, kind, w.me, 100))
    expect(moreBtn(ctx), '続きがなければ「もっと見る」を出さない').toBeNull()
    expect(reloadBtn(ctx)).not.toBeNull()
  })

  it('対：21 件なら、20 件だけ出て「もっと見る」が出る', async () => {
    const w = mineWorld()
    const rs = seedMineList(w, kind, 21)
    const ctx = await openMe(w, tab)
    expect(meRows(ctx, tab)).toEqual(newestFirst(rs).slice(0, 20))
    expect(needMore(ctx).textContent?.trim()).toBe(MINE_MORE)
    expect(w.api.mineGets(kind)).toHaveLength(1)
  })

  it(`1 行の中身：題（詳細へのリンク）・作者の表示名・「{YYYY-MM-DD} に入れました」（付けた日時を端末の日付で）・「${MINE_REMOVE}」ボタン。ユーザーが書いた文（題・名前）は改行を残し、長い英数字は折り返す。HTML のような題は字として出す`, async () => {
    const w = mineWorld()
    const long = `${'a'.repeat(200)}<b>太字</b>`
    const r = w.api.seedRecipe({ author: w.owner, title: long })
    const added = '2026-11-03T15:30:00Z' // UTC の夜。日本時間（テストは TZ を固定）では翌日 11-04
    w.api.seedMine(kind, w.me, r, { atMs: Date.parse(added) })
    const ctx = await openMe(w, tab)
    const row = needMeRow(ctx, tab, r.id)
    const title = byTestId(ctx, `mine-title-${tab}-${r.id}`)
    expect(title, '題の要素（mine-title-{tab}-{番号}）がある').not.toBeNull()
    expect(title!.textContent).toBe(long)
    expect(title!.querySelector('b'), 'HTML として解釈しない').toBeNull()
    const st = getComputedStyle(title!)
    expect(st.whiteSpace).toBe('pre-wrap')
    expect(st.overflowWrap).toBe('anywhere')
    expect(ctx.hrefOf(title), '題は詳細へのリンクの中').toBe(urlOf(r))
    const author = byTestId(ctx, `mine-author-${tab}-${r.id}`)
    expect(author?.textContent).toBe(w.owner.displayName)
    expect(getComputedStyle(author!).whiteSpace).toBe('pre-wrap')
    expect(rowText(ctx, tab, r.id)).toContain(squash(addedLine(added)))
    expect(rowText(ctx, tab, r.id), '日本時間の日付（UTC の日付ではない）').toContain(squash('2026-11-04 に入れました'))
    expect(rowText(ctx, tab, r.id)).not.toContain('2026-11-03')
    const btn = needRemoveBtn(ctx, tab, r.id)
    expect(btn.tagName).toBe('BUTTON')
    expect(isDisabled(btn)).toBe(false)
    expect(row.contains(btn)).toBe(true)
  })

  it('自分のものだけ：別の人が付けているレシピは出ない。もう一方の種類（作りたい／定番）の行も混ざらない', async () => {
    const w = mineWorld()
    const mine = seedMineList(w, kind, 2)
    seedMineList(w, kind, 3, { user: w.other, prefix: '他人' })
    const otherKind: MineKind = kind === 'want' ? 'staple' : 'want'
    seedMineList(w, otherKind, 2, { prefix: '別種' })
    const ctx = await openMe(w, tab)
    expect(meRows(ctx, tab)).toEqual(newestFirst(mine))
    expect(ctx.has('他人01'), '別の人の題は出ない').toBe(false)
    expect(ctx.has('別種01'), 'もう一方の種類の題は出ない').toBe(false)
  })

  it.each(UNCERTAIN_KINDS)(`読めない・通信切れ・時間切れでない読めない返事（$name）：パネルの中に「${name}を読み込めませんでした」と「もう一度読む」がちょうど 1 つ。「まだ…はありません」とは言わない。タブの帯は出たまま`, async ({ arm }) => {
    const w = mineWorld()
    seedMineList(w, kind, 3)
    arm(w.api, isMineGet(kind))
    const ctx = await openMe(w, tab)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(true)
    expect(panelHas(ctx, mineEmpty(tab)), '読めなかったのに「ない」と言わない').toBe(false)
    expect(retryBtns(ctx)).toHaveLength(1)
    expect(meRows(ctx, tab)).toEqual([])
    expect(selectedTabs(ctx), 'タブの帯は出ている').toEqual([tab])
  })

  it('「もう一度読む」を押すと読み直す。読めたら行が出て、失敗の一言と「もう一度読む」は消える（対）。読む要求は最初の 1 回と読み直しの 1 回', async () => {
    const w = mineWorld()
    const rs = seedMineList(w, kind, 3)
    w.api.networkDown(isMineGet(kind))
    const ctx = await openMe(w, tab)
    expect(meRows(ctx, tab)).toEqual([])
    click(retryBtns(ctx)[0])
    await settle(8)
    expect(meRows(ctx, tab)).toEqual(newestFirst(rs))
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
    expect(retryBtns(ctx)).toHaveLength(0)
    expect(w.api.mineGets(kind)).toHaveLength(2)
  })

  it('時間切れ（30 秒）：同じ一言と「もう一度読む」。そのあとしばらくたっても、勝手に変わらない・勝手に読み直さない（読む要求は 1 回だけ）', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = mineWorld()
    seedMineList(w, kind, 3)
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    w.api.hangUntilTimeout(isMineGet(kind))
    await ctx.router.push(mePath(tab))
    await settle(6)
    expect(w.api.mineGets(kind), '前提：読む要求が出ている').toHaveLength(1)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(true)
    expect(retryBtns(ctx)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20_000)
    await settle(8)
    expect(panelHas(ctx, mineLoadFail(tab)), '遅れて何かが書きかわらない').toBe(true)
    expect(w.api.mineGets(kind), '勝手に読み直さない').toHaveLength(1)
  })

  it('札を付けて読む（Authorization あり）。札が付いているのに正しくない 401：札を取り直して 1 回だけ読み直し、行が出る（読む要求は、ちょうど 2 回）', async () => {
    const w = mineWorld()
    const rs = seedMineList(w, kind, 3)
    w.api.replyError(isMineGet(kind), 401, 'unauthorized', MSG.unauthorized, undefined, { times: 1 })
    const ctx = await openMe(w, tab)
    expect(meRows(ctx, tab)).toEqual(newestFirst(rs))
    expect(w.api.mineGets(kind), '最初の要求と、取り直したあとの 1 回').toHaveLength(2)
    expect(w.api.mineGets(kind)[0].headers['authorization'], '札を付けて読む').toMatch(/^Bearer .+/)
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
  })

  it('401 が続く（取り直しても正しくない）：読む要求は、ちょうど 2 回で止まる。ログイン画面へ（戻る先は同じ /me?tab=…）。ログインし直したら、同じタブで読める', async () => {
    const w = mineWorld()
    const rs = seedMineList(w, kind, 3)
    const ic = w.api.replyError(isMineGet(kind), 401, 'unauthorized', MSG.unauthorized, undefined, { times: 20 })
    const ctx = await openMe(w, tab)
    await settle(8)
    expect(w.api.mineGets(kind), '読む要求は 2 回だけ（繰り返さない）').toHaveLength(2)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe(mePath(tab))
    ic.remove()
    await ctx.logIn(w.me)
    await settle(8)
    expect(ctx.path()).toBe(mePath(tab))
    expect(meRows(ctx, tab)).toEqual(newestFirst(rs))
  })
})

// ====================================================================== SC100：読み進め
describe.each(ME_TABS)('SC100 読み進め（%s）', (tab) => {
  const kind = kindsOf(tab)
  const seed = (n: number) => {
    const w = mineWorld()
    const rs = seedMineList(w, kind, n)
    return { w, rs, newest: newestFirst(rs) }
  }
  const rowsOf = (ctx: Awaited<ReturnType<typeof openMe>>) => meRows(ctx, tab)

  it('45 件：20 → 40 → 45。続きの要求は、前の返事の目印（<付けた秒>-<番号>）をそのまま付ける。最後は「もっと見る」が消える', async () => {
    const { w, newest } = seed(45)
    const ctx = await openMe(w, tab)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 20))
    w.api.clearCalls()
    click(needMore(ctx))
    await settle(8)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 40))
    const reads = w.api.mineGets(kind)
    expect(reads).toHaveLength(1)
    // 目印は「最後に出した行（20 番目）の付けた秒」と「その番号」を - でつないだもの
    expect(reads[0].query.before).toMatch(new RegExp(`^\\d+-${newest[19]}$`))
    click(needMore(ctx))
    await settle(8)
    expect(rowsOf(ctx)).toEqual(newest)
    expect(moreBtn(ctx), '続きがなければ「もっと見る」を出さない').toBeNull()
    expect(w.api.mineGets(kind)[1].query.before).toMatch(new RegExp(`^\\d+-${newest[39]}$`))
  })

  it('続きを読んでいる間は「もっと見る」を押せない（aria-disabled）。2 回押しても要求は 1 つ。返事のあと、行は 20 件ふえるだけ。また押せる（対）', async () => {
    const { w, newest } = seed(45)
    const ctx = await openMe(w, tab)
    const gate = w.api.hold(isMoreRead(kind))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending, '続きの要求が本当に止まっている').toBe(1)
    expect(isDisabled(needMore(ctx))).toBe(true)
    click(needMore(ctx))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending, '2 回・3 回押しても要求は 1 つ').toBe(1)
    gate.releaseAll()
    await settle(8)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 40))
    expect(isDisabled(needMore(ctx)), '返事のあとは、また押せる').toBe(false)
  })

  it('同じレシピが 2 回出ても 1 つにまとめる（続きの返事に、すでに出した行が混ざった）', async () => {
    const { w, newest } = seed(45)
    const ctx = await openMe(w, tab)
    const gate = w.api.hold(isMoreRead(kind))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    // 続きの返事の最後に、すでに出している先頭の行（newest[0]）と同じレシピを、もう 1 行混ぜる
    const dup = w.api.mineBody(kind, w.me).items[0] as { id: number }
    expect(dup.id, '前提：混ぜるのは、すでに出している先頭の行').toBe(newest[0])
    gate.releaseMapped((body) => ({ ...body, items: [...body.items, dup] }))
    await settle(8)
    const ids = rowsOf(ctx)
    expect(ids).toHaveLength(40)
    expect(new Set(ids).size, '同じ番号は 1 つ').toBe(40)
    expect(ids).toEqual(newest.slice(0, 40))
  })

  it('続きの失敗：すでに出した行は消さず、パネルの中に「つづきを読み込めませんでした」と「もう一度読む」。押すと同じ目印で読み直し、行がふえて、一言は消える', async () => {
    const { w, newest } = seed(45)
    const ctx = await openMe(w, tab)
    const ic = w.api.networkDown(isMoreRead(kind))
    click(needMore(ctx))
    await settle(8)
    ic.remove()
    expect(rowsOf(ctx), 'すでに出した行は残る').toEqual(newest.slice(0, 20))
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(true)
    expect(retryBtns(ctx)).toHaveLength(1)
    const failedBefore = w.api.mineGets(kind).filter((r) => r.query.before !== undefined)[0].query.before
    w.api.clearCalls()
    click(retryBtns(ctx)[0])
    await settle(8)
    expect(w.api.mineGets(kind)).toHaveLength(1)
    expect(w.api.mineGets(kind)[0].query.before, '同じ目印で読み直す').toBe(failedBefore)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 40))
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(false)
    expect(retryBtns(ctx)).toHaveLength(0)
  })

  it.each(UNCERTAIN_KINDS)('続きの失敗（$name）：行は残り、一言と「もう一度読む」が出る', async ({ arm }) => {
    const { w, newest } = seed(25)
    const ctx = await openMe(w, tab)
    arm(w.api, isMoreRead(kind))
    click(needMore(ctx))
    await settle(8)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 20))
    expect(panelHas(ctx, MINE_MORE_FAIL)).toBe(true)
    expect(retryBtns(ctx)).toHaveLength(1)
  })

  it('一覧の下の「先頭から読み直す」：押すと先頭から 1 回読み直し（目印なし）、読み進めた分は閉じる（40 件 → 20 件）。「もっと見る」はまた出る', async () => {
    const { w, newest } = seed(45)
    const ctx = await openMe(w, tab)
    click(needMore(ctx))
    await settle(8)
    expect(rowsOf(ctx)).toHaveLength(40)
    w.api.clearCalls()
    click(needReload(ctx))
    await settle(8)
    expect(w.api.mineGets(kind)).toHaveLength(1)
    expect(w.api.mineGets(kind)[0].query.before, '先頭から（目印なし）').toBeUndefined()
    expect(rowsOf(ctx), '読み進めた分は閉じる').toEqual(newest.slice(0, 20))
    expect(moreBtn(ctx)).not.toBeNull()
    expect(needReload(ctx).textContent?.trim()).toBe(MINE_RELOAD)
  })

  it('読んでいる間は「先頭から読み直す」を押せない（aria-disabled）。2 回押しても要求は 1 つ。読み終えたら、また押せる', async () => {
    const { w } = seed(25)
    const ctx = await openMe(w, tab)
    const gate = w.api.hold(isHeadRead(kind))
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
    await settle(8)
    expect(w.api.mineGets(kind).filter((r) => r.query.before === undefined), '最初の 1 回と読み直しの 1 回').toHaveLength(2)
    expect(isDisabled(needReload(ctx))).toBe(false)
    expect(needReload(ctx).textContent?.trim(), '読み終えたら元の文言').toBe(MINE_RELOAD)
  })

  it('取り戻せる：読み進めている間に、付け直されたレシピが目印より上へ動くと、ページ送りでは出ない。「先頭から読み直す」で先頭に出る', async () => {
    const { w, rs } = seed(45)
    const ctx = await openMe(w, tab)
    const moved = rs[0] // いちばん古い（3 ページ目にあるはずのもの）
    w.api.removeMineBehindTheScenes(kind, w.me, moved) // 別のタブで付け直した：外してまた付ける＝日時が新しくなり先頭へ移る
    w.api.seedMine(kind, w.me, moved)
    click(needMore(ctx))
    await settle(8)
    click(needMore(ctx))
    await settle(8)
    expect(moreBtn(ctx), '前提：最後まで読み進めた').toBeNull()
    expect(rowsOf(ctx), '前提：ページ送りでは、動いたレシピは出ない').not.toContain(moved.id)
    click(needReload(ctx))
    await settle(8)
    expect(rowsOf(ctx)[0], '先頭から読み直すと、いちばん上に出る').toBe(moved.id)
    expect(rowsOf(ctx)).toEqual(serverHead(w.api, kind, w.me, 20))
  })

  it('先頭からの読み直しが失敗：行を消して「…を読み込めませんでした」と「もう一度読む」（読み進めた行を、古いまま出し続けない）。押せば読み直せる', async () => {
    const { w, newest } = seed(25)
    const ctx = await openMe(w, tab)
    const ic = w.api.networkDown(isHeadRead(kind))
    click(needReload(ctx))
    await settle(8)
    ic.remove()
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(true)
    expect(retryBtns(ctx)).toHaveLength(1)
    expect(rowsOf(ctx)).toEqual([])
    click(retryBtns(ctx)[0])
    await settle(8)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 20))
    expect(panelHas(ctx, mineLoadFail(tab))).toBe(false)
  })

  it('A→B→A：続きを待っている間に別の画面へ行って戻ると、戻った画面は最初の 20 件。古い続きの返事が届いても混ぜない。対：戻った画面で押す続きは、ふつうに読める', async () => {
    const { w, newest } = seed(45)
    const ctx = await openMe(w, tab)
    const gate = w.api.hold(isMoreRead(kind))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending, '古い続きの要求が本当に止まっている').toBe(1)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    await ctx.router.push(mePath(tab))
    await settle(8)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 20))
    gate.releaseAll() // 古い続きの返事がここで届く
    await settle(8)
    expect(rowsOf(ctx), '古い続きの返事を、いまの一覧に混ぜない').toEqual(newest.slice(0, 20))
    click(needMore(ctx))
    await settle(8)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 40))
  })

  it('別の画面へ移ったまま古い続きが届いても、その画面には何も混ざらない（行・一言・ログイン画面への移動）', async () => {
    const { w } = seed(45)
    const ctx = await openMe(w, tab)
    const gate = w.api.hold(isMoreRead(kind))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    gate.releaseAll()
    await settle(8)
    expect(ctx.pathname()).toBe(urlOf(w.r2))
    expect(ctx.has(TITLE_R2), '移った先の詳細は、そのまま出ている').toBe(true)
    expect(meTraceCount(ctx), '/me の行・一言の部品は 1 つもない').toBe(0)
    expect(strayMeMessages(ctx)).toEqual([])
    expect(alertText(ctx)).toBe('')
  })

  it('続きを待っている間に開き直す（再読み込み）：開き直した画面は最初の 20 件。古い続きの返事は混ざらない', async () => {
    const { w, newest } = seed(45)
    const ctx = await openMe(w, tab)
    const gate = w.api.hold(isMoreRead(kind))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    await ctx.reload()
    await settle(10)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 20))
    gate.releaseAll()
    await settle(8)
    expect(rowsOf(ctx)).toEqual(newest.slice(0, 20))
  })

  it('タブを替える：続きを待っている間にもう一方のタブへ替えても、返事はもとのタブにだけ入る（見えているタブには混ざらない）。もとのタブへ戻ると 40 件', async () => {
    const { w, newest } = seed(45)
    const otherTab: MineTab = tab === 'staples' ? 'wants' : 'staples'
    const otherKind = kindsOf(otherTab)
    const others = seedMineList(w, otherKind, 3)
    const ctx = await openMe(w, tab)
    const gate = w.api.hold(isMoreRead(kind))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    click(tabBtn(ctx, otherTab))
    await settle(8)
    expect(meRows(ctx, otherTab)).toEqual(newestFirst(others))
    gate.releaseAll()
    await settle(8)
    expect(meRows(ctx, otherTab), 'いま見えているタブに、もとのタブの返事が混ざらない').toEqual(newestFirst(others))
    expect(meRows(ctx, tab), 'もとのタブの行は見えない').toEqual([])
    expect(everyMeTrace(ctx).every((t) => t.startsWith(`mine-row-${otherTab}-`))).toBe(true)
    click(tabBtn(ctx, tab))
    await settle(8)
    expect(rowsOf(ctx), 'もとのタブには、返事が入っている').toEqual(newest.slice(0, 40))
  })
})

// ====================================================================== 同じ画面のまま別の人（製品にない道。念のための守り。全マスの表ではありえない組み合わせ）
describe('SC103 念のための守り：同じ画面のまま人が変わる（前の人の返事・行を、新しい人の一覧に混ぜない）', () => {
  it('続きを待っている間に、同じ画面のまま別の人がログイン：新しい人の読み直しの返事が届くまで前の人の行を出さない。届いたら新しい人の一覧だけ。前の人の続きの返事（成功）を混ぜない', async () => {
    const w = mineWorld()
    const mine = seedMineList(w, 'staple', 45)
    const theirs = seedMineList(w, 'staple', 3, { user: w.other, prefix: '他人' })
    const ctx = await openMe(w, 'staples')
    const gate = w.api.hold(isMoreRead('staple'))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    // 前の人の続きの返事（2 ページ目の中身。成功）を、ここで控えておく（ログアウトのあと札が使えず 401 になるので、成功の返事そのものを届ける）
    const page2 = w.api.mineBody('staple', w.me, w.api.mineBody('staple', w.me).nextBefore ?? undefined)
    expect(page2.items, '前提：2 ページ目に 20 件ある').toHaveLength(20)
    const head = w.api.hold(isHeadRead('staple'))
    await loginInPlace(ctx, w.other)
    expect(head.pending, '前提：新しい人の先頭からの読み直しが、返事を待っている').toBe(1)
    expect(meRows(ctx, 'staples'), '人が変わった直後（新しい人の返事が届くまで）、前の人の行は見えない').toEqual([])
    head.releaseAll()
    await settle(8)
    expect(meRows(ctx, 'staples'), '新しい人の一覧').toEqual(newestFirst(theirs))
    gate.respond(200, page2)
    await settle(8)
    expect(meRows(ctx, 'staples'), '前の人の返事を混ぜない').toEqual(newestFirst(theirs))
    expect(page2.items.map((i: { id: number }) => i.id), '前提：混ざったら見分けがつく（前の人の古い行）').toEqual(newestFirst(mine).slice(20, 40))
  })
})

// ====================================================================== SC104：ヘッダーの「マイ記録」
describe('SC104 ヘッダーの「マイ記録」', () => {
  it('パソコン幅：ログイン中は上の帯（<nav> の中）に出る。<a href="/me">。押すと /me（既定のタブ＝リベンジ待ち。②-2 で自分の定番から変わった）', async () => {
    const { w } = twoLists()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    const link = headerLink(ctx)
    expect(link, '上の帯に「マイ記録」がある').not.toBeNull()
    expect(link!.getAttribute('href')).toBe('/me')
    expect(link!.closest('nav'), '上の帯（nav）の中').not.toBeNull()
    click(link)
    await settle(8)
    expect(ctx.pathname()).toBe('/me')
    expect(selectedTabs(ctx), '既定のタブ').toEqual(['revenge'])
    expect(meRows(ctx, 'revenge'), 'この世界のリベンジ待ちは 0 件').toEqual([])
    expect(meRows(ctx, 'staples'), '自分の定番は、見せるまで出ない').toEqual([])
  })

  it('スマホ幅：上の帯には出ず、メニュー（☰）を開いた中に出る。押すと /me。対：メニューを閉じたままなら見えない', async () => {
    const { w } = twoLists()
    const ctx = await mountAt('/', { api: w.api, user: w.me, viewport: 'mobile' })
    expect(headerLink(ctx), 'メニューを開く前は出ない').toBeNull()
    await ctx.openMenu()
    const link = headerLink(ctx)
    expect(link, 'メニューの中にある').not.toBeNull()
    expect(link!.getAttribute('href')).toBe('/me')
    expect(link!.closest('nav'), '上の帯（nav）の中ではない').toBeNull()
    click(link)
    await settle(8)
    expect(ctx.pathname()).toBe('/me')
    expect(selectedTabs(ctx)).toEqual(['revenge'])
    expect(headerLink(ctx), '移ったらメニューは閉じる').toBeNull()
  })

  it.each(['desktop', 'mobile'] as const)('ログインなし（%s）：出ない（メニューを開いても出ない）', async (viewport) => {
    const w = mineWorld()
    const ctx = await mountAt('/', { api: w.api, viewport })
    expect(headerLink(ctx)).toBeNull()
    if (viewport === 'mobile') {
      await ctx.openMenu()
      expect(headerLink(ctx), 'メニューを開いても、ログインなしでは出ない').toBeNull()
    }
    expect(controls(ctx.container, MINE_HEADER_LINK), '「マイ記録」の名前のリンク・ボタンが、画面のどこにもない').toHaveLength(0)
  })

  it.each(['desktop', 'mobile'] as const)('取り直し（ログインの確認）が終わるまでは出さない（%s）。終わったら出る（対）', async (viewport) => {
    const { w } = twoLists()
    const ctx = await mountAt('/', { api: w.api, user: w.me, viewport })
    const refresh = w.api.hold('POST /api/auth/refresh')
    await ctx.reload('/')
    await settle(6)
    expect(refresh.pending, '前提：取り直しが止まっている').toBe(1)
    if (viewport === 'mobile') {
      // 取り直しの間は、ログインの有無が分からないので、帯のボタン（メニューも）を出さない
      expect(controls(ctx.container, 'メニュー'), '前提：取り直しの間は帯のボタンもない').toHaveLength(0)
    }
    expect(headerLink(ctx), '取り直しの間は出さない').toBeNull()
    refresh.releaseAll()
    await settle(10)
    if (viewport === 'mobile') await ctx.openMenu()
    expect(headerLink(ctx), '取り直しが終わったら出る').not.toBeNull()
  })

  it('ログアウトすると出なくなる（対：ログイン中は出ていた）', async () => {
    const { w } = twoLists()
    const ctx = await mountAt('/', { api: w.api, user: w.me })
    expect(headerLink(ctx)).not.toBeNull()
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(headerLink(ctx)).toBeNull()
  })
})

// 全マスの表（mine-list-matrix・mine-revenge-matrix）の「押せない：最初の読み込みが返るまで、そのタブには行がなく…」の確かめ（2026-11-28 の R3）
describe('最初の読み込みの間は、そのタブに行も押すボタンもない（外す・もう気にしない・戻す・先頭から読み直す）', () => {
  it.each(['revenge', 'staples', 'wants', 'stories'] as const)('%s：最初の読み込みの間は行もボタンもない。読めたら行と「先頭から読み直す」が出る（対）', async (tab) => {
    const w = mineWorld()
    seedTabList(w, tab, 3)
    const gate = w.api.hold(isTabHeadRead(tab))
    const ctx = await openMe(w, tab)
    await settle(4)
    expect(gate.pending, '前提：最初の読み込みが止まっている').toBe(1)
    expect(meRows(ctx, tab), '行はまだない').toEqual([])
    expect(mePanel(ctx).querySelectorAll('button'), 'そのタブに押すボタンがない').toHaveLength(0)
    gate.releaseAll()
    await settle(8)
    expect(meRows(ctx, tab), '対：読めたら行が出る').toHaveLength(3)
    expect(reloadBtn(ctx), '対：「先頭から読み直す」が出る').not.toBeNull()
  })
})
