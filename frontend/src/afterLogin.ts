// ログインに成功したあとの共通の動き（ログイン画面・登録画面）
import { safeRedirect } from './validate'
import { DRAFT_MISMATCH } from './draft'
import type { CookShare } from './context'

/** 戻り先は「使う直前に」毎回確かめる（画面設計書 1 節）。別の人の預かりは捨てて、一言出す */
export async function finishLogin(cs: CookShare, userId: number) {
  const target = safeRedirect(cs.router.currentRoute.value.query.redirect)
  if (cs.draft.discardIfOtherUser(userId)) {
    // 移った先で、編集画面から詳細へ移し替えられても出し続ける（navs: 2）
    cs.flash.show(DRAFT_MISMATCH, 'notice', { navigating: true, navs: 2 })
  } else {
    cs.flash.clear()
  }
  await cs.router.replace(target)
}
