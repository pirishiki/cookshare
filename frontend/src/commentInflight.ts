// コメント（3-4）を送っている最中の記録。アプリ（CookShare）ごと・レシピごとに 1 つ（S31。作りたい・定番の mineToggle.ts の inflights と同じ考え）。
// 決まりの本体は docs/screen-design-social.md の 2 節「書く」の「送っている間に離れて戻った（A→B→A）」。
// - 戻った画面（部品を作り直した詳細）は、同じ人の記録があれば、返事が来るまで「コメントする」を押せない。
// - 戻った画面は field を自分の欄に差しかえる（引き継ぐ）。送った画面の返事の後始末は、いつも field() の欄で決める
//   （戻った画面で打ち足した文を、成功の後始末で預かりから外さない）。
// - done は、返事の後始末（預かりの書きかえ）が済んだあとに解ける。札は画面に持たず、いつも預かりの札で送るので、戻った画面は札を読み直さなくてよい。
import type { CookShare } from './context'

/** 返事の結果。ok＝201／200（differs＝届いていた本文が送った文とちがう＝S32）。ok でないもの（失敗・分からない・札切れ）は false */
export type CommentDone = { ok: boolean; differs: boolean }
export type CommentInflight = {
  /** 送った人 */
  user: number
  /** 送った番号札 */
  key: string
  /** 送った文（打ったままの字。「送った文と同じ」の比べに使う） */
  sentBody: string
  /** 送っている欄のいまの文（引き継いだ画面が差しかえる） */
  field: () => string
  done: Promise<CommentDone>
}

const inflights = new WeakMap<CookShare, Map<number, CommentInflight>>()
/** そのアプリの「レシピの番号 → 送っている最中の記録」 */
export function commentInflights(cs: CookShare): Map<number, CommentInflight> {
  let m = inflights.get(cs)
  if (!m) inflights.set(cs, (m = new Map()))
  return m
}
