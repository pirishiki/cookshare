// 画面の部品が共通で使うもの（セッション・お知らせ・預かり）を、provide / inject で渡す
import { inject } from 'vue'
import type { InjectionKey } from 'vue'
import type { Router } from 'vue-router'
import type { createSession } from './session'
import type { Flash } from './flash'
import type { DraftStore, PendingEditStore, PendingPostStore } from './draft'
import type { ListSignal } from './listSignal'
import type { ChangeSignal } from './changeLedger'
import type { CookStore } from './cookStore'
import type { CommentStore } from './commentStore'
import type { PreparePhoto } from './photoPrepare'

export type CookShare = {
  session: ReturnType<typeof createSession>
  flash: Flash
  draft: DraftStore
  /** 結果が分からない失敗のあとの投稿の預かり（番号札ごとの一覧。入力・番号札・savedAt。画面設計書 2.4 節・U14）。draft とは別の置き場 */
  pendingPost: PendingPostStore
  /** 結果が分からない失敗のあとの編集の預かり（レシピごとに 1 つ。入力・読んだ version・savedAt。U13）。draft とは別の置き場 */
  pendingEdit: PendingEditStore
  /**
   * 作ってみた（3-1）の、画面の部品の外で持つもの：送信中の旗・番号札（「人 × レシピ」ごと）・預かり（cookStore.ts）。
   * 詳細の画面を離れて戻っても、送っている間は押せず、結果が分からない失敗のあとは同じ札で送り直す
   */
  cooks: CookStore
  /**
   * コメント（3-4）の書きかけの置き場（commentStore.ts。sessionStorage の cookshare.pendingComment）。アプリに 1 つ
   * （書けないときのメモリの分も、詳細を離れて戻ったときに残るように）
   */
  comments: CommentStore
  router: Router
  randomId: () => string
  /** 写真を送る前に縮める（photoPrepare.ts。失敗も例外でなく結果で返す） */
  preparePhoto: PreparePhoto
  /** いまの時刻（ミリ秒）。預かりの期限の判定に使う（Deps の now。省略時は Date.now） */
  now: () => number
  /** 登録のあと続くログインに失敗したとき、ログイン画面のメール欄に入れておく値（URL に出さないため、ここに置く） */
  prefill: { email: string }
  /**
   * 削除などで一覧の中身が古くなったとき、一覧を読み直させる合図（n が増える）。
   * ids：子の数が変わったかもしれないレシピの番号（screen-design-arrange.md 9 節の「合図の番号」。新しいものが後ろ、最大 50）。
   * 合図は notifyList で出す（n を直接増やさない。番号を積みそこねないため）
   */
  listVersion: ListSignal
  /** 削除されたレシピの番号の一覧（新しいものが後ろ、最大 50）。同じレシピを開いている別の詳細の画面が、読み直して「見つかりませんでした」にするための合図（n が増える） */
  gone: { ids: number[]; n: number }
  /**
   * 一覧に「先頭が変わっていないか、そっと確かめて」と頼む合図（n が増える）。listVersion とちがい、
   * 出ている分（読み進めた分）を置きかえず、失敗しても赤の帯を出さない。時間切れのあとの遅れた読み直しで使う
   */
  listCheck: ListSignal
  /** 「このレシピの写真が変わったかもしれない」の合図（photo-design.md の 5.4）。開いている詳細は写真だけを読み直し、一覧はそのカードの写真を直す */
  photoSignal: ListSignal
  /**
   * 変わったものの台帳の合図（docs/change-ledger.md）。積むのは changeLedger.ts の emitChange だけ（write が呼ぶ）。
   * 読む画面は useChangeReread で受ける
   */
  changes: ChangeSignal
  /** ms あとに fn を呼ぶ。アプリを外したら呼ばない（台帳の 5 秒・15 秒の出し直し） */
  later: (ms: number, fn: () => void) => void
  /** 一覧が古くなったと知らせる（listVersion）。ids は子の数が変わったかもしれないレシピの番号（アレンジの投稿は親、削除は消したレシピの親。なければ空） */
  notifyList: (ids?: readonly number[]) => void
  /**
   * 結果が分からない失敗のあと：いまの一覧を読み直させる（listVersion）。時間切れ（timedOut）なら、サーバーがまだ処理の途中の
   * ことがあるので、少しあと（5 秒・15 秒）にもそっと確かめさせる（listCheck。もとの合図と同じ番号を付ける）。アプリを外したら、残っている確かめはしない。
   * photoIds があれば、時間切れでなくても、5 秒・15 秒に写真の合図（photoSignal）を出し直す（photo-design.md の 5.4）
   */
  rereadListAfter: (e: unknown, ids?: readonly number[], photoIds?: readonly number[]) => void
  /** 札が使えなくなったとき：「もう一度ログインしてください」を出して、いまの画面を戻り先にしてログイン画面へ移る */
  goLogin: () => Promise<void>
}
export const COOKSHARE: InjectionKey<CookShare> = Symbol('cookshare')

export function useCookShare(): CookShare {
  const c = inject(COOKSHARE)
  if (!c) throw new Error('CookShare の文脈がない（createCookShare を通していない）')
  return c
}
