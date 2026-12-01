// 3-4 の画面の手順 9：コメントの一覧（詳細の「みんなのコツ」の下）の読み方と読み進め。SC122。
// 実装が守る名前の一覧は src/testing/commentsScenes.ts の先頭。仕様：docs/screen-design-social.md の 2 節「一覧」と、
// 読み進めの決まり（screen-design-stage3.md の 2.1 節。みんなのコツと同じ）。届く順・人・離れたの全マスは src/comment-list-matrix.test.ts。
// 足した場面：0 件（対：1 件）・1 行の中身（作者は文字だけ・日時・本文・数を出さない見出し）・サーバーの並びのまま・改行と折り返し・
//   読めない 6 通り・時間切れ・もう一度読む（対）・404・札あり／なし・401（1 回だけ取り直す）・20 件ずつ（ちょうど 20 件の対）・
//   2 回押し・同じ番号が 2 回・続きの失敗・先頭から読み直す（0 件でも出る・閉じる・押している間は押せない）・人が変わった直後に前の人の行を出さない。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, controls, isDisabled, type Ctx } from './testing/harness'
import { isCommentsGet, json, MSG, type FakeUser } from './testing/fakeApi'
import { UNCERTAIN_KINDS, CK } from './testing/cooksScenes'
import {
  commentsWorld, seedComments, needSection, needRow, rowIds, sectionText, byTestId, urlOf, commentReads, moreBtn, needMore,
  reloadBtn, needReload, isHead, isCont, headIdsNow, CM, type CommentsWorld,
} from './testing/commentsScenes'
import { COMMENTS_HEADING, COMMENTS_EMPTY, COMMENTS_LOAD_FAIL, COMMENTS_RECIPE_GONE } from './socialText'
import { MINE_MORE, MINE_MORE_FAIL, MINE_RETRY, MINE_RELOAD, MINE_LOADING } from './mineText'
import { localDateTime } from './format'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

/** who が null ならログインなしで開く（undefined を渡すと既定値の me になるので、ログインなしは null で書く） */
const open = (w: CommentsWorld, who: FakeUser | null = w.me, recipe = w.r1) => mountAt(urlOf(recipe), { api: w.api, user: who ?? undefined })
const retryButtons = (ctx: Ctx) => controls(needSection(ctx), MINE_RETRY)

describe('localDateTime：コメントの日時（端末の時刻で YYYY-MM-DD HH:MM。S29）', () => {
  it('端末の時刻の年月日と時分。1 桁は 0 で埋める。読めない値はそのまま返す（「0 件」や空にしない）', () => {
    const d = new Date(2026, 0, 5, 7, 3, 59) // 端末の時刻
    expect(localDateTime(d.toISOString())).toBe('2026-01-05 07:03')
    const e = new Date(2026, 10, 27, 23, 59, 0)
    expect(localDateTime(e.toISOString())).toBe('2026-11-27 23:59')
    expect(localDateTime('こわれた')).toBe('こわれた')
  })
})

