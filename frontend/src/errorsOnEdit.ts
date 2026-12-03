// 投稿・編集のフォームで、欄の下に出した赤い理由を、入力を直したときにどうするか（2026-12-04）。
// 決まりの本体は docs/screen-design.md の 5 節の項目「理由は、直したら消す」。全部の欄 × 直し方は src/errors-on-edit.test.ts。
//
// 前は「投稿する」を押したときにだけ理由を作り直していたので、材料を入れ直しても「材料を1行以上入れてください」が赤いまま残り、
// 直ったのかどうかが、もう一度押すまで分からなかった（本物の画面でユーザーが見つけた）。
// 例えると、先生が答案に付けた赤ペンの印を、書き直したその場で消すしくみ。新しい印（まだ押していない欄のまちがい）は、ここでは付けない。
import { watch, type Ref } from 'vue'
import { checkRecipe, type RecipeErrors, type RecipeForm } from './validate'
import { plainForm, type FormState } from './recipeForm'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * 出ている理由（prev）を、入力が before から now に変わったときの形にして返す。決まりは 3 つ：
 *   1. 変わった欄だけを見る（触っていない欄の理由は、サーバーが返した理由もふくめて、そのまま残す）
 *   2. 変わった欄は、いまの値を画面の確かめ（checkRecipe）に通し、まだまちがっていれば「いまの理由」に替え、通れば消す
 *   3. 理由を新しく足さない（出ていなかった欄は、まちがっていても、押すまで出さない。打っている途中で赤くしないため）
 * 行の理由（材料・手順の 1 行ごと）は、画面では行の位置で持っているが、行は足す・消す・並べ替えるで位置が変わる。
 * そこで、1 行を「欄」と見て、行の印（key。行が動いてもついて行く番号）で追いかける：
 *   - 理由が出ていた行が、中身を変えずに動いただけ → 理由を、動いた先の位置に付けかえる（サーバーだけが返した理由も残す）
 *   - 理由が出ていた行の中身が変わった → いまの確かめの結果（まだまちがっていればその文・通れば消す）
 *   - 理由が出ていなかった行・足した行 → 出さない（決まり 3）。消えた行の理由は、行と一緒になくなる
 * 前は位置で比べていたので、まちがった行を上下に動かすと、直していないのに理由が消えた（2026-12-04 のレビューの必須 2）。
 * 例えると、赤ペンの印を「何行目」ではなく「その行の付せん」に付けておくので、行を入れかえても印が一緒に動く。
 */
export function relaxErrors(prev: RecipeErrors, before: KeyedForm, now: KeyedForm): RecipeErrors {
  const cur = checkRecipe(now).errors
  const next: RecipeErrors = { ...prev, ingredientRows: { ...prev.ingredientRows }, stepRows: { ...prev.stepRows } }
  // 1 つの欄：出ていた理由だけを、いまの結果（まだまちがっていればその文・通れば undefined）に替える
  const one = (key: 'title' | 'description' | 'cookingMinutes' | 'servings' | 'ingredients' | 'steps') => {
    if (prev[key] !== undefined) next[key] = cur[key]
    if (next[key] === undefined) delete next[key]
  }
  // 行ごとの理由：出ていた理由を「行の印 → 理由と、そのときの中身」に直し、いまの並びの各行に当てはめる
  const rows = (was: Record<number, string>, nowRows: Record<number, string>, bKeys: number[], bVals: unknown[], nKeys: number[], nVals: unknown[]): Record<number, string> => {
    const had = new Map<number, { msg: string; val: unknown }>()
    for (const i of Object.keys(was).map(Number)) if (i < bKeys.length) had.set(bKeys[i], { msg: was[i], val: bVals[i] })
    const kept: Record<number, string> = {}
    nKeys.forEach((key, i) => {
      const h = had.get(key)
      if (!h) return
      if (same(h.val, nVals[i])) kept[i] = h.msg
      else if (nowRows[i] !== undefined) kept[i] = nowRows[i]
    })
    return kept
  }
  if (before.title !== now.title) one('title')
  if (before.description !== now.description) one('description')
  if (before.minutes !== now.minutes) one('cookingMinutes')
  if (before.servings !== now.servings) one('servings')
  // 行の印も比べる：同じ中身の 2 行を入れかえたとき（値は同じ・印だけ動く）も、理由を付けかえる
  if (!same(before.ingredients, now.ingredients) || !same(before.ingredientKeys, now.ingredientKeys)) {
    if (!same(before.ingredients, now.ingredients)) one('ingredients')
    next.ingredientRows = rows(prev.ingredientRows, cur.ingredientRows, before.ingredientKeys, before.ingredients, now.ingredientKeys, now.ingredients)
  }
  if (!same(before.steps, now.steps) || !same(before.stepKeys, now.stepKeys)) {
    if (!same(before.steps, now.steps)) one('steps')
    next.stepRows = rows(prev.stepRows, cur.stepRows, before.stepKeys, before.steps, now.stepKeys, now.steps)
  }
  return next
}

