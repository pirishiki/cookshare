// 第 3 段階 3-1・作ってみた（画面）：PR 前の最初のレビュー（Opus）の指摘 1〜10 と、ユーザーが決めた Q1〜Q3 の場面
// （指摘 11 は testing/fakeApi-cooks.test.ts と backend/cooks_docs_test.go、12 は scripts/check-docs.sh、13 は cooks-unsent.test.ts、14 はコメントだけ）
// （docs/screen-design-stage3.md 6 節の SC31〜SC38）。実装を直す前に書いた落ちるテスト（落ちるのを見てから直した）。
// - Q1：同じ札の送り直しで 200（中身が同じ）→「前の送信がすでに記録されていました（今回の分は新しく記録していません）」
// - Q2・指摘 1：200 で記録されていた中身がちがう → 成功の画面は記録の結果（data-result）に合わせ、😅 のフォームと入力を残す（次の押下は新しい札）
// - Q3・指摘 2：「前 → 後」は、後の数が前より大きいときだけ（「13 → 13」を出さない）
// - 指摘 3：コツの 404 で、その記録のコツの預かりを捨てる／指摘 4：一度も送っていない書きかけには期限切れの一言を出さない
// - 指摘 5：送っている間に直した文（コツ・メモ）を、離れても失わない／指摘 6：前の記録のコツの預かり・bfcache のあとの古い文
// - 指摘 7：番号札の記録が消された 404 の文言／指摘 8：書きかけを sessionStorage に書けない／指摘 9：壊れた・版のちがう預かり
// - 指摘 10：札の取り直しが通信切れでも、詳細は札なしで開ける
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, fieldByLabel, MemoryStorage, type Ctx } from './testing/harness'
import { isCookPost, isTipPut } from './testing/fakeApi'
import { CK, world, urlOf, seedCookers, panel, panelText, failForm, alertText, byTestId } from './testing/cooksScenes'
import { DRAFT_UNREADABLE, PENDING_NOT_STORED, PENDING_RESTORED } from './draft'
import { COOK_DIFFERENT, COOK_PENDING_EXPIRED, COOK_REPLAYED, DETAIL_MINE_UNSURE } from './cookText'
import { PENDING_COOK_KEY, createCookStore } from './cookStore'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const MEMO = '塩が多かった'
const TIP = '水を少なめに'
const keysOf = (api: ReturnType<typeof world>['api']) => api.cookCalls().map((r) => r.headers['idempotency-key'])
const memoField = (ctx: Ctx) => ctx.field(CK.MEMO_LABEL)
const tipField = (ctx: Ctx) => fieldByLabel(ctx.container, CK.TIP_LABEL)
async function fill(ctx: Ctx, codes: string[], memo: string) {
  await ctx.press(CK.FAIL)
  for (const c of codes) await ctx.press(CK.REASONS[c])
  await ctx.type(CK.MEMO_LABEL, memo)
}
const go = async (ctx: Ctx, url: string) => {
  await ctx.router.push(url)
  await settle(6)
}

describe('SC31（Q1）：同じ札の送り直しで 200 が返ったら、中身が同じでも一言', () => {
  it('返事だけ消えた → 押し直す（200）→「前の送信がすでに記録されていました（今回の分は…）」。対：届いていなかった（201）なら出さない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.lostReply(isCookPost)
    await ctx.press(CK.GOOD)
    await ctx.press(CK.GOOD)
    expect(api.cooks).toHaveLength(1)
    expect(ctx.has(COOK_REPLAYED)).toBe(true)
    await go(ctx, urlOf(r2))
    api.networkDown(isCookPost)
    await ctx.press(CK.GOOD)
    await ctx.press(CK.GOOD)
    expect(ctx.has(COOK_REPLAYED), '201 のときは出さない').toBe(false)
  })
})

