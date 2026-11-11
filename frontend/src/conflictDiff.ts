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

/** 欄の見せる字（行ごと）。空なら「なし」の 1 行 */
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
  return lines.length ? lines : ['なし']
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