describe('SC122：コメントの欄（0 件・1 行の中身）', () => {
  it('見出しは「コメント」だけ（数を出さない＝S3）。欄は「みんなのコツ」の欄より下', async () => {
    const w = commentsWorld()
    seedComments(w, 3)
    const ctx = await open(w)
    const sec = needSection(ctx)
    expect(sec.querySelector('h2')?.textContent?.trim()).toBe(COMMENTS_HEADING)
    const tips = byTestId(ctx, 'tips-section')
    expect(tips, '前提：みんなのコツの欄がある').not.toBeNull()
    expect(tips!.compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING, 'コツの欄より後ろ').toBeTruthy()
  })

  it('0 件は「まだコメントはありません」。行は出ない。対：1 件あれば、その一言は出ない。開いたとき 1 回だけ読む', async () => {
    const w = commentsWorld()
    const ctx = await open(w)
    expect(sectionText(ctx)).toContain(COMMENTS_EMPTY)
    expect(rowIds(ctx)).toEqual([])
    expect(commentReads(w.api, w.r1), '開いたとき、そのレシピのコメントを 1 回読む').toHaveLength(1)

    const w2 = commentsWorld()
    const [id] = seedComments(w2, 1)
    const ctx2 = await open(w2)
    expect(rowIds(ctx2)).toEqual([id])
    expect(sectionText(ctx2)).not.toContain(COMMENTS_EMPTY)
  })

  it('1 行：作者の表示名（3-6 でユーザーの画面へのリンクにした＝S19 の済み）・日時（YYYY-MM-DD HH:MM）・本文', async () => {
    const w = commentsWorld()
    const id = w.api.seedComment(w.r1, w.other, 'おいしかったです')
    const ctx = await open(w)
    const row = needRow(ctx, id)
    const author = byTestId(ctx, `comment-author-${id}`)
    expect(author?.textContent?.trim()).toBe(w.other.displayName)
    // 作者名は /users/{author.id} へのリンク（形の外れた番号のときはリンクにしない＝user-view.test.ts の SC124）
    expect([...row.querySelectorAll('a')].map((a) => a.getAttribute('href')), '作者名のリンクは 1 つ').toEqual([`/users/${w.other.id}`])
    const created = ((await (await w.api.fetch(`/api/recipes/${w.r1.id}/comments`)).json()) as { items: { createdAt: string }[] }).items[0].createdAt
    expect(byTestId(ctx, `comment-date-${id}`)?.textContent?.trim()).toBe(localDateTime(created))
    expect(byTestId(ctx, `comment-body-${id}`)?.textContent).toBe('おいしかったです')
  })

  it('一覧は、サーバーが返した並びのまま（画面で並べかえない）', async () => {
    const w = commentsWorld()
    const ids = seedComments(w, 3)
    w.api.intercept(isCommentsGet, async (_req, next) => {
      const body = await (await next()).clone().json()
      body.items.reverse()
      return json(200, body)
    })
    const ctx = await open(w)
    expect(rowIds(ctx), 'サーバーの返した逆の並び（番号の小さい順）のまま').toEqual(ids)
  })

  it('本文は改行を残し（pre-wrap）、長い英数字は折り返す（overflow-wrap）。HTML のような文は字として出す', async () => {
    const w = commentsWorld()
    const long = 'a'.repeat(200)
    const text = `一行目\n二行目 ${long} <b>太字</b>`
    const id = w.api.seedComment(w.r1, w.other, text)
    const ctx = await open(w)
    const body = byTestId(ctx, `comment-body-${id}`)
    expect(body).not.toBeNull()
    const st = getComputedStyle(body!)
    expect(st.whiteSpace).toBe('pre-wrap')
    expect(st.overflowWrap).toBe('anywhere')
    expect(body!.textContent).toBe(text)
    expect(body!.querySelector('b'), 'HTML として解釈しない').toBeNull()
  })

  it.each([
    ['items が配列でない', { items: {}, nextBefore: null }],
    ['nextBefore が文字', { items: [], nextBefore: '3' }],
    ['nextBefore が 0', { items: [], nextBefore: 0 }],
    ['行の id が 0', { items: [{ id: 0, author: { id: 1, displayName: 'a' }, body: 'x', createdAt: '2026-11-27T00:00:00Z', mine: false }], nextBefore: null }],
    ['行の body が数', { items: [{ id: 1, author: { id: 1, displayName: 'a' }, body: 1, createdAt: '2026-11-27T00:00:00Z', mine: false }], nextBefore: null }],
    ['行の author がない', { items: [{ id: 1, body: 'x', createdAt: '2026-11-27T00:00:00Z', mine: false }], nextBefore: null }],
    ['行の createdAt がない', { items: [{ id: 1, author: { id: 1, displayName: 'a' }, body: 'x', mine: false }], nextBefore: null }],
    ['行の mine が文字', { items: [{ id: 1, author: { id: 1, displayName: 'a' }, body: 'x', createdAt: '2026-11-27T00:00:00Z', mine: 'no' }], nextBefore: null }],
  ])('形が外れた返事（%s）：「読み込めませんでした」と「もう一度読む」。「まだコメントはありません」と言わない', async (_name, body) => {
    const w = commentsWorld()
    w.api.intercept(isCommentsGet, async () => json(200, body))
    const ctx = await open(w)
    expect(sectionText(ctx)).toContain(COMMENTS_LOAD_FAIL)
    expect(sectionText(ctx)).not.toContain(COMMENTS_EMPTY)
    expect(retryButtons(ctx)).toHaveLength(1)
  })

  it('同じページに同じ番号が 2 回あっても 1 つにまとめる', async () => {
    const w = commentsWorld()
    const [a, b] = seedComments(w, 2)
    w.api.intercept(isCommentsGet, async (_req, next) => {
      const body = await (await next()).clone().json()
      return json(200, { ...body, items: [...body.items, body.items[0]] })
    })
    const ctx = await open(w)
    expect(rowIds(ctx)).toEqual([b, a])
  })
})

