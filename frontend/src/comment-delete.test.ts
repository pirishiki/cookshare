// 3-4 の画面の手順 12：コメントを消す（SC121）のうち、全マスの表（comments-matrix.test.ts）の外のもの。
// 決まりの本体は docs/screen-design-social.md の 2 節「削除」（確認 1 回＝S4・消している最中と消えた合図はアプリ全体で 1 つ＝S33）。
import { describe, it, expect, vi } from 'vitest'
import { mountAt, settle, click, isDisabled, squash } from './testing/harness'
import { MSG, isCommentDelete } from './testing/fakeApi'
import {
  commentsWorld, needSection, rowIds, byTestId, urlOf, deleteBtn, rowMsg, pressDelete, headIdsNow, isHead,
} from './testing/commentsScenes'
import { logoutInPlace, loginInPlace } from './testing/mineScenes'
import { announceCommentDeleted, DELETED_KEEP } from './commentInflight'
import { COOKSHARE, type CookShare } from './context'
import type { Ctx } from './testing/harness'

const csOf = (ctx: Ctx): CookShare => (ctx.container as unknown as { __vue_app__: { _context: { provides: Record<symbol, CookShare> } } }).__vue_app__._context.provides[COOKSHARE as symbol]
import { COMMENT_DELETE, COMMENT_DELETE_CONFIRM, COMMENT_DELETE_NO, COMMENT_DELETE_UNSURE, COMMENT_DELETE_YES } from './socialText'

vi.setConfig({ testTimeout: 30000 })

function setup(authorIsMe = false) {
  const w = commentsWorld()
  const recipe = authorIsMe ? w.api.seedRecipe({ author: w.me, title: '自分の肉じゃが' }) : w.r1
  const otherId = w.api.seedComment(recipe, w.other, '他人のコメント')
  const mineId = w.api.seedComment(recipe, w.me, '自分のコメント')
  return { w, recipe, otherId, mineId }
}

describe('「削除」を出す行（SC121）', () => {
  it('自分のコメントの行にだけ「削除」。他人のコメントには出さない', async () => {
    const { w, recipe, otherId, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    needSection(ctx)
    expect(deleteBtn(ctx, mineId)?.textContent?.trim()).toBe(COMMENT_DELETE)
    expect(deleteBtn(ctx, otherId)).toBeNull()
  })
  it('レシピの作者でも、他人のコメントには「削除」を出さない（要件定義書 4 節）', async () => {
    const { w, recipe, otherId, mineId } = setup(true)
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    expect(deleteBtn(ctx, otherId)).toBeNull()
    expect(deleteBtn(ctx, mineId)).not.toBeNull()
  })
  it('ログインなしでは、どの行にも「削除」を出さない', async () => {
    const { w, recipe, otherId, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api })
    expect(rowIds(ctx)).toEqual([mineId, otherId])
    expect(deleteBtn(ctx, mineId)).toBeNull()
  })
})

