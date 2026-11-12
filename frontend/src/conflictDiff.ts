// 409（同時編集）の画面で使う、「自分の入力」と「先に保存された内容」の食いちがいの計算と、見せる字の組み立て（画面設計書 5.1 節）。
// 比べ方は formFingerprint（validate.ts）と同じ：前後の空白・見えない字を取り、空の行は数えない。
// 欄ごとに比べるので、材料・手順は「並びだけ」ちがっても食いちがう欄になる（黙って上書きしない）
import { cleanText, isBlankIngredient, isBlankStep, toHalfDigits, trimEdges } from './validate'
import type { RecipeForm } from './validate'

export type FieldKey = 'title' | 'description' | 'minutes' | 'servings' | 'ingredients' | 'steps'

/** 画面に出す順と、見出しの字 */
export const FIELDS: { key: FieldKey; label: string }[] = [
  { key: 'title', label: 'タイトル' },
  { key: 'description', label: '説明' },
  { key: 'minutes', label: '調理時間' },
  { key: 'servings', label: '人数分' },
  { key: 'ingredients', label: '材料' },
  { key: 'steps', label: '手順' },
]

/** 空の欄の見せる字。画面では薄い字（class conflict-empty）で出す。相手が「なし」と書いた内容と、見た目が同じにならないように、ふつうの語にしない */
export const EMPTY_LABEL = '（未入力）'

/** 欄の見せる字（行ごと）。空なら「（未入力）」の 1 行（食いちがう欄で、空の側が空白に見えて、何が空か分からなくならないように） */
export function fieldLines(f: RecipeForm, key: FieldKey): string[] {
  let lines: string[]
  switch (key) {
    case 'title':
      lines = [cleanText(f.title)]
      break
    case 'description':
      lines = [cleanText(f.description)]
      break
    case 'minutes': {
      const v = toHalfDigits(trimEdges(f.minutes))
      lines = [v === '' ? '' : `${v} 分`]
      break
    }
    case 'servings': {
      const v = toHalfDigits(trimEdges(f.servings))
      lines = [v === '' ? '' : `${v} 人分`]
      break
    }
    case 'ingredients':
      lines = f.ingredients.filter((r) => !isBlankIngredient(r)).map((r) => {
        // 「名前（量）」：名前と量の分け方がちがうだけのときも、左右で見た目がちがって見える
        const amount = cleanText(r.amount)
        return cleanText(r.name) + (amount ? `（${amount}）` : '')
      })
      break
    case 'steps':
      lines = f.steps.filter((s) => !isBlankStep(s)).map((s, i) => `${i + 1}. ${cleanText(s)}`)
      break
  }
  // 空の見せ方：材料・手順は行がないとき、説明・調理時間・人数分は 1 行の空の字になる。どちらも「（未入力）」にそろえる
  const shown = lines.filter((l) => l !== '')
  return shown.length ? shown : [EMPTY_LABEL]
}

/**
 * 見せる字が左右で同じなのに、値がちがう欄（食いちがう欄のうち）。
 * 例：自分は説明が空・相手は説明に「（未入力）」と書いた。見た目が同じだと、何がちがうか分からないまま上書きしてしまうので、画面で一言出す
 */
export function lookAlikeFields(mine: RecipeForm, theirs: RecipeForm, keys: FieldKey[]): FieldKey[] {
  return keys.filter((k) => fieldLines(mine, k).join('\n') === fieldLines(theirs, k).join('\n'))
}

/** 欄が空か（入力されていないか）。「自分の入力を見る」「全部見る」の一覧で、空の欄を出さないために使う */
export function isEmptyField(f: RecipeForm, key: FieldKey): boolean {
  const v = fieldValue(f, key)
  return v === '' || v === '[]'
}

/** 一覧に出す欄（空でない欄だけ）。先に保存された内容（サーバーの内容）はタイトルが必須なので空にならないが、自分の入力は、409 の画面で全部消されていることがある（0 件になりうる。呼ぶ側で「入力はありませんでした」を出す） */
export function filledFields(f: RecipeForm): { key: FieldKey; label: string }[] {
  return FIELDS.filter((x) => !isEmptyField(f, x.key))
}

/**
 * 比べるための値。見せる字（fieldLines）ではなく、そろえた値そのものを使う。
 * 見せる字で比べると、材料の「名前＝塩 少々／量＝空」と「名前＝塩／量＝少々」、説明が空と「なし」という字が、同じに見えて
 * 食いちがいに出ず、相手の保存を見せないまま上書きしてしまう
 */
function fieldValue(f: RecipeForm, key: FieldKey): string {
  switch (key) {
    case 'title':
      return cleanText(f.title)
    case 'description':
      return cleanText(f.description)
    case 'minutes':
      return toHalfDigits(trimEdges(f.minutes))
    case 'servings':
      return toHalfDigits(trimEdges(f.servings))
    case 'ingredients':
      return JSON.stringify(f.ingredients.filter((r) => !isBlankIngredient(r)).map((r) => [cleanText(r.name), cleanText(r.amount)]))
    case 'steps':
      return JSON.stringify(f.steps.filter((s) => !isBlankStep(s)).map(cleanText))
  }
}

/** 食いちがう欄（二つの内容で、そろえた値がちがうところ）。並びだけ・分け方だけのちがいも拾う */
export function diffFields(mine: RecipeForm, theirs: RecipeForm): FieldKey[] {
  return FIELDS.map((f) => f.key).filter((key) => fieldValue(mine, key) !== fieldValue(theirs, key))
}
