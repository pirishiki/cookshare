// 作ってみた（第 3 段階 3-1）の画面の文言。名前の一覧の本体は src/testing/cooksScenes.ts の先頭のコメント（テストはそこを見る）。
// 設計書（docs/screen-design-stage3.md の 3 節・6 節）に文言があるものは、その文言のまま。
import type { CookReason } from './cookStore'

/** 理由の名前（ボタン・「前回の一言」・失敗の理由のまとめで同じ。screen-design-stage3.md 3 節） */
export const REASON_NAMES: Record<CookReason, string> = { taste: '味', moisture: '水分', heat: '火加減', other: 'その他' }

/** 前回の一言（F5：選んだ理由の名前だけ。「前回は水分が気になりました」の形。screen-design-stage3.md 2 節の 2） */
export const lastLine = (names: string[]) => `前回は${names.join('・')}が気になりました`

/**
 * 記録の 404（SC10・SC38）：レシピが消えた・番号札の記録が（別のタブで）消された。画面にはどちらか分からないので両方を言う
 * （レビュー指摘 7。サーバーの textCookGone と同じ。backend/cooks_docs_test.go が突き合わせる）
 */
export const COOK_GONE = 'このレシピか、前の記録は削除されています'
/** 前の記録のコツ欄に、まだ送っていない文があったまま新しい記録をした：新しい記録へは移さず、文を添えて伝える（レビュー指摘 6a） */
export const tipMovedAside = (body: string) => `前の記録に書いていたコツは、新しい記録には移さず外しました（書いた文：「${body}」）`
/**
 * 開き直したとき、いまの記録でない記録のコツの預かりがあった：開く道がないので、文を添えて伝えてから預かりから外す
 * （黙って使われないまま残さない。文はこの一言にだけ残り、一言を閉じると消える。2026-11-21 にユーザーが決定＝α の残りの A）
 */
export const tipOtherRecord = (cookId: number, body: string) => tipsOtherRecords([{ cookId, body }])
/**
 * 上の一言を、いくつの記録の分でも 1 つにまとめる（「記録 1 に…：「…」／記録 2 に…：「…」（…）」。
 * 1 つずつ出すと、同時に持てる一言の上限で押し出され、預かりから外した文がどこにも残らない。再レビュー指摘 1）
 */
export const tipsOtherRecords = (items: { cookId: number; body: string }[]) =>
  `${items.map((t) => `記録 ${t.cookId} に書いていたコツ：「${t.body}」`).join('／')}（いまの記録ではないので、預かりから外しました）`
/** 失敗の帯に続ける一言（😅 の入力・コツの文は消さない） */
export const COOK_KEPT = '入力は残してあります。'
export const TIP_FAIL = 'コツを保存できませんでした'
export const TIP_UNSURE = 'コツを保存できたか分かりません'
export const TIP_GONE = 'コツを保存できませんでした。この記録かレシピは削除されています。入力は残してあります。'
/**
 * F2：結果が分からない失敗のあと、同じ番号札で送り直したら、前の送信がすでに記録されていて、中身（結果・理由・メモ）が
 * いま送った中身とちがった（投稿の DIFFERENT_NOTICE と同じ型。記録には「編集」がないので、直した内容は記録されていないと伝える）
 */
export const COOK_DIFFERENT = '前の送信がすでに記録されていました。あとから変えた内容（結果・理由・メモ）は記録されていません'
/** Q1（2026-11-20 にユーザーが決定）：同じ札の送り直しで 200（中身が同じ）。前の送信が記録されていて、今回の分は新しく記録していない */
export const COOK_REPLAYED = '前の送信がすでに記録されていました（今回の分は新しく記録していません）'
/** レビュー指摘 10：札の取り直しが通信切れ・500 で、詳細を札なしで読み直した（自分向けの欄を確かめられない） */
export const DETAIL_MINE_UNSURE = '自分向けの欄（前回の一言・自分のメモなど）を確かめられませんでした。通信を確かめて、開き直してください'
/** F3：預けた番号札が期限切れ（6 日・時計が戻った）。札は使わないので、前の記録が保存されたか分からないと伝える */
export const COOK_PENDING_EXPIRED = '前に送った記録が保存されたか分かりません。もう一度記録すると、2 件になることがあります'

/** 送っている間に離れた画面の一言（SC3）。fail のときの上限（429）は detail を続ける */
export function cookLeftMessage(kind: 'ok' | 'unsure' | 'fail', title: string, detail?: string): string {
  if (kind === 'ok') return `「${title}」の記録を保存しました`
  if (kind === 'unsure') return `「${title}」の記録は保存できたか確かめられませんでした`
  return `「${title}」の記録は保存できませんでした${detail ? `。${detail}` : ''}`
}
/** コツを送っている間に離れた画面の一言 */
export function tipLeftMessage(kind: 'ok' | 'unsure' | 'fail', title: string, detail?: string): string {
  if (kind === 'ok') return `「${title}」のコツを公開しました`
  if (kind === 'unsure') return `「${title}」のコツは保存できたか確かめられませんでした`
  return `「${title}」のコツは保存できませんでした${detail ? `。${detail}` : ''}`
}