describe('確認（S4）', () => {
  it('「削除」で確認「このコメントを消しますか」と「消す」「やめる」。「やめる」は何も送らずに閉じる', async () => {
    const { w, recipe, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    click(deleteBtn(ctx, mineId))
    await settle(2)
    const box = byTestId(ctx, `comment-confirm-${mineId}`)
    expect(squash(box?.textContent ?? '')).toContain(squash(COMMENT_DELETE_CONFIRM))
    expect(byTestId(ctx, `comment-confirm-yes-${mineId}`)?.textContent?.trim()).toBe(COMMENT_DELETE_YES)
    expect(byTestId(ctx, `comment-confirm-no-${mineId}`)?.textContent?.trim()).toBe(COMMENT_DELETE_NO)
    click(byTestId(ctx, `comment-confirm-no-${mineId}`))
    await settle(4)
    expect(byTestId(ctx, `comment-confirm-${mineId}`)).toBeNull()
    expect(w.api.commentDeletes()).toHaveLength(0)
    expect(rowIds(ctx)).toContain(mineId)
  })
  it('「消す」で DELETE /api/comments/{id} を 1 本送り、204 で行を外す（ほかの行は残る）', async () => {
    const { w, recipe, otherId, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    await pressDelete(ctx, mineId)
    await settle(8)
    expect(w.api.commentDeletes().map((r) => r.path)).toEqual([`/api/comments/${mineId}`])
    expect(rowIds(ctx)).toEqual([otherId])
    expect(w.api.commentIds(recipe)).toEqual([otherId])
  })
})

describe('消している間（SC121・S33）', () => {
  it('消している間は、その行の「削除」を押しても確認を出さず、2 本目を送らない', async () => {
    const { w, recipe, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    const gate = w.api.hold(isCommentDelete)
    await pressDelete(ctx, mineId)
    await settle(4)
    expect(gate.pending).toBe(1)
    expect(isDisabled(deleteBtn(ctx, mineId))).toBe(true)
    click(deleteBtn(ctx, mineId))
    await settle(4)
    expect(byTestId(ctx, `comment-confirm-${mineId}`), '確認を出さない').toBeNull()
    expect(w.api.commentDeletes()).toHaveLength(1)
    gate.releaseAll()
    await settle(8)
    expect(rowIds(ctx)).not.toContain(mineId)
  })

  it('消している間に離れて戻る（A→B→A）：戻った画面でも押せず、消せたら戻った画面からも行を外す（消える前に読んだ一覧でも）', async () => {
    const { w, recipe, otherId, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    const gate = w.api.hold(isCommentDelete) // サーバーはまだ消していない（戻った画面の一覧に行が出る）
    await pressDelete(ctx, mineId)
    await settle(4)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    await ctx.router.push(urlOf(recipe))
    await settle(8)
    expect(rowIds(ctx), '前提：戻った画面の一覧は、消す前の中身').toContain(mineId)
    expect(isDisabled(deleteBtn(ctx, mineId)), '戻った画面でも押せない').toBe(true)
    gate.releaseAll()
    await settle(10)
    expect(rowIds(ctx), '消せたので、戻った画面からも行を外す').toEqual([otherId])
    expect(w.api.commentDeletes()).toHaveLength(1)
  })

  it('対：消している間に離れて戻り、結果が分からないときは、戻った画面の行は残り、押せるようになる', async () => {
    const { w, recipe, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    const gate = w.api.hold(isCommentDelete)
    await pressDelete(ctx, mineId)
    await settle(4)
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    await ctx.router.push(urlOf(recipe))
    await settle(8)
    gate.fail()
    await settle(10)
    expect(rowIds(ctx)).toContain(mineId)
    expect(isDisabled(deleteBtn(ctx, mineId))).toBe(false)
  })

  it('先頭から読み直している間に消せたら、読み直しの返事（消す前の中身）は捨てて読み直し直す（消した行を戻さない）', async () => {
    const { w, recipe, otherId, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    const gate = w.api.hold(isHead)
    click(byTestId(ctx, 'comments-reload'))
    await settle(4)
    expect(gate.pending).toBe(1)
    // 読み始めた時点の中身（自分のコメントがまだある）を、止めた読み直しの返事にする
    const stale = await (await w.api.fetch(`/api/recipes/${recipe.id}/comments`)).json()
    await pressDelete(ctx, mineId)
    await settle(8)
    expect(rowIds(ctx)).toEqual([otherId])
    gate.respond(200, stale)
    await settle(10)
    expect(rowIds(ctx), '消す前の中身の返事で、消した行を戻さない').toEqual([otherId])
  })

  it('消している間にログアウト → 同じ画面のまま同じ人がログイン → 401：一言も出さず、ログイン画面へも動かさない（ログアウトを押したあとの札切れ＝judgeExpiry の ignore）', async () => {
    const { w, recipe, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    const gate = w.api.hold(isCommentDelete)
    await pressDelete(ctx, mineId)
    await settle(4)
    await logoutInPlace(ctx)
    await loginInPlace(ctx, w.me)
    gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
    await settle(10)
    expect(ctx.pathname()).toBe(urlOf(recipe))
    expect(rowMsg(ctx, mineId), '「消せたか分かりません」を出さない').toBe('')
  })

  it('覚えている数（DELETED_KEEP）を超えて一度に消えた合図が来たら、どれが消えたか分からないので先頭から読み直す', async () => {
    const { w, recipe } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    const heads = () => w.api.commentGets().filter((r) => r.query.before === undefined).length
    const before = heads()
    const cs = csOf(ctx)
    for (let i = 0; i < DELETED_KEEP + 1; i++) announceCommentDeleted(cs, 100000 + i)
    await settle(8)
    expect(heads(), '先頭から 1 回読み直す').toBe(before + 1)
  })

  it('結果が分からないあと、もう一度押すと一言を消して送り直し、204 で行を外す', async () => {
    const { w, recipe, otherId, mineId } = setup()
    const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
    w.api.networkDown(isCommentDelete)
    await pressDelete(ctx, mineId)
    await settle(8)
    expect(rowMsg(ctx, mineId)).toBe(squash(COMMENT_DELETE_UNSURE))
    click(deleteBtn(ctx, mineId))
    await settle(2)
    expect(rowMsg(ctx, mineId), '次に「削除」を押したら一言を消す').toBe('')
    click(byTestId(ctx, `comment-confirm-yes-${mineId}`))
    await settle(8)
    expect(rowIds(ctx)).toEqual([otherId])
    expect(rowIds(ctx)).toEqual(await headIdsNow(w, recipe))
  })
})
