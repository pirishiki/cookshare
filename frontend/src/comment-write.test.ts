// 3-4 の画面の手順 11：コメントを書く欄の場面（SC119・SC120）のうち、全マスの表（comments-matrix.test.ts・commentPlan.test.ts）の外のもの。
// 決まりの本体は docs/screen-design-social.md の 2 節「書く」「書きかけの預かり」（預かりは「決まり」）。名前の一覧は src/testing/commentsScenes.ts の先頭。
// - 欄の出し方（ログイン・ログインなし・字数）・送る前の検査（サーバーと同じ順と文）・送る形（前後を取った文・番号札）
// - 一覧が読めていないときの 201（S22）・送り直しの 200 で本文がちがう（S32）
// - 預かりの出来事：離れる・pagehide・見えなくなる・打つ・開き直す・壊れた・別の人・ログインなしで開く・ログアウト・書けない置き場・札切れからの戻り
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mountAt, settle, click, squash, MemoryStorage, type Ctx } from './testing/harness'
import { COMMENT_TEXT, MSG, isCommentPost } from './testing/fakeApi'
import { domHas } from './testing/cooksScenes'
import { logoutInPlace, loginInPlace } from './testing/mineScenes'
import {
  commentsWorld, seedComments, needSection, rowIds, byTestId, urlOf, isHead, CM,
  needInput, needSubmit, typeComment, inputValue, bandText, errorText, sentKeys, pendingOf, pendingSlot,
} from './testing/commentsScenes'
import { PENDING_COMMENT_KEY } from './commentStore'
import { COMMENT_LOGIN, COMMENT_SUBMIT, COMMENT_UNSURE, COMMENTS_HEADING, commentDifferent } from './socialText'
import { COMMENT_MSG, checkCommentText } from './validate'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE, PENDING_NOT_STORED } from './draft'

vi.setConfig({ testTimeout: 30000 })
let visibility: 'visible' | 'hidden' = 'visible'
afterEach(() => {
  vi.useRealTimers()
  visibility = 'visible'
  Reflect.deleteProperty(document, 'visibilityState')
})

const TEXT = 'ほくほくでした'
const press = async (ctx: Ctx) => {
  click(needSubmit(ctx))
  await settle(8)
}
const open = async (w: ReturnType<typeof commentsWorld>, recipe = w.r1) => {
  const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
  needSection(ctx)
  return ctx
}
const pagehide = async () => {
  window.dispatchEvent(new Event('pagehide'))
  await settle(2)
}
async function hide() {
  // jsdom の document.visibilityState は 'visible' 固定なので、テストの間だけ書きかえる
  visibility = 'hidden'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle(2)
}
const slotOf = (userId: number, items: Record<string, { key: string; body: string; sent: boolean; savedAt: number }>) =>
  JSON.stringify({ v: 1, userId, items })

describe('欄の出し方（SC119）', () => {
  it('ログインしているとき：入力欄・字数「0/500」・「コメントする」。入力欄の名前は見出しの「コメント」。ログインのリンクは出さない', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    const input = needInput(ctx)
    expect(input.tagName).toBe('TEXTAREA')
    expect(document.getElementById(input.getAttribute('aria-labelledby') ?? '')?.textContent?.trim()).toBe(COMMENTS_HEADING)
    expect(byTestId(ctx, CM.COUNT)?.textContent?.trim()).toBe('0/500')
    expect(needSubmit(ctx).textContent?.trim()).toBe(COMMENT_SUBMIT)
    expect(byTestId(ctx, CM.LOGIN)).toBeNull()
  })

  it('ログインなしのとき：欄の代わりに「ログインするとコメントできます」のリンク（戻る先は同じレシピ）', async () => {
    const w = commentsWorld()
    const ctx = await mountAt(urlOf(w.r1), { api: w.api })
    needSection(ctx)
    expect(byTestId(ctx, CM.INPUT)).toBeNull()
    expect(byTestId(ctx, CM.SUBMIT)).toBeNull()
    const link = byTestId(ctx, CM.LOGIN)
    expect(link?.textContent?.trim()).toBe(COMMENT_LOGIN)
    const href = ctx.hrefOf(link) ?? ''
    expect(href.split('?')[0]).toBe('/login')
    expect(new URLSearchParams(href.split('?')[1] ?? '').get('redirect'), '戻る先は同じレシピ').toBe(urlOf(w.r1))
  })

  it('字数は、前後の空白・見えない字を除いたコードポイントの数（絵文字は 1 字）。空白だけは 0', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, '  あ😀  ')
    expect(byTestId(ctx, CM.COUNT)?.textContent?.trim()).toBe('2/500')
    await typeComment(ctx, '　　')
    expect(byTestId(ctx, CM.COUNT)?.textContent?.trim()).toBe('0/500')
  })

  it('一覧が読めないときも、書く欄は出す（読み込みと書くは別）', async () => {
    const w = commentsWorld()
    w.api.networkDown(isHead)
    const ctx = await open(w)
    expect(needInput(ctx)).toBeTruthy()
  })
})