describe('SC122：読めない・通信切れ・時間切れ・404', () => {
  it.each(UNCERTAIN_KINDS)('$name：欄の中に「コメントを読み込めませんでした」と「もう一度読む」。詳細のほかの部分（題・「作ってみた」）は出す', async ({ arm }) => {
    const w = commentsWorld()
    seedComments(w, 1)
    arm(w.api, isCommentsGet)
    const ctx = await open(w)
    expect(sectionText(ctx)).toContain(COMMENTS_LOAD_FAIL)
    expect(sectionText(ctx), '読めなかったのに「ない」と言わない').not.toContain(COMMENTS_EMPTY)
    expect(retryButtons(ctx)).toHaveLength(1)
    expect(reloadBtn(ctx), '読めないときは「先頭から読み直す」を出さない（「もう一度読む」だけ）').toBeNull()
    expect(ctx.has('肉じゃが')).toBe(true)
    expect(ctx.has(CK.SECTION)).toBe(true)
  })

  it('時間切れ（30 秒）：同じ一言と「もう一度読む」。そのあとしばらくたっても、勝手に変わらない', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const w = commentsWorld()
    seedComments(w, 1)
    const ctx = await open(w, w.me, w.r2)
    w.api.hangUntilTimeout(isCommentsGet)
    await ctx.router.push(urlOf(w.r1))
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(sectionText(ctx)).toContain(COMMENTS_LOAD_FAIL)
    await vi.advanceTimersByTimeAsync(20_000)
    await settle(8)
    expect(sectionText(ctx)).toContain(COMMENTS_LOAD_FAIL)
    expect(commentReads(w.api, w.r1), '勝手に読み直さない（1 回だけ）').toHaveLength(1)
  })

  it('「もう一度読む」を押すと読み直す。読めたら行が出て、失敗の一言と「もう一度読む」は消える（対）', async () => {
    const w = commentsWorld()
    const [id] = seedComments(w, 1)
    w.api.networkDown(isCommentsGet)
    const ctx = await open(w)
    expect(rowIds(ctx)).toEqual([])
    click(retryButtons(ctx)[0])
    await settle(6)
    expect(rowIds(ctx)).toEqual([id])
    expect(sectionText(ctx)).not.toContain(COMMENTS_LOAD_FAIL)
    expect(retryButtons(ctx)).toHaveLength(0)
    expect(commentReads(w.api, w.r1)).toHaveLength(2)
  })

  it('一覧の 404（レシピが消えた）：欄の中身を「このレシピは削除されました」に置きかえる。「もう一度読む」・「先頭から読み直す」は出さない。見出しは残る', async () => {
    const w = commentsWorld()
    seedComments(w, 1)
    w.api.replyError(isCommentsGet, 404, 'not_found', MSG.notFound)
    const ctx = await open(w)
    expect(byTestId(ctx, CM.GONE)?.textContent?.trim()).toBe(COMMENTS_RECIPE_GONE)
    expect(retryButtons(ctx)).toHaveLength(0)
    expect(reloadBtn(ctx)).toBeNull()
    expect(sectionText(ctx)).not.toContain(COMMENTS_LOAD_FAIL)
    expect(needSection(ctx).querySelector('h2')?.textContent?.trim()).toBe(COMMENTS_HEADING)
  })
})

