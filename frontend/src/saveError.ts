// 投稿・編集の保存に失敗したときの、画面に出す理由の組み立て（画面設計書 2.2 節）。
// - 欄に対応する理由（fields）は、その欄の下に出す。
// - 対応する欄がない理由（idempotencyKey・version・sort・before・refreshToken など）は、捨てずに赤の帯にまとめる。
import { ApiError, NetworkError, SessionExpiredError } from './session'
import type { RecipeErrors } from './validate'

/** サーバーが断ったと確かな失敗（400 など）の帯の 1 行目 */
export const FAIL_BANNER = '保存できませんでした。入力は残してあります。'
/** 結果が分からない失敗（isUncertain）の帯の 1 行目（画面設計書 2.2 節・U12）。「できませんでした」と言うと押し直しで 2 件になる */
export const UNSURE_BANNER = '保存できたか分かりません。入力は残してあります。'
/** 帯の 1 行目を、確かな失敗か結果が分からない失敗かで言い分ける（判定は isUncertain だけ） */
const firstLine = (e: unknown) => (isUncertain(e) ? UNSURE_BANNER : FAIL_BANNER)
/** 投稿の送り直し（同じ番号札）が 404：前の投稿が削除されていた（画面設計書 2.4 節） */
export const DELETED_NOTICE = '前の投稿は削除されたので、新しい投稿として送ります。内容を確かめて、もう一度「投稿する」を押してください'
/** 投稿の送り直しが 200 で、保存されていた中身が入力とちがう（画面設計書 2.4 節） */
export const DIFFERENT_NOTICE = '前の送信がすでに保存されていました。内容がちがうので、編集して直してください'
/** 送っている間に画面を離れ、返事で上の場面と分かったとき（いまの画面の上に出す。前に「「○○」は、」を付ける） */
export const DIFFERENT_LEFT = '前の送信がすでに保存されていました。内容がちがうので、レシピを開いて編集して直してください'
/** 上の場面で、そのレシピに前の編集の書きかけ（結果が分からなかった預かり）があり、入力を引き継げなかったとき */
export const DIFFERENT_BLOCKED =
  '前の送信がすでに保存されていましたが、そのレシピに編集の書きかけが預けてあるので、この入力を引き継げませんでした。この入力は預かってあります。先にそのレシピを開いて書きかけを保存してから、もう一度「投稿する」を押してください'
/** 編集画面：作者でない・PUT が 403（画面設計書 1 節） */
export const CANNOT_EDIT = 'このレシピは編集できません'
/** 保存しようとしたら（または開いている間に）、レシピが削除されていた（画面設計書 5.1 節） */
export const DELETED_WHILE_EDITING = 'このレシピは削除されました'

/**
 * 結果が分からない失敗か。判定は「サーバーが断ったと確かなもの」だけを外す形にする（逆向きに、分からないものを
 * 1 つずつ数える形にすると、思いつかなかった失敗が「できませんでした」になり、投稿し直して 2 件になる）。
 * - 確か：4xx（400・403・404・409 など。サーバーが断った）、札切れ（SessionExpiredError。送っていない／断られた）
 * - 分からない：それ以外の全部。通信切れ・時間切れ・5xx・3xx、2xx なのに本文が読めない（途中の機械が HTML に差しかえた）
 *   ことで起きた TypeError など。サーバーでは保存（削除）が済んでいて、返事だけが消えたことがある
 */
export function isUncertain(e: unknown): boolean {
  if (e instanceof SessionExpiredError) return false
  if (e instanceof ApiError && e.status >= 400 && e.status < 500) return false
  return true
}

/**
 * 上限（429。docs/api-design-limits.md 3 節）で断られたか。サーバーが断ったのは確か（保存も登録もしていない）。
 * code のない 429（途中の機械の返事）は session.ts が NetworkError にするので、ここには来ない。detail が空のときは対象にしない
 * （理由を足せないので、今までの文言のまま）
 */
export function isLimitError(e: unknown): e is ApiError {
  return e instanceof ApiError && e.status === 429 && e.detail !== ''
}

/** 時間切れ（30 秒）か。サーバーはまだ処理の途中のことがある */
export function isTimeout(e: unknown): boolean {
  return e instanceof NetworkError && e.timedOut
}

/**
 * 送っている間に別の画面へ移ったときの、結果の知らせ（画面設計書 9 節 ⑧）。
 * 結果が分からない失敗に「保存できませんでした」と言うと、もう一度投稿して 2 件になるので、言い分ける
 */
