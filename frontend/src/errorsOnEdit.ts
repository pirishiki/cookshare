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
 * 行の理由（材料・手順の 1 行ごと）は行の位置で持っているので、行を足した・消したとき（行の数が変わったとき）は位置がずれる。
 * そのときは、行の理由が 1 つでも出ていたなら、いまの行を確かめ直した結果に丸ごと替える（ずれた位置に古い理由を残さない）。
 */
export function relaxErrors(prev: RecipeErrors, before: RecipeForm, now: RecipeForm): RecipeErrors {
  const cur = checkRecipe(now).errors
  const next: RecipeErrors = { ...prev, ingredientRows: { ...prev.ingredientRows }, stepRows: { ...prev.stepRows } }
  // 1 つの欄：出ていた理由だけを、いまの結果（まだまちがっていればその文・通れば undefined）に替える
  const one = (key: 'title' | 'description' | 'cookingMinutes' | 'servings' | 'ingredients' | 'steps') => {
    if (prev[key] !== undefined) next[key] = cur[key]
    if (next[key] === undefined) delete next[key]
  }
  // 行ごとの理由：行の数が同じなら「出ていて、まだまちがっている行」だけ残す。数が変わったら、いまの結果に替える（1 つも出ていなければ出さない）
  const rows = (was: Record<number, string>, nowRows: Record<number, string>, sameLength: boolean): Record<number, string> => {
    if (Object.keys(was).length === 0) return {}
    if (!sameLength) return { ...nowRows }
    const kept: Record<number, string> = {}
    for (const i of Object.keys(was).map(Number)) if (nowRows[i] !== undefined) kept[i] = nowRows[i]
    return kept
  }
  if (before.title !== now.title) one('title')
  if (before.description !== now.description) one('description')
  if (before.minutes !== now.minutes) one('cookingMinutes')
  if (before.servings !== now.servings) one('servings')
  if (!same(before.ingredients, now.ingredients)) {
    one('ingredients')
    next.ingredientRows = rows(prev.ingredientRows, cur.ingredientRows, before.ingredients.length === now.ingredients.length)
  }
  if (!same(before.steps, now.steps)) {
    one('steps')
    next.stepRows = rows(prev.stepRows, cur.stepRows, before.steps.length === now.steps.length)
  }
  return next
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
    () => plainForm(form),
    (now, before) => {
      if (none(errors.value)) return
      errors.value = relaxErrors(errors.value, before, now)
    },
  )
}
