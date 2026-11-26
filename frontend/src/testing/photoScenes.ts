// 第 3 段階 3-5「写真」（画面）のテストの道具（photo-*.test.ts が使う）。
//
// ======================================================================================================
// 実装が守る名前の一覧（実装する人は、まずここを読む。テストは、ここにある名前だけで画面を探す）
// ======================================================================================================
// 決まりの本体は docs/photo-design.md の 5 節・5.1〜5.4。ここに書くのは、設計書にない「画面の目印」だけ（テストが決めた）。
//
// ■ 写真を縮める部品（src/photoPrepare.ts）
//   export type PreparedPhoto = { ok: true; blob: Blob } | { ok: false; reason: 'unreadable' | 'tooLarge' | 'other' }
//   export type PreparePhoto = (file: File) => Promise<PreparedPhoto>
//   export type PhotoCodec = {
//     decode(file: Blob): Promise<{ width: number; height: number; source: unknown; close?: () => void }>   … 読めなければ例外
//     encode(source: unknown, width: number, height: number, type: 'image/jpeg' | 'image/png', quality: number | undefined, whiteBackground: boolean): Promise<Blob | null>
//   }
//   export function preparePhotoWith(file: File, codec: PhotoCodec): Promise<PreparedPhoto>   … 例外を投げず、結果で返す
//   createCookShare の Deps に preparePhoto?: PreparePhoto を足す（省くと、本物の canvas の codec）
//
// ■ 表示（だれにでも）
//   詳細の写真：<img data-testid="recipe-photo" alt="{題} の写真" width height src={photo.url}>。photo がない・形がおかしいときは何も出さない
//   読めないとき：<img> を外し、data-testid="photo-broken" に「写真を読み込めませんでした」。URL が変わったら元に戻す
//   一覧のカード：カードの中の <img>（alt・width・height・loading="lazy"）
//
// ■ 作者の欄：data-testid="photo-section"（作者でない人・ログインなしには置かない）。ボタンと帯は、この中に置く
//   ファイルを選ぶ：<input type="file" data-testid="photo-file" accept="image/jpeg,image/png,image/webp">。
//     この欄が「選べる」状態のときだけ置く。ラベルは、PS1 が「📸 写真を足す」／「📸 写真を替える」、PS3・PS5・PS6 が「選び直す」。
//     選ばれたら、入力欄の value を空にする（PE2）
//   プレビュー：<img data-testid="photo-preview">（src は URL.createObjectURL。要らなくなったら URL.revokeObjectURL）
//   ボタン（<button type="button">）：「この写真にする」（PS3）・「もう一度送る」（PS5・PS6a）・「送っています…」（PS4。aria-disabled="true"）・
//     「やめる」・「写真を消す」
//   消す確認：role="group" aria-label="写真を消す確認" の中に「消す」（PS8 は「消しています…」）と「やめる」。送っている間は両方 aria-disabled="true"。Esc で閉じる
//   帯（失敗の理由）：欄の中の role="alert"。「写真を付けました」・離れたあとの一言・「このレシピは削除されました」は知らせ（flash）
// ======================================================================================================
import { expect } from 'vitest'
import { mountAt, settle, click, controls, isHidden, squash, type Ctx, type MountOptions } from './harness'
import { createFakeApi, type FakePhoto, type FakeRecipe, type FakeUser } from './fakeApi'
import { urlOf, switchUser } from './cooksScenes'
import { COOKSHARE, type CookShare } from '../context'
import type { PreparedPhoto } from '../photoPrepare'

export { urlOf, switchUser }

export const TITLE = '肉じゃが'
export const OLD_PHOTO: FakePhoto = { url: '/photos/old.jpg', width: 800, height: 600 }