describe('SC122：札と 401', () => {
  it('ログインなしでも読める（Authorization を付けない）。ログイン中は札を付ける（対）', async () => {
    const w = commentsWorld()
    const [id] = seedComments(w, 1)
    const anon = await open(w, null)
    expect(rowIds(anon)).toEqual([id])
    expect(commentReads(w.api, w.r1)[0].headers['authorization']).toBeUndefined()

    const w2 = commentsWorld()
    seedComments(w2, 1)
    await open(w2)
    expect(commentReads(w2.api, w2.r1)[0].headers['authorization']).toMatch(/^Bearer .+/)
  })

  it('札が切れていて 401：札を取り直して読み直す。行が出る', async () => {
    const w = commentsWorld()
    const [id] = seedComments(w, 1)
    const ctx = await open(w, w.me, w.r2)
    w.api.expireAccessTokens()
    await ctx.router.push(urlOf(w.r1))
    await settle(10)
    expect(rowIds(ctx)).toEqual([id])
  })

  it('401 が続いても、読み直すのは 1 回だけ（読む要求は、ちょうど 2 回）', async () => {
    const w = commentsWorld()
    seedComments(w, 1)
    const ctx = await open(w, w.me, w.r2)
    w.api.replyError(isCommentsGet, 401, 'unauthorized', MSG.unauthorized, undefined, { times: 20 })
    w.api.clearCalls()
    await ctx.router.push(urlOf(w.r1))
    await settle(12)
    expect(commentReads(w.api, w.r1)).toHaveLength(2)
    expect(ctx.has('肉じゃが')).toBe(true)
  })

  it('人が変わった（ログアウト）直後：先頭から読み直す返事が届くまで、前の人の行を出さない。届いたら行が出る', async () => {
    const w = commentsWorld()
    const ids = seedComments(w, 3)
    const ctx = await open(w)
    expect(rowIds(ctx)).toHaveLength(3)
    const g = w.api.hold(isHead)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(6)
    expect(g.pending, '読み直しの要求が本当に止まっている').toBe(1)
    expect(rowIds(ctx), '前の人の行を、読み直しの返事が届くまで出さない').toEqual([])
    g.releaseAll()
    await settle(6)
    expect(rowIds(ctx)).toEqual([...ids].reverse())
  })
})

