// 第 3 段階 3-2 の PR ③（画面）：みんなのコツの欄（詳細の「作ってみた」の下）。SC82。
// 実装が守る名前の一覧は src/testing/tipsScenes.ts の先頭。仕様：docs/screen-design-stage3.md の 2.1 節（みんなのコツの欄・1 行）と 6 節の SC82。
// 確かめる部品は components/TipsSection.vue（みんなのコツの欄）。
// 足した場面：0 件（対：1 件）・1 行の中身・サーバーの並びのまま・ユーザーの文の改行と折り返し・読めない 6 通り・時間切れ・もう一度読む（対）・
//   札あり・なしの読み方・401（1 回だけ取り直す）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, controls, type Ctx } from './testing/harness'
import { isTipsGet, json, MSG, type FakeUser } from './testing/fakeApi'
import { UNCERTAIN_KINDS, CK } from './testing/cooksScenes'
import { tipsWorld, needSection, needRow, rowIds, needThanksBtn, thanksBtn, deleteBtn, thanksCountOf, isPressed, sectionText, rowText, urlOf, byTestId, tipsReads, type TipsWorld } from './testing/tipsScenes'
import { TIPS_EMPTY, TIPS_LOAD_FAIL, TIPS_RETRY, thanksButtonName, TIP_DELETE } from './tipText'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const open = (w: TipsWorld, who?: FakeUser, recipe = w.r1) => mountAt(urlOf(recipe), { api: w.api, user: who })
const retryButtons = (ctx: Ctx) => controls(needSection(ctx), TIPS_RETRY)

describe('SC82：みんなのコツの欄（0 件・1 行の中身）', () => {
  it('0 件は「まだコツはありません」。行は出ない。対：コツが 1 件あれば、その一言は出ない', async () => {
    const w = tipsWorld()
    const ctx = await open(w, w.me)
    expect(sectionText(ctx)).toContain(TIPS_EMPTY)
    expect(rowIds(ctx)).toEqual([])
    expect(tipsReads(w.api, w.r1), '詳細を開いたとき、そのレシピのコツを 1 回読む').toHaveLength(1)

    const w2 = tipsWorld()
    const t = w2.api.seedTip({ user: w2.other, recipe: w2.r1, body: '水を少なめに' })
    const ctx2 = await open(w2, w2.me)
    expect(rowIds(ctx2)).toEqual([t.tipId])
    expect(sectionText(ctx2)).not.toContain(TIPS_EMPTY)
  })

  it('1 行：作者の表示名・コツの文・「なるほど {数}」。他人のコツには押しボタン（aria-pressed が付いている・いない）。自分のコツには押しボタンがなく、数が文字だけで出て、「消す」がある', async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ', thankedBy: [w.other, w.third] })
    const thankedOne = w.api.seedTip({ user: w.other, recipe: w.r1, body: '付けたコツ', thankedBy: [w.me] })
    const plain = w.api.seedTip({ user: w.third, recipe: w.r1, body: '付けていないコツ' })
    const ctx = await open(w, w.me)
    // 他人のコツ（付けた）
    expect(rowText(ctx, thankedOne.tipId)).toContain(w.other.displayName)
    expect(rowText(ctx, thankedOne.tipId)).toContain('付けたコツ')
    expect(needThanksBtn(ctx, thankedOne.tipId).textContent?.replace(/\s+/g, '')).toBe(thanksButtonName(1).replace(/\s+/g, ''))
    expect(needThanksBtn(ctx, thankedOne.tipId).getAttribute('aria-pressed')).toBe('true')
    // 他人のコツ（付けていない）：対（aria-pressed は "false"。属性がないのではない）
    expect(needThanksBtn(ctx, plain.tipId).getAttribute('aria-pressed')).toBe('false')
    expect(thanksCountOf(ctx, plain.tipId)).toBe(0)
    expect(deleteBtn(ctx, plain.tipId), '他人のコツに「消す」は出ない').toBeNull()
    // 自分のコツ
    expect(thanksBtn(ctx, mine.tipId), '自分のコツに「なるほど」を押せるボタンは出さない').toBeNull()
    expect(thanksCountOf(ctx, mine.tipId), '数は文字だけで出る').toBe(2)
    expect(rowText(ctx, mine.tipId)).toContain('自分のコツ')
    expect(deleteBtn(ctx, mine.tipId)?.textContent?.trim()).toBe(TIP_DELETE)
  })

  it('一覧は、サーバーが返した並びのまま（画面で並べかえない）：サーバーが「なるほど」の少ない順で返しても、そのまま出す', async () => {
    const w = tipsWorld()
    const many = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'たくさん', thankedBy: [w.me, w.third] })
    const none = w.api.seedTip({ user: w.third, recipe: w.r1, body: 'ゼロ' })
    const one = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ひとつ', thankedBy: [w.third] })
    // 本物の並びは many(2)・one(1)・none(0)。サーバーの返事を逆にして、画面が並べかえていないことを確かめる
    w.api.intercept(isTipsGet, async (_req, next) => {
      const body = await (await next()).clone().json()
      body.items.reverse()
      return json(200, body)
    })
    const ctx = await open(w, w.me)
    expect(rowIds(ctx)).toEqual([none.tipId, one.tipId, many.tipId])
  })

  it('ユーザーが書いた文は、改行を残し（pre-wrap）、長い英数字は折り返す（overflow-wrap）。HTML のような文は字として出す', async () => {
    const w = tipsWorld()
    const long = 'a'.repeat(200)
    const t = w.api.seedTip({ user: w.other, recipe: w.r1, body: `一行目\n二行目 ${long} <b>太字</b>` })
    const ctx = await open(w, w.me)
    needRow(ctx, t.tipId)
    const body = byTestId(ctx, `tip-body-${t.tipId}`)
    expect(body, 'コツの文の要素（tip-body-{id}）がある').not.toBeNull()
    const st = getComputedStyle(body!)
    expect(st.whiteSpace).toBe('pre-wrap')
    expect(st.overflowWrap).toBe('anywhere')
    expect(body!.textContent).toBe(`一行目\n二行目 ${long} <b>太字</b>`)
    expect(body!.querySelector('b'), 'HTML として解釈しない').toBeNull()
  })
})