describe('送る前の検査（サーバーと同じ順と文。api-design-stage3.md の 6 節「書く」）', () => {
  it('検査の文は、api-design-stage3.md の 6 節の文言の表・偽のサーバーと 1 文字ずつ同じ', () => {
    const api = readFileSync(`${__dirname}/../../docs/api-design-stage3.md`, 'utf8').split(/\r?\n/)
    const rowText = (head: string) => api.find((l) => l.startsWith(`| ${head}`))?.split('|').slice(1, -1).map((c) => c.trim())[1]
    expect(COMMENT_MSG.empty).toBe(rowText('本文が空'))
    expect(COMMENT_MSG.long).toBe(rowText('本文が 501 字以上'))
    expect(COMMENT_MSG.empty).toBe(COMMENT_TEXT.empty)
    expect(COMMENT_MSG.long).toBe(COMMENT_TEXT.long)
    expect(COMMENT_MSG.forbidden).toBe(MSG.badChars)
  })

  it.each([
    ['空', '', COMMENT_TEXT.empty],
    ['空白だけ', '   \n ', COMMENT_TEXT.empty],
    ['全角の空白と見えない字だけ', '　​　', COMMENT_TEXT.empty],
    ['501 字', 'あ'.repeat(501), COMMENT_TEXT.long],
    ['使えない字', 'おいし\u0000かった', MSG.badChars],
    ['使えない字が先（長くても使えない字の理由）', '\u0000' + 'あ'.repeat(600), MSG.badChars],
  ])('%s：送らずに欄の下に理由（aria-invalid）。文は残す', async (_n, text, msg) => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, text)
    await press(ctx)
    expect(w.api.commentPosts()).toHaveLength(0)
    expect(errorText(ctx)).toBe(squash(msg))
    expect(needInput(ctx).getAttribute('aria-invalid')).toBe('true')
    expect(inputValue(ctx)).toBe(text)
  })

  it('500 字ちょうどは送れる。理由は、送れたら消える', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, 'あ'.repeat(501))
    await press(ctx)
    expect(errorText(ctx)).not.toBe('')
    await typeComment(ctx, 'あ'.repeat(500))
    await press(ctx)
    expect(w.api.commentPosts()).toHaveLength(1)
    expect(errorText(ctx)).toBe('')
    expect(needInput(ctx).getAttribute('aria-invalid')).toBeNull()
  })

  it('checkCommentText：使えない字 → 空 → 長さの順（サーバーの readCommentBody と同じ）。value は前後を取った文', () => {
    expect(checkCommentText('  ほくほく  ')).toEqual({ value: 'ほくほく' })
    expect(checkCommentText('\u0000').error).toBe(COMMENT_MSG.forbidden)
    expect(checkCommentText('  ').error).toBe(COMMENT_MSG.empty)
    expect(checkCommentText('😀'.repeat(500))).toEqual({ value: '😀'.repeat(500) })
    expect(checkCommentText('😀'.repeat(501)).error).toBe(COMMENT_MSG.long)
  })

  it('送る形：本文は前後を取った文（途中の改行は保つ）・番号札が付く。次のコメントは別の札', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, '  1行目\n2行目  ')
    await press(ctx)
    await typeComment(ctx, 'ふたつめ')
    await press(ctx)
    const posts = w.api.commentPosts()
    expect(posts.map((r) => r.body)).toEqual([{ body: '1行目\n2行目' }, { body: 'ふたつめ' }])
    const keys = sentKeys(w.api)
    expect(keys.every((k) => typeof k === 'string' && k !== '')).toBe(true)
    expect(new Set(keys).size).toBe(2)
    expect(w.api.commentCount(w.r1)).toBe(2)
  })
})

