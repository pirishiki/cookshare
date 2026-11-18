// アレンジして作る画面（screen-design-arrange.md 3 節・8.2 節）で使う、親の情報の形と文言。
// 画面は世代・元の番号・版の比べを計算しない（サーバーが決める）。ここは「読んだ親の何を持ち、何を送るか」だけ。
import type { RecipeForm } from './validate'
import { formFromRecipe } from './recipeForm'
import type { ArrangeFields } from './draft'

/** 親の材料・手順の写し（parentCopy）。親の詳細の ingredients・steps を、字を直さずにそのまま持つ */
export type ParentCopy = { ingredients: { name: string; amount: string }[]; steps: string[] }

/** 画面が持つ親の情報：番号・読んだときの version・写し・帯に出すタイトル（4 つはいつも「そろって」入れかえる） */
export type ParentInfo = { id: number; version: number; copy: ParentCopy; title: string }

// ---------------------------------------------------------------- 文言（8.2 節）
export const ARRANGE_MSG = {
  loading: '元のレシピを読み込んでいます…',
  loadFail: '読み込めませんでした',
  retry: 'もう一度読み込む',
  notFound: '元のレシピが見つかりませんでした',
  newLink: '新しいレシピを書く',
  conflict: '元のレシピが先に更新されました。入力は残してあります',
  rewrite: '最新の元に合わせて書き直す',
  quit: 'やめる',
  postAsNew: '新しいレシピとして投稿する',
  badInfo: '元のレシピの情報が正しくありません',
  reloadParent: '元を読み込み直す',
  deletedWhileWriting: '書いている間に、元のレシピが削除されていました。アレンジとして投稿しました',
  previous: '直前の入力（コピーして使えます）',
  /**
   * 親が見つからず画面を開けなかったが、預かりの入力があったとき（実装で足した一言。設計書にない）。
   * 預かりは「ふつうの投稿」の預かりに移してあるので、「新しいレシピを書く」から開くと戻る（黙って使われないままにしない）
   */
  handedOver: '前に書いていた内容は、「新しいレシピを書く」から開くと戻ります',
} as const

/**
 * 世代の上限の 400 の文言。サーバー（backend/arrange.go の textParentTooDeep）と 1 字もちがわないこと
 * （画面は fields.parentRecipeId がこの文と同じかで、形のまちがいの 400 と見分ける。決めたこと 1。arrange-form-msg.test.ts で比べる）
 */
export const GEN_LIMIT = 'これ以上アレンジを重ねられません（10 世代までです）'

/** 送る本文・返事の fields で、親にかかわる欄の名前 */
export const PARENT_BODY_FIELDS = ['parentRecipeId', 'parentVersion', 'parentCopy'] as const

// ---------------------------------------------------------------- 形の確かめ
const isStr = (v: unknown): v is string => typeof v === 'string'
const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0

/** 写しの形か（材料は名前と量の文字・手順は文字の並び）。中身（行数・字数）はサーバーが確かめるので、ここでは見ない */
function readCopy(x: unknown): ParentCopy | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  if (!Array.isArray(o.ingredients) || !Array.isArray(o.steps)) return null
  const ings: { name: string; amount: string }[] = []
  for (const r of o.ingredients) {
    if (!r || typeof r !== 'object') return null
    const { name, amount } = r as Record<string, unknown>
    if (!isStr(name) || !isStr(amount)) return null
    ings.push({ name, amount })
  }
  if (!o.steps.every(isStr)) return null
  return { ingredients: ings, steps: [...(o.steps as string[])] }
}

/**
 * 親の詳細（GET /api/recipes/<番号> の recipe、または 409 の返事の parent）を読む。
 * 番号がちがう・version が正の整数でない・材料・手順の形がちがうときは null（使わない。黙って変な値を入れない）。
 * form は入力欄に入れる値（タイトル・説明・調理時間・人数分・材料・手順。決めたこと 3）、info は持っておく親の情報
 */
export function readParentDetail(x: unknown, id: number): { info: ParentInfo; form: RecipeForm } | null {
  if (!x || typeof x !== 'object') return null
  const r = x as Record<string, unknown>
  if (r.id !== id || !isPosInt(r.version) || !isStr(r.title)) return null
  const copy = readCopy({ ingredients: r.ingredients, steps: r.steps })
  if (!copy) return null
  // 説明・調理時間・人数分は、ない（null）こともある。文字・数以外が来たら、入力欄は空にする
  const form = formFromRecipe({
    title: r.title,
    description: isStr(r.description) ? r.description : '',
    cookingMinutes: typeof r.cookingMinutes === 'number' ? r.cookingMinutes : null,
    servings: typeof r.servings === 'number' ? r.servings : null,
    ingredients: copy.ingredients,
    steps: copy.steps,
  })
  return { info: { id, version: r.version, copy, title: r.title }, form }
}

/**
 * 預かり（投稿の預かり・ログイン画面へ移るときの預かり）の親の欄を読む。
 * 4 つ（番号・版・写し・タイトル）がそろって正しい形で、番号がいまの URL の親と同じときだけ使う。
 * どれか 1 つでも読めなければ null（呼ぶ側は、入力は残したまま親を読み直す。FA8c）
 */
export function readParentFields(x: unknown, id: number): ParentInfo | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  if (o.parentRecipeId !== id || !isPosInt(o.parentVersion) || !isStr(o.parentTitle)) return null
  const copy = readCopy(o.parentCopy)
  if (!copy) return null
  return { id, version: o.parentVersion, copy, title: o.parentTitle }
}

/**
 * 預かりに入れる親の欄。arrangeOf（どの親の画面の預かりか）は、親をまだ読めていなくても入れる
 * （読み込みの途中で預けても、別の画面の預かりと取りちがえないため）
 */
export function parentFieldsOf(arrangeOf: number, p: ParentInfo | null): ArrangeFields {
  if (!p) return { arrangeOf }
  return { arrangeOf, parentRecipeId: p.id, parentVersion: p.version, parentCopy: copyOf(p), parentTitle: p.title }
}

/** 投稿の本文に足す 3 つの欄（世代・元の番号・写しの別名は送らない。サーバーが決める） */
export function bodyParentFields(p: ParentInfo): { parentRecipeId: number; parentVersion: number; parentCopy: ParentCopy } {
  return { parentRecipeId: p.id, parentVersion: p.version, parentCopy: copyOf(p) }
}

/** 写しの複製（送る本文・預かりが、画面の持つ写しと同じ物を指して、あとで書きかわらないように） */
function copyOf(p: ParentInfo): ParentCopy {
  return { ingredients: p.copy.ingredients.map((i) => ({ name: i.name, amount: i.amount })), steps: [...p.copy.steps] }
}