describe('SC82：読めない・通信切れ・時間切れ', () => {
  it.each(UNCERTAIN_KINDS)('$name：欄の中に「みんなのコツを読み込めませんでした」と「もう一度読む」。詳細のほかの部分（題・「作ってみた」）は出す。「まだコツはありません」とは言わない', async ({ arm }) => {
    const w = tipsWorld()
    w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ' })
    arm(w.api, isTipsGet)
    const ctx = await open(w, w.me)
    const text = sectionText(ctx)
    expect(text).toContain(TIPS_LOAD_FAIL)
    expect(text, '読めなかったのに「ない」と言わない').not.toContain(TIPS_EMPTY)
    expect(retryButtons(ctx)).toHaveLength(1)
    expect(ctx.has('肉じゃが'), '詳細の題は出ている').toBe(true)
    expect(ctx.has(CK.SECTION), '「作ってみた」の箇所も出ている').toBe(true)
  })

  it('時間切れ（30 秒）：同じ一言と「もう一度読む」。そのあとしばらくたっても、勝手に変わらない', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = tipsWorld()
    w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ' })
    const ctx = await open(w, w.me, w.r2)
    w.api.hangUntilTimeout(isTipsGet)
    await ctx.router.push(urlOf(w.r1))
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(sectionText(ctx)).toContain(TIPS_LOAD_FAIL)
    expect(retryButtons(ctx)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20_000)
    await settle(8)
    expect(sectionText(ctx), '遅れて何かが書きかわらない').toContain(TIPS_LOAD_FAIL)
    expect(tipsReads(w.api, w.r1), '勝手に読み直さない（1 回だけ）').toHaveLength(1)
  })

  it('「もう一度読む」を押すと読み直す。読めたら行が出て、失敗の一言と「もう一度読む」は消える（対）', async () => {
    const w = tipsWorld()
    const t = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ' })
    w.api.networkDown(isTipsGet)
    const ctx = await open(w, w.me)
    expect(rowIds(ctx)).toEqual([])
    click(retryButtons(ctx)[0])
    await settle(6)
    expect(rowIds(ctx)).toEqual([t.tipId])
    expect(sectionText(ctx)).not.toContain(TIPS_LOAD_FAIL)
    expect(retryButtons(ctx)).toHaveLength(0)
    expect(tipsReads(w.api, w.r1)).toHaveLength(2)
  })
})

describe('SC82：札と 401', () => {
  it('ログインなしでも読める（Authorization を付けない）。ログイン中は札を付ける（対）。ログイン中は自分の行・押した状態が出る', async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ' })
    const other = w.api.seedTip({ user: w.other, recipe: w.r1, body: '他人のコツ', thankedBy: [w.me] })
    const anon = await open(w)
    expect(rowIds(anon).sort()).toEqual([mine.tipId, other.tipId].sort())
    expect(tipsReads(w.api, w.r1)[0].headers['authorization'], '札なしで読む').toBeUndefined()
    expect(thanksBtn(anon, mine.tipId), 'ログインなしでは自分の行にならない（なるほどのボタンが出る）').not.toBeNull()
    expect(isPressed(anon, other.tipId), 'ログインなしでは押した状態にならない').toBe(false)

    const w2 = tipsWorld()
    const mine2 = w2.api.seedTip({ user: w2.me, recipe: w2.r1, body: '自分のコツ' })
    const other2 = w2.api.seedTip({ user: w2.other, recipe: w2.r1, body: '他人のコツ', thankedBy: [w2.me] })
    const user = await open(w2, w2.me)
    expect(tipsReads(w2.api, w2.r1)[0].headers['authorization'], '札を付けて読む').toMatch(/^Bearer .+/)
    expect(thanksBtn(user, mine2.tipId), 'ログイン中は自分の行にボタンを出さない').toBeNull()
    expect(isPressed(user, other2.tipId)).toBe(true)
  })

  it('札が切れていて 401：札を取り直して読み直す。行が出る', async () => {
    const w = tipsWorld()
    const t = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ' })
    const ctx = await open(w, w.me, w.r2)
    w.api.expireAccessTokens()
    await ctx.router.push(urlOf(w.r1))
    await settle(10)
    expect(rowIds(ctx)).toEqual([t.tipId])
    expect(sectionText(ctx)).not.toContain(TIPS_LOAD_FAIL)
  })

  it('401 が続いても、読み直すのは 1 回だけ（読む要求は、最初の 1 回と取り直したあとの 1 回の、ちょうど 2 回）', async () => {
    const w = tipsWorld()
    w.api.seedTip({ user: w.other, recipe: w.r1, body: 'コツ' })
    const ctx = await open(w, w.me, w.r2)
    w.api.replyError(isTipsGet, 401, 'unauthorized', MSG.unauthorized, undefined, { times: 20 })
    w.api.clearCalls()
    await ctx.router.push(urlOf(w.r1))
    await settle(12)
    expect(tipsReads(w.api, w.r1)).toHaveLength(2)
    expect(ctx.has('肉じゃが'), '画面は壊れていない（詳細の題が出ている）').toBe(true)
  })
})