describe('SC32（Q2・指摘 1）：200 で記録されていた中身がちがう', () => {
  it('😋 が保存済みのあと 😅 で送り直した：成功の画面は good（記録の結果）。😅 のフォームと理由・メモは残り、次の押下は新しい札', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.lostReply(isCookPost)
    await ctx.press(CK.GOOD)
    await fill(ctx, ['taste'], MEMO)
    await ctx.press(CK.RECORD)
    expect(panel(ctx)!.getAttribute('data-result'), '記録の結果に合わせる').toBe('good')
    expect(ctx.has(COOK_DIFFERENT)).toBe(true)
    expect(failForm(ctx), 'フォームは残す').not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO)
    await ctx.press(CK.RECORD)
    expect(keysOf(api)[2], '次の押下は新しい札').not.toBe(keysOf(api)[0])
    expect(api.cooks).toHaveLength(2)
    expect(api.cooks[1]).toMatchObject({ result: 'fail', note: MEMO })
  })

  it('😅 が保存済みのあと 😋 で送り直した：成功の画面は fail（「記録しました」）で、コツ欄は出さない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    api.lostReply(isCookPost)
    await ctx.press(CK.RECORD)
    await ctx.press(CK.GOOD)
    expect(panel(ctx)!.getAttribute('data-result')).toBe('fail')
    expect(tipField(ctx), 'fail の記録にコツ欄を出さない（出すと PUT が 400 になる）').toBeNull()
    expect(ctx.has(COOK_DIFFERENT)).toBe(true)
  })
})

describe('SC33（Q3・指摘 2）：「前 → 後」は、後の数が前より大きいときだけ', () => {
  it('返事だけ消えた → 開き直す（読んだ数はもう 13）→ 押し直す（200・firstTime・13）：「13 → 13」を出さない。「届きました」は出る', async () => {
    const { api, me, r1 } = world()
    seedCookers(api, r1, 12)
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.lostReply(isCookPost)
    await ctx.press(CK.GOOD)
    await ctx.reload(urlOf(r1))
    await ctx.press(CK.GOOD)
    expect(panelText(ctx)).toContain(CK.reached('みどり').replace(/\s/g, ''))
    expect(panelText(ctx)).not.toContain('→')
  })
})

describe('SC34（指摘 3）：コツの 404 で、その記録のコツの預かりを捨てる', () => {
  it('結果が分からない（預けた）→ 送り直すと 404 → 開き直してもコツ欄は開かない。離れて戻っても開かない', async () => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    api.networkDown(isTipPut)
    await ctx.press(CK.TIP_SEND)
    await ctx.type(CK.TIP_LABEL, TIP + '。直した') // 預けたあとに直した（本文が預かりとちがっても捨てる）
    api.replyError(isTipPut, 404, 'not_found', '見つかりません')
    await ctx.press(CK.TIP_SEND)
    expect(alertText(ctx)).toContain('削除')
    expect(ctx.field(CK.TIP_LABEL).value, '欄の文字は画面に残してよい').toBe(TIP + '。直した')
    await go(ctx, urlOf(r2))
    await go(ctx, urlOf(r1))
    expect(tipField(ctx), '離れて戻っても、消えた記録のコツ欄は開かない').toBeNull()
    await ctx.reload(urlOf(r1))
    expect(tipField(ctx)).toBeNull()
    expect(ctx.sessionStorage.holds(TIP)).toBe(false)
  })
})

describe('SC35（指摘 4）：一度も送っていない書きかけには、期限切れの一言を出さない', () => {
  it('書きかけのまま離れる → 7 日後に戻る：「保存されたか分かりません」を出さず「戻しました」。押すと 1 件', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    await go(ctx, urlOf(r2))
    vi.setSystemTime(new Date('2026-11-27T00:00:01Z'))
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(ctx.has(COOK_PENDING_EXPIRED)).toBe(false)
    expect(ctx.has(PENDING_RESTORED)).toBe(true)
    await ctx.press(CK.RECORD)
    expect(api.cooks).toHaveLength(1)
  })

  it('書きかけを預けたあと、送って結果が分からない → 7 日後：期限切れの一言が出る（送った時刻から数える）', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'))
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    await go(ctx, urlOf(r2))
    vi.setSystemTime(new Date('2026-11-25T00:00:00Z')) // 書きかけから 5 日
    await go(ctx, urlOf(r1))
    api.networkDown(isCookPost)
    await ctx.press(CK.RECORD) // ここで送った（5 日目）
    vi.setSystemTime(new Date('2026-11-30T00:00:00Z')) // 送ってから 5 日＝書きかけから 10 日
    await ctx.reload(urlOf(r1))
    expect(ctx.has(COOK_PENDING_EXPIRED), '送ってから 6 日以内なので、まだ切れない').toBe(false)
    vi.setSystemTime(new Date('2026-12-02T00:00:01Z'))
    await ctx.reload(urlOf(r1))
    expect(ctx.has(COOK_PENDING_EXPIRED)).toBe(true)
  })

  it('古い版の預かり（sent がない）は「送った」として読む（安全側）', () => {
    const s = new MemoryStorage()
    s.setItem(PENDING_COOK_KEY, JSON.stringify({ '2:1': { userId: 2, recipeId: 1, savedAt: 1, cook: { key: 'k', result: 'fail', reasons: [], note: 'x' } } }))
    const store = createCookStore(s, () => 'r')
    expect(store.get(2, 1)?.cook?.sent).toBe(true)
  })
})

