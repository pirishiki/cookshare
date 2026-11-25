// 3-3 ②-2「リベンジ版を作る入口」（`/recipes/new?parent=<番号>&revenge=<記録の番号>`。NewView.vue）の画面のテストの部品。
// 決まりの本体は docs/screen-design-stage3.md の 2.3 節「リベンジ版を作る入口」と全マスの表 C（SC111・SC112）。
// アレンジして作る側の決まりは docs/screen-design-arrange.md の 3 節。サーバーの決まりは docs/api-design-stage3.md の 3 節の `revengeOf`。
// ここに書く文言は「実装が守る名前の一覧」＝設計書の文言どおり（1 字もちがえない。設計書との突き合わせは new-revenge-doc.test.ts）。
// 実装（NewView.vue など）は見ずに、設計書だけから書いた。
import { mountAt, settle, squash, isHidden, type Ctx, type RecipeInput } from './harness'
import { createFakeApi, isDetailGet, MSG, type FakeApi, type FakeRecipe, type FakeUser } from './fakeApi'

// ---------------------------------------------------------------- 文言（設計書の文言どおり）
export const REV = {
  /** 青紫の印（色だけで区別しない＝文字つき。1 節の色と印） */
  MARK: '🔁 リベンジ版',
  /** 橙の印（リベンジ版の入口には出さない） */
  ORANGE_MARK: '🌱 アレンジ版',
  /** `revenge` を無視したときの一言（G4） */
  NOTE_IGNORED: 'リベンジ版としては開いていません',
  /** 預かりに revengeOf があり、URL に別の番号の revenge があるとき、預かりのまま戻したことを伝える一言（G9。URL に revenge がない・読めないときは、下の NOTE_DRAFT_RESTORED） */
  NOTE_DRAFT_OTHER: '前に書いていた内容を、別の失敗の記録のリベンジ版として戻しました',
  /** 預かりに revengeOf があり、URL に revenge がない（または読めない）とき、預かりのまま戻したことを伝える一言（G9。「別の」と言わない。再レビュー 2 回目の推奨 3） */
  NOTE_DRAFT_RESTORED: '前に書いていた内容を、リベンジ版として戻しました',
  /** 400 `fields.revengeOf` の赤の帯（G5） */
  BAND: 'この失敗の記録からは、リベンジ版を作れません',
  AS_ARRANGE: 'アレンジ版として投稿する',
  AS_NEW: '新しいレシピとして投稿する',
} as const

/** 設計書（2.3 節）に、そのまま書いてあるはずの文言（new-revenge-doc.test.ts が突き合わせる） */
export const REV_DOC_PHRASES: readonly string[] = [REV.MARK, REV.NOTE_IGNORED, REV.NOTE_DRAFT_OTHER, REV.NOTE_DRAFT_RESTORED, REV.BAND, REV.AS_ARRANGE, REV.AS_NEW]

/** アレンジして作る側の文言（screen-design-arrange.md 8.2 節。リベンジ版の画面でも同じ） */
export const ARR = {
  LOAD_FAIL: '読み込めませんでした',
  RETRY: 'もう一度読み込む',
  NOT_FOUND: '元のレシピが見つかりませんでした',
  NEW_LINK: '新しいレシピを書く',
  BAD_INFO: '元のレシピの情報が正しくありません',
  RELOAD_PARENT: '元を読み込み直す',
  GEN_LIMIT: 'これ以上アレンジを重ねられません（10 世代までです）',
  RESTORED: '前に書いていた内容を戻しました',
  MISMATCH: '前に書いていた内容は別のアカウントのものなので、戻しませんでした',
  UNSURE: '保存できたか分かりません',
  KEPT_CONFIRM: '入力は預かってあります。移りますか？',
  LOSE_CONFIRM: '入力が消えます。移りますか？',
} as const
/** 橙の帯（○○＝親のタイトル）。リベンジ版の画面には出さない */
export const orangeBand = (title: string) => `🌱「${title}」をアレンジして作ります`

/** 偽のサーバーが返す、本物のサーバーの文言（api-design-stage3.md の 3 節「`revengeOf` の入力の決まり」） */
export const SERVER = {
  revShape: '失敗の記録の指定が正しくありません',
  revNotMine: '失敗の記録が見つかりませんでした', // 404
  revOtherRecipe: 'その失敗の記録は、このレシピのものではありません', // 400
  badParent: '元のレシピの指定が正しくありません',
  limit: '1 人が持てるレシピは 200 件までです。いらないレシピを削除してから、もう一度投稿してください',
}

/** 預かり（結果が分からない失敗のあと）・ログイン画面へ移るときの預かりの置き場（screen-design.md 2.4 節） */
export const PENDING_KEY = 'cookshare.pendingPost'
export const DRAFT_KEY = 'cookshare.draft'

// ---------------------------------------------------------------- 設計書を読む純粋な関数（悪い例で止まることは new-revenge-doc.test.ts が確かめる）
/** 文言のうち、設計書の文にないものの一覧（空なら全部ある）。設計書が空・文言が空なら例外（黙って通さない） */
export function phrasesMissingFrom(doc: string, phrases: readonly string[]): string[] {
  if (doc.trim() === '') throw new Error('設計書の文が空')
  if (phrases.length === 0) throw new Error('文言の一覧が空')
  return phrases.filter((p) => {
    if (p === '') throw new Error('空の文言がある')
    return !doc.includes(p)
  })
}

// ---------------------------------------------------------------- 世界
/** 記録の番号（親のレシピの番号 1 と取りちがえないよう、ちがう数にする） */
export const REVENGE_ID = 7
export const REVENGE_ID_2 = 8

