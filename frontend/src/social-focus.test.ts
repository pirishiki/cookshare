// 3-4 の画面の手順 14：コメントの欄の印（フォーカス）の行き先（C3）。決まりの本体は docs/screen-design-social.md の 2 節「印（フォーカス）の行き先」。
// jsdom でも、消えた要素にあった印は body になる（本物のブラウザと同じ）。押すときは、そのボタンに印を置いてから押す（キーボードで押したのと同じ）。
import { describe, it, expect, vi } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { isCommentDelete, isCommentPost } from './testing/fakeApi'
import { commentsWorld, urlOf, byTestId, deleteBtn, typeComment, needSubmit, CM } from './testing/commentsScenes'

vi.setConfig({ testTimeout: 30000 })

/** 印を置いてから押す */
async function pressWithFocus(el: HTMLElement | null) {
  if (!el) throw new Error('押したい要素が見つからない')
  el.focus()
  el.click()
  await settle(6)
}
const active = () => document.activeElement as HTMLElement | null
const tid = (el: Element | null) => el?.getAttribute('data-testid') ?? el?.tagName ?? 'なし'

async function openWithMine() {
  const w = commentsWorld()
  const before = w.api.seedComment(w.r1, w.other, '前に書かれた')
  const mineId = w.api.seedComment(w.r1, w.me, '自分のコメント')
  const after = w.api.seedComment(w.r1, w.other, 'あとから書かれた')
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  await settle(6)
  return { w, ctx, mineId, before, after }
}

describe('コメントの印の行き先（C3）', () => {
  it('「削除」→ 確認の「消す」へ。「やめる」→ その行の「削除」へ', async () => {
    const { ctx, mineId } = await openWithMine()
    await pressWithFocus(deleteBtn(ctx, mineId))
    expect(tid(active())).toBe(`comment-confirm-yes-${mineId}`)
    await pressWithFocus(byTestId(ctx, `comment-confirm-no-${mineId}`))
    expect(tid(active())).toBe(`comment-delete-${mineId}`)
  })

  it('「消す」→ 送っている間はその行の「削除」へ。消えたら次の行（下の行）へ', async () => {
    const { w, ctx, mineId, before } = await openWithMine()
    await pressWithFocus(deleteBtn(ctx, mineId))
    const gate = w.api.hold(isCommentDelete)
    await pressWithFocus(byTestId(ctx, `comment-confirm-yes-${mineId}`))
    expect(gate.pending).toBe(1)
    expect(tid(active()), '確認が閉じても、印はその行の「削除」に').toBe(`comment-delete-${mineId}`)
    gate.releaseAll()
    await settle(8)
    expect(tid(active()), '消えたら次の行へ（新しい順なので、下は前に書かれたコメント）').toBe(`comment-${before}`)
  })

  it('1 行だけを消したら、見出し「コメント」へ', async () => {
    const w = commentsWorld()
    const mineId = w.api.seedComment(w.r1, w.me, 'ひとつだけ')
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    await settle(6)
    await pressWithFocus(deleteBtn(ctx, mineId))
    await pressWithFocus(byTestId(ctx, `comment-confirm-yes-${mineId}`))
    await settle(4)
    expect(active()?.tagName).toBe('H2')
    expect(active()?.textContent?.trim()).toBe('コメント')
  })

  it('いちばん下の行を消したら、前（上）の行へ', async () => {
    const w = commentsWorld()
    const mineId = w.api.seedComment(w.r1, w.me, '古い自分のコメント')
    const upper = w.api.seedComment(w.r1, w.other, '新しい他人のコメント')
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    await settle(6)
    await pressWithFocus(deleteBtn(ctx, mineId))
    await pressWithFocus(byTestId(ctx, `comment-confirm-yes-${mineId}`))
    await settle(4)
    expect(tid(active())).toBe(`comment-${upper}`)
  })

  it('403・分からない：その行の「削除」のまま（ページの先頭へ落ちない）', async () => {
    const { w, ctx, mineId } = await openWithMine()
    w.api.networkDown(isCommentDelete)
    await pressWithFocus(deleteBtn(ctx, mineId))
    await pressWithFocus(byTestId(ctx, `comment-confirm-yes-${mineId}`))
    await settle(4)
    expect(tid(active())).toBe(`comment-delete-${mineId}`)
  })

  it('「もう一度送る」→ 帯が消えるので「コメントする」へ', async () => {
    const w = commentsWorld()
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    await settle(6)
    await typeComment(ctx, 'ほくほくでした')
    w.api.networkDown(isCommentPost)
    await pressWithFocus(needSubmit(ctx))
    const resend = byTestId(ctx, CM.RESEND)
    expect(resend).not.toBeNull()
    await pressWithFocus(resend)
    expect(tid(active())).toBe(CM.SUBMIT)
  })
})