describe('SC36（指摘 5）：送っている間に直した文を、離れても失わない', () => {
  it.each(['release', 'fail'] as const)('コツ：送っている間に直す → 離れる → 返事（%s）→ 戻るとコツ欄に直した文', async (how) => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    const gate = api.hold(isTipPut)
    click(ctx.get(CK.TIP_SEND))
    await settle(4)
    await ctx.type(CK.TIP_LABEL, TIP + '。弱火で')
    await go(ctx, urlOf(r2))
    if (how === 'release') gate.release()
    else gate.fail()
    await settle(6)
    await go(ctx, urlOf(r1))
    expect(ctx.field(CK.TIP_LABEL).value).toBe(TIP + '。弱火で')
  })

  it.each(['respond400', 'release'] as const)('😅：送っている間にメモを直す → 離れる → 返事（%s）→ 戻るとフォームに直したメモ', async (how) => {
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await fill(ctx, ['taste'], MEMO)
    const gate = api.hold(isCookPost)
    click(ctx.get(CK.RECORD))
    await settle(4)
    await ctx.type(CK.MEMO_LABEL, MEMO + '。次は半分')
    await go(ctx, urlOf(r2))
    if (how === 'release') gate.release()
    else gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: {} })
    await settle(6)
    await go(ctx, urlOf(r1))
    expect(failForm(ctx)).not.toBeNull()
    expect(memoField(ctx).value).toBe(MEMO + '。次は半分')
  })
})

describe('SC37（指摘 6）：前の記録のコツ・bfcache のあとの古い文', () => {
  it('(a) 戻したコツ欄（記録 C1）がある間に 😋 で C2：欄は空。C1 のコツの預かりは、文を添えた一言つきで外す', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    await ctx.reload(urlOf(r1)) // 書きかけとして預かる → 開き直すとコツ欄（C1）が戻る
    expect(ctx.field(CK.TIP_LABEL).value).toBe(TIP)
    await ctx.press(CK.GOOD) // C2
    expect(ctx.field(CK.TIP_LABEL).value, '新しい記録の欄は空').toBe('')
    expect(ctx.sessionStorage.holds(TIP), 'C1 の預かりは外す').toBe(false)
    expect(ctx.has(TIP), '外したコツの文は、一言に添えて見せる（黙って消さない）').toBe(true)
    await ctx.reload(urlOf(r1))
    expect(tipField(ctx), '開き直しても C1 のコツ欄は戻らない').toBeNull()
  })

  it('(b) ページが隠れて（pagehide）書いたあと、同じ画面に戻って直した文を送る → 成功したら預かりの古い文は残らない', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, TIP)
    window.dispatchEvent(new Event('pagehide'))
    expect(ctx.sessionStorage.holds(TIP), '（準備）pagehide で預けた').toBe(true)
    await ctx.type(CK.TIP_LABEL, '直したコツ')
    await ctx.press(CK.TIP_SEND)
    expect(api.cooks[0].tip).toBe('直したコツ')
    expect(ctx.sessionStorage.holds(TIP)).toBe(false)
    expect(ctx.sessionStorage.holds('直したコツ')).toBe(false)
  })
})