describe('一覧が読めていないときの 201（S22）', () => {
  it('「コメントを読み込めませんでした」のまま書くと、先頭から読み直して一覧を出す', async () => {
    const w = commentsWorld()
    seedComments(w, 2)
    w.api.networkDown(isHead)
    const ctx = await open(w)
    const gets = w.api.commentGets().length
    await typeComment(ctx, TEXT)
    await press(ctx)
    expect(w.api.commentGets().length, '先頭から 1 回読み直す').toBe(gets + 1)
    expect(rowIds(ctx)).toEqual(w.api.commentIds(w.r1))
  })
})

describe('送り直しの 200 で、届いていた本文が送った文とちがう（S32）', () => {
  it('欄の文は消さずに新しい札にし、届いていたコメントを一覧に足して一言。次に押すと直した文が新しく 1 件になる', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    w.api.lostReply(isCommentPost)
    await press(ctx)
    expect(bandText(ctx)).toContain(squash(COMMENT_UNSURE))
    const first = w.api.commentIds(w.r1)[0]
    await typeComment(ctx, TEXT + '。直した')
    await press(ctx)
    const keys = sentKeys(w.api)
    expect(keys[1], '送り直しは同じ札').toBe(keys[0])
    expect(w.api.commentCount(w.r1), '200：新しくは記録していない').toBe(1)
    expect(rowIds(ctx), '届いていたコメントを一覧に足す').toEqual([first])
    expect(inputValue(ctx), '直した文は送られていないので残す').toBe(TEXT + '。直した')
    expect(domHas(ctx, commentDifferent(w.r1.title))).toBe(true)
    expect(bandText(ctx), '「分かりません」の帯は消す').toBe('')
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ body: TEXT + '。直した', sent: false })
    expect(pendingOf(ctx, w.me, w.r1)!.key).not.toBe(keys[0])
    await press(ctx)
    expect(sentKeys(w.api)[2], '次は新しい札').not.toBe(keys[0])
    expect(w.api.commentCount(w.r1)).toBe(2)
    expect(inputValue(ctx)).toBe('')
  })

  it('対：送り直しの 200 で本文が同じなら、欄を空にし、一言は出さない', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    w.api.lostReply(isCommentPost)
    await press(ctx)
    await press(ctx)
    expect(w.api.commentCount(w.r1)).toBe(1)
    expect(inputValue(ctx)).toBe('')
    expect(domHas(ctx, commentDifferent(w.r1.title))).toBe(false)
    expect(rowIds(ctx)).toEqual(w.api.commentIds(w.r1))
  })
})