export function leftSaveMessage(e: unknown, title: string, kind: 'new' | 'edit'): string {
  // 上限（429）で断られた：離れた画面の上でも、理由（サーバーの detail）を出す。理由がないと、直し方（削除する・待つ）が分からない
  if (isLimitError(e)) return `「${title}」は保存できませんでした。${e.detail}`
  if (!isUncertain(e)) return `「${title}」は保存できませんでした`
  return kind === 'new'
    ? `「${title}」は保存できたか確かめられませんでした。一覧で確かめてください`
    : `「${title}」は保存できたか確かめられませんでした。レシピを開いて確かめてください`
}

/** 帯の中身。kind は色（失敗＝赤・注意＝黄） */
export type FormBanner = { kind: 'error' | 'notice'; lines: string[] } | null

const FIELD_OF: Record<string, keyof Omit<RecipeErrors, 'ingredientRows' | 'stepRows'>> = {
  title: 'title',
  description: 'description',
  cookingMinutes: 'cookingMinutes',
  servings: 'servings',
  ingredients: 'ingredients',
  steps: 'steps',
}

/** 空の理由（欄ごと・行ごとに何も出ていない状態） */
export const noErrors = (): RecipeErrors => ({ ingredientRows: {}, stepRows: {} })

/** サーバーの fields を、欄の理由と、帯に出す残りに分ける */
export function splitFields(fields: Record<string, string>): { errors: RecipeErrors; rest: string[] } {
  const errors = noErrors()
  const rest: string[] = []
  for (const [k, v] of Object.entries(fields ?? {})) {
    const to = FIELD_OF[k]
    if (to) errors[to] = String(v)
    else rest.push(String(v))
  }
  return { errors, rest }
}

/**
 * 通信が途中で切れたとき（30 秒の時間切れも）の帯の 2 行目。サーバーでは保存が済んでいることがあるので、
 * 「届かなかった」と言い切らず、もう一度押してよいことを伝える。
 * 投稿は同じ番号札で送り直すので 2 件にならない。編集は version で送るので、済んでいれば 409 → 同じ内容なら成功になる
 */
export const NETWORK_UNSURE = {
  // 「この画面のまま」：番号札は画面を開いたときに作るので、再読み込みや開き直しで打ち直すと別の札になり、1 回目が保存済みなら 2 件になる
  new: '通信が途中で切れました。この画面のまま、もう一度「投稿する」を押してください（重複はしません）',
  edit: '通信が途中で切れました。この画面のまま、もう一度「保存する」を押してください',
} as const

/** 保存の失敗（403・404・409・札切れ以外）を、欄の理由と赤の帯に分ける。kind は、投稿画面か編集画面か（押すボタンの名前がちがう） */
export function describeFailure(e: unknown, kind: 'new' | 'edit'): { errors: RecipeErrors; banner: FormBanner } {
  if (e instanceof ApiError) {
    const { errors, rest } = splitFields(e.fields)
    // 欄の理由がなく、帯に出す理由もないときは、サーバーの detail を出す（何も出ずに終わらせない）
    const lines = rest.length ? rest : Object.keys(e.fields ?? {}).length ? [] : [e.detail || `サーバーでエラーが起きました（${e.status}）`]
    // 5xx は、サーバーで保存が済んでいて返事だけがおかしいことがある（isUncertain）。押し直してよいことも伝える
    return { errors, banner: { kind: 'error', lines: [firstLine(e), ...lines, ...(isUncertain(e) ? [NETWORK_UNSURE[kind]] : [])] } }
  }
  if (e instanceof NetworkError) {
    // 通信切れ・時間切れ（既定の理由）は、理由を言い換える。ほかの理由（2xx なのに返事が読めない、など）は、その理由を残して、押し直してよいことを足す
    const lines = e.message === 'サーバーに届きませんでした' ? [NETWORK_UNSURE[kind]] : [e.message, NETWORK_UNSURE[kind]]
    return { errors: noErrors(), banner: { kind: 'error', lines: [firstLine(e), ...lines] } }
  }
  // 想定していない例外（たとえば 2xx の返事を読む途中の TypeError）。結果が分からない側なら、押し直してよいことを伝える
  return { errors: noErrors(), banner: { kind: 'error', lines: [firstLine(e), isUncertain(e) ? NETWORK_UNSURE[kind] : 'もう一度お試しください'] } }
}
