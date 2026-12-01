// ログインに成功したあとの共通の動き（ログイン画面・登録画面）
import { safeRedirect } from './validate'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE } from './draft'
import type { CookShare } from './context'
import { op } from './stashOps'
import { outsideScreen } from './stash'

/**
 * ログインした人に合わせて、預かりを片づける（画面は移さない）。
 * - 別の人の預かりは捨てて、「戻しませんでした」を出す
 * - 壊れた預かり（持ち主も分からないもの）を捨てたら、投稿・編集の画面を開くのを待たず、この場で「読み取れなかった」を出す
 * 知らせは、このあと画面を移っても出し続ける（編集画面から詳細へ移し替えられても出すため navs: 2）
 */
export function settleDraftsAfterLogin(cs: CookShare, userId: number) {
  // ログイン画面へ移るときの預かりも、投稿・編集の預かり（結果が分からない失敗のあと）も、別の人のものは捨てる。
  // 全部を必ず確かめる（|| で片方だけにしない）。受付の画面の口はこの片づけだけに使う（画面の部品の外なので、離れる印はない）
  const st = outsideScreen(cs.stash)
  const otherDraft = st.run(op.draftDiscardIfOtherUser(userId))
  const otherPending = st.run(op.postDiscardIfOtherUser(userId))
  const otherEdit = st.run(op.editDiscardIfOtherUser(userId))
  // 作ってみた（3-1）の預かり（😅 の理由・メモ、コツ、番号札）も、別の人のものは捨てる（本人だけのメモを次の人に見せない）
  const otherCook = st.run(op.cookDiscardIfOtherUser(userId))
  // 壊れた印も、全部を必ず取り出す（|| で片方だけにしない。残った印があとの画面で 2 回目の一言にならないように）
  const brokenDraft = st.draft.takeBroken()
  const brokenPost = st.post.takeBroken()
  const brokenEdit = st.edit.takeBroken()
  const brokenCook = st.cook.takeBroken()
  if (otherDraft || otherPending || otherEdit || otherCook) cs.flash.show(DRAFT_MISMATCH, 'notice', { navigating: true, navs: 2 })
  if (brokenDraft || brokenPost || brokenEdit || brokenCook) cs.flash.show(DRAFT_UNREADABLE, 'notice', { navigating: true, navs: 2 })
}

/** 戻り先は「使う直前に」毎回確かめる（画面設計書 1 節）。別の人の預かりは捨てて、一言出す */
export async function finishLogin(cs: CookShare, userId: number) {
  const target = safeRedirect(cs.router.currentRoute.value.query.redirect)
  // 前の画面の知らせは消してから、預かりの片づけの知らせを出す（片づけの知らせを消さないように）
  cs.flash.clear()
  settleDraftsAfterLogin(cs, userId)
  await cs.router.replace(target)
}