describe('送っている間（SC119）', () => {
  it('送っている間にもう一度押しても、要求は 1 本だけ（同じ札でも 2 本目を送らない）', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    const gate = w.api.hold(isCommentPost)
    click(needSubmit(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    click(needSubmit(ctx))
    await settle(4)
    expect(w.api.commentPosts(), '2 本目を送らない').toHaveLength(1)
    gate.releaseAll()
    await settle(8)
    expect(w.api.commentPosts()).toHaveLength(1)
    expect(w.api.commentCount(w.r1)).toBe(1)
  })

  it('送っている間に離れて戻り（A→B→A）、戻った画面で打ち足す → 成功しても、打ち足した文は欄と預かりに残り、次は新しい札で 2 件目になる（S31）', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    const gate = w.api.hold(isCommentPost)
    click(needSubmit(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    await ctx.router.push(urlOf(w.r1))
    await settle(8)
    expect(inputValue(ctx)).toBe(TEXT)
    await typeComment(ctx, TEXT + '。次は甘めに')
    gate.releaseAll()
    await settle(10)
    const first = sentKeys(w.api)[0]
    expect(w.api.commentCount(w.r1)).toBe(1)
    expect(inputValue(ctx), '戻った画面で打ち足した文は消さない').toBe(TEXT + '。次は甘めに')
    const p = pendingOf(ctx, w.me, w.r1)
    expect(p, '打ち足した文は、新しい札の sent: false で預かりに残る').toMatchObject({ body: TEXT + '。次は甘めに', sent: false })
    expect(p!.key).not.toBe(first)
    expect(rowIds(ctx), '戻った画面は一覧を読み直す').toEqual(w.api.commentIds(w.r1))
    await press(ctx)
    expect(sentKeys(w.api)[1], '次は新しい札（送った札のままだと 200 で黙って使われない）').not.toBe(first)
    expect(w.api.commentCount(w.r1)).toBe(2)
  })
})

// 同じ画面のままログインし直す（製品にない道。ログイン画面を通らない＝部品が作り直されない）。念のための守り（決まりの「ログイン（同じ人）」「ログイン（別の人）」）
describe('同じ画面のままログインし直す（念のための守り）', () => {
  it('ログアウト → 同じ画面のまま別の人がログイン：前の人の文を戻さず、置き場を捨てて「別のアカウントのもの」の一言', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    await logoutInPlace(ctx)
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ body: TEXT })
    await loginInPlace(ctx, w.other)
    expect(inputValue(ctx)).toBe('')
    expect(domHas(ctx, DRAFT_MISMATCH)).toBe(true)
    expect(pendingSlot(ctx)).toBeNull()
  })
  it('対：ログアウト → 同じ画面のまま同じ人がログイン：欄に戻す（一言なし）', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    await logoutInPlace(ctx)
    await loginInPlace(ctx, w.me)
    expect(inputValue(ctx)).toBe(TEXT)
    expect(domHas(ctx, DRAFT_MISMATCH)).toBe(false)
  })
  it('送っている間にログアウト → 同じ画面のまま別の人がログイン → 201：別の人の一覧に、前の人のコメントの「削除」を出さない（前の人の返事を混ぜない）', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    const gate = w.api.hold(isCommentPost)
    await press(ctx)
    await logoutInPlace(ctx)
    await loginInPlace(ctx, w.other)
    const newId = 1 // 偽のサーバーの最初のコメントの番号（返事として作る）
    gate.respond(201, { id: newId, author: { id: w.me.id, displayName: w.me.displayName }, body: TEXT, createdAt: '2026-11-27T00:00:00Z', mine: true })
    await settle(10)
    expect(byTestId(ctx, `comment-delete-${newId}`), '前の人の mine の行を、別の人の一覧に足さない').toBeNull()
    expect(rowIds(ctx)).not.toContain(newId)
    expect(inputValue(ctx)).toBe('')
  })
  it('送っている間にログアウト → 同じ画面のまま別の人がログイン → 400：別の人の欄の下にも帯にも、前の人の理由を出さない', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    const gate = w.api.hold(isCommentPost)
    await press(ctx)
    expect(gate.pending).toBe(1)
    await logoutInPlace(ctx)
    await loginInPlace(ctx, w.other)
    gate.respond(400, { code: 'invalid', detail: MSG.invalid, fields: { body: COMMENT_TEXT.long } })
    await settle(10)
    expect(errorText(ctx)).toBe('')
    expect(bandText(ctx)).toBe('')
    expect(inputValue(ctx)).toBe('')
  })
})