export type World = { api: FakeApi; me: FakeUser; mio: FakeUser; taro: FakeUser; parent: FakeRecipe }
export function world(): World {
  const api = createFakeApi()
  const me = api.seedUser() // みどり：リベンジ版を作る人
  const mio = api.seedUser({ displayName: 'みお' }) // 親の作者
  const taro = api.seedUser({ displayName: 'たろう' }) // 別の人
  const parent = api.seedRecipe({
    author: mio,
    title: '鶏肉の肉じゃが',
    description: '醤油で煮ます',
    ingredients: [
      { name: '鶏もも肉', amount: '300g' },
      { name: '醤油', amount: '大さじ3' },
    ],
    steps: ['鶏肉を切る', '醤油で煮る'],
    version: 3,
    arrange: {},
  })
  return { api, me, mio, taro, parent }
}

/** 利用者が直した入力（親とちがう） */
export const EDITED: RecipeInput = {
  title: '鶏肉・水分ひかえめ',
  ingredients: [
    ['鶏もも肉', '300g'],
    ['カレー粉', '小さじ2'],
  ],
  steps: ['鶏肉を切る', 'カレー粉を炒める'],
}

// ---------------------------------------------------------------- クエリ（表 C の軸）
export type Q = 'ok' | 'double' | 'revOnly' | 'unreadable' | 'parentOnly'
/** `revenge` を使う開き方（正しい `revenge` がある。2 つなら最初の値） */
export const isActive = (q: Q) => q === 'ok' || q === 'double'
/** `parent` がある開き方 */
export const hasParentQ = (q: Q) => q !== 'revOnly'
/** 読めない `revenge` の値（文字・小数・0・負・空・桁あふれ）。設計書：「文字・小数・0 以下・配列・桁あふれ」 */
export const UNREADABLE_VALUES = ['abc', '1.5', '0', '-3', '', '99999999999999999999'] as const
export function urlFor(q: Q, parentId: number, unreadable: string = 'abc'): string {
  switch (q) {
    case 'ok':
      return `/recipes/new?parent=${parentId}&revenge=${REVENGE_ID}`
    case 'double':
      return `/recipes/new?parent=${parentId}&revenge=${REVENGE_ID}&revenge=${REVENGE_ID_2}`
    case 'revOnly':
      return `/recipes/new?revenge=${REVENGE_ID}`
    case 'unreadable':
      return `/recipes/new?parent=${parentId}&revenge=${encodeURIComponent(unreadable)}`
    case 'parentOnly':
      return `/recipes/new?parent=${parentId}`
  }
}

export type P = 'ok' | 'notfound' | 'failed'
/** 親の読み込みの結果を仕込んでから、画面を開く。`failed` は 500 を 1 回（「もう一度読み込む」で 2 回目は通る） */
export async function openAt(w: World, url: string, p: P): Promise<Ctx> {
  if (p === 'notfound') w.api.removeBehindTheScenes(w.parent.id)
  if (p === 'failed') w.api.replyError(isDetailGet(w.parent.id), 500, 'internal', MSG.server, undefined, { times: 1 })
  return mountAt(url, { api: w.api, user: w.me })
}

// ---------------------------------------------------------------- 画面を読む
export const posts = (api: FakeApi) => api.createCalls()
export const bodies = (api: FakeApi) => api.createCalls().map((c) => c.body as Record<string, unknown>)
export const hasMark = (ctx: Ctx) => ctx.has(REV.MARK)
export const noteCount = (ctx: Ctx) => squash(ctx.text()).split(squash(REV.NOTE_IGNORED)).length - 1
/** 「前に書いていた内容を、別の失敗の記録のリベンジ版として戻しました」が画面に何個あるか */
export const draftOtherCount = (ctx: Ctx) => squash(ctx.text()).split(squash(REV.NOTE_DRAFT_OTHER)).length - 1
/** 「前に書いていた内容を、リベンジ版として戻しました」（URL に revenge がない・読めないとき）が画面に何個あるか */
export const draftRestoredCount = (ctx: Ctx) => squash(ctx.text()).split(squash(REV.NOTE_DRAFT_RESTORED)).length - 1
/** role つきの帯（見えているもの）のうち、その文字をふくむもの */
export function bandOf(ctx: Ctx, role: 'status' | 'alert', text: string): HTMLElement | undefined {
  return Array.from(ctx.container.querySelectorAll<HTMLElement>(`[role="${role}"]`)).find(
    (e) => !isHidden(e) && squash(e.textContent ?? '').includes(squash(text)),
  )
}
export const alertText = (ctx: Ctx) =>
  Array.from(ctx.container.querySelectorAll<HTMLElement>('[role="alert"]'))
    .filter((e) => !isHidden(e))
    .map((e) => squash(e.textContent ?? ''))
    .join('')

/** アプリの中で移る。書きかけの確認が出たら「移る」を押す */
export async function goTo(ctx: Ctx, path: string) {
  const nav = ctx.router.push(path)
  await settle()
  if (ctx.has(ARR.KEPT_CONFIRM) || ctx.has(ARR.LOSE_CONFIRM)) await ctx.press('移る')
  await nav
  await settle(4)
}

/** 預かり・ログイン画面へ移るときの預かりの生の文字（なければ空） */
export const storedRaw = (ctx: Ctx) => `${ctx.sessionStorage.getItem(PENDING_KEY) ?? ''}${ctx.sessionStorage.getItem(DRAFT_KEY) ?? ''}`