/**
 * 送っている間に欄を直したあとで、サーバーの理由（400 など）が届いたときに、その欄の下に出す文を返す（2026-12-04 のレビューの推奨 1）。
 * 理由は「送った値」についてのものなので、いまの値が送った値と同じときだけ、そのまま出す。直していたら、上の決まりと同じに扱う：
 * いまの値を画面の確かめ（check）に通し、まだまちがっていれば「いまの理由」、通れば出さない。check のない欄（ログイン・登録）は、直していたら出さない。
 * 使うのは、送っている間も打てる欄（コメント・メモ・コツ・ログイン・登録）。投稿・編集は、送っている間は欄を押せないので要らない。
 */
/**
 * lateError が理由を出さなかったとき（届いた理由があったのに、欄の下が空）に、帯に出す一言。
 * 出さないだけだと、送れなかったのに画面に何も出ない（黙る）ので、必ず代わりにこれを出す（2026-12-04 の再レビューの必須 1）。
 */
export const LATE_DROPPED = '送ったあとに直した欄があります。送った内容は受け付けられませんでした。直した内容で、もう一度押してください'
/** 届いた理由（msg）があったのに、lateError の結果（shown）が空になったか＝代わりの一言 LATE_DROPPED が要るか */
export const lateDropped = (msg: string | undefined, shown: string | undefined): boolean => !!msg && !shown

export function lateError(msg: string | undefined, sent: unknown, current: unknown, check?: (v: string) => { error?: string }): string {
  if (!msg) return ''
  if (same(sent, current)) return msg
  return check ? (check(String(current)).error ?? '') : ''
}

/** 行の印（key）つきの、値だけのフォーム。行の理由を、行が動いても追いかけるために使う */
export type KeyedForm = RecipeForm & { ingredientKeys: number[]; stepKeys: number[] }
export function keyedForm(s: FormState): KeyedForm {
  return { ...plainForm(s), ingredientKeys: s.ingredients.map((r) => r.key), stepKeys: s.steps.map((r) => r.key) }
}

/**
 * 欄が 1 つの入力（コメント・作ってみたのメモ・コツ）の版。出ている理由（shown）を、いまの値（value）で確かめ直して返す。
 * 上の 3 つの決まりと同じ：出ていなければ出さない・まだまちがっていれば「いまの理由」・通れば消す（サーバーだけが返した理由も、打ったら消える）。
 * 呼ぶのは、利用者が打ったとき（input）だけ。プログラムが値を入れかえたとき（預かりを戻す・送ったあとに空にする）には呼ばない。
 */
export function recheckOnInput(shown: string, value: string, check: (v: string) => { error?: string }): string {
  return shown ? (check(value).error ?? '') : ''
}

/** 理由が 1 つも出ていないか（出ていなければ、入力のたびに確かめ直さない） */
const none = (e: RecipeErrors) =>
  Object.keys(e.ingredientRows).length === 0 && Object.keys(e.stepRows).length === 0 && Object.keys(e).every((k) => k === 'ingredientRows' || k === 'stepRows')

/**
 * フォームの入力を見張り、出ている理由を relaxErrors で直す。投稿（NewView）と編集（EditView）が、同じこの 1 か所を使う
 * （画面ごとに書くと、片方で入れ忘れる）。理由を入れる所（「投稿する」を押したとき・サーバーの 400）は、今までどおり画面の側。
 */
export function useErrorsOnEdit(form: FormState, errors: Ref<RecipeErrors>) {
  // getter が毎回、値だけの新しい写しを返すので、before には 1 つ前の入力がそのまま残る
  watch(
    () => keyedForm(form),
    (now, before) => {
      if (none(errors.value)) return
      errors.value = relaxErrors(errors.value, before, now)
    },
  )
}