export const T = {
  add: '📸 写真を足す',
  replace: '📸 写真を替える',
  reselect: '選び直す',
  use: 'この写真にする',
  resend: 'もう一度送る',
  sending: '送っています…',
  cancel: 'やめる',
  remove: '写真を消す',
  confirm: '消す',
  deleting: '消しています…',
  preparing: '写真を準備しています…',
  added: '写真を付けました',
  broken: '写真を読み込めませんでした',
  putUnsure: '写真を付けられたか分かりません',
  putUnsureLeft: `『${TITLE}』の写真を付けられたか分かりません。レシピを開いて確かめてください`,
  putFailLeft: (reason: string) => `『${TITLE}』の写真は付けられませんでした。${reason}`,
  notAuthor: 'このレシピの作者ではありません',
  gone: 'このレシピは削除されました',
  putGoneLeft: `『${TITLE}』は削除されたため、写真を付けられませんでした`,
  putLogin: 'もう一度ログインしてください。ログインしたあと、写真を確かめて、付いていなければ選び直してください',
  deleteQuestion: 'この写真を消しますか。消しても、URL を知っている人には、しばらく（最長で約 1 年）見えることがあります',
  delUnsure: '消せたか分かりません',
  delUnsureLeft: `『${TITLE}』の写真を消せたか分かりません。レシピを開いて確かめてください`,
  delFailLeft: `『${TITLE}』の写真は消せませんでした`,
  delFail: (detail: string) => `消せませんでした。${detail}`,
  delGoneLeft: `『${TITLE}』は削除されたため、写真は消せませんでした`,
  loginAgain: 'もう一度ログインしてください',
  unreadable: 'この形式の写真は使えません（JPEG・PNG・WebP）',
  tooLarge: '大きすぎます。別の写真を選んでください',
  prepareFail: '写真を準備できませんでした。別の写真を選んでください',
} as const

/** 写真の結果の文のどれも出ていないことを調べるための一覧（「何も出さない」のマス） */
export const MESSAGE_PARTS = [
  T.added, T.putUnsure, '写真は付けられませんでした', T.notAuthor, T.gone, '削除されたため', T.loginAgain,
  T.delUnsure, '写真を消せたか分かりません', '写真は消せませんでした', '消せませんでした。',
] as const

// ---------------------------------------------------------------- jsdom にない URL.createObjectURL
export const objectUrls = { made: [] as string[], revoked: [] as string[] }
export function stubObjectUrl() {
  objectUrls.made.length = 0
  objectUrls.revoked.length = 0
  let n = 0
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => {
      const u = `blob:test/${++n}`
      objectUrls.made.push(u)
      return u
    },
  })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: (u: string) => void objectUrls.revoked.push(u) })
}

// ---------------------------------------------------------------- 縮める部品の差しかえ
/** 呼ばれるたびに、テストが結果を決めるまで止まる */
export function heldPrepare() {
  const waiting: ((r: PreparedPhoto) => void)[] = []
  const files: File[] = []
  return {
    files,
    get pending() {
      return waiting.length
    },
    prepare: (file: File) => {
      files.push(file)
      return new Promise<PreparedPhoto>((r) => waiting.push(r))
    },
    finish(r: PreparedPhoto = okBlob()) {
      const w = waiting.shift()
      if (!w) throw new Error('止まっている準備がない')
      w(r)
    },
  }
}
export const okBlob = (): PreparedPhoto => ({ ok: true, blob: new Blob(['small'], { type: 'image/jpeg' }) })

// ---------------------------------------------------------------- 開く
export type PhotoWorld = {
  ctx: Ctx
  api: ReturnType<typeof createFakeApi>
  owner: FakeUser
  other: FakeUser
  r1: FakeRecipe
  r2: FakeRecipe
  held: ReturnType<typeof heldPrepare>
  cs: CookShare
}
export const csOf = (ctx: Ctx): CookShare =>
  (ctx.container as unknown as { __vue_app__: { _context: { provides: Record<symbol, CookShare> } } }).__vue_app__._context.provides[COOKSHARE as symbol]

/** 作者 owner が、肉じゃが（photo は選べる）の詳細を開く。as で、見る人を変える */
export async function openPhoto(
  p: { photo?: unknown; as?: 'owner' | 'other' | 'nobody'; viewport?: MountOptions['viewport']; older?: number } = {},
): Promise<PhotoWorld> {
  stubObjectUrl()
  const api = createFakeApi()
  const owner = api.seedUser()
  const other = api.seedUser()
  // older：肉じゃがより古いレシピの件数（入れると、肉じゃがは 1 ページ目のまま、2 ページ目ができる）
  for (let i = 0; i < (p.older ?? 0); i++) api.seedRecipe({ author: other, title: `古い料理 ${i}` })
  const r1 = api.seedRecipe({ author: owner, title: TITLE, ...(p.photo !== undefined ? { photo: p.photo } : {}) })
  const r2 = api.seedRecipe({ author: owner, title: '卵焼き' })
  const held = heldPrepare()
  const as = p.as ?? 'owner'
  const ctx = await mountAt(urlOf(r1), {
    api,
    preparePhoto: held.prepare,
    ...(p.viewport ? { viewport: p.viewport } : {}),
    ...(as === 'nobody' ? {} : { user: as === 'owner' ? owner : other }),
  })
  await settle(6)
  return { ctx, api, owner, other, r1, r2, held, cs: csOf(ctx) }
}

