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
  /** 親の読み込みの失敗の画面で、預かりの入力が残っているとき（推奨 4。実装で足した一言） */
  keptOnError: '前に書いていた内容は預かってあります。「もう一度読み込む」で読み込めると戻ります',
  /** 親の読み直しを待つ間にログアウト・別の人のログインがあった（必須 4。返事は使わず、ボタンは押せる形に戻す） */
  switched: 'ログインが切りかわったため、読み込んだ内容は使いませんでした。もう一度お試しください',
  /** 押した時点で別の人がログインしている（何も読んでいない。推奨 5）。この画面の入力は開いた人のものなので、操作は受けない */
  blocked: 'ログインが切りかわっているため、この画面ではいまの操作はできません。画面を開き直してください',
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

// ---------------------------------------------------------------- どの画面の預かりか（書くのも読むのも、この 2 つだけを通す）
/**
 * 画面の状態から、預かりに入れる欄を作る。
 * - urlParent：URL の ?parent= の親の番号（ふつうの投稿画面は null）。預かりの「どの URL の画面か」の印（arrangeOf）
 * - arranging：アレンジとして送る画面か（false＝「新しいレシピとして投稿する」でふつうの投稿にした。detached を付け、親の欄は入れない）
 * - p：持っている親の情報（まだ読めていなければ null。印だけ入れる＝読み込みの途中で預けても、別の画面の預かりと取りちがえない）
 */
export function screenFieldsOf(urlParent: number | null, arranging: boolean, p: ParentInfo | null, revengeOf: number | null = null, revengeDropped: number | null = null): ArrangeFields {
  // revengeOf（3-3 ②-2）は、親の欄と同じ組として預かる：アレンジとして送る画面のときだけ。親の欄がまだ読めていなくても、持っている印は捨てない
  const rev = revengeOf !== null && arranging ? { revengeOf } : {}
  if (urlParent === null) return {}
  // 自分で外した記録の番号（revengeOf が外れているときだけ。「新しいレシピとして」のあと〔detached〕にも付ける）
  const dropped = revengeDropped !== null && revengeOf === null ? { revengeDropped } : {}
  if (!arranging) return { arrangeOf: urlParent, detached: true, ...dropped }
  if (!p) return { arrangeOf: urlParent, ...rev, ...dropped }
  return { arrangeOf: urlParent, parentRecipeId: p.id, parentVersion: p.version, parentCopy: copyOf(p), parentTitle: p.title, ...rev, ...dropped }
}

/**
 * 預かりが、どの画面のものか。target＝URL の ?parent= の親の番号（null＝ふつうの投稿画面 /recipes/new）、
 * detached＝その URL の画面で「新しいレシピとして投稿する」を押したあと（親なしの投稿として戻す）。
 * 印（arrangeOf）を先に見て、なければ parentRecipeId を見る。どちらも正の整数でなければ、ふつうの投稿画面のもの
 */
export function screenOf(x: unknown): { target: number | null; detached: boolean } {
  if (!x || typeof x !== 'object') return { target: null, detached: false }
  const o = x as Record<string, unknown>
  const target = isPosInt(o.arrangeOf) ? o.arrangeOf : isPosInt(o.parentRecipeId) ? o.parentRecipeId : null
  return { target, detached: target !== null && o.detached === true }
}

/**
 * 預かりの revengeOf（リベンジ版の投稿が付ける、失敗の記録の番号）を読む。正の整数のときだけ使い、
 * ない・形がちがうものは null（リベンジ版でない投稿として戻す。黙って変な値を送らない）
 */
export function readRevengeOf(x: unknown): number | null {
  if (!x || typeof x !== 'object') return null
  const v = (x as Record<string, unknown>).revengeOf
  return isPosInt(v) ? v : null
}

/** 預かりの revengeDropped（自分で外した記録の番号）を読む。正の整数のときだけ使い、ない・形がちがうものは null（外していないものとして扱う＝一言を出す側に倒す） */
export function readRevengeDropped(x: unknown): number | null {
  if (!x || typeof x !== 'object') return null
  const v = (x as Record<string, unknown>).revengeDropped
  return isPosInt(v) ? v : null
}

/** リベンジ版を作る入口（?parent=&revenge=。screen-design-stage3.md の 2.3 節）の文言 */
export const REVENGE_MSG = {
  /** revenge を使えなかったとき（parent がない・読めない）に、画面の上に出す一言（G4） */
  ignored: 'リベンジ版としては開けませんでした',
  /** 預かりに revengeOf があり、URL に別の番号の revenge があるとき、預かりのまま戻したことを伝える一言（G9。決め＝A） */
  draftOther: '前に書いていた内容を、別の失敗の記録のリベンジ版として戻しました',
  /** 預かりに revengeOf があり、URL に revenge がない・読めないとき、預かりのまま戻したことを伝える一言（G9。比べる番号がないので「別の」と言わない。再レビュー 2 回目の推奨 3・決め＝A） */
  draftRestored: '前に書いていた内容を、リベンジ版として戻しました',
  /** 400／404 の fields.revengeOf の赤の帯（G5。サーバーの文言はその下にそのまま出す） */
  band: 'この失敗の記録からは、リベンジ版を作れません',
  /** 帯のボタン：revengeOf を外して送る（入力と親の欄は残す） */
  asArrange: 'アレンジ版として投稿する',
} as const

/** 投稿の本文に足す 3 つの欄（世代・元の番号・写しの別名は送らない。サーバーが決める） */
export function bodyParentFields(p: ParentInfo): { parentRecipeId: number; parentVersion: number; parentCopy: ParentCopy } {
  return { parentRecipeId: p.id, parentVersion: p.version, parentCopy: copyOf(p) }
}

/** 写しの複製（送る本文・預かりが、画面の持つ写しと同じ物を指して、あとで書きかわらないように） */
function copyOf(p: ParentInfo): ParentCopy {
  return { ingredients: p.copy.ingredients.map((i) => ({ name: i.name, amount: i.amount })), steps: [...p.copy.steps] }
}
