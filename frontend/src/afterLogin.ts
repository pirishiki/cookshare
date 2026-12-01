// ログインに成功したあとの共通の動き（ログイン画面・登録画面）
import { safeRedirect } from './validate'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE } from './draft'
import type { CookShare } from './context'
import { settleOnLogin } from './stash'

/**
 * ログインした人に合わせて、預かりを片づける（画面は移さない）。
 * - 別の人の預かりは捨てて、「戻しませんでした」を出す
 * - 壊れた預かり（持ち主も分からないもの）を捨てたら、投稿・編集の画面を開くのを待たず、この場で「読み取れなかった」を出す
 * 知らせは、このあと画面を移っても出し続ける（編集画面から詳細へ移し替えられても出すため navs: 2）
 */
export function settleDraftsAfterLogin(cs: CookShare, userId: number) {
  // ログイン画面へ移るときの預かりも、投稿・編集・作ってみた（3-1）の預かりも、別の人のものは捨て、壊れた印も全部取り出す。
  // 片づけは受付の中（stash.ts の settleOnLogin）で行い、ここは結果で一言を出すだけ（画面の口は受け取らない。2026-12-02、再レビュー 6 回目）
  const r = settleOnLogin(cs.stash, userId)
  if (r.otherUser) cs.flash.show(DRAFT_MISMATCH, 'notice', { navigating: true, navs: 2 })
  if (r.broken) cs.flash.show(DRAFT_UNREADABLE, 'notice', { navigating: true, navs: 2 })
}

/** 戻り先は「使う直前に」毎回確かめる（画面設計書 1 節）。別の人の預かりは捨てて、一言出す */
export async function finishLogin(cs: CookShare, userId: number) {
  const target = safeRedirect(cs.router.currentRoute.value.query.redirect)
  // 前の画面の知らせは消してから、預かりの片づけの知らせを出す（片づけの知らせを消さないように）
  cs.flash.clear()
  settleDraftsAfterLogin(cs, userId)
  await cs.router.replace(target)
}
