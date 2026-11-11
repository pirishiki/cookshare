// 画面の部品が共通で使うもの（セッション・お知らせ・預かり）を、provide / inject で渡す
import { inject } from 'vue'
import type { InjectionKey } from 'vue'
import type { Router } from 'vue-router'
import type { createSession } from './session'
import type { Flash } from './flash'
import type { DraftStore } from './draft'

export type CookShare = {
  session: ReturnType<typeof createSession>
  flash: Flash
  draft: DraftStore
  router: Router
  randomId: () => string
  /** 登録のあと続くログインに失敗したとき、ログイン画面のメール欄に入れておく値（URL に出さないため、ここに置く） */
  prefill: { email: string }
  /** 削除などで一覧の中身が古くなったとき、一覧を読み直させる合図（n が増える） */
  listVersion: { n: number }
  /** 削除されたレシピの番号の一覧（新しいものが後ろ、最大 50）。同じレシピを開いている別の詳細の画面が、読み直して「見つかりませんでした」にするための合図（n が増える） */
  gone: { ids: number[]; n: number }
  /**
   * 結果が分からない失敗のあと：いまの一覧を読み直させる。時間切れ（timedOut）なら、サーバーがまだ処理の途中のことがあるので、
   * 少しあと（5 秒・15 秒）にも読み直させる。アプリを外したら、残っている読み直しはしない
   */
  rereadListAfter: (e: unknown) => void
  /** 札が使えなくなったとき：「もう一度ログインしてください」を出して、いまの画面を戻り先にしてログイン画面へ移る */
  goLogin: () => Promise<void>
}
export const COOKSHARE: InjectionKey<CookShare> = Symbol('cookshare')

export function useCookShare(): CookShare {
  const c = inject(COOKSHARE)
  if (!c) throw new Error('CookShare の文脈がない（createCookShare を通していない）')
  return c
}