describe('SC38（指摘 7）：番号札の記録が消された 404', () => {
  it('前の記録を別のタブで消したあと、同じ札で送り直す：「このレシピか、前の記録は削除されています」。次は新しい札で 1 件', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me })
    api.lostReply(isCookPost)
    await ctx.press(CK.GOOD)
    api.cooks.splice(0, 1) // 別のタブで記録を消した（番号札は残る）
    await ctx.press(CK.GOOD)
    expect(alertText(ctx)).toContain(CK.GONE)
    await ctx.press(CK.GOOD)
    expect(api.cooks).toHaveLength(1)
  })
})

describe('指摘 8：書きかけを sessionStorage に書けない', () => {
  it('画面の中の移動で書けなかったら「入力を預かれませんでした」を移った先に出す', async () => {
    class Full extends MemoryStorage {
      setItem(k: string, v: string) {
        if (k === PENDING_COOK_KEY) throw new Error('QuotaExceededError')
        super.setItem(k, v)
      }
    }
    const { api, me, r1, r2 } = world()
    const ctx = await mountAt(urlOf(r1), { api, user: me, sessionStorage: new Full() })
    await fill(ctx, ['taste'], MEMO)
    await go(ctx, urlOf(r2))
    expect(ctx.has(PENDING_NOT_STORED)).toBe(true)
  })
})

describe('指摘 9：壊れた・版のちがう預かり', () => {
  it('コツの欄だけ壊れていた：読める記録の書きかけは戻し、「読み取れなかった」の一言を出す', async () => {
    const { api, me, r1 } = world()
    const s = new MemoryStorage()
    const ctx0 = await mountAt('/', { api, user: me, sessionStorage: s })
    s.setItem(
      PENDING_COOK_KEY,
      JSON.stringify({ [`${me.id}:${r1.id}`]: { v: 1, userId: me.id, recipeId: r1.id, savedAt: Date.now(), cook: { key: 'k1', result: 'fail', reasons: ['taste'], note: MEMO, sent: false }, tip: { cookId: 'x', body: 1 } } }),
    )
    await go(ctx0, urlOf(r1))
    expect(failForm(ctx0)).not.toBeNull()
    expect(ctx0.has(DRAFT_UNREADABLE)).toBe(true)
  })

  it('版のちがう預かり（v: 3。知らない版）は戻さず、「読み取れなかった」の一言', async () => {
    const { api, me, r1 } = world()
    const s = new MemoryStorage()
    const ctx0 = await mountAt('/', { api, user: me, sessionStorage: s })
    s.setItem(
      PENDING_COOK_KEY,
      JSON.stringify({ [`${me.id}:${r1.id}`]: { v: 3, userId: me.id, recipeId: r1.id, savedAt: Date.now(), cook: { key: 'k1', result: 'fail', reasons: [], note: MEMO, sent: false } } }),
    )
    await go(ctx0, urlOf(r1))
    expect(failForm(ctx0)).toBeNull()
    expect(ctx0.has(DRAFT_UNREADABLE)).toBe(true)
  })
})

describe('指摘 10：札の取り直しが通信切れ・500 でも、詳細は開ける', () => {
  it('札なしで読み直して詳細を出し、自分向けの欄は出さず「確かめられませんでした」の一言', async () => {
    const { api, me, r1 } = world()
    api.seedCook({ user: me, recipe: r1, result: 'fail', reasons: ['taste'] })
    const ctx = await mountAt('/', { api, user: me })
    api.expireAccessTokens()
    api.replyError((r) => r.path === '/api/auth/refresh', 500, 'server_error', '調子が悪いようです')
    await go(ctx, urlOf(r1))
    expect(ctx.has('肉じゃが')).toBe(true)
    expect(ctx.find(CK.GOOD)).not.toBeNull()
    expect(byTestId(ctx, 'cook-last'), '自分向けの欄は出さない').toBeNull()
    expect(ctx.has(DETAIL_MINE_UNSURE)).toBe(true)
  })

  it('対：詳細の GET そのものが通信切れなら、今までどおり「読み込めませんでした」（札なしで読み直して隠さない）', async () => {
    const { api, me, r1 } = world()
    const ctx = await mountAt('/', { api, user: me })
    api.networkDown((r) => r.method === 'GET' && r.path === `/api/recipes/${r1.id}`)
    await go(ctx, urlOf(r1))
    expect(ctx.has('読み込めませんでした')).toBe(true)
    expect(ctx.has(DETAIL_MINE_UNSURE)).toBe(false)
  })
})
