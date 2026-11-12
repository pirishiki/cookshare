// ログインに成功したあとの共通の動き（ログイン画面・登録画面）
import { safeRedirect } from './validate'
import { DRAFT_MISMATCH } from './draft'
import type { CookShare } from './context'

/** 戻り先は「使う直前に」毎回確かめる（画面設計書 1 節）。別の人の預かりは捨てて、一言出す */
export async function finishLogin(cs: CookShare, userId: number) {
  const target = safeRedirect(cs.router.currentRoute.value.query.redirect)
  // ログイン画面へ移るときの預かりも、投稿・編集の預かり（結果が分からない失敗のあと）も、別の人のものは捨てる。
  // 全部を必ず確かめる（|| で片方だけにしない）
  const otherDraft = cs.draft.discardIfOtherUser(userId)
  const otherPending = cs.pendingPost.discardIfOtherUser(userId)
  const otherEdit = cs.pendingEdit.discardIfOtherUser(userId)
  if (otherDraft || otherPending || otherEdit) {
    // 移った先で、編集画面から詳細へ移し替えられても出し続ける（navs: 2）
    cs.flash.show(DRAFT_MISMATCH, 'notice', { navigating: true, navs: 2 })
  } else {
    cs.flash.clear()
  }
  await cs.router.replace(target)
}
