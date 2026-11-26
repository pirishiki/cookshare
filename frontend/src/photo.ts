// 写真の返事の形と、画面の文言（決まりの本体は docs/photo-design.md の 5 節・5.1〜5.4）
import type { PreparedPhoto } from './photoPrepare'

export type Photo = { url: string; width: number; height: number }

// このサイトの写真の置き場（/photos/ ＋ 名前 1 つ）だけを許す。ほかのサイトを指す形（//host・https:）は出さない
const PHOTO_URL = /^\/photos\/[A-Za-z0-9_-]+(\.[A-Za-z0-9]+)?$/
const isSide = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 1

/** 返事の photo の形を確かめる。外れていれば null（写真なしとして扱い、画面を壊さない） */
export function validPhoto(x: unknown): Photo | null {
  if (!x || typeof x !== 'object') return null
  const p = x as Record<string, unknown>
  if (typeof p.url !== 'string' || !PHOTO_URL.test(p.url) || !isSide(p.width) || !isSide(p.height)) return null
  return { url: p.url, width: p.width as number, height: p.height as number }
}

export const PHOTO_BROKEN = '写真を読み込めませんでした'
export const PHOTO_ADDED = '写真を付けました'
export const PHOTO_PUT_UNSURE = '写真を付けられたか分かりません'
export const PHOTO_NOT_AUTHOR = 'このレシピの作者ではありません'
export const PHOTO_RECIPE_GONE = 'このレシピは削除されました'
export const PHOTO_PUT_LOGIN = 'もう一度ログインしてください。ログインしたあと、写真を確かめて、付いていなければ選び直してください'
export const PHOTO_DELETE_QUESTION = 'この写真を消しますか。消しても、URL を知っている人には、しばらく（最長で約 1 年）見えることがあります'
export const PHOTO_DELETE_UNSURE = '消せたか分かりません'
export const photoDeleteFailed = (detail: string) => `消せませんでした。${detail}`

export const photoPutUnsureLeft = (title: string) => `『${title}』の写真を付けられたか分かりません。レシピを開いて確かめてください`
export const photoPutFailedLeft = (title: string, reason: string) => `『${title}』の写真は付けられませんでした。${reason}`
export const photoPutGoneLeft = (title: string) => `『${title}』は削除されたため、写真を付けられませんでした`
export const photoDeleteUnsureLeft = (title: string) => `『${title}』の写真を消せたか分かりません。レシピを開いて確かめてください`
export const photoDeleteFailedLeft = (title: string) => `『${title}』の写真は消せませんでした`
export const photoDeleteGoneLeft = (title: string) => `『${title}』は削除されたため、写真は消せませんでした`

/** 準備（縮める）に失敗したときの文（5.1 の PP2〜PP4） */
export const PREPARE_FAILED: Record<Extract<PreparedPhoto, { ok: false }>['reason'], string> = {
  unreadable: 'この形式の写真は使えません（JPEG・PNG・WebP）',
  tooLarge: '大きすぎます。別の写真を選んでください',
  other: '写真を準備できませんでした。別の写真を選んでください',
}