describe('書きかけの預かり（SC120。決まりの本体は screen-design-social.md の 2 節「決まり」）', () => {
  it('打って別のレシピへ移る → 預かりに新しい札の sent: false。戻ると欄に戻り、押すとその札で送る', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    expect(pendingSlot(ctx), '打つだけでは預けない（預かりがないとき）').toBeNull()
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    const p = pendingOf(ctx, w.me, w.r1)
    expect(p).toMatchObject({ body: TEXT, sent: false })
    expect(typeof p!.savedAt).toBe('number')
    await ctx.router.push(urlOf(w.r1))
    await settle(8)
    expect(inputValue(ctx)).toBe(TEXT)
    await press(ctx)
    expect(sentKeys(w.api)).toEqual([p!.key])
    expect(pendingSlot(ctx), '成功したら外す（最後の 1 件なら置き場ごと）').toBeNull()
  })

  it('ページが隠れる（pagehide）：部品が外れる前に、その場で預かりに書く', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    await pagehide()
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ body: TEXT, sent: false })
  })

  it('見えなくなる（visibilitychange が hidden）：その場で預かりに書く', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    await hide()
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ body: TEXT, sent: false })
  })

  it('預かりがあるあいだに打つと、その場で書き直す（札はそのまま）。欄を空にすると外す', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    await pagehide()
    const key = pendingOf(ctx, w.me, w.r1)!.key
    await typeComment(ctx, TEXT + '。追記')
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ key, body: TEXT + '。追記', sent: false })
    await typeComment(ctx, '')
    expect(pendingSlot(ctx)).toBeNull()
  })

  it('結果が分からない（sent: true）あとに欄を空にしても、札は残す（文だけ空）', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    w.api.networkDown(isCommentPost)
    await press(ctx)
    const key = sentKeys(w.api)[0]
    await typeComment(ctx, '')
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ key, body: '', sent: true })
  })

  it('閉じて開き直す：欄と札が戻る。前の送信の結果が分からなかった札なら、送り直しても 1 件のまま', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    w.api.lostReply(isCommentPost)
    await press(ctx)
    await ctx.reload(urlOf(w.r1))
    await settle(8)
    expect(inputValue(ctx)).toBe(TEXT)
    await press(ctx)
    const keys = sentKeys(w.api)
    expect(keys[1]).toBe(keys[0])
    expect(w.api.commentCount(w.r1)).toBe(1)
    expect(inputValue(ctx)).toBe('')
  })

  it('壊れた置き場：開くと捨てて「前に書いていた内容を読み取れなかったので、戻せませんでした」', async () => {
    const w = commentsWorld()
    const sessionStorage = new MemoryStorage()
    sessionStorage.setItem(PENDING_COMMENT_KEY, '{こわれた')
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me, sessionStorage })
    await settle(6)
    expect(domHas(ctx, DRAFT_UNREADABLE)).toBe(true)
    expect(sessionStorage.getItem(PENDING_COMMENT_KEY)).toBeNull()
    expect(inputValue(ctx)).toBe('')
  })

  it('別の人の置き場：開くと捨てて「前に書いていた内容は別のアカウントのものなので、戻しませんでした」', async () => {
    const w = commentsWorld()
    const sessionStorage = new MemoryStorage()
    sessionStorage.setItem(PENDING_COMMENT_KEY, slotOf(w.other.id, { [w.r1.id]: { key: 'k-other', body: '別の人の文', sent: false, savedAt: 1 } }))
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me, sessionStorage })
    await settle(6)
    expect(domHas(ctx, DRAFT_MISMATCH)).toBe(true)
    expect(sessionStorage.getItem(PENDING_COMMENT_KEY)).toBeNull()
    expect(inputValue(ctx)).toBe('')
  })

  it('対：自分の置き場の別のレシピの分は、このレシピを開いても触らない', async () => {
    const w = commentsWorld()
    const sessionStorage = new MemoryStorage()
    sessionStorage.setItem(PENDING_COMMENT_KEY, slotOf(w.me.id, { [w.r2.id]: { key: 'k2', body: '卵焼きへ', sent: false, savedAt: 1 } }))
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me, sessionStorage })
    await settle(6)
    expect(inputValue(ctx)).toBe('')
    expect(pendingOf(ctx, w.me, w.r2)).toMatchObject({ key: 'k2', body: '卵焼きへ' })
  })

  it('ログインなしで開いたときは、何も戻さず何も捨てない。同じ人がログインすると戻る', async () => {
    const w = commentsWorld()
    const sessionStorage = new MemoryStorage()
    sessionStorage.setItem(PENDING_COMMENT_KEY, slotOf(w.me.id, { [w.r1.id]: { key: 'k1', body: TEXT, sent: false, savedAt: 1 } }))
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, sessionStorage })
    await settle(6)
    expect(byTestId(ctx, CM.INPUT)).toBeNull()
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ key: 'k1', body: TEXT })
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(w.r1))}`)
    await ctx.logIn(w.me)
    await settle(8)
    expect(ctx.pathname()).toBe(urlOf(w.r1))
    expect(inputValue(ctx)).toBe(TEXT)
    await press(ctx)
    expect(sentKeys(w.api)).toEqual(['k1'])
  })

  it('画面を開いたままログアウト：欄の文を預けてから欄を空にし、ログインのリンクに替える。同じ人がログインし直すと戻る', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(ctx.pathname()).toBe(urlOf(w.r1))
    expect(byTestId(ctx, CM.INPUT)).toBeNull()
    expect(byTestId(ctx, CM.LOGIN)).not.toBeNull()
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ body: TEXT, sent: false })
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(w.r1))}`)
    await ctx.logIn(w.me)
    await settle(8)
    expect(inputValue(ctx)).toBe(TEXT)
  })

  it('ログアウトのあと別の人がログイン：前の人の文を戻さず、置き場を捨てて一言', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    await ctx.router.push(`/login?redirect=${encodeURIComponent(urlOf(w.r1))}`)
    await ctx.logIn(w.other)
    await settle(8)
    expect(inputValue(ctx)).toBe('')
    expect(domHas(ctx, DRAFT_MISMATCH)).toBe(true)
    expect(pendingSlot(ctx)).toBeNull()
  })

  it('置き場に書けない（sessionStorage が満杯）：離れると移った先に「入力を預かれませんでした…」。同じ画面（アプリ）に戻れば、メモリの分が欄に戻る', async () => {
    const w = commentsWorld()
    class FullForComments extends MemoryStorage {
      setItem(k: string, v: string) {
        if (k === PENDING_COMMENT_KEY) throw new Error('QuotaExceededError')
        super.setItem(k, v)
      }
    }
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me, sessionStorage: new FullForComments() })
    await typeComment(ctx, TEXT)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    expect(domHas(ctx, PENDING_NOT_STORED)).toBe(true)
    await ctx.router.push(urlOf(w.r1))
    await settle(8)
    expect(inputValue(ctx)).toBe(TEXT)
  })

  it('401（札を取り直せない）：書いた文を預けてログイン画面へ。同じ人がログインして戻ると欄に戻り、同じ札で送る（S21）', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    await typeComment(ctx, TEXT)
    w.api.revokeAllSessions()
    await press(ctx)
    expect(ctx.pathname()).toBe('/login')
    const key = sentKeys(w.api)[0]
    expect(pendingOf(ctx, w.me, w.r1)).toMatchObject({ key, body: TEXT, sent: false })
    await ctx.logIn(w.me)
    await settle(8)
    expect(ctx.pathname()).toBe(urlOf(w.r1))
    expect(inputValue(ctx)).toBe(TEXT)
    await press(ctx)
    expect(sentKeys(w.api).at(-1)).toBe(key)
    expect(w.api.commentCount(w.r1)).toBe(1)
  })
})