// ---------------------------------------------------------------- 探す
export const q = (ctx: Ctx, testid: string) => ctx.container.querySelector<HTMLElement>(`[data-testid="${testid}"]`)
export const section = (ctx: Ctx) => q(ctx, 'photo-section')
export function needSection(ctx: Ctx): HTMLElement {
  const s = section(ctx)
  if (!s) throw new Error(`写真の欄（data-testid="photo-section"）が出ていない。画面の文字：${ctx.text().replace(/\s+/g, ' ').slice(0, 200)}`)
  return s
}
export const photoImg = (ctx: Ctx) => q(ctx, 'recipe-photo') as HTMLImageElement | null
export const preview = (ctx: Ctx) => q(ctx, 'photo-preview') as HTMLImageElement | null
export const fileInput = (ctx: Ctx) => q(ctx, 'photo-file') as HTMLInputElement | null
export function button(ctx: Ctx, name: string): HTMLElement | null {
  const s = section(ctx)
  if (!s) return null
  const found = controls(s, name).filter((e) => e.tagName === 'BUTTON')
  if (found.length > 1) throw new Error(`「${name}」のボタンが ${found.length} 個ある`)
  return found[0] ?? null
}
export function press(ctx: Ctx, name: string) {
  const b = button(ctx, name)
  if (!b) throw new Error(`「${name}」のボタンが出ていない。欄の文字：${section(ctx)?.textContent?.replace(/\s+/g, ' ') ?? '（欄がない）'}`)
  click(b)
}
export const confirmBox = (ctx: Ctx) => ctx.container.querySelector<HTMLElement>('[role="group"][aria-label="写真を消す確認"]')
export const sectionText = (ctx: Ctx) => squash(section(ctx)?.textContent ?? '')
export const sectionAlert = (ctx: Ctx) =>
  squash(Array.from(section(ctx)?.querySelectorAll('[role="alert"]') ?? []).filter((e) => !isHidden(e)).map((e) => e.textContent ?? '').join(' '))
export const has = (ctx: Ctx, text: string) => squash(ctx.text()).includes(squash(text))
/** 写真の結果の文が、どれも出ていないこと */
export function assertNoPhotoMessage(ctx: Ctx, why: string) {
  for (const part of MESSAGE_PARTS) expect(has(ctx, part), `${why}：「${part}」が出ていない`).toBe(false)
}

// ---------------------------------------------------------------- 操作
export const aFile = (name = 'a.jpg', type = 'image/jpeg') => new File(['original'], name, { type })
/** ファイルを選ぶ（jsdom は files を代入できないので、欄の files を差しかえて change を出す）。入力欄の value に書いた値の記録を返す */
export function chooseFile(ctx: Ctx, file: File | null = aFile()): string[] {
  const input = fileInput(ctx)
  if (!input) throw new Error('ファイルを選ぶ欄（data-testid="photo-file"）が出ていない')
  const written: string[] = []
  Object.defineProperty(input, 'files', { configurable: true, value: file ? [file] : [] })
  Object.defineProperty(input, 'value', { configurable: true, get: () => (file ? 'C:\\fakepath\\' + file.name : ''), set: (v: string) => void written.push(v) })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  return written
}
/** 選んで、準備を成功させて、プレビュー（PS3）にする */
export async function toPreview(w: PhotoWorld) {
  chooseFile(w.ctx)
  await settle(2)
  w.held.finish()
  await settle(4)
  expect(preview(w.ctx), '前提：プレビューが出た').not.toBeNull()
}
export async function toConfirm(w: PhotoWorld) {
  press(w.ctx, T.remove)
  await settle(3)
  expect(confirmBox(w.ctx), '前提：消す確認が出た').not.toBeNull()
}
