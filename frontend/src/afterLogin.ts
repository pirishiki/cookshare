// ログインに成功したあとの共通の動き（ログイン画面・登録画面）
import { safeRedirect } from './validate'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE } from './draft'
import type { CookShare } from './context'

/**
 * ログインしたときの預かりの片づけの結果で、一言を出す（画面は移さない）。
 * - 別の人の預かりを捨てていたら、「戻しませんでした」を出す
 * - 壊れた預かり（持ち主も分からないもの）を捨てていたら、投稿・編集の画面を開くのを待たず、この場で「読み取れなかった」を出す
 * 知らせは、このあと画面を移っても出し続ける（編集画面から詳細へ移し替えられても出すため navs: 2）。
 * 片づけそのものは、ログインが通ったときに受付の中で済んでいる（createCookShare が session の受け口 onLogin で行う。ここからは呼べない。
 * 2026-12-02、再レビュー 7 回目の推奨 1・ユーザー決定「ログインの処理の中に移す」：前はここが片づけを呼び、どの画面からでも好きな番号で呼べた）
 */
export function showLoginSettle(cs: CookShare) {
  const r = cs.takeLoginSettle()
  if (r.otherUser) cs.flash.show(DRAFT_MISMATCH, 'notice', { navigating: true, navs: 2 })
  if (r.broken) cs.flash.show(DRAFT_UNREADABLE, 'notice', { navigating: true, navs: 2 })
}

/** 戻り先は「使う直前に」毎回確かめる（画面設計書 1 節）。片づけの結果の一言を出してから移る */
export async function finishLogin(cs: CookShare) {
  const target = safeRedirect(cs.router.currentRoute.value.query.redirect)
  // 前の画面の知らせは消してから、預かりの片づけの知らせを出す（片づけの知らせを消さないように）
  cs.flash.clear()
  showLoginSettle(cs)
  await cs.router.replace(target)
}
