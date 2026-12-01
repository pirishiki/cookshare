// 預かりの受付（stash.ts）への依頼書（2026-12-01、4-1 の C-F6 の再レビュー 4 回目・ユーザー決定「鍵を渡さない形にする」）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」（ここに書き写さない）。
//
// 画面は書き手（鍵）を持たない。預かりに書く・外すときは、ここの op で依頼書を作り、画面の口の run に渡す（st.run(op.postRemove(key))）。
// 依頼書は、ここで作った物だけを受付が本物と見る（作った物を、この部品の中だけの WeakMap に覚える。形を写した偽物・自分で組んだ物は run が受け付けない）。
// 依頼書の中身は「受付の中の書き手に何をさせるか」の関数で、画面からは呼べない（書き手を持たないので）。
// 結果の型（書けたか・押し出した件数など）は、書き手の同じ口の結果の型のまま返る。
import type { Draft, PendingEdit, PendingPost } from './draft'
import type { PendingCookSend, PendingTip } from './cookStore'
import type { StashWriter } from './stash'

/** 受付だけが知る、依頼書の中身の置き場（WeakMap に入っている物だけが本物） */
const minted = new WeakMap<object, (w: StashWriter) => unknown>()

/** 依頼書（結果の型 R つき）。中身は持たない（画面から見えるのは、この型の印だけ） */
export type StashOp<R> = { readonly __stashOp: R }

function seal<R>(apply: (w: StashWriter) => R): StashOp<R> {
  const token = Object.freeze({}) as StashOp<R>
  minted.set(token, apply)
  return token
}

/**
 * 依頼書を受付の中の書き手で実行する（stash.ts の run だけが呼ぶ）。封のない物は例外で止める（黙って何もしない形にしない：
 * 書いたつもりで書けていない入力が残るため）
 */
export function applyOp<R>(o: StashOp<R>, w: StashWriter): R {
  const apply = typeof o === 'object' && o !== null ? minted.get(o) : undefined
  if (!apply) throw new Error('受付の依頼書ではない（stashOps.ts の op で作った物だけを run に渡す）')
  return apply(w) as R
}

type CookPart = { cook?: PendingCookSend | null; tip?: PendingTip; dropTip?: number }

/** 依頼書を作る口（書き手の書く・外す口と 1 対 1） */
export const op = {
  // ログイン画面へ移るときの預かり（draft）
  draftSave: (d: Draft, opts?: { navs?: number }) => seal((w) => w.draft.save(d, opts)),
  draftClear: () => seal((w) => w.draft.clear()),
  draftDiscardIfOtherUser: (userId: number) => seal((w) => w.draft.discardIfOtherUser(userId)),
  // 投稿の預かり
  postUpsert: (entry: PendingPost) => seal((w) => w.post.upsert(entry)),
  postRemove: (key: string) => seal((w) => w.post.remove(key)),
  postDiscardIfOtherUser: (userId: number) => seal((w) => w.post.discardIfOtherUser(userId)),
  // 編集の預かり
  editSave: (entry: PendingEdit) => seal((w) => w.edit.save(entry)),
  editRemove: (recipeId: number) => seal((w) => w.edit.remove(recipeId)),
  editDiscardIfOtherUser: (userId: number) => seal((w) => w.edit.discardIfOtherUser(userId)),
  // 作ってみたの預かり
  cookPut: (userId: number, recipeId: number, part: CookPart, at: number, opts?: { exactSent?: boolean }) =>
    seal((w) => w.cook.put(userId, recipeId, part, at, opts)),
  cookDropPending: (userId: number, recipeId: number, key: string, at: number) => seal((w) => w.cook.dropPendingCook(userId, recipeId, key, at)),
  cookMarkSent: (userId: number, recipeId: number, key: string, at: number) => seal((w) => w.cook.markPendingSent(userId, recipeId, key, at)),
  cookDropTip: (userId: number, recipeId: number, cookId: number, at: number, bodies?: string[]) =>
    seal((w) => w.cook.dropPendingTip(userId, recipeId, cookId, at, bodies)),
  cookDiscardIfOtherUser: (userId: number) => seal((w) => w.cook.discardIfOtherUser(userId)),
}
