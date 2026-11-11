// URL の :id を、レシピの番号として読む（詳細・編集の画面で共通。画面設計書 9 節④）。
// サーバー（API 設計書 2 節）と同じく、0・符号つき・先頭が 0・数字以外・桁あふれは「番号として読めない」。
// 読めないものはサーバーに聞かずに「このレシピは見つかりませんでした」にする。
export function parseRecipeId(raw: unknown): number | null {
  // vue-router は、同じ名前のパラメーターが繰り返されたとき配列を渡すことがあるので、文字だけを受ける
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return null
  const n = Number(raw)
  // 大きすぎて正確に表せない番号（2^53 以上）は、別の番号に化けて別のレシピを開くので、読めないものとする
  return Number.isSafeInteger(n) ? n : null
}
