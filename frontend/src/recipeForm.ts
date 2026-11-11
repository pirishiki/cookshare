// 投稿・編集のフォームの中身（行に「並べかえても変わらない印（key）」をつけた形）と、その出し入れ。
// 規則（前後の字の取り方・上限）は validate.ts だけが持つ。ここは形の変換だけ
import type { RecipeBody, RecipeForm } from './validate'

export type IngredientRow = { key: number; name: string; amount: string }
export type StepRow = { key: number; text: string }
export type FormState = {
  title: string
  description: string
  minutes: string
  servings: string
  ingredients: IngredientRow[]
  steps: StepRow[]
}

/** API の詳細（recipe）の形。画面が使う欄だけ */
export type RecipeDetail = RecipeBody & {
  id: number
  author: { id: number; username: string; displayName: string }
  createdAt: string
  updatedAt: string
  version: number
}

// 行の印は、画面全体で重ならない番号にする（並べかえ・消すで v-for の行と入力欄がずれないため）
let nextKey = 1
export const newKey = () => nextKey++

export function emptyForm(): FormState {
  return {
    title: '',
    description: '',
    minutes: '',
    servings: '',
    ingredients: [{ key: newKey(), name: '', amount: '' }],
    steps: [{ key: newKey(), text: '' }],
  }
}

/** 行の印を外した、値だけの形（確かめる・比べる・預けるときに使う） */
export function plainForm(s: FormState): RecipeForm {
  return {
    title: s.title,
    description: s.description,
    minutes: s.minutes,
    servings: s.servings,
    ingredients: s.ingredients.map((r) => ({ name: r.name, amount: r.amount })),
    steps: s.steps.map((r) => r.text),
  }
}

/** 値だけの形から、フォームを作る。行が 0 になるときは、空の 1 行を置く（最後の 1 行は消せない決まり） */
export function fromPlain(f: RecipeForm): FormState {
  const ingredients = f.ingredients.map((r) => ({ key: newKey(), name: r.name, amount: r.amount }))
  const steps = f.steps.map((t) => ({ key: newKey(), text: t }))
  return {
    title: f.title,
    description: f.description,
    minutes: f.minutes,
    servings: f.servings,
    ingredients: ingredients.length ? ingredients : [{ key: newKey(), name: '', amount: '' }],
    steps: steps.length ? steps : [{ key: newKey(), text: '' }],
  }
}

/** サーバーの詳細から、フォームに入れる値を作る（数のない欄は空の文字） */
export function formFromRecipe(r: RecipeBody): RecipeForm {
  return {
    title: r.title ?? '',
    description: r.description ?? '',
    minutes: r.cookingMinutes == null ? '' : String(r.cookingMinutes),
    servings: r.servings == null ? '' : String(r.servings),
    ingredients: (r.ingredients ?? []).map((i) => ({ name: i.name ?? '', amount: i.amount ?? '' })),
    steps: [...(r.steps ?? [])],
  }
}

/**
 * 預かった入力（sessionStorage の中身）を、フォームの値として読む。
 * 別の版の画面が預けたもの・壊れたものは、形を確かめて、合わなければ null（黙って変な値を入れない）
 */
export function readDraftForm(x: unknown): RecipeForm | null {
  if (!x || typeof x !== 'object') return null
  const o = x as Record<string, unknown>
  const str = (v: unknown) => typeof v === 'string'
  if (!str(o.title) || !str(o.description) || !str(o.minutes) || !str(o.servings)) return null
  if (!Array.isArray(o.ingredients) || !Array.isArray(o.steps)) return null
  if (!o.ingredients.every((r) => r && typeof r === 'object' && str((r as any).name) && str((r as any).amount))) return null
  if (!o.steps.every(str)) return null
  return o as unknown as RecipeForm
}