describe('SC122：20 件ずつ読み進める', () => {
  it('45 件：20 → 40 → 45。続きの要求は、最初の返事の nextBefore（数）をそのまま付ける。最後は「もっと見る」が消える', async () => {
    const w = commentsWorld()
    const ids = seedComments(w, 45)
    const page1 = (await (await w.api.fetch(`/api/recipes/${w.r1.id}/comments`)).json()) as { nextBefore: number | null }
    expect(typeof page1.nextBefore, '前提：続きの目印は数').toBe('number')
    const ctx = await open(w)
    expect(rowIds(ctx)).toEqual(ids.slice(-20).reverse())
    expect(needMore(ctx).textContent?.trim()).toBe(MINE_MORE)
    w.api.clearCalls()
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-40).reverse())
    expect(commentReads(w.api, w.r1)).toHaveLength(1)
    expect(commentReads(w.api, w.r1)[0].query.before).toBe(String(page1.nextBefore))
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toEqual([...ids].reverse())
    expect(moreBtn(ctx)).toBeNull()
  })

  it('ちょうど 20 件なら「もっと見る」は出ない。対：21 件なら出る', async () => {
    const w = commentsWorld()
    seedComments(w, 20)
    const ctx = await open(w)
    expect(rowIds(ctx)).toHaveLength(20)
    expect(moreBtn(ctx)).toBeNull()
    const w2 = commentsWorld()
    seedComments(w2, 21)
    const ctx2 = await open(w2)
    expect(moreBtn(ctx2)).not.toBeNull()
  })

  it('続きを読んでいる間は「もっと見る」を押せない（aria-disabled）。2 回押しても要求は 1 つ', async () => {
    const w = commentsWorld()
    seedComments(w, 45)
    const ctx = await open(w)
    const gate = w.api.hold(isCont)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    expect(isDisabled(needMore(ctx))).toBe(true)
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending, '2 回押しても要求は 1 つ').toBe(1)
    gate.releaseAll()
    await settle(6)
    expect(rowIds(ctx)).toHaveLength(40)
    expect(isDisabled(needMore(ctx)), '返事のあとは、また押せる（対）').toBe(false)
  })

  it('続きの返事に、すでに出した行が混ざっても 1 つにまとめる', async () => {
    const w = commentsWorld()
    seedComments(w, 45)
    const ctx = await open(w)
    const firstShown = rowIds(ctx)[19]
    const gate = w.api.hold(isCont)
    click(needMore(ctx))
    await settle(4)
    gate.releaseMapped((body) => ({ ...body, items: [{ ...body.items[0], id: firstShown }, ...body.items] }))
    await settle(6)
    const got = rowIds(ctx)
    expect(new Set(got).size).toBe(got.length)
    expect(got).toHaveLength(40)
  })

  it('続きの失敗：出した行は消さない。欄の下に「つづきを読み込めませんでした」と「もう一度読む」。押すと同じ目印で読み直す', async () => {
    const w = commentsWorld()
    const ids = seedComments(w, 45)
    const ctx = await open(w)
    w.api.networkDown(isCont)
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toEqual(ids.slice(-20).reverse())
    expect(sectionText(ctx)).toContain(MINE_MORE_FAIL)
    const retry = retryButtons(ctx)
    expect(retry).toHaveLength(1)
    w.api.clearCalls()
    click(retry[0])
    await settle(6)
    expect(commentReads(w.api, w.r1)[0].query.before).toBe(String(ids[45 - 20]))
    expect(rowIds(ctx)).toEqual(ids.slice(-40).reverse())
    expect(sectionText(ctx)).not.toContain(MINE_MORE_FAIL)
  })
})

describe('SC122：一覧の下の「先頭から読み直す」', () => {
  it.each([0, 5, 45])('コメント %i 件：一覧の下に、いつも出る。押せる。行より後ろ', async (n) => {
    const w = commentsWorld()
    seedComments(w, n)
    const ctx = await open(w)
    expect(needReload(ctx).textContent?.trim()).toBe(MINE_RELOAD)
    expect(isDisabled(needReload(ctx))).toBe(false)
    const all = Array.from(needSection(ctx).querySelectorAll('[data-testid]'))
    const at = all.indexOf(needReload(ctx))
    expect(all.slice(at + 1).filter((e) => /^comment-\d+$/.test(e.getAttribute('data-testid') ?? ''))).toEqual([])
  })

  it('押すと先頭から 1 回読み直し（目印なし）、読み進めた分は閉じる（40 件 → 20 件）', async () => {
    const w = commentsWorld()
    const ids = seedComments(w, 45)
    const ctx = await open(w)
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).toHaveLength(40)
    w.api.clearCalls()
    click(needReload(ctx))
    await settle(6)
    const reads = commentReads(w.api, w.r1)
    expect(reads).toHaveLength(1)
    expect(reads[0].query.before).toBeUndefined()
    expect(rowIds(ctx)).toEqual(ids.slice(-20).reverse())
  })

  it('読んでいる間は押せない（aria-disabled）。「もっと見る」も押せない。2 回押しても要求は 1 つ', async () => {
    const w = commentsWorld()
    seedComments(w, 25)
    const ctx = await open(w)
    const gate = w.api.hold(isHead)
    const gMore = w.api.hold(isCont)
    click(needReload(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    expect(isDisabled(needReload(ctx))).toBe(true)
    // 読んでいる間は文言も変える（送るボタンの「送っています…」と同じ考え。4-1 の画面の小さい C-F7）
    expect(needReload(ctx).textContent?.trim()).toBe(MINE_LOADING)
    expect(isDisabled(needMore(ctx))).toBe(true)
    click(needReload(ctx))
    click(needMore(ctx))
    await settle(4)
    expect(gate.pending).toBe(1)
    expect(gMore.pending, '読み直している間に続きを送らない').toBe(0)
    gate.releaseAll()
    await settle(6)
    gMore.remove()
    expect(isDisabled(needReload(ctx))).toBe(false)
    expect(needReload(ctx).textContent?.trim(), '読み終えたら元の文言').toBe(MINE_RELOAD)
  })

  it('開いた直後の読み込み中は「もっと見る」も「先頭から読み直す」もまだ出ていない（重ねて押せる所がない）。読めたら出る（対）', async () => {
    const w = commentsWorld()
    seedComments(w, 25)
    const gate = w.api.hold(isHead)
    const ctx = await open(w)
    await settle(4)
    expect(gate.pending, '前提：開いた直後の読み込みが止まっている').toBe(1)
    expect(reloadBtn(ctx), '「先頭から読み直す」はまだない').toBeNull()
    expect(moreBtn(ctx), '「もっと見る」はまだない').toBeNull()
    gate.releaseAll()
    await settle(6)
    expect(reloadBtn(ctx), '対：読めたら出る').not.toBeNull()
    expect(moreBtn(ctx), '対：25 件なら「もっと見る」も出る').not.toBeNull()
  })

  it('取り戻せる：読み進めている間に新しいコメントが書かれると、ページ送りでは出ない。「先頭から読み直す」で先頭に出る', async () => {
    const w = commentsWorld()
    seedComments(w, 25)
    const ctx = await open(w)
    const fresh = w.api.seedComment(w.r1, w.third, '新しいコメント')
    click(needMore(ctx))
    await settle(6)
    expect(rowIds(ctx)).not.toContain(fresh)
    click(needReload(ctx))
    await settle(6)
    expect(rowIds(ctx)[0]).toBe(fresh)
    expect(rowIds(ctx)).toEqual(await headIdsNow(w))
  })

  it('読み直しが通信切れ：「読み込めませんでした」と「もう一度読む」（読み進めた行を古いまま出し続けない）', async () => {
    const w = commentsWorld()
    seedComments(w, 25)
    const ctx = await open(w)
    w.api.networkDown(isHead)
    click(needReload(ctx))
    await settle(6)
    expect(retryButtons(ctx)).toHaveLength(1)
    expect(rowIds(ctx)).toEqual([])
  })
})

describe('SC122：印（フォーカス）の行き先（C3）', () => {
  it('「もう一度読む」で読めたら、印は見出しへ（押したボタンが消えるので）', async () => {
    const w = commentsWorld()
    seedComments(w, 2)
    w.api.networkDown(isCommentsGet, { times: 1 })
    const ctx = await open(w)
    const b = retryButtons(ctx)[0]
    b.focus()
    click(b)
    await settle(6)
    expect(document.activeElement).toBe(needSection(ctx).querySelector('h2'))
  })

  it('最後のページを読んで「もっと見る」が消えたら、印は足した最初の行へ', async () => {
    const w = commentsWorld()
    const ids = seedComments(w, 25)
    const ctx = await open(w)
    const b = needMore(ctx)
    b.focus()
    click(b)
    await settle(6)
    expect(moreBtn(ctx)).toBeNull()
    expect(document.activeElement).toBe(needRow(ctx, ids[25 - 21]))
  })
})
