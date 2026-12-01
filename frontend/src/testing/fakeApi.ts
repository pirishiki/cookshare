// 偽のサーバー（api-design-minimum.md の道を、メモリ上で再現する）。
// `fetch` として画面に渡す。呼び出しの記録・止める・失敗させるしくみつき。
// 画面の実装は見ずに、API 設計書だけから作ってある。
import { expect } from 'vitest'

export type FakeUser = {
  id: number
  email: string
  password: string
  username: string
  displayName: string
  createdAt: string
}
export type Ingredient = { name: string; amount: string }
/** 詳細の返事の arrange 欄（api-design-arrange.md 4 節）。元のレシピも rootRecipeId は自分の id */
export type ArrangeInfo = {
  parentRecipeId: number | null
  parentDeleted: boolean
  parentTitle: string | null
  rootRecipeId: number
  rootDeleted: boolean
  generation: number
  childCount: number
  familySize: number | null
  familyAuthorCount: number | null
  /** 3-2：`"arrange"`・`"revenge"`・null（アレンジでない）。画面が壊れた値で壊れないことを確かめるため、どんな値も仕込める（unknown） */
  kind?: unknown
}
export type FakeRecipe = {
  id: number
  title: string
  description: string
  ingredients: Ingredient[]
  steps: string[]
  cookingMinutes: number | null
  servings: number | null
  authorId: number
  createdAt: string
  updatedAt: string
  version: number
  /**
   * 仕込んだ arrange（一部だけでよい。足りない欄は「元のレシピ」の値）。
   * なし＝第 1 段階までの形（返事に arrange を入れない）。事実とずれた値も仕込める（画面が計算しないことを確かめるため）
   */
  arrange?: Partial<ArrangeInfo>
  /**
   * 一覧の 1 件の childCount（2-7。frontend-test-contract.md 9 節）。仕込まなければ 0。
   * **偽のサーバーは、この仕込んだ値だけで並べる**（レシピや親子の関係から数え直さない。画面が数えていないことを確かめるため）
   */
  childCount?: number
  /** 一覧の 1 件の isArrangement（2-7）。仕込まなければ偽 */
  isArrangement?: boolean
  /**
   * 一覧の 1 件の返事に、そのまま重ねる欄（LS25：childCount・isArrangement に、整数・真偽以外のどんな JSON の値も入れる）。
   * 値が undefined の欄は、返事から欠ける（JSON にすると消える）。並びには使わない（並びは childCount の仕込みだけ）
   */
  listRaw?: Record<string, unknown>
  /**
   * 詳細の返事の最上段（recipe の外）に、最後に上書きする欄（3-4。favorites・favoritedByMe の形が外れた値の確かめ用）。
   * 値が undefined の欄は、返事から欠ける（キーなしの確かめ）
   */
  detailTopRaw?: Record<string, unknown>
  /**
   * 詳細の返事の recipe.author に、最後に上書きする欄（3-6。author.id の形が外れた値の確かめ用。作者の名前をリンクにしないか）。
   * 値が undefined の欄は、返事から欠ける（キーなしの確かめ）
   */
  authorRaw?: Record<string, unknown>
  /** 一覧の 1 件の `kind`（3-2）。仕込まなければ返事に入れない（listRaw で入れてもよい）。どんな値も入れられる（壊れた値の確かめ用） */
  kind?: unknown
  /** 3-5 の写真。仕込まなければ返事は null。どんな値も入れられる（壊れた値の確かめ用） */
  photo?: unknown
}
export type FakePhoto = { url: string; width: number; height: number }
export type FakeRequest = {
  method: string
  path: string
  query: Record<string, string>
  search: string
  headers: Record<string, string> // 名前は小文字
  body: any // JSON として読めたときだけ
  rawBody: string | undefined
  /** 画面が FormData を送ったときだけ（写真の PUT） */
  form?: FormData
  /** 画面が付けた時間切れ用の AbortSignal（なければ undefined）。hangUntilTimeout が使う */
  signal?: AbortSignal
}
export type Matcher = string | ((req: FakeRequest) => boolean)
type InterceptFn = (
  req: FakeRequest,
  next: () => Promise<Response>,
) => Promise<Response | undefined | void> | Response | undefined | void
type Interceptor = { match: Matcher; fn: InterceptFn; left: number; hits: number }

// 偽のサーバーが返す文言（欄ごとの理由・エラーの detail）。画面は API の文言をそのまま出す前提。
export const MSG = {
  emailTaken: 'このメールアドレスは使われています',
  usernameTaken: 'このユーザー名は使われています',
  emailBad: '正しいメールアドレスを入力してください',
  emailEmpty: 'メールアドレスを入力してください',
  passwordEmpty: 'パスワードを入力してください',
  passwordShort: 'パスワードは 8 文字以上で入力してください',
  passwordKind: 'パスワードは英字と数字を含めてください',
  usernameBad: 'ユーザー名は半角英数字と _ で 2〜30 文字にしてください',
  displayNameBad: '表示名は 1〜30 文字で入力してください',
  badCredentials: 'メールアドレスまたはパスワードが正しくありません',
  tooMany: 'ログインの失敗が続いたため、しばらく待ってからやり直してください',
  unauthorized: 'もう一度ログインしてください',
  forbidden: 'この操作は許可されていません',
  notFound: '見つかりませんでした',
  conflict: 'ほかの画面で先に変更されました。開き直してください',
  server: 'サーバーでエラーが起きました。しばらくしてからやり直してください',
  invalid: '入力内容を確認してください',
  unsupportedMedia: '送られてきた内容の形が正しくありません',
  // レシピの欄の文言は、本物のサーバー（backend/recipes.go の cleanAndValidate）と同じ（画面も同じ文言で先に止める）。
  // 食いちがうと form-review.test.ts の ⑨-2 が落ちる
  titleEmpty: 'タイトルを入れてください',
  titleLong: 'タイトルは100文字以内で入力してください',
  descriptionLong: '説明は1000文字以内で入力してください',
  ingredientsEmpty: '材料を1行以上入れてください',
  ingredientNameEmpty: '材料の名前を入れてください',
  ingredientNameLong: '材料の名前は50文字以内で入力してください',
  ingredientAmountLong: '材料の量は30文字以内で入力してください',
  ingredientsTooMany: '材料は30行までです',
  stepLong: '手順は1つ500文字以内で入力してください',
  stepsEmpty: '手順を1つ以上入れてください',
  stepsTooMany: '手順は20個までです',
  minutesBad: '調理時間は1〜1440分の整数で入力してください',
  servingsBad: '何人分かは1〜100の整数で入力してください',
  // 第 3 段階 3-1（作ってみた）の欄の文言。本物のサーバー（backend/cooks.go の readCookRequest）と同じ。
  // 画面が先に止めるときも同じ文言を使う（食いちがうと cooks-fail.test.ts の「メモの長さ」が落ちる）
  cookResultBad: '結果は「おいしかった」か「ちょっと失敗」から選んでください',
  cookReasonsBad: '理由は、味・水分・火加減・その他から、重ならないように選んでください',
  cookReasonsOnGood: 'うまくいった記録には、失敗の理由を付けられません',
  cookNoteLong: 'メモは500文字以内で入力してください',
  cookNoteOnGood: 'うまくいった記録には、メモを付けられません',
  cookTipLong: 'コツは200文字以内で入力してください',
  cookTipOnFail: '失敗の記録には、コツを付けられません',
  badChars: '使えない文字がふくまれています',
  // PUT /api/cooks/{id}/tip の空（api-design-stage3.md の 4 節の「あとからのコツ」の決まりのとおり 400。本物の backend/cooks.go の textTipEmpty と同じ。画面は空では送らない）
  cookTipEmpty: 'コツを入れてください',
  // PUT の body が文字でない・ない（本物の readTipBody と同じ。レビュー指摘 11）
  cookTipShape: 'コツの形がちがいます',
  // 記録の 404（レシピがない・番号札の記録が消された。本物の textCookGone と同じ。レビュー指摘 7）
  cookGone: 'このレシピか、前の記録は削除されています',
}

/** 作ってみた 1 回の記録（偽のサーバーの中の形。recipe_id に外部キーはない＝レシピを消しても残る。api-design-stage3.md の 2 節） */
export type FakeCook = {
  id: number
  userId: number
  recipeId: number
  recipeTitle: string
  result: 'good' | 'fail'
  reasons: string[]
  note: string
  tip: string
  createdAt: string
  /** 3-3 ②-2：リベンジ待ちを外した日時（dismissed_at）。なし・null＝外していない */
  dismissedAt?: string | null
}
/** 3-3 ②-2：リベンジ版の結びつき（revenge_links。失敗の記録 → リベンジ版 V。V が消えても行は残る）。authorId＝V の作者（消えたあとも判定できるよう写しを持つ） */
export type FakeRevengeLink = { cookId: number; recipeId: number; authorId: number }
export const COOK_REASON_CODES = ['taste', 'moisture', 'heat', 'other'] as const
/** 作ってみたの道（偽のサーバー） */
export const isCookPost = (r: FakeRequest) => r.method === 'POST' && /^\/api\/recipes\/\d+\/cooks$/.test(r.path)
export const isTipPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/cooks\/\d+\/tip$/.test(r.path)
// 3-2 の画面（みんなのコツ・なるほど・コツを消す・届いたこと）の道。api-design-stage3.md の 4 節
export const isTipsGet = (r: FakeRequest) => r.method === 'GET' && /^\/api\/recipes\/\d+\/tips$/.test(r.path)
export const isThanksPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/tips\/\d+\/thanks$/.test(r.path)
export const isThanksDelete = (r: FakeRequest) => r.method === 'DELETE' && /^\/api\/tips\/\d+\/thanks$/.test(r.path)
export const isThanksAny = (r: FakeRequest) => isThanksPut(r) || isThanksDelete(r)
export const isTipDelete = (r: FakeRequest) => r.method === 'DELETE' && /^\/api\/cooks\/\d+\/tip$/.test(r.path)
export const isReceivedGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/me/received'
/** 1 回のコツの一覧・届いたことの大きさ（api-design-stage3.md の 8 節の末尾） */
export const TIPS_PAGE = 20
export const RECEIVED_MAX = 50
// 3-3 ②-1：作りたい・定番の道（api-design-stage3.md の 5 節「定番・作りたいの決まり」・8 節の `collection_limit`）
export type MineKind = 'want' | 'staple'
export const MINE_KINDS: readonly MineKind[] = ['want', 'staple']
/** 1 人の持てる数（作りたい 200・定番 200。別々に数える。api-design-stage3.md の 8 節の表） */
export const MINE_LIMIT = 200
/** 一覧は 20 件ずつ（api-design-stage3.md の 5 節・8 節の末尾） */
export const MINE_PAGE = 20
/** 429 `collection_limit` の `detail`（api-design-stage3.md の 8 節の表と同じ文言。fakeApi-mine.test.ts が設計書と突き合わせる） */
export const MINE_LIMIT_DETAIL: Record<MineKind, string> = {
  want: '作りたいに入れられるレシピは 200 件までです。いらないものを外してから、もう一度入れてください',
  staple: '定番にできるレシピは 200 件までです。いらないものを外してから、もう一度入れてください',
}
// 3-4：♡ お気に入り（api-design-stage3.md の 6 節。付ける・外すの判定の順・返事は作りたい・定番と同じ。上限だけ 1,000）。
// MineKind（作りたい・定番）は、マイ記録のタブと 1 対 1 なので広げない。行の置き場・付け外しは MarkKind で 3 種類を扱う
export type MarkKind = MineKind | 'favorite'
/** 1 人の持てるお気に入りの数（api-design-stage3.md の 8 節の表。作りたい・定番とは別々に数える） */
export const FAVORITE_LIMIT = 1000
/** お気に入りの 429 `collection_limit` の `detail`（api-design-stage3.md の 8 節の文言の表と同じ。fakeApi-social.test.ts が設計書と突き合わせる） */
export const FAVORITE_LIMIT_DETAIL = 'お気に入りに入れられるレシピは 1,000 件までです。いらないものを外してから、もう一度入れてください'
const markLimit = (kind: MarkKind) => (kind === 'favorite' ? FAVORITE_LIMIT : MINE_LIMIT)
const markLimitDetail = (kind: MarkKind) => (kind === 'favorite' ? FAVORITE_LIMIT_DETAIL : MINE_LIMIT_DETAIL[kind])
/** PUT／DELETE /api/recipes/{id}/favorite（method を渡すとその方法だけ） */
export const isFavoriteChange = (method?: 'PUT' | 'DELETE') => (r: FakeRequest) =>
  (r.method === 'PUT' || r.method === 'DELETE') && (method === undefined || r.method === method) && /^\/api\/recipes\/[^/]+\/favorite$/.test(r.path)
/** GET /api/me/favorites */
export const isFavoritesGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/me/favorites'
// 3-6：フォロー（api-design-stage3.md の 7 節・8 節）。文言は本物（backend/follow.go）と同じ。fakeApi-follow.test.ts が設計書と突き合わせる
/** 1 人がフォローできる人の数（8 節の表） */
export const FOLLOW_LIMIT = 500
/** フォローの 429 `collection_limit` の `detail`（8 節の表の文言） */
export const FOLLOW_LIMIT_DETAIL = 'フォローできるのは 500 人までです。いらないフォローを外してから、もう一度フォローしてください'
/** 自分自身のフォローの 400 `invalid` の `detail`（7 節の F12。fields なし） */
export const FOLLOW_SELF_DETAIL = '自分自身はフォローできません'
/** 人の一覧の 1 ページの件数（7 節） */
export const FOLLOW_PAGE = 20
/** PUT／DELETE /api/users/{id}/follow（method を渡すとその方法だけ。id を渡すとその人への分だけ） */
export const isFollowChange = (method?: 'PUT' | 'DELETE', id?: number) => (r: FakeRequest) =>
  (r.method === 'PUT' || r.method === 'DELETE') &&
  (method === undefined || r.method === method) &&
  (id === undefined ? /^\/api\/users\/[^/]+\/follow$/.test(r.path) : r.path === `/api/users/${id}/follow`)
/** GET /api/users/{id}（ユーザーを読む。id を渡すとその人だけ） */
export const isUserGet = (id?: number) => (r: FakeRequest) => r.method === 'GET' && (id === undefined ? /^\/api\/users\/[^/]+$/.test(r.path) : r.path === `/api/users/${id}`)
/** GET /api/users/{id}/followers・/following（kind・id を渡すとその分だけ。before があるものだけ・ないものだけは hasBefore） */
export const isPeopleGet = (kind?: 'followers' | 'following', id?: number, hasBefore?: boolean) => (r: FakeRequest) =>
  r.method === 'GET' &&
  (id === undefined ? /^\/api\/users\/[^/]+\/(followers|following)$/.test(r.path) : /^\/api\/users\/[^/]+\/(followers|following)$/.test(r.path) && r.path.startsWith(`/api/users/${id}/`)) &&
  (kind === undefined || r.path.endsWith(`/${kind}`)) &&
  (hasBefore === undefined || (r.query.before !== undefined) === hasBefore)
// 3-4：コメント（api-design-stage3.md の 6 節「コメント」・8 節）。文言は本物（backend/social.go）と同じ。fakeApi-comments.test.ts が設計書と突き合わせる
/** 1 回の一覧の大きさ（20 件） */
export const COMMENTS_PAGE = 20
/** 1 つのレシピのコメントの上限（1,000 件） */
export const COMMENT_LIMIT = 1000
export const COMMENT_TEXT = {
  empty: 'コメントを入れてください',
  shape: 'コメントの形がちがいます',
  long: 'コメントは500文字以内で入力してください',
  other: '自分のコメントだけ消せます',
  gone: 'このレシピか、前のコメントは削除されています',
  limit: 'このレシピのコメントは 1,000 件までです。いまは新しいコメントを書けません',
  // 速さの上限（write_rate）の detail。偽のサーバーは数えないので、画面のテストが replyError で返すときに使う
  rate: '短い間に、たくさんのコメントが書かれました。1 時間に書けるコメントは 30 件までです。しばらくしてから、もう一度書いてください',
} as const
/** 番号札が別のレシピの操作で使われていた 409（本物の writeKeyConflict と同じ。どの書き足す道も同じ返事） */
export const KEY_CONFLICT_DETAIL = 'この番号札は、別のレシピの操作ですでに使われています。もう一度、やり直してください'
/** POST /api/recipes/{id}/comments */
export const isCommentPost = (r: FakeRequest) => r.method === 'POST' && /^\/api\/recipes\/[^/]+\/comments$/.test(r.path)
/** GET /api/recipes/{id}/comments */
export const isCommentsGet = (r: FakeRequest) => r.method === 'GET' && /^\/api\/recipes\/[^/]+\/comments$/.test(r.path)
/** DELETE /api/comments/{id} */
export const isCommentDelete = (r: FakeRequest) => r.method === 'DELETE' && /^\/api\/comments\/[^/]+$/.test(r.path)
/** PUT／DELETE /api/recipes/{id}/want・/staple（kind を渡すとその種類だけ。method を渡すとその方法だけ） */
export const isMineChange = (kind?: MineKind, method?: 'PUT' | 'DELETE') => (r: FakeRequest) =>
  (r.method === 'PUT' || r.method === 'DELETE') &&
  (method === undefined || r.method === method) &&
  new RegExp(`^/api/recipes/[^/]+/${kind ?? '(want|staple)'}$`).test(r.path)
export const isWantPut = isMineChange('want', 'PUT')
export const isWantDelete = isMineChange('want', 'DELETE')
export const isStaplePut = isMineChange('staple', 'PUT')
export const isStapleDelete = isMineChange('staple', 'DELETE')
/** GET /api/me/wants・/api/me/staples */
export const isMineGet = (kind: MineKind) => (r: FakeRequest) => r.method === 'GET' && r.path === (kind === 'want' ? '/api/me/wants' : '/api/me/staples')
// 3-3 ②-2：リベンジ待ち・物語・もう気にしない（api-design-stage3.md の 3 節「物語を読む」・5 節「リベンジ待ちの決まり」）
/** GET /api/me/revenge-waiting */
export const isRevengeGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/me/revenge-waiting'
/** GET /api/me/stories */
export const isStoriesGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/me/stories'
/** PUT／DELETE /api/cooks/{id}/dismiss（method を渡すとその方法だけ。id を渡すとその記録だけ） */
export const isDismissChange = (method?: 'PUT' | 'DELETE', id?: number) => (r: FakeRequest) =>
  (r.method === 'PUT' || r.method === 'DELETE') &&
  (method === undefined || r.method === method) &&
  (id === undefined ? /^\/api\/cooks\/[^/]+\/dismiss$/.test(r.path) : r.path === `/api/cooks/${id}/dismiss`)
/** 一覧は 20 件ずつ（リベンジ待ち・物語。api-design-stage3.md の 3 節・5 節） */
export const REVENGE_PAGE = 20
/**
 * もう気にしない・戻すが 429 になったときの detail（テストが決めたもの）。api-design-stage3.md の 5 節は、dismiss を L1・上限で断らないと書く
 * ＝この道の 429 は、画面の設計書（2.3 節の B 表「429（戻すだけ）」）だけにある。本物の文言は未定（報告の「設計書との食いちがい」）
 */
export const DISMISS_429_DETAIL = '書きこみが多すぎます。しばらく待ってから、もう一度お試しください'
// 使えない字（U+0000・対でないサロゲート）。本物は validate.go の hasBadText
const BAD_TEXT_RE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

export const EXISTING_LIST_PAGE = 20

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// 前後から取る「空と見なす字」（API 設計書 2 節）
const EDGE_RE =
  /^[\s­ᅟᅠ᠎​-‏⁠-⁤ㅤ﻿ﾠ]+|[\s­ᅟᅠ᠎​-‏⁠-⁤ㅤ﻿ﾠ]+$/g
const trimInvisible = (s: string) => s.replace(EDGE_RE, '')
const cpLen = (s: string) => Array.from(s).length

export function json(status: number, body?: unknown): Response {
  if (status === 204) return new Response(null, { status })
  return new Response(JSON.stringify(body ?? {}), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}
export function errorResponse(
  status: number,
  code: string,
  detail: string,
  fields?: Record<string, string>,
  extra?: Record<string, unknown>,
): Response {
  const body: Record<string, unknown> = { code, detail }
  if (fields) body.fields = fields
  return json(status, { ...body, ...(extra ?? {}) })
}
// 3-5 写真の道（photo-design.md の 3 節）
export const isPhotoPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+\/photo$/.test(r.path)
export const isPhotoDelete = (r: FakeRequest) => r.method === 'DELETE' && /^\/api\/recipes\/\d+\/photo$/.test(r.path)

/** POST /api/recipes（新しいレシピの投稿。アレンジも同じ道） */
export const isCreateCall = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
/** GET /api/recipes/<id>（レシピの詳細。親の読み込みも同じ道） */
export const isDetailGet = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}`
export function networkError(): never {
  throw new TypeError('Failed to fetch')
}

// ---------- 第 2 段階・読む画面（差分・家系図）の返事の形（api-design-arrange.md 5・6 節） ----------
// 見た目が似た字（＋ − ～ と → ）を、コードの中で取りちがえないよう、コード番号で作る
export const SYM = {
  plus: String.fromCharCode(0xff0b), // ＋ 足した
  minus: String.fromCharCode(0x2212), // − 減らした
  tilde: String.fromCharCode(0xff5e), // ～ 変えた
  arrow: String.fromCharCode(0x2192), // →
}
export type DiffItem = { name: string; amount: string }
export type DiffRow = { kind: 'same' | 'added' | 'removed' | 'changed'; parent: DiffItem | null; child: DiffItem | null }
export type DiffBody = {
  parent: { id: number; title: string | null; deleted: boolean }
  rows: DiffRow[]
  counts: { added: number; removed: number; changed: number }
  steps: { added: { number: number; body: string }[]; removedCount: number; reordered: boolean }
  same: boolean
}
/** 差分の返事（計算しない。足りない欄は「何も差がない」ではなく、空・0 の値。数・same は仕込んだとおり） */
export function diffBody(p: Partial<DiffBody> = {}): DiffBody {
  return {
    parent: { id: 1, title: '親のレシピ', deleted: false },
    rows: [],
    counts: { added: 0, removed: 0, changed: 0 },
    steps: { added: [], removedCount: 0, reordered: false },
    same: false,
    ...p,
  }
}
export const dRow = (kind: DiffRow['kind'], parent: DiffItem | null, child: DiffItem | null): DiffRow => ({ kind, parent, child })

export type FamilyChange = { kind: 'added' | 'removed' | 'changed' | 'replaced'; from: DiffItem | null; to: DiffItem | null }
export type FamilyNode = {
  id: number
  parentId: number | null
  deleted: boolean
  title: string | null
  author: { id: number; displayName: string } | null
  createdAt: string | null
  generation: number
  childCount: number
  changes: FamilyChange[]
  moreChanges: number
  stepChanges: number
  /** 3-2：枝の `kind`。仕込まなければ返事に入れない。どんな値も入れられる */
  kind?: unknown
}
export type FamilyBody = {
  rootId: number
  rootDeleted: boolean
  focusId: number
  total: number
  truncated: boolean
  nodes: FamilyNode[]
}
/** 家系図の節。deleted:true なら場所取り（title・author・createdAt は null、changes は空） */
export function famNode(p: Partial<FamilyNode> & { id: number }): FamilyNode {
  const deleted = p.deleted ?? false
  return {
    parentId: null,
    deleted,
    title: deleted ? null : `レシピ${p.id}`,
    author: deleted ? null : { id: 1, displayName: 'みどり' },
    createdAt: deleted ? null : '2026-11-01T00:00:00Z',
    generation: 0,
    childCount: 0,
    changes: [],
    moreChanges: 0,
    stepChanges: 0,
    ...p,
  }
}
/** 家系図の返事。total の既定は「実在の節の数」（仕込みで事実とずれた数にもできる） */
export function familyBody(nodes: FamilyNode[], p: Partial<Omit<FamilyBody, 'nodes'>> = {}): FamilyBody {
  const root = nodes.find((n) => n.parentId === null) ?? nodes[0]
  return {
    rootId: root?.id ?? 1,
    rootDeleted: root?.deleted ?? false,
    focusId: root?.id ?? 1,
    total: nodes.filter((n) => !n.deleted).length,
    truncated: false,
    nodes,
    ...p,
  }
}

export type Gate = {
  readonly pending: number
  readonly requests: FakeRequest[]
  /** 止めていた先頭の要求を、ふつうに処理して返事を返す */
  release(): void
  releaseAll(): void
  /** 止めていた先頭の要求に、決めた返事を返す（サーバーの状態は変えない）。headers は足すヘッダー（429 の Retry-After など） */
  respond(status: number, body?: unknown, headers?: Record<string, string>): void
  /** 止めていた先頭の要求に、本文を文字のまま返す（JSON でない・code のない JSON の 4xx などの「読めない返事」を作る） */
  respondRaw(status: number, text: string, contentType?: string): void
  /** 止めていた先頭の要求を、ふつうに処理し、返事の JSON を fn で差しかえて返す（待たせた返事の中身を、届ける前に差しかえる）。fn が undefined を返せば、そのまま */
  releaseMapped(fn: (body: any) => any): void
  /** 止めていた要求のうち、いちばん最後に来たものを、ふつうに処理して返事を返す（いちばん新しい送り直しの返事を、先に届ける） */
  releaseLast(): void
  /** 止めていた先頭の要求を、通信切れで失敗させる */
  fail(): void
  remove(): void
}

/** hold で止めた要求が中止されたときの知らせ。既定は、拾われない例外にしてテストの実行を落とす */
const failOnHeldAbort = (message: string) =>
  queueMicrotask(() => {
    throw new Error(message)
  })

export function createFakeApi(options: { onHeldAbort?: (message: string) => void } = {}) {
  const onHeldAbort = options.onHeldAbort ?? failOnHeldAbort
  const users: FakeUser[] = []
  const recipes: FakeRecipe[] = []
  const calls: FakeRequest[] = []
  const interceptors: Interceptor[] = []
  const accessTokens = new Map<string, number>()
  const refreshTokens = new Map<string, { userId: number; revoked: boolean; expired: boolean }>()
  const idempotency = new Map<string, number>() // `${userId}:${key}` -> recipeId
  const issued = { access: [] as string[], refresh: [] as string[] }
  let nowMs = Date.parse('2026-11-09T09:00:00Z')
  let seq = 0
  let nextUserId = 1
  let nextRecipeId = 1

  const isoSec = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const now = () => isoSec(nowMs)
  const tick = (seconds = 1) => {
    nowMs += seconds * 1000
  }
  const epochSec = (iso: string) => Math.floor(Date.parse(iso) / 1000)

  // ---------- 見せ方 ----------
  const publicUser = (u: FakeUser) => ({
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    email: u.email,
    createdAt: u.createdAt,
  })
  const detail = (r: FakeRecipe) => {
    const a = users.find((u) => u.id === r.authorId)
    const base = {
      id: r.id,
      title: r.title,
      description: r.description,
      ingredients: r.ingredients.map((i) => ({ ...i })),
      steps: [...r.steps],
      cookingMinutes: r.cookingMinutes,
      servings: r.servings,
      author: { id: r.authorId, username: a?.username ?? 'unknown', displayName: a?.displayName ?? '不明', ...(r.authorRaw ?? {}) },
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      version: r.version,
      photo: r.photo ?? null,
    }
    if (!r.arrange) return base // arrange を持たない仕込み＝第 1 段階までの形
    const arrange: ArrangeInfo = {
      parentRecipeId: null,
      parentDeleted: false,
      parentTitle: null,
      rootRecipeId: r.id,
      rootDeleted: false,
      generation: 0,
      childCount: 0,
      familySize: null,
      familyAuthorCount: null,
      ...r.arrange,
    }
    return { ...base, arrange }
  }
  const listItem = (r: FakeRecipe) => ({
    id: r.id,
    title: r.title,
    authorDisplayName: users.find((u) => u.id === r.authorId)?.displayName ?? '不明',
    ingredientCount: r.ingredients.length,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    // 2-7：仕込んだ値をそのまま返す（数え直さない）。仕込まなければ 0・偽
    childCount: r.childCount ?? 0,
    isArrangement: r.isArrangement ?? false,
    ...('kind' in r ? { kind: r.kind } : {}),
    photo: r.photo ?? null,
    // 3-4：そのつど数えたお気に入りの数（api-design-stage3.md の 6 節。一覧に favoritedByMe は付けない）。listRaw で上書きできる（形が外れた値の場面）
    favorites: favoritesOf(r.id),
    ...(r.listRaw ?? {}),
  })
  const cursorFor = (sort: 'created' | 'updated' | 'arranged', r: FakeRecipe) =>
    sort === 'created' ? String(r.id) : sort === 'updated' ? `${epochSec(r.updatedAt)}-${r.id}` : `${r.childCount ?? 0}-${r.id}`

  // ---------- 入力の確認 ----------
  type Validated = { ok: true; value: Omit<FakeRecipe, 'id' | 'authorId' | 'createdAt' | 'updatedAt' | 'version'> } | { ok: false; fields: Record<string, string> }
  function validateRecipe(b: any): Validated {
    const fields: Record<string, string> = {}
    b = b ?? {}
    const title = typeof b.title === 'string' ? trimInvisible(b.title) : ''
    if (!title) fields.title = MSG.titleEmpty
    else if (cpLen(title) > 100) fields.title = MSG.titleLong
    const description = typeof b.description === 'string' ? trimInvisible(b.description) : ''
    if (b.description != null && typeof b.description !== 'string') fields.description = MSG.invalid
    else if (cpLen(description) > 1000) fields.description = MSG.descriptionLong

    const ingredients: Ingredient[] = []
    let ingErr = ''
    if (!Array.isArray(b.ingredients)) ingErr = MSG.ingredientsEmpty
    else {
      for (const row of b.ingredients) {
        const name = trimInvisible(String(row?.name ?? ''))
        const amount = trimInvisible(String(row?.amount ?? ''))
        if (!name && !amount) continue
        if (!name) {
          ingErr = MSG.ingredientNameEmpty
          break
        }
        // 本物と同じく、最初に見つかった理由を 1 つだけ（名前の長さ → 量の長さの順）
        if (!ingErr && cpLen(name) > 50) ingErr = MSG.ingredientNameLong
        else if (!ingErr && cpLen(amount) > 30) ingErr = MSG.ingredientAmountLong
        ingredients.push({ name, amount })
      }
      if (!ingErr && ingredients.length === 0) ingErr = MSG.ingredientsEmpty
      if (!ingErr && ingredients.length > 30) ingErr = MSG.ingredientsTooMany
    }
    if (ingErr) fields.ingredients = ingErr

    const steps: string[] = []
    let stepErr = ''
    if (!Array.isArray(b.steps)) stepErr = MSG.stepsEmpty
    else {
      for (const s of b.steps) {
        const t = trimInvisible(String(s ?? ''))
        if (t) steps.push(t)
      }
      // 本物と同じ順：1 つの長さ → 0 個 → 個数
      if (steps.some((s) => cpLen(s) > 500)) stepErr = MSG.stepLong
      else if (steps.length === 0) stepErr = MSG.stepsEmpty
      else if (steps.length > 20) stepErr = MSG.stepsTooMany
    }
    if (stepErr) fields.steps = stepErr

    const num = (v: unknown, min: number, max: number, message: string, key: string) => {
      if (v === undefined || v === null) return null
      if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
        fields[key] = message
        return null
      }
      return v
    }
    const cookingMinutes = num(b.cookingMinutes, 1, 1440, MSG.minutesBad, 'cookingMinutes')
    const servings = num(b.servings, 1, 100, MSG.servingsBad, 'servings')
    if (Object.keys(fields).length) return { ok: false, fields }
    return { ok: true, value: { title, description, ingredients, steps, cookingMinutes, servings } }
  }

  // ---------- 認証 ----------
  // 札は本物と同じ header.payload.signature の JWT の形にする（exp・sub を持つ。署名はでたらめ）。
  // 画面が札の中身を読んで期限を判断する作りでも、形でつまずかないようにするため。
  const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  function makeJwt(userId: number, kind: 'access' | 'refresh', lifeSeconds: number) {
    const n = ++seq
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    const payload = b64url(
      JSON.stringify({ sub: String(userId), exp: Math.floor(nowMs / 1000) + lifeSeconds, iat: Math.floor(nowMs / 1000), jti: `${kind}-${n}` }),
    )
    const sig = b64url(`fake-signature-${kind}-${n}-${Math.random().toString(36).slice(2)}`)
    return `${header}.${payload}.${sig}`
  }
  function issueAccess(userId: number) {
    const t = makeJwt(userId, 'access', 15 * 60)
    accessTokens.set(t, userId)
    issued.access.push(t)
    return t
  }
  function issueRefresh(userId: number) {
    const t = makeJwt(userId, 'refresh', 7 * 24 * 60 * 60)
    refreshTokens.set(t, { userId, revoked: false, expired: false })
    issued.refresh.push(t)
    return t
  }
  /** 本文が JSON でない形（Content-Type が application/json で始まらない）なら 415（API 設計書 2 節） */
  function unsupportedMedia(req: FakeRequest): Response | undefined {
    if (req.method !== 'POST' && req.method !== 'PUT') return undefined
    if (/^application\/json/i.test((req.headers['content-type'] ?? '').trim())) return undefined
    return errorResponse(415, 'unsupported_media_type', MSG.unsupportedMedia)
  }
  function authed(req: FakeRequest): FakeUser | Response {
    const m = /^Bearer (.+)$/.exec(req.headers['authorization'] ?? '')
    const uid = m ? accessTokens.get(m[1]) : undefined
    const u = uid === undefined ? undefined : users.find((x) => x.id === uid)
    return u ?? errorResponse(401, 'unauthorized', MSG.unauthorized)
  }

  function register(req: FakeRequest): Response {
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    const b = req.body ?? {}
    const fields: Record<string, string> = {}
    const email = trimInvisible(String(b.email ?? ''))
    if (!email) fields.email = MSG.emailEmpty
    else if (!EMAIL_RE.test(email) || cpLen(email) > 255) fields.email = MSG.emailBad
    const pw = String(b.password ?? '')
    if (cpLen(pw) < 8) fields.password = MSG.passwordShort
    else if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) fields.password = MSG.passwordKind
    const un = String(b.username ?? '')
    if (!/^[A-Za-z0-9_]{2,30}$/.test(un) || ['me', 'search'].includes(un.toLowerCase())) fields.username = MSG.usernameBad
    const dn = trimInvisible(String(b.displayName ?? ''))
    if (cpLen(dn) < 1 || cpLen(dn) > 30) fields.displayName = MSG.displayNameBad
    if (Object.keys(fields).length) return errorResponse(400, 'invalid', MSG.invalid, fields)
    const taken: Record<string, string> = {}
    if (users.some((u) => u.email.toLowerCase() === email.toLowerCase())) taken.email = MSG.emailTaken
    if (users.some((u) => u.username.toLowerCase() === un.toLowerCase())) taken.username = MSG.usernameTaken
    if (Object.keys(taken).length) return errorResponse(409, 'conflict', '登録できませんでした', taken)
    const u: FakeUser = { id: nextUserId++, email, password: pw, username: un, displayName: dn, createdAt: now() }
    users.push(u)
    return json(201, { user: publicUser(u) })
  }

  function login(req: FakeRequest): Response {
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    const b = req.body ?? {}
    const email = trimInvisible(String(b.email ?? '')).toLowerCase()
    const pw = String(b.password ?? '')
    const fields: Record<string, string> = {}
    if (!email) fields.email = MSG.emailEmpty
    if (!pw) fields.password = MSG.passwordEmpty
    if (Object.keys(fields).length) return errorResponse(400, 'invalid', MSG.invalid, fields)
    const u = users.find((x) => x.email.toLowerCase() === email)
    if (!u || u.password !== pw) return errorResponse(401, 'bad_credentials', MSG.badCredentials)
    return json(200, { accessToken: issueAccess(u.id), refreshToken: issueRefresh(u.id), user: publicUser(u) })
  }

  function refresh(req: FakeRequest): Response {
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    const t = req.body?.refreshToken
    if (typeof t !== 'string' || t === '') return errorResponse(400, 'invalid', MSG.invalid, { refreshToken: '必須です' })
    const row = refreshTokens.get(t)
    if (!row || row.revoked || row.expired) return errorResponse(401, 'unauthorized', MSG.unauthorized)
    return json(200, { accessToken: issueAccess(row.userId) })
  }

  function logout(req: FakeRequest): Response {
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    const t = req.body?.refreshToken
    if (typeof t !== 'string' || t === '') return errorResponse(400, 'invalid', MSG.invalid, { refreshToken: '必須です' })
    const row = refreshTokens.get(t)
    if (row) row.revoked = true
    const m = /^Bearer (.+)$/.exec(req.headers['authorization'] ?? '')
    if (m) accessTokens.delete(m[1])
    return json(204)
  }

  // ---------- レシピ ----------
  function createRecipe(req: FakeRequest): Response {
    const u = authed(req)
    if (u instanceof Response) return u
    const rawKey = req.headers['idempotency-key']
    const key = rawKey === undefined ? '' : rawKey.trim()
    if (rawKey !== undefined && new TextEncoder().encode(key).length > 255)
      return errorResponse(400, 'invalid', MSG.invalid, { idempotencyKey: '番号札が長すぎます' })
    if (key) {
      const id = idempotency.get(`${u.id}:${key}`)
      if (id !== undefined) {
        const r = recipes.find((x) => x.id === id)
        return r ? json(200, { recipe: detail(r) }) : errorResponse(404, 'not_found', MSG.notFound)
      }
    }
    // 番号札が使い済みなら 200 を返したあとなので、415 は番号札の確認より後（API 設計書 2 節）
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    const v = validateRecipe(req.body)
    if (!v.ok) return errorResponse(400, 'invalid', MSG.invalid, v.fields)
    // アレンジの本文（parentRecipeId）は、送られた番号をそのまま arrange に写すだけ。
    // 世代・元の番号・版の比べ・親の有無の確認は、サーバーの計算なので、ここではしない（返事はテストが仕込む。frontend-test-contract.md 8 節）
    const pid = req.body?.parentRecipeId
    const r: FakeRecipe = {
      id: nextRecipeId++,
      authorId: u.id,
      createdAt: now(),
      updatedAt: now(),
      version: 1,
      ...v.value,
      // 3-3 ②-2：revengeOf（正の整数）つきで作ったレシピは、本物のサーバーと同じく arrange.kind が "revenge"（api-design-stage3.md の 3 節。記録・親の一致の確認はしない）
      ...(typeof pid === 'number' ? { arrange: { parentRecipeId: pid, ...(Number.isSafeInteger(req.body?.revengeOf) && req.body.revengeOf >= 1 ? { kind: 'revenge' } : {}) } } : {}),
    }
    recipes.push(r)
    tick()
    if (key) idempotency.set(`${u.id}:${key}`, r.id)
    return json(201, { recipe: detail(r) })
  }

  function listRecipes(req: FakeRequest): Response {
    const sortRaw = req.query.sort
    if (sortRaw !== undefined && sortRaw !== 'created' && sortRaw !== 'updated' && sortRaw !== 'arranged')
      return errorResponse(400, 'invalid', MSG.invalid, { sort: '並び順の指定が正しくありません' })
    const sort = (sortRaw ?? 'created') as 'created' | 'updated' | 'arranged'
    const before = req.query.before
    let rows = [...recipes]
    if (sort === 'arranged') {
      // 子の数の多い順・同数は id の大きい順。子の数は仕込んだ値だけを使う（数え直さない）
      const cc = (r: FakeRecipe) => r.childCount ?? 0
      rows.sort((a, b) => cc(b) - cc(a) || b.id - a.id)
      if (before !== undefined) {
        const m = /^(\d+)-([1-9]\d*)$/.exec(before) // 目印は <子の数>-<id>
        // 桁あふれ（64 ビット整数を超える）も、本物のサーバーと同じく 400（api-design-arrange.md 9 節）
        const MAX64 = 2n ** 63n - 1n
        if (!m || BigInt(m[1]) > MAX64 || BigInt(m[2]) > MAX64) return errorResponse(400, 'invalid', MSG.invalid, { before: '続きの位置が正しくありません' })
        const [c, id] = [Number(m[1]), Number(m[2])]
        rows = rows.filter((r) => cc(r) < c || (cc(r) === c && r.id < id))
      }
    } else if (sort === 'created') {
      rows.sort((a, b) => b.id - a.id)
      if (before !== undefined) {
        if (!/^[1-9]\d*$/.test(before)) return errorResponse(400, 'invalid', MSG.invalid, { before: '続きの位置が正しくありません' })
        rows = rows.filter((r) => r.id < Number(before))
      }
    } else {
      rows.sort((a, b) => epochSec(b.updatedAt) - epochSec(a.updatedAt) || b.id - a.id)
      if (before !== undefined) {
        const m = /^(\d+)-([1-9]\d*)$/.exec(before)
        if (!m) return errorResponse(400, 'invalid', MSG.invalid, { before: '続きの位置が正しくありません' })
        const [sec, id] = [Number(m[1]), Number(m[2])]
        rows = rows.filter((r) => epochSec(r.updatedAt) < sec || (epochSec(r.updatedAt) === sec && r.id < id))
      }
    }
    const page = rows.slice(0, EXISTING_LIST_PAGE)
    const nextBefore = rows.length > EXISTING_LIST_PAGE ? cursorFor(sort, page[page.length - 1]) : null
    return json(200, { items: page.map(listItem), nextBefore })
  }

  function recipeRoute(req: FakeRequest, id: number): Response {
    const r = recipes.find((x) => x.id === id)
    if (req.method === 'GET') {
      if (!r) return errorResponse(404, 'not_found', MSG.notFound)
      // 作ってみたの欄（api-design-stage3.md の 3 節）：札がなければ未ログイン、札が付いているのに正しくなければ 401
      let viewer: FakeUser | null = null
      if ((req.headers['authorization'] ?? '').trim() !== '') {
        const v = authed(req)
        if (v instanceof Response) return v
        viewer = v
      }
      return json(200, { recipe: detail(r), ...cookExtras(r, viewer), ...mineExtras(r, viewer), ...(r.detailTopRaw ?? {}) })
    }
    if (req.method !== 'PUT'&& req.method !== 'DELETE') return errorResponse(405, 'method_not_allowed', 'この方法は使えません')
    const u = authed(req)
    if (u instanceof Response) return u
    // 確認の順番：①id ②札 ③レシピなし 404 ④本人か 403 ⑤本文の形 400・415
    if (!r) return errorResponse(404, 'not_found', MSG.notFound)
    if (r.authorId !== u.id) return errorResponse(403, 'forbidden', MSG.forbidden)
    if (req.method === 'DELETE') {
      recipes.splice(recipes.indexOf(r), 1)
      return json(204)
    }
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    const v = validateRecipe(req.body)
    const ver = req.body?.version
    const fields: Record<string, string> = v.ok ? {} : { ...v.fields }
    if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 1) fields.version = 'version が正しくありません'
    if (Object.keys(fields).length) return errorResponse(400, 'invalid', MSG.invalid, fields)
    if (ver !== r.version) return errorResponse(409, 'conflict', MSG.conflict, undefined, { recipe: detail(r) })
    if (!v.ok) throw new Error('unreachable')
    Object.assign(r, v.value)
    r.version += 1
    r.updatedAt = now()
    tick()
    return json(200, { recipe: detail(r) })
  }

  // ---------- 作ってみた（第 3 段階 3-1。api-design-stage3.md の 3 節・4 節） ----------
  // 数（作った人の数・失敗の理由の人数）と firstTime は、本物と同じく「いまある記録」からそのつど数える（保存しない）。
  // 画面が数を自分で作っていないことは、テストが intercept で返事を差しかえて確かめる
  const cooks: FakeCook[] = []
  const cookKeys = new Map<string, number>() // `${userId}:${key}` -> cookId。記録を消しても残す（生き返らせない）
  let nextCookId = 1
  const cookJson = (c: FakeCook) => ({
    id: c.id,
    recipeId: c.recipeId,
    result: c.result,
    reasons: [...c.reasons],
    createdAt: c.createdAt,
    ...(c.note ? { note: c.note } : {}), // 本人の返事だけに note を入れる（本物と同じ）
  })
  const countCookers = (recipeId: number) => new Set(cooks.filter((c) => c.recipeId === recipeId && c.result === 'good').map((c) => c.userId)).size
  const isFirstGood = (c: FakeCook) =>
    c.result === 'good' && !cooks.some((o) => o.userId === c.userId && o.recipeId === c.recipeId && o.result === 'good' && o.id < c.id)
  const cookReply = (c: FakeCook, status: 200 | 201) => json(status, { cook: cookJson(c), cookers: countCookers(c.recipeId), firstTime: isFirstGood(c) })
  /** 詳細の返事の最上段に足す欄：cookers（全員）・failReasons（作者本人だけ）・myLast（ログイン中の本人の直近の記録） */
  function cookExtras(r: FakeRecipe, viewer: FakeUser | null) {
    const out: Record<string, unknown> = { cookers: countCookers(r.id) }
    if (!viewer) return out
    if (viewer.id === r.authorId) {
      const fr: Record<string, number> = { taste: 0, moisture: 0, heat: 0, other: 0 }
      const seen = new Set<string>()
      for (const c of cooks) {
        if (c.recipeId !== r.id || c.result !== 'fail') continue
        for (const code of c.reasons) {
          const k = `${c.userId}/${code}`
          if (seen.has(k)) continue // 同じ人は 1 人
          seen.add(k)
          fr[code]++
        }
      }
      out.failReasons = fr
    }
    const mine = cooks.filter((c) => c.recipeId === r.id && c.userId === viewer.id)
    const last = mine[mine.length - 1]
    if (last) out.myLast = cookJson(last)
    return out
  }
  const cleanOrEmpty = (s: unknown) => (typeof s === 'string' ? trimInvisible(s) : '')
  function createCook(req: FakeRequest, recipeId: number): Response {
    const u = authed(req)
    if (u instanceof Response) return u
    const rawKey = req.headers['idempotency-key']
    const key = rawKey === undefined ? '' : rawKey.trim()
    if (key) {
      const id = cookKeys.get(`${u.id}:${key}`)
      if (id !== undefined) {
        const c = cooks.find((x) => x.id === id)
        return c ? cookReply(c, 200) : errorResponse(404, 'not_found', MSG.cookGone) // 消した記録は生き返らせない
      }
    }
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    const b = req.body
    if (!b || typeof b !== 'object' || Array.isArray(b)) return errorResponse(400, 'invalid', MSG.invalid)
    const fields: Record<string, string> = {}
    const result = b.result === 'good' || b.result === 'fail' ? (b.result as 'good' | 'fail') : null
    if (!result) fields.result = MSG.cookResultBad
    const reasons: string[] = []
    if (b.reasons !== undefined && b.reasons !== null) {
      const list = Array.isArray(b.reasons) ? (b.reasons as unknown[]) : null
      if (!list) fields.reasons = MSG.cookReasonsBad
      else if (result === 'good' && list.length > 0) fields.reasons = MSG.cookReasonsOnGood
      else if (list.some((c, i) => !(COOK_REASON_CODES as readonly unknown[]).includes(c) || list.indexOf(c) !== i)) fields.reasons = MSG.cookReasonsBad
      else for (const c of COOK_REASON_CODES) if (list.includes(c)) reasons.push(c) // 決まった順にそろえる
    }
    const text = (name: 'note' | 'tip', max: number, tooLong: string, notAllowed: boolean, notAllowedMsg: string) => {
      const raw = b[name]
      if (raw === undefined || raw === null) return ''
      if (typeof raw !== 'string') {
        fields[name] = MSG.invalid
        return ''
      }
      const t = cleanOrEmpty(raw)
      if (BAD_TEXT_RE.test(raw)) fields[name] = MSG.badChars
      else if (t === '') return ''
      else if (notAllowed) fields[name] = notAllowedMsg
      else if (cpLen(t) > max) fields[name] = tooLong
      else return t
      return ''
    }
    const note = text('note', 500, MSG.cookNoteLong, result === 'good', MSG.cookNoteOnGood)
    const tip = text('tip', 200, MSG.cookTipLong, result === 'fail', MSG.cookTipOnFail)
    if (Object.keys(fields).length) return errorResponse(400, 'invalid', MSG.invalid, fields) // 400 のときは番号札を記録しない
    const r = recipes.find((x) => x.id === recipeId)
    if (!r) return errorResponse(404, 'not_found', MSG.cookGone)
    const c: FakeCook = { id: nextCookId++, userId: u.id, recipeId, recipeTitle: r.title, result: result!, reasons, note, tip, createdAt: now() }
    cooks.push(c)
    tipIdOf(c) // コツつきの記録なら、このとき番号が付く
    tick()
    if (key) cookKeys.set(`${u.id}:${key}`, c.id)
    return cookReply(c, 201)
  }
  /** PUT /api/cooks/{id}/tip {body}：本人の good の記録だけ。置きかえ。成功は 204（画面は 2xx なら成功とし、返事の本文を使わない） */
  function putTip(req: FakeRequest, cookId: number): Response {
    const u = authed(req)
    if (u instanceof Response) return u
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    // 本物（backend/cooks.go の putCookTip・replaceTip）と同じ順：本文が JSON のオブジェクトでない（400・欄なし）→ 本人の記録がない（404）→
    // fail の記録（400 fields.tip）→ 本文の欄（400 fields.body）→ 記録のレシピが消えた（404）。上限（429）は偽のサーバーでは数えない
    const b = req.body
    if (!b || typeof b !== 'object' || Array.isArray(b)) return errorResponse(400, 'invalid', MSG.invalid)
    const c = cooks.find((x) => x.id === cookId && x.userId === u.id)
    if (!c) return errorResponse(404, 'not_found', MSG.notFound) // 他人の記録も同じ 404（あることを教えない）
    if (c.result === 'fail') return errorResponse(400, 'invalid', MSG.invalid, { tip: MSG.cookTipOnFail })
    const raw = b.body
    if (typeof raw !== 'string') return errorResponse(400, 'invalid', MSG.invalid, { body: MSG.cookTipShape })
    const t = cleanOrEmpty(raw)
    if (BAD_TEXT_RE.test(raw)) return errorResponse(400, 'invalid', MSG.invalid, { body: MSG.badChars })
    if (t === '') return errorResponse(400, 'invalid', MSG.invalid, { body: MSG.cookTipEmpty })
    if (cpLen(t) > 200) return errorResponse(400, 'invalid', MSG.invalid, { body: MSG.cookTipLong })
    if (!recipes.some((x) => x.id === c.recipeId)) return errorResponse(404, 'not_found', MSG.notFound) // 記録は残るが、レシピが消えた
    c.tip = t
    tipIdOf(c) // 新しいコツなら番号が付く（置きかえは同じ番号のまま。なるほどが付く先が変わらない）
    return json(204)
  }

  // ---------- みんなのコツ・なるほど・コツを消す・届いたこと（3-2。api-design-stage3.md の 4 節） ----------
  // コツは記録（FakeCook.tip）が持つ。本物の `tips` 表に当たる番号（tipId）は、コツが付いた最初に振る（置きかえでは変わらない。消して付け直すと新しい番号）。
  // テストが c.tip を直接書きかえても追いつくよう、番号は「いま c.tip が空でないか」から、そのつど決める。
  const tipIds = new Map<number, number>() // cookId -> tipId
  let nextTipId = 1
  const thanks = new Set<string>() // `${tipId}:${userId}`。本物の tip_thanks（主キー (tip_id, user_id)）
  function tipIdOf(c: FakeCook): number | null {
    if (c.tip === '') {
      const old = tipIds.get(c.id)
      if (old !== undefined) {
        tipIds.delete(c.id)
        for (const k of [...thanks]) if (k.startsWith(`${old}:`)) thanks.delete(k) // コツが消えるとなるほども消える（ON DELETE CASCADE）
      }
      return null
    }
    let id = tipIds.get(c.id)
    if (id === undefined) {
      id = nextTipId++
      tipIds.set(c.id, id)
    }
    return id
  }
  /** いま読めるコツ：本文があり、レシピが消えていない（レシピを消すとコツも消える） */
  const liveTips = () => {
    const out: { cook: FakeCook; id: number }[] = []
    for (const c of cooks) {
      const id = tipIdOf(c)
      if (id !== null && recipes.some((r) => r.id === c.recipeId)) out.push({ cook: c, id })
    }
    return out
  }
  const thanksN = (tipId: number) => [...thanks].filter((k) => k.startsWith(`${tipId}:`)).length
  /** 札があれば確かめる（正しくなければ 401）。なければ未ログイン（null） */
  function optionalViewer(req: FakeRequest): FakeUser | null | Response {
    if ((req.headers['authorization'] ?? '').trim() === '') return null
    return authed(req)
  }
  const notAllowed = (allow: string) =>
    new Response(JSON.stringify({ code: 'method_not_allowed', detail: 'この方法は使えません' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json; charset=utf-8', Allow: allow },
    })

  /** GET /api/recipes/{id}/tips?before=（本物の listTips と同じ順：メソッド 405 → 札 401 → 目印 400 → レシピ 404） */
  function listTips(req: FakeRequest, recipeId: number): Response {
    if (req.method !== 'GET') return notAllowed('GET')
    const viewer = optionalViewer(req)
    if (viewer instanceof Response) return viewer
    const before = new URLSearchParams(req.search).get('before') // 2 つ付いたら最初の値
    let cut: { n: number; id: number } | null = null
    if (before !== null) {
      const m = /^(\d+)-(\d+)$/.exec(before)
      const MAX64 = 2n ** 63n - 1n
      if (!m || BigInt(m[1]) > MAX64 || BigInt(m[2]) > MAX64 || BigInt(m[2]) < 1n) return errorResponse(400, 'invalid', MSG.invalid, { before: '続きの位置が正しくありません' })
      cut = { n: Number(m[1]), id: Number(m[2]) }
    }
    if (!recipes.some((r) => r.id === recipeId)) return errorResponse(404, 'not_found', MSG.notFound)
    let rows = liveTips()
      .filter((t) => t.cook.recipeId === recipeId)
      .map((t) => ({ ...t, n: thanksN(t.id) }))
    rows.sort((a, b) => b.n - a.n || b.id - a.id) // なるほどの多い順・同数は番号の大きい順
    if (cut) rows = rows.filter((t) => t.n < cut!.n || (t.n === cut!.n && t.id < cut!.id))
    const page = rows.slice(0, TIPS_PAGE)
    const items = page.map((t) => {
      const au = users.find((u) => u.id === t.cook.userId)
      const mine = viewer !== null && t.cook.userId === viewer.id
      return {
        id: t.id,
        author: { id: t.cook.userId, displayName: au?.displayName ?? '不明' },
        body: t.cook.tip,
        thanks: t.n,
        thankedByMe: viewer !== null && thanks.has(`${t.id}:${viewer.id}`),
        mine,
        ...(mine ? { cookId: t.cook.id } : {}), // 自分の行にだけ。他人の行にはキーを出さない（2026-11-22 にユーザーが決定）
      }
    })
    const last = page[page.length - 1]
    return json(200, { items, nextBefore: rows.length > TIPS_PAGE && last ? `${last.n}-${last.id}` : null })
  }

  /** PUT／DELETE /api/tips/{id}/thanks（本物の changeThanks と同じ順：メソッド 405 → 札 401 → コツがない 404 → 自分のコツ：PUT は 403・DELETE は 204 で何もしない → 付け外し 204） */
  function changeThanks(req: FakeRequest, tipId: number): Response {
    if (req.method !== 'PUT' && req.method !== 'DELETE') return notAllowed('PUT, DELETE')
    const u = authed(req)
    if (u instanceof Response) return u
    const t = liveTips().find((x) => x.id === tipId)
    if (!t) return errorResponse(404, 'not_found', MSG.notFound)
    if (t.cook.userId === u.id) {
      if (req.method === 'PUT') return errorResponse(403, 'forbidden', '自分のコツには「なるほど」を付けられません')
      return json(204)
    }
    if (req.method === 'PUT') thanks.add(`${tipId}:${u.id}`)
    else thanks.delete(`${tipId}:${u.id}`)
    return json(204)
  }

  /** DELETE /api/cooks/{id}/tip（本物の deleteCookTip と同じ：札 401 → 本人の記録のコツがない 404（他人・ない・消した・コツなし・2 回目）→ 204。なるほども消える） */
  function deleteTip(req: FakeRequest, cookId: number): Response {
    const u = authed(req)
    if (u instanceof Response) return u
    const c = cooks.find((x) => x.id === cookId && x.userId === u.id)
    if (!c || tipIdOf(c) === null) return errorResponse(404, 'not_found', MSG.notFound)
    c.tip = ''
    tipIdOf(c) // 番号と、そのなるほどを消す
    return json(204)
  }

  /** GET /api/me/received（?recipe={id} つき）：自分のレシピに付いた、ほかの人の good。新しい順・50 件まで */
  function listReceived(req: FakeRequest): Response {
    if (req.method !== 'GET') return notAllowed('GET')
    const u = authed(req)
    if (u instanceof Response) return u
    const raw = new URLSearchParams(req.search).get('recipe')
    let only: number | null = null
    if (raw !== null) {
      if (!/^[1-9]\d*$/.test(raw) || BigInt(raw) > 2n ** 63n - 1n) return errorResponse(400, 'invalid', MSG.invalid, { recipe: 'レシピの番号が正しくありません' })
      only = Number(raw)
    }
    const items = cooks
      .filter((c) => c.result === 'good' && c.userId !== u.id)
      .filter((c) => {
        const r = recipes.find((x) => x.id === c.recipeId)
        return !!r && r.authorId === u.id && (only === null || r.id === only)
      })
      .sort((a, b) => b.id - a.id)
      .slice(0, RECEIVED_MAX)
      .map((c) => ({
        cookId: c.id,
        recipeId: c.recipeId,
        recipeTitle: recipes.find((x) => x.id === c.recipeId)!.title,
        cooker: { id: c.userId, displayName: users.find((x) => x.id === c.userId)?.displayName ?? '不明' },
        createdAt: c.createdAt,
      }))
    return json(200, { items })
  }

  // ---------- 作りたい・定番（3-3 ②-1。api-design-stage3.md の 5 節「定番・作りたいの決まり」・8 節） ----------
  // 本物の `wants`・`staples` 表（主キー (user_id, recipe_id)・レシピへ ON DELETE CASCADE）に当たる。付けた日時は秒の単位で比べる（同じ秒は番号の大きい順）。
  type MineRow = { userId: number; recipeId: number; atMs: number }
  const mineRows: Record<MarkKind, MineRow[]> = { want: [], staple: [], favorite: [] }
  /** いま生きている行：レシピが残っているもの（レシピを消すと行も消える＝CASCADE。数にも一覧にも入れない） */
  const liveMine = (kind: MarkKind, userId: number) => mineRows[kind].filter((m) => m.userId === userId && recipes.some((r) => r.id === m.recipeId))
  const mineSec = (m: MineRow) => Math.floor(m.atMs / 1000)
  const mineHasRow = (kind: MarkKind, userId: number, recipeId: number) =>
    liveMine(kind, userId).some((m) => m.recipeId === recipeId)
  /** そのレシピのお気に入りの数（全員の分。そのつど数える＝保存した数を足し引きしない） */
  const favoritesOf = (recipeId: number) => mineRows.favorite.filter((m) => m.recipeId === recipeId).length
  /**
   * 詳細の返事の最上段に足す欄：favorites（全員の数。ログインなしでも）と、ログイン中だけ myWant・myStaple・favoritedByMe
   * （真偽。ログインなしはキーを出さない。ほかの人が付けたかは返さない）。r.detailTopRaw の上書きは、このあとに当てる（呼ぶ側）
   */
  const mineExtras = (r: FakeRecipe, viewer: FakeUser | null) => ({
    favorites: favoritesOf(r.id),
    ...(viewer
      ? { myWant: mineHasRow('want', viewer.id, r.id), myStaple: mineHasRow('staple', viewer.id, r.id), favoritedByMe: mineHasRow('favorite', viewer.id, r.id) }
      : {}),
  })

  /** GET /api/me/wants・/api/me/staples・/api/me/favorites（判定の順：メソッド 405 → 札 401 → 目印 400） */
  function listMine(req: FakeRequest, kind: MarkKind): Response {
    if (req.method !== 'GET') return notAllowed('GET')
    const u = authed(req)
    if (u instanceof Response) return u
    const before = new URLSearchParams(req.search).get('before') // 2 つ付いたら最初の値
    let cut: { sec: number; id: number } | null = null
    if (before !== null) {
      const m = /^(\d+)-([1-9]\d*)$/.exec(before)
      const MAX64 = 2n ** 63n - 1n
      if (!m || BigInt(m[1]) > MAX64 || BigInt(m[2]) > MAX64) return errorResponse(400, 'invalid', MSG.invalid, { before: '続きの位置が正しくありません' })
      cut = { sec: Number(m[1]), id: Number(m[2]) }
    }
    return json(200, mineBodyFor(kind, u.id, cut))
  }
  /** 一覧の返事の本文（20 件ずつ。cut があれば、その目印の「あと」から）。listMine と mineBody（テストが「いまの中身」を控えるための道具）が同じ作りを使う */
  function mineBodyFor(kind: MarkKind, userId: number, cut: { sec: number; id: number } | null) {
    let rows = liveMine(kind, userId)
    rows.sort((a, b) => mineSec(b) - mineSec(a) || b.recipeId - a.recipeId) // 付けた日時（秒）の新しい順・同じ秒は番号の大きい順
    if (cut) rows = rows.filter((m) => mineSec(m) < cut.sec || (mineSec(m) === cut.sec && m.recipeId < cut.id))
    const page = rows.slice(0, MINE_PAGE)
    const items = page.map((m) => ({ ...listItem(recipes.find((r) => r.id === m.recipeId)!), addedAt: isoSec(m.atMs) }))
    const last = page[page.length - 1]
    return { items, nextBefore: rows.length > MINE_PAGE && last ? `${mineSec(last)}-${last.recipeId}` : null }
  }

  /**
   * PUT／DELETE /api/recipes/{id}/want・/staple。判定の順：メソッド 405（Allow: DELETE, PUT。ただし番号として読めない id は 404）→ 札 401 →
   * 番号の形・存在 404 → 付け外し 204。新しく付けるときだけ、200 件の上限で 429 `collection_limit`（すでに付いていれば 204。外すは常に通る）
   */
  function changeMine(req: FakeRequest, kind: MarkKind, rawId: string): Response {
    const readable = /^[1-9]\d*$/.test(rawId) && BigInt(rawId) <= 2n ** 63n - 1n
    if (req.method !== 'PUT' && req.method !== 'DELETE') return readable ? notAllowed('DELETE, PUT') : errorResponse(404, 'not_found', MSG.notFound)
    const u = authed(req)
    if (u instanceof Response) return u
    const recipeId = readable ? Number(rawId) : -1
    if (!readable || !recipes.some((r) => r.id === recipeId)) return errorResponse(404, 'not_found', MSG.notFound)
    const rows = mineRows[kind]
    const have = rows.find((m) => m.userId === u.id && m.recipeId === recipeId)
    if (req.method === 'DELETE') {
      if (have) rows.splice(rows.indexOf(have), 1)
      return json(204)
    }
    if (have) return json(204) // すでに付いている：上限に当たっていても 204（2 回押し・別のタブで帯が出ない）。日時は変えない
    if (liveMine(kind, u.id).length >= markLimit(kind)) return errorResponse(429, 'collection_limit', markLimitDetail(kind))
    rows.push({ userId: u.id, recipeId, atMs: nowMs })
    return json(204)
  }

  // ---------- コメント（3-4。api-design-stage3.md の 6 節。判定の順は本物の backend/social.go と同じ） ----------
  // 本物の `comments`（レシピへ ON DELETE CASCADE）と `comment_keys`（主キー (user_id, key)。掃除しない）に当たる
  type FakeComment = { id: number; recipeId: number; userId: number; body: string; createdAt: string }
  const comments: FakeComment[] = []
  const commentKeys = new Map<string, number>() // `${userId}:${key}` -> commentId
  let nextCommentId = 1
  /** いま生きているコメント：レシピが残っているもの（レシピを消すとコメントも消える＝CASCADE） */
  const liveComments = () => comments.filter((c) => recipes.some((r) => r.id === c.recipeId))
  const commentJson = (c: FakeComment, viewer: FakeUser | null) => ({
    id: c.id,
    author: { id: c.userId, displayName: users.find((u) => u.id === c.userId)?.displayName ?? '不明' },
    body: c.body,
    createdAt: c.createdAt,
    mine: viewer !== null && c.userId === viewer.id,
  })
  /** 番号として読めるか（半角数字・1 以上・int64 の中） */
  const readableId = (raw: string) => /^[1-9]\d*$/.test(raw) && BigInt(raw) <= 2n ** 63n - 1n
  /** 本文を読む（本物の readCommentBody と同じ順）。null は「JSON のオブジェクトでない」（fields なしの 400） */
  function commentBodyOf(b: unknown): { text: string } | { msg: string } | null {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return null
    if (!('body' in b) || (b as any).body === null) return { msg: COMMENT_TEXT.empty }
    const raw = (b as any).body
    if (typeof raw !== 'string') return { msg: COMMENT_TEXT.shape }
    if (BAD_TEXT_RE.test(raw)) return { msg: MSG.badChars }
    const t = cleanOrEmpty(raw)
    if (t === '') return { msg: COMMENT_TEXT.empty }
    if (cpLen(t) > 500) return { msg: COMMENT_TEXT.long }
    return { text: t }
  }
  /** 済みの番号札の返事（本物の findDoneComment・writeCommentOutcome と同じ）。済んでいなければ null */
  function doneCommentReply(u: FakeUser, key: string, recipeId: number): Response | null {
    const id = commentKeys.get(`${u.id}:${key}`)
    if (id === undefined) return null
    const c = liveComments().find((x) => x.id === id)
    if (!c) return errorResponse(404, 'not_found', COMMENT_TEXT.gone) // 消した・レシピごと消えた（生き返らせない）
    if (c.recipeId !== recipeId) return errorResponse(409, 'conflict', KEY_CONFLICT_DETAIL, { idempotencyKey: '番号札が別のレシピで使われています' })
    return json(200, commentJson(c, u))
  }
  /**
   * POST /api/recipes/{id}/comments。判定の順：札 401 → 番号札の形 400 → 番号札が済み（200・404・409）→ 本文 400 →
   * レシピ 404 → 1 つのレシピの数 429 → 保存 201。速さ・満杯は数えない（画面のテストが replyError で返す）。400・404・429 の札は記録しない
   */
  function createComment(req: FakeRequest, recipeId: number): Response {
    const u = authed(req)
    if (u instanceof Response) return u
    const rawKey = req.headers['idempotency-key']
    const key = rawKey === undefined ? '' : rawKey.trim()
    if (new TextEncoder().encode(key).length > 255) return errorResponse(400, 'invalid', MSG.invalid, { idempotencyKey: '番号札が長すぎます' })
    if (key) {
      const done = doneCommentReply(u, key, recipeId)
      if (done) return done
    }
    const bad415 = unsupportedMedia(req)
    if (bad415) return bad415
    const body = commentBodyOf(req.body)
    if (body === null) return errorResponse(400, 'invalid', '送られてきた内容を読み取れませんでした')
    if ('msg' in body) return errorResponse(400, 'invalid', MSG.invalid, { body: body.msg })
    if (!recipes.some((r) => r.id === recipeId)) return errorResponse(404, 'not_found', COMMENT_TEXT.gone)
    if (liveComments().filter((c) => c.recipeId === recipeId).length >= COMMENT_LIMIT) return errorResponse(429, 'collection_limit', COMMENT_TEXT.limit)
    const c: FakeComment = { id: nextCommentId++, recipeId, userId: u.id, body: body.text, createdAt: isoSec(nowMs) }
    comments.push(c)
    if (key) commentKeys.set(`${u.id}:${key}`, c.id)
    tick()
    return json(201, commentJson(c, u))
  }
  /** GET /api/recipes/{id}/comments。判定の順：札 401（札なしは読める）→ ? の値が読めない 400 → before の形 400 → レシピ 404 */
  function listComments(req: FakeRequest, recipeId: number): Response {
    const viewer = optionalViewer(req)
    if (viewer instanceof Response) return viewer
    try {
      decodeURIComponent(req.search)
    } catch {
      return errorResponse(400, 'invalid', MSG.invalid) // ? の値が URL として読めない（fields なし）
    }
    const before = new URLSearchParams(req.search).get('before')
    if (before !== null && !readableId(before)) return errorResponse(400, 'invalid', MSG.invalid, { before: '続きの位置が正しくありません' })
    if (!recipes.some((r) => r.id === recipeId)) return errorResponse(404, 'not_found', MSG.notFound)
    let rows = liveComments().filter((c) => c.recipeId === recipeId)
    rows.sort((a, b) => b.id - a.id) // 新しい順（番号の大きい順。時計が戻っても入れかわらない）
    if (before !== null) rows = rows.filter((c) => c.id < Number(before))
    const page = rows.slice(0, COMMENTS_PAGE)
    const last = page[page.length - 1]
    return json(200, { items: page.map((c) => commentJson(c, viewer)), nextBefore: rows.length > COMMENTS_PAGE && last ? last.id : null })
  }
  /** DELETE /api/comments/{id}。判定の順：札 401 → コメントがあるか 404 → 自分のものか 403 → 204。上限・満杯では断らない */
  function deleteComment(req: FakeRequest, id: number): Response {
    const u = authed(req)
    if (u instanceof Response) return u
    const c = liveComments().find((x) => x.id === id)
    if (!c) return errorResponse(404, 'not_found', MSG.notFound)
    if (c.userId !== u.id) return errorResponse(403, 'forbidden', COMMENT_TEXT.other)
    comments.splice(comments.indexOf(c), 1)
    return json(204)
  }

  // ---------- リベンジ待ち・物語・もう気にしない（3-3 ②-2。api-design-stage3.md の 3 節「物語を読む」・5 節「リベンジ待ちの決まり」） ----------
  const revengeLinks: FakeRevengeLink[] = []
  const isLive = (recipeId: number) => recipes.some((r) => r.id === recipeId)
  const recipeRef = (c: FakeCook) => ({ id: c.recipeId, title: isLive(c.recipeId) ? recipes.find((r) => r.id === c.recipeId)!.title : c.recipeTitle, deleted: !isLive(c.recipeId) })
  const failJson = (c: FakeCook) => ({ id: c.id, reasons: [...c.reasons], ...(c.note ? { note: c.note } : {}), createdAt: c.createdAt })
  /** 物語が成立しているか：リンクの失敗の記録が自分の fail で、V の作者が自分で、自分が V に付けた最初の good がある。成立していれば goodCook を返す */
  function goodOfLink(l: FakeRevengeLink, userId: number): FakeCook | null {
    const fail = cooks.find((c) => c.id === l.cookId)
    if (!fail || fail.userId !== userId || fail.result !== 'fail' || l.authorId !== userId) return null
    return cooks.filter((c) => c.userId === userId && c.recipeId === l.recipeId && c.result === 'good').sort((a, b) => a.id - b.id)[0] ?? null
  }
  const storyFormed = (c: FakeCook) => revengeLinks.some((l) => l.cookId === c.id && goodOfLink(l, c.userId) !== null)
  /** リベンジ待ち：自分の fail をレシピごとに最新 1 件に絞り、その 1 件が外されておらず、物語が成立していないもの。cook.id の大きい順 */
  function waitingCooks(userId: number): FakeCook[] {
    const latest = new Map<number, FakeCook>()
    for (const c of cooks) if (c.userId === userId && c.result === 'fail' && (latest.get(c.recipeId)?.id ?? 0) < c.id) latest.set(c.recipeId, c)
    return [...latest.values()].filter((c) => !c.dismissedAt && !storyFormed(c)).sort((a, b) => b.id - a.id)
  }
  type Story = { link: FakeRevengeLink; fail: FakeCook; good: FakeCook }
  /** 物語：V ごとに 1 件。goodCook.id の大きい順 */
  function storiesOf(userId: number): Story[] {
    const out: Story[] = []
    for (const link of revengeLinks) {
      const good = goodOfLink(link, userId)
      if (good && !out.some((s) => s.link.recipeId === link.recipeId)) out.push({ link, fail: cooks.find((c) => c.id === link.cookId)!, good })
    }
    return out.sort((a, b) => b.good.id - a.good.id)
  }
  /** before は半角数字だけで 1 以上（int64 まで）。なければ null、形がちがえば 'bad' */
  function readBeforeNumber(req: FakeRequest): number | null | 'bad' {
    const raw = new URLSearchParams(req.search).get('before') // 2 つ付いたら最初の値
    if (raw === null) return null
    if (!/^[1-9]\d*$/.test(raw) || BigInt(raw) > 2n ** 63n - 1n) return 'bad'
    return Number(raw)
  }
  const badBefore = () => errorResponse(400, 'invalid', MSG.invalid, { before: '続きの位置が正しくありません' })
  function revengeBodyFor(userId: number, before: number | null) {
    let rows = waitingCooks(userId)
    if (before !== null) rows = rows.filter((c) => c.id < before)
    const page = rows.slice(0, REVENGE_PAGE)
    const items = page.map((c) => ({ recipe: recipeRef(c), cook: failJson(c), canRevenge: isLive(c.recipeId) }))
    return { items, nextBefore: rows.length > REVENGE_PAGE && page.length > 0 ? page[page.length - 1].id : null }
  }
  function storiesBodyFor(userId: number, before: number | null) {
    let rows = storiesOf(userId)
    if (before !== null) rows = rows.filter((s) => s.good.id < before)
    const page = rows.slice(0, REVENGE_PAGE)
    const items = page.map((s) => ({
      recipe: recipeRef(s.fail),
      failCook: failJson(s.fail),
      goodCook: { id: s.good.id, recipeId: s.good.recipeId, createdAt: s.good.createdAt },
      diffRecipeId: isLive(s.link.recipeId) ? s.link.recipeId : null,
    }))
    return { items, nextBefore: rows.length > REVENGE_PAGE && page.length > 0 ? page[page.length - 1].good.id : null }
  }
  /** GET /api/me/revenge-waiting・/api/me/stories（判定の順：メソッド 405 → 札 401 → 目印 400） */
  function listCooksOf(req: FakeRequest, which: 'revenge' | 'stories'): Response {
    if (req.method !== 'GET') return notAllowed('GET')
    const u = authed(req)
    if (u instanceof Response) return u
    const before = readBeforeNumber(req)
    if (before === 'bad') return badBefore()
    return json(200, which === 'revenge' ? revengeBodyFor(u.id, before) : storiesBodyFor(u.id, before))
  }
  /** PUT／DELETE /api/cooks/{id}/dismiss：札 401 → 番号の形・自分の fail の記録 404（他人・good・ない）→ 204。読めない id は、どのメソッドでも 404 */
  function changeDismiss(req: FakeRequest, rawId: string): Response {
    const readable = /^[1-9]\d*$/.test(rawId) && BigInt(rawId) <= 2n ** 63n - 1n
    if (req.method !== 'PUT' && req.method !== 'DELETE') return readable ? notAllowed('DELETE, PUT') : errorResponse(404, 'not_found', MSG.notFound)
    const u = authed(req)
    if (u instanceof Response) return u
    const c = readable ? cooks.find((x) => x.id === Number(rawId) && x.userId === u.id && x.result === 'fail') : undefined
    if (!c) return errorResponse(404, 'not_found', MSG.notFound)
    c.dismissedAt = req.method === 'PUT' ? now() : null
    return json(204)
  }

  // 差分・家系図：返事の中身はテストが仕込む（計算しない）。レシピがない・仕込みがない（＝親のないレシピ）は 404
  const diffs = new Map<number, unknown>()
  const families = new Map<number, unknown>()
  function readOnlyRoute(req: FakeRequest, id: number, kind: 'diff' | 'family'): Response {
    if (req.method !== 'GET') return errorResponse(405, 'method_not_allowed', 'この方法は使えません')
    const r = recipes.find((x) => x.id === id)
    const store = kind === 'diff' ? diffs : families
    if (!r || !store.has(id)) return errorResponse(404, 'not_found', MSG.notFound)
    return json(200, { [kind]: store.get(id) })
  }

  // ---------- 写真（3-5。photo-design.md の 3 節・9 節の P12・10 節の P24） ----------
  // 形式・縦横・メタ情報の検査は本物のサーバーの担当（backend の photos のテスト）。ここは判定の順と返事の形だけをまねる
  const photoKeys = new Map<string, { recipeId: number; photo: FakePhoto }>() // `${userId}:${key}`
  let photoSeq = 0
  function photoRoute(req: FakeRequest, id: number): Response {
    const u = authed(req)
    if (u instanceof Response) return u
    const r = recipes.find((x) => x.id === id)
    if (!r) return errorResponse(404, 'not_found', MSG.notFound)
    if (r.authorId !== u.id) return errorResponse(403, 'forbidden', MSG.forbidden)
    if (req.method === 'DELETE') {
      r.photo = null
      return json(204)
    }
    if (req.method !== 'PUT') return errorResponse(405, 'method_not_allowed', 'この方法は使えません')
    const key = req.headers['idempotency-key'] ?? ''
    if (key === '') return errorResponse(400, 'invalid', MSG.invalid, { idempotencyKey: '番号札を付けてください' })
    const done = photoKeys.get(`${u.id}:${key}`)
    if (done) {
      if (done.recipeId !== id) return errorResponse(409, 'conflict', '番号札が別のレシピで使われています')
      return json(200, { photo: { ...done.photo } })
    }
    const files = req.form?.getAll('file') ?? []
    if (files.length !== 1) return errorResponse(400, 'invalid', MSG.invalid, { file: '写真を 1 枚選んでください' })
    photoSeq++
    const photo: FakePhoto = { url: `/photos/fake${photoSeq}.jpg`, width: 1600, height: 1200 }
    const had = !!r.photo
    r.photo = photo
    photoKeys.set(`${u.id}:${key}`, { recipeId: id, photo })
    return json(had ? 200 : 201, { photo: { ...photo } })
  }

  // ---------- フォロー（3-6。api-design-stage3.md の 7 節。判定の順は本物の backend/follow.go と同じ） ----------
  // 本物の `follows`（主キー (follower_id, followee_id)・両方の利用者へ ON DELETE CASCADE・自分自身の行は作れない）に当たる。
  // 数は保存せず、そのつど数える（足し引きしない）。並びの日時は秒の単位で比べる（同じ秒は相手の番号の大きい順）
  type FollowRow = { followerId: number; followeeId: number; atMs: number }
  const followRows: FollowRow[] = []
  /** いま生きている行：両方の利用者が残っているもの（利用者を消すと行も消える＝CASCADE。数にも一覧にも入れない） */
  const liveFollows = () => followRows.filter((f) => users.some((u) => u.id === f.followerId) && users.some((u) => u.id === f.followeeId))
  const followersOf = (id: number) => liveFollows().filter((f) => f.followeeId === id).length
  const followingOf = (id: number) => liveFollows().filter((f) => f.followerId === id).length
  const followHas = (followerId: number, followeeId: number) => liveFollows().some((f) => f.followerId === followerId && f.followeeId === followeeId)
  /** ユーザーを読む返事の最上段に、最後に上書きする欄（形が外れた値の確かめ用。値が undefined の欄は返事から欠ける） */
  const userRaw = new Map<number, Record<string, unknown>>()
  /** 読む人：札なしは null（読める）・札が付いているのに正しくないときは 401（7 節の F1） */
  function viewerOrNull(req: FakeRequest): FakeUser | null | Response {
    if (req.headers['authorization'] === undefined) return null
    return authed(req)
  }
  /** /api/users/{id} の下。判定の順：番号として読めない（404。メソッドによらず）→ メソッド（405）→ 札 → それぞれの道 */
  function userRoute(req: FakeRequest, rawId: string, sub: string | undefined): Response {
    if (!readableId(rawId)) return errorResponse(404, 'not_found', MSG.notFound)
    const id = Number(rawId)
    if (sub === 'follow') return changeFollow(req, id)
    if (req.method !== 'GET') return notAllowed('GET')
    return sub === undefined ? readUser(req, id) : listFollowPeople(req, id, sub as 'followers' | 'following')
  }
  /** GET /api/users/{id}：札 401（付いているのに正しくない）→ その人がいない 404 → 200 `{id, displayName, followers, following}` ＋ ログイン中だけ followedByMe */
  function readUser(req: FakeRequest, id: number): Response {
    const viewer = viewerOrNull(req)
    if (viewer instanceof Response) return viewer
    const u = users.find((x) => x.id === id)
    if (!u) return errorResponse(404, 'not_found', MSG.notFound)
    const body: Record<string, unknown> = {
      id: u.id,
      displayName: u.displayName,
      followers: followersOf(id),
      following: followingOf(id),
      // 自分自身を見たときは false（自分自身の行は作れない）。ログインなしはキーごと出さない
      ...(viewer ? { followedByMe: viewer.id !== id && followHas(viewer.id, id) } : {}),
    }
    for (const [k, v] of Object.entries(userRaw.get(id) ?? {})) {
      if (v === undefined) delete body[k]
      else body[k] = v
    }
    return json(200, body)
  }
  /**
   * PUT／DELETE /api/users/{id}/follow。判定の順（7 節）：メソッド 405（Allow: DELETE, PUT）→ 札 401 → 相手がいない 404 →
   * 自分自身 400（PUT・DELETE のどちらも）→ DELETE は行を消して 204（無くても 204）／PUT はもう付いていれば 204（上限に当たっていても）→
   * 500 人 429 `collection_limit` → 行を入れて 204。呼ぶ人が札の確認のあとに消える場合（F8）は、偽のサーバーでは作らない（札の確認と保存が同じ瞬間）
   */
  function changeFollow(req: FakeRequest, target: number): Response {
    if (req.method !== 'PUT' && req.method !== 'DELETE') return notAllowed('DELETE, PUT')
    const u = authed(req)
    if (u instanceof Response) return u
    if (!users.some((x) => x.id === target)) return errorResponse(404, 'not_found', MSG.notFound)
    if (u.id === target) return errorResponse(400, 'invalid', FOLLOW_SELF_DETAIL) // fields なし（F12）
    const i = followRows.findIndex((f) => f.followerId === u.id && f.followeeId === target)
    if (req.method === 'DELETE') {
      if (i >= 0) followRows.splice(i, 1)
      return json(204)
    }
    if (followHas(u.id, target)) return json(204) // すでに付いている：上限に当たっていても 204。日時は変えない
    if (followingOf(u.id) >= FOLLOW_LIMIT) return errorResponse(429, 'collection_limit', FOLLOW_LIMIT_DETAIL)
    followRows.push({ followerId: u.id, followeeId: target, atMs: nowMs })
    return json(204)
  }
  /** 人の一覧の本文（20 件ずつ。cut があれば、その目印の「あと」から） */
  function followPeopleBody(id: number, kind: 'followers' | 'following', cut: { sec: number; id: number } | null) {
    const sec = (f: FollowRow) => Math.floor(f.atMs / 1000)
    const mine = kind === 'followers' ? (f: FollowRow) => f.followeeId === id : (f: FollowRow) => f.followerId === id
    const otherOf = (f: FollowRow) => (kind === 'followers' ? f.followerId : f.followeeId)
    let rows = liveFollows().filter(mine)
    rows.sort((a, b) => sec(b) - sec(a) || otherOf(b) - otherOf(a)) // フォローした日時（秒）の新しい順・同じ秒は相手の番号の大きい順
    if (cut) rows = rows.filter((f) => sec(f) < cut.sec || (sec(f) === cut.sec && otherOf(f) < cut.id))
    const page = rows.slice(0, FOLLOW_PAGE)
    const items = page.map((f) => ({ id: otherOf(f), displayName: users.find((x) => x.id === otherOf(f))!.displayName, followedAt: isoSec(f.atMs) }))
    const last = page[page.length - 1]
    return { items, nextBefore: rows.length > FOLLOW_PAGE && last ? `${sec(last)}-${otherOf(last)}` : null }
  }
  /** GET /api/users/{id}/followers・/following。判定の順（7 節）：札 401 → before の形 400 `fields.before` → その人がいない 404 → 200（`?` の値が URL として読めない 400 は、偽のサーバーでは作らない） */
  function listFollowPeople(req: FakeRequest, id: number, kind: 'followers' | 'following'): Response {
    const viewer = viewerOrNull(req)
    if (viewer instanceof Response) return viewer
    const before = new URLSearchParams(req.search).get('before') // 2 つ付いたら最初の値
    let cut: { sec: number; id: number } | null = null
    if (before !== null) {
      const m = /^(\d+)-([1-9]\d*)$/.exec(before)
      const MAX64 = 2n ** 63n - 1n
      if (!m || BigInt(m[1]) > MAX64 || BigInt(m[2]) > MAX64) return errorResponse(400, 'invalid', MSG.invalid, { before: '続きの位置が正しくありません' })
      cut = { sec: Number(m[1]), id: Number(m[2]) }
    }
    if (!users.some((x) => x.id === id)) return errorResponse(404, 'not_found', MSG.notFound)
    return json(200, followPeopleBody(id, kind, cut))
  }

  async function handle(req: FakeRequest): Promise<Response> {
    const { method, path } = req
    const only = (m: string, f: () => Response) => (method === m ? f() : errorResponse(405, 'method_not_allowed', 'この方法は使えません'))
    if (path === '/api/auth/register') return only('POST', () => register(req))
    if (path === '/api/auth/login') return only('POST', () => login(req))
    if (path === '/api/auth/refresh') return only('POST', () => refresh(req))
    if (path === '/api/auth/logout') return only('POST', () => logout(req))
    if (path === '/api/auth/me')
      return only('GET', () => {
        const u = authed(req)
        return u instanceof Response ? u : json(200, { user: publicUser(u) })
      })
    if (path === '/api/recipes') {
      if (method === 'POST') return createRecipe(req)
      if (method === 'GET') return listRecipes(req)
      return errorResponse(405, 'method_not_allowed', 'この方法は使えません')
    }
    const m = /^\/api\/recipes\/([1-9]\d*)$/.exec(path)
    if (m) return recipeRoute(req, Number(m[1]))
    const photoPath = /^\/api\/recipes\/([1-9]\d*)\/photo$/.exec(path)
    if (photoPath) return photoRoute(req, Number(photoPath[1]))
    const cookPost = /^\/api\/recipes\/([1-9]\d*)\/cooks$/.exec(path)
    if (cookPost) return only('POST', () => createCook(req, Number(cookPost[1])))
    const tipPut = /^\/api\/cooks\/([1-9]\d*)\/tip$/.exec(path)
    if (tipPut) {
      if (method === 'DELETE') return deleteTip(req, Number(tipPut[1]))
      if (method === 'PUT') return putTip(req, Number(tipPut[1]))
      return notAllowed('PUT, DELETE')
    }
    const tipsList = /^\/api\/recipes\/([1-9]\d*)\/tips$/.exec(path)
    if (tipsList) return listTips(req, Number(tipsList[1]))
    const thanksRoute = /^\/api\/tips\/([1-9]\d*)\/thanks$/.exec(path)
    if (thanksRoute) return changeThanks(req, Number(thanksRoute[1]))
    if (path === '/api/me/received') return listReceived(req)
    if (path === '/api/me/wants') return listMine(req, 'want')
    if (path === '/api/me/staples') return listMine(req, 'staple')
    if (path === '/api/me/favorites') return listMine(req, 'favorite')
    if (path === '/api/me/revenge-waiting') return listCooksOf(req, 'revenge')
    if (path === '/api/me/stories') return listCooksOf(req, 'stories')
    const dismissRoute = /^\/api\/cooks\/([^/]+)\/dismiss$/.exec(path)
    if (dismissRoute) return changeDismiss(req, dismissRoute[1])
    // コメント（3-4）：番号として読めない id は、メソッドと札によらず 404・ほかのメソッドは 405
    const commentsPath = /^\/api\/recipes\/([^/]+)\/comments$/.exec(path)
    if (commentsPath) {
      if (!readableId(commentsPath[1])) return errorResponse(404, 'not_found', MSG.notFound)
      if (method === 'POST') return createComment(req, Number(commentsPath[1]))
      if (method === 'GET') return listComments(req, Number(commentsPath[1]))
      return notAllowed('GET, POST')
    }
    const commentPath = /^\/api\/comments\/([^/]+)$/.exec(path)
    if (commentPath) {
      if (!readableId(commentPath[1])) return errorResponse(404, 'not_found', MSG.notFound)
      return method === 'DELETE' ? deleteComment(req, Number(commentPath[1])) : notAllowed('DELETE')
    }
    // フォロー（3-6）：/api/users/{id} と、その下の follow・followers・following。番号として読めない id は、メソッドと札によらず 404
    const userPath = /^\/api\/users\/([^/]+)(?:\/(follow|followers|following))?$/.exec(path)
    if (userPath) return userRoute(req, userPath[1], userPath[2])
    const mineRoute = /^\/api\/recipes\/([^/]+)\/(want|staple|favorite)$/.exec(path)
    if (mineRoute) return changeMine(req, mineRoute[2] as MarkKind, mineRoute[1])
    const sub = /^\/api\/recipes\/([1-9]\d*)\/(diff|family)$/.exec(path)
    if (sub) return readOnlyRoute(req, Number(sub[1]), sub[2] as 'diff' | 'family')
    return errorResponse(404, 'not_found', MSG.notFound)
  }

  // ---------- 要求の受け口 ----------
  function matches(m: Matcher, req: FakeRequest): boolean {
    if (typeof m === 'function') return m(req)
    const [method, pat] = m.split(' ')
    if (method !== '*' && method !== req.method) return false
    const re = new RegExp('^' + pat.replace(/:[a-zA-Z]+/g, '[^/]+') + '$')
    return re.test(req.path)
  }

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    const url = new URL(href, 'http://localhost')
    const headers: Record<string, string> = {}
    const h = init?.headers
    if (h instanceof Headers) h.forEach((v, k) => (headers[k.toLowerCase()] = v))
    else if (Array.isArray(h)) for (const [k, v] of h) headers[k.toLowerCase()] = v
    else if (h) for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = String(v)
    const rawBody = typeof init?.body === 'string' ? init.body : undefined
    let body: any
    if (rawBody !== undefined) {
      try {
        body = JSON.parse(rawBody)
      } catch {
        body = undefined
      }
    }
    const query: Record<string, string> = {}
    url.searchParams.forEach((v, k) => (query[k] = v))
    const req: FakeRequest = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname,
      query,
      search: url.search,
      headers,
      body,
      rawBody,
      ...(init?.body instanceof FormData ? { form: init.body } : {}),
      signal: init?.signal ?? undefined,
    }
    calls.push(req)
    let memo: Promise<Response> | undefined
    const next = () => (memo ??= handle(req))
    const ic = interceptors.find((i) => i.left > 0 && matches(i.match, req))
    if (ic) {
      ic.left--
      ic.hits++
      const res = await ic.fn(req, next)
      if (res) return res
    }
    return next()
  }

  function intercept(match: Matcher, fn: InterceptFn, opts: { times?: number } = {}) {
    const ic: Interceptor = { match, fn, left: opts.times ?? Infinity, hits: 0 }
    interceptors.push(ic)
    return {
      get hits() {
        return ic.hits
      },
      remove() {
        const i = interceptors.indexOf(ic)
        if (i >= 0) interceptors.splice(i, 1)
      },
    }
  }

  /** 要求を止める。mayAbort は、止めた要求が中止されてもよいとき（置きかわった古い要求など）だけ真にし、呼ぶ所に理由を書く */
  function hold(match: Matcher, opts: { times?: number; mayAbort?: boolean } = {}): Gate {
    const heldIn = expect.getState().currentTestName ?? '（テストの外）' // 知らせに、どのテストの hold かを書く
    type P = { req: FakeRequest; run: () => void; runMapped: (fn: (body: any) => any) => void; respond: (r: Response) => void; fail: () => void }
    const pending: P[] = []
    const ic = intercept(
      match,
      (req, next) =>
        new Promise<Response | undefined>((resolve, reject) => {
          const entry: P = {
            req,
            run: () => next().then(resolve, reject),
            runMapped: (fn) =>
              next().then(async (res) => {
                const body = await res.clone().json()
                resolve(json(res.status, fn(body) ?? body))
              }, reject),
            respond: (r) => resolve(r),
            fail: () => reject(new TypeError('Failed to fetch')),
          }
          pending.push(entry)
          // hold は中止を受けない（返事は止まったまま）。時間切れの場面をこれで作ると時間切れが起きないので、知らせる
          req.signal?.addEventListener(
            'abort',
            () => {
              if (opts.mayAbort || !pending.includes(entry)) return // 呼ぶ側が中止を見込んでいる・もう返事を返した
              // 置いたテストが終わったあとの中止（止めたままの要求が、本物の時計で時間切れになった）は、結果に響かないので知らせない
              if ((expect.getState().currentTestName ?? '（テストの外）') !== heldIn) return
              onHeldAbort(
                `hold で止めた要求（${req.method} ${req.path}）が中止されました。hold は中止を受けないので、画面の時間切れは起きません。時間切れの場面は hangUntilTimeout を使ってください。hold を置いたテスト：${heldIn}`,
              )
            },
            { once: true },
          )
        }),
      { times: opts.times ?? 1 },
    )
    return {
      get pending() {
        return pending.length
      },
      get requests() {
        return pending.map((p) => p.req)
      },
      release: () => pending.shift()?.run(),
      releaseAll: () => {
        while (pending.length) pending.shift()!.run()
      },
      respond: (status, body, headers) => {
        const r = json(status, body)
        for (const [k, v] of Object.entries(headers ?? {})) r.headers.set(k, v)
        pending.shift()?.respond(r)
      },
      respondRaw: (status, text, contentType) =>
        pending.shift()?.respond(new Response(text, { status, headers: { 'Content-Type': contentType ?? 'application/json; charset=utf-8' } })),
      releaseMapped: (fn) => pending.shift()?.runMapped(fn),
      releaseLast: () => pending.pop()?.run(),
      fail: () => pending.shift()?.fail(),
      remove: () => ic.remove(),
    }
  }

  /** 決めた返事を返す（サーバーの状態は変えない）。times の既定は 1 回 */
  function replyWith(match: Matcher, status: number, body?: unknown, opts: { times?: number } = {}) {
    return intercept(match, () => json(status, body), { times: opts.times ?? 1 })
  }
  function replyError(
    match: Matcher,
    status: number,
    code: string,
    detailText: string,
    fields?: Record<string, string>,
    opts: { times?: number } = {},
  ) {
    return intercept(match, () => errorResponse(status, code, detailText, fields), { times: opts.times ?? 1 })
  }
  /** 本文を文字のまま返す（JSON でない・壊れた・null などの「読めない返事」を作る）。times の既定は 1 回 */
  function replyRaw(match: Matcher, status: number, text: string, opts: { contentType?: string; times?: number } = {}) {
    return intercept(
      match,
      () => new Response(text, { status, headers: { 'Content-Type': opts.contentType ?? 'application/json; charset=utf-8' } }),
      { times: opts.times ?? 1 },
    )
  }
  /** 無料 Wi-Fi のログイン画面のような HTML を返す（status は 200 でも 404 でもよい。code のない返事） */
  function replyHtml(match: Matcher, status = 200, opts: { times?: number } = {}) {
    return replyRaw(match, status, '<html><body><h1>ログインしてください</h1></body></html>', {
      contentType: 'text/html; charset=utf-8',
      times: opts.times,
    })
  }
  /** 通信切れ（処理されないまま失敗する） */
  function networkDown(match: Matcher, opts: { times?: number } = {}) {
    return intercept(match, () => networkError(), { times: opts.times ?? 1 })
  }
  /**
   * 画面の時間切れ（30 秒。偽の時計で進める）まで返事を返さない。画面が付けた AbortSignal が中止されると、通信が中止されたように失敗する
   * （画面が signal を付けていないと、ここは止まったまま＝時間切れが起きない）。
   * processAfterMs を渡すと、中止されてからその時間（偽の時計）あとに、サーバーだけが処理を済ませる（返事は誰にも届かない。⑥-4 の slowServer と同じ作り）
   */
  function hangUntilTimeout(match: Matcher, opts: { times?: number; processAfterMs?: number } = {}) {
    return intercept(
      match,
      (req, next) =>
        new Promise<Response | undefined>((_resolve, reject) => {
          const onAbort = () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'))
            if (opts.processAfterMs !== undefined) setTimeout(() => void next(), opts.processAfterMs)
          }
          const sig = req.signal
          if (!sig) return
          if (sig.aborted) onAbort()
          else sig.addEventListener('abort', onAbort, { once: true })
        }),
      { times: opts.times ?? 1 },
    )
  }
  /** サーバーは処理を終えたが、返事が届かない（結果が分からない失敗） */
  function lostReply(match: Matcher, opts: { times?: number } = {}) {
    return intercept(
      match,
      async (_req, next) => {
        await next()
        networkError()
      },
      { times: opts.times ?? 1 },
    )
  }

  // ---------- アレンジして作る画面（PR⑬）の仕込み（frontend-test-contract.md 8 節） ----------
  /** POST /api/recipes の呼び出し。送った本文（body）と Idempotency-Key（headers）を取り出せる */
  function createCalls() {
    return calls.filter(isCreateCall)
  }
  /** 親（または任意のレシピ）の詳細 GET の呼び出し。「親を読まない（0 回）」の確かめに使う */
  function detailGets(id: number) {
    return calls.filter(isDetailGet(id))
  }
  /** レシピのいまの詳細（409 の返事の parent に入れる。編集の裏工作のあとの最新の形） */
  function detailOf(id: number) {
    const r = recipes.find((x) => x.id === id)
    if (!r) throw new Error(`recipe ${id} がない`)
    return detail(r)
  }
  /**
   * 次の POST /api/recipes の返事を「できた」にする（status は 201 か 200。times の既定は 1 回）。
   * 子はふつうに作られる（偽のサーバーの作り方のまま）。返事の recipe.arrange と、あとの詳細 GET の arrange には
   * 仕込んだ値（parentDeleted など）を重ねる。サーバーの計算（世代・版の比べ・親の有無）はしない
   */
  function armCreated(p: { status?: 200 | 201; arrange?: Partial<ArrangeInfo>; times?: number } = {}) {
    return intercept(
      isCreateCall,
      async (_req, next) => {
        const res = await next()
        if (res.status !== 201 && res.status !== 200) return res
        const body = (await res.clone().json()) as { recipe: { id: number; arrange?: ArrangeInfo } }
        if (p.arrange) {
          const r = recipes.find((x) => x.id === body.recipe.id)
          if (r) r.arrange = { ...(r.arrange ?? {}), ...p.arrange }
          body.recipe.arrange = { ...(body.recipe.arrange ?? ({} as ArrangeInfo)), ...p.arrange }
        }
        return json(p.status ?? 201, body)
      },
      { times: p.times ?? 1 },
    )
  }
  /** 次の POST /api/recipes に、決めたエラーの返事（本物のサーバーの形：code・detail・fields・parent など）を返す。サーバーの状態は変えない */
  function replyCreate(
    status: number,
    code: string,
    detailText: string,
    fields?: Record<string, string>,
    extra?: Record<string, unknown>,
    opts: { times?: number } = {},
  ) {
    return intercept(isCreateCall, () => errorResponse(status, code, detailText, fields, extra), { times: opts.times ?? 1 })
  }
  /** 409（親が先に更新）。parent には親のいまの詳細（detailOf(親の番号)）を入れる */
  function replyCreateConflict(parent: unknown, opts: { times?: number } = {}) {
    return replyCreate(409, 'conflict', '元のレシピが先に更新されました。元のレシピを読み込み直してください', undefined, { parent }, opts)
  }

  // ---------- 仕込み ----------
  let userSeq = 0
  function seedUser(p: Partial<Omit<FakeUser, 'id' | 'createdAt'>> = {}): FakeUser {
    userSeq++
    const u: FakeUser = {
      id: nextUserId++,
      email: p.email ?? (userSeq === 1 ? 'midori@example.com' : `user${userSeq}@example.com`),
      password: p.password ?? 'password1',
      username: p.username ?? (userSeq === 1 ? 'midori' : `user${userSeq}`),
      displayName: p.displayName ?? (userSeq === 1 ? 'みどり' : `ユーザー${userSeq}`),
      createdAt: now(),
    }
    users.push(u)
    return u
  }
  function seedRecipe(
    p: Partial<Omit<FakeRecipe, 'id'>> & { author?: FakeUser } = {},
  ): FakeRecipe {
    const authorId = p.authorId ?? p.author?.id ?? (users[0] ?? seedUser()).id
    const createdAt = p.createdAt ?? now()
    tick()
    const r: FakeRecipe = {
      id: nextRecipeId++,
      title: p.title ?? '肉じゃが',
      description: p.description ?? '',
      ingredients: p.ingredients ?? [{ name: 'じゃがいも', amount: '3 個' }],
      steps: p.steps ?? ['じゃがいもを切る'],
      cookingMinutes: p.cookingMinutes ?? null,
      servings: p.servings ?? null,
      authorId,
      createdAt,
      updatedAt: p.updatedAt ?? createdAt,
      version: p.version ?? 1,
      ...(p.arrange ? { arrange: p.arrange } : {}),
      ...(p.childCount !== undefined ? { childCount: p.childCount } : {}),
      ...(p.isArrangement !== undefined ? { isArrangement: p.isArrangement } : {}),
      ...('kind' in p ? { kind: p.kind } : {}),
      ...('photo' in p ? { photo: p.photo } : {}),
    }
    recipes.push(r)
    return r
  }
  /** 別のタブの出来事として、一覧の childCount を変える（仕込みの値を変えるだけ。ほかは数え直さない） */
  function setChildCount(id: number, n: number) {
    const r = recipes.find((x) => x.id === id)
    if (!r) throw new Error(`recipe ${id} がない`)
    r.childCount = n
  }

  /** 一覧の 1 件の返事に重ねる欄を、あとから変える（置きかえ。undefined の欄は返事から欠ける）。仕込みの childCount・並びは変えない */
  function setListRaw(id: number, raw: Record<string, unknown> | undefined) {
    const r = recipes.find((x) => x.id === id)
    if (!r) throw new Error(`recipe ${id} がない`)
    r.listRaw = raw
  }
  /** いまの仕込みから作った、一覧の 1 件の JSON（続きの返事に、すでに出ているレシピを混ぜるときに使う。呼び出しの記録には残らない） */
  function listItemOf(id: number) {
    const r = recipes.find((x) => x.id === id)
    if (!r) throw new Error(`recipe ${id} がない`)
    return listItem(r)
  }

  // ---------- 一覧の呼び出し（2-7。frontend-test-contract.md 9 節） ----------
  const isListCall = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/recipes'
  /** 一覧（GET /api/recipes）の呼び出しの記録から、送った sort と before を取り出す */
  function listParams() {
    return calls.filter(isListCall).map((r) => ({ sort: r.query.sort, before: r.query.before, req: r }))
  }
  /**
   * 先頭の取り直し（before なしの一覧）だけを失敗させる。**これを呼んだ時点より後の** before なしの一覧に効く
   * （最初の読み込み・並びの切りかえ直後の読み込みは、呼ぶ前に済ませておく）。続きの読み込み（before あり）は失敗させない。
   * kind：network＝通信切れ／500／html＝読めない返事（HTML）。times の既定は 1 回
   */
  function failHeadRefetch(kind: 'network' | '500' | 'html', opts: { sort?: string; times?: number } = {}) {
    const isHead = (r: FakeRequest) => isListCall(r) && r.query.before === undefined && (opts.sort === undefined || r.query.sort === opts.sort)
    const baseline = calls.filter(isHead).length
    const afterArm = (r: FakeRequest) => isHead(r) && calls.filter(isHead).indexOf(r) >= baseline
    if (kind === 'network') return networkDown(afterArm, { times: opts.times })
    if (kind === '500') return replyError(afterArm, 500, 'server_error', MSG.server, undefined, { times: opts.times })
    return replyHtml(afterArm, 200, { times: opts.times })
  }
  /**
   * 一覧（filter に合うもの）の「これから数えて n 番目（1 から）」の呼び出しだけ、fn で扱う。
   * 同じ道の 2 回目以降の返事を差しかえるのに使う（fn が undefined を返せばふつうに処理）
   * 注意：ほかの intercept・hold が先に取った呼び出しは、ここでは数えない（n 番目がずれるので、同じ一覧に重ねて使わない）
   */
  function interceptNthList(n: number, fn: InterceptFn, filter: (r: FakeRequest) => boolean = () => true) {
    const seen: FakeRequest[] = []
    return intercept(
      (r) => {
        if (!isListCall(r) || !filter(r)) return false
        if (!seen.includes(r)) seen.push(r)
        return seen.indexOf(r) === n - 1
      },
      fn,
      { times: 1 },
    )
  }
  /** n 件のレシピ（レシピ01, レシピ02, ... の順に作る） */
  function seedMany(n: number, author?: FakeUser): FakeRecipe[] {
    const out: FakeRecipe[] = []
    for (let i = 1; i <= n; i++) out.push(seedRecipe({ title: `レシピ${String(i).padStart(2, '0')}`, author }))
    return out
  }
  /** 別のタブ（別の人）がレシピを編集した状態を作る。version +1、updatedAt を進める */
  function editBehindTheScenes(id: number, patch: Partial<Omit<FakeRecipe, 'id'>> = {}) {
    const r = recipes.find((x) => x.id === id)
    if (!r) throw new Error(`recipe ${id} がない`)
    Object.assign(r, patch)
    r.version += 1
    tick()
    r.updatedAt = now()
    return r
  }
  function removeBehindTheScenes(id: number) {
    const i = recipes.findIndex((x) => x.id === id)
    if (i >= 0) recipes.splice(i, 1)
  }
  /** 詳細の arrange を、あとから（別のタブの出来事として）変える。なければ作る */
  function setArrange(id: number, patch: Partial<ArrangeInfo>) {
    const r = recipes.find((x) => x.id === id)
    if (!r) throw new Error(`recipe ${id} がない`)
    r.arrange = { ...(r.arrange ?? {}), ...patch }
  }
  /** GET /api/recipes/:id/diff の返事の中身を仕込む（{ diff: body } で返る。計算はしない）。仕込まないと 404（親のないレシピ） */
  function seedDiff(id: number, body: unknown) {
    diffs.set(id, body)
  }
  /** GET /api/recipes/:id/family の返事の中身を仕込む（{ family: body } で返る）。仕込みなおすと次の読み込みから変わる */
  function seedFamily(id: number, body: unknown) {
    families.set(id, body)
  }

  return {
    fetch: fetchImpl as typeof fetch,
    users,
    recipes,
    get calls() {
      return [...calls]
    },
    callsTo(match: Matcher) {
      return calls.filter((c) => matches(match, c))
    },
    clearCalls() {
      calls.length = 0
    },
    issued,
    idempotencyKeys: idempotency,
    now,
    tick,
    cursorFor,
    seedUser,
    seedRecipe,
    seedMany,
    setChildCount,
    setListRaw,
    listItemOf,
    hangUntilTimeout,
    listParams,
    failHeadRefetch,
    interceptNthList,
    editBehindTheScenes,
    removeBehindTheScenes,
    setArrange,
    seedDiff,
    seedFamily,
    /** アクセストークン（15 分）が切れた状態にする */
    expireAccessTokens() {
      accessTokens.clear()
    },
    /** リフレッシュトークンが 7 日たって使えない状態にする */
    expireRefreshTokens() {
      for (const r of refreshTokens.values()) r.expired = true
    },
    /** 別のタブでログアウトした状態（アクセス・リフレッシュの両方が使えない） */
    revokeAllSessions() {
      accessTokens.clear()
      for (const r of refreshTokens.values()) r.revoked = true
    },
    intercept,
    hold,
    replyWith,
    replyError,
    replyRaw,
    replyHtml,
    networkDown,
    lostReply,
    createCalls,
    detailGets,
    detailOf,
    armCreated,
    replyCreate,
    replyCreateConflict,
    // ---- 作ってみた（3-1）----
    /** いまある記録（偽のサーバーの中身。画面が「記録は 1 件」を確かめるのに使う） */
    cooks,
    /** 番号札 → 記録の番号（`${利用者の番号}:${札}`） */
    cookKeys,
    /** POST /api/recipes/:id/cooks の呼び出し（送った本文・Idempotency-Key を取り出せる） */
    cookCalls: () => calls.filter(isCookPost),
    /** PUT /api/cooks/:id/tip の呼び出し */
    tipCalls: () => calls.filter(isTipPut),
    /** 前に記録があった状態を作る（別の人の成功など。番号札は使わない）。作った人の数を 12 にしたいときなどに使う */
    /** DELETE /api/cooks/:id/tip の呼び出し */
    tipDeleteCalls: () => calls.filter(isTipDelete),
    /** GET /api/recipes/:id/tips の呼び出し */
    tipsGets: () => calls.filter(isTipsGet),
    /** PUT／DELETE /api/tips/:id/thanks の呼び出し */
    thanksCalls: () => calls.filter(isThanksAny),
    /** GET /api/me/received の呼び出し */
    receivedGets: () => calls.filter(isReceivedGet),
    /** そのコツ（番号）に付いているなるほどの数・付けた人の番号（偽のサーバーの中身。画面が「付いたのは 1 行」を確かめるのに使う） */
    thanksCount: (tipId: number) => thanksN(tipId),
    thankedBy: (tipId: number) => [...thanks].filter((k) => k.startsWith(`${tipId}:`)).map((k) => Number(k.split(':')[1])),
    /** いまのコツの番号（記録に付く。なければ null）。記録の c.tip を直接変えても追いつく */
    tipIdOf,
    // ---- 作りたい・定番（3-3 ②-1）----
    /** PUT／DELETE /api/recipes/:id/want・/staple の呼び出し（kind を渡すとその種類だけ） */
    mineCalls: (kind?: MineKind) => calls.filter(isMineChange(kind)),
    /** GET /api/me/wants・/api/me/staples の呼び出し */
    mineGets: (kind: MineKind) => calls.filter(isMineGet(kind)),
    // ---- ♡ お気に入り（3-4）。行の中身は mineHas・mineCount・seedMine などに 'favorite' を渡して読む ----
    /** PUT／DELETE /api/recipes/:id/favorite の呼び出し */
    favoriteCalls: (method?: 'PUT' | 'DELETE') => calls.filter(isFavoriteChange(method)),
    /** GET /api/me/favorites の呼び出し */
    favoritesGets: () => calls.filter(isFavoritesGet),
    /** そのレシピのお気に入りの数（全員の分。詳細・一覧の favorites と同じ数え方） */
    favoritesOf: (recipe: FakeRecipe) => favoritesOf(recipe.id),
    // ---- コメント（3-4）----
    /** POST・GET /api/recipes/:id/comments と DELETE /api/comments/:id の呼び出し */
    commentPosts: () => calls.filter(isCommentPost),
    commentGets: () => calls.filter(isCommentsGet),
    commentDeletes: () => calls.filter(isCommentDelete),
    /** そのレシピのいまのコメントの数・番号（新しい順） */
    commentCount: (recipe: FakeRecipe) => liveComments().filter((c) => c.recipeId === recipe.id).length,
    commentIds: (recipe: FakeRecipe) =>
      liveComments()
        .filter((c) => c.recipeId === recipe.id)
        .map((c) => c.id)
        .sort((a, b) => b - a),
    /** 前からあったコメントを作る（上限・確認はしない）。番号を返す。呼ぶたびに時計を 1 秒進める */
    seedComment(recipe: FakeRecipe, user: FakeUser, body: string): number {
      const c: FakeComment = { id: nextCommentId++, recipeId: recipe.id, userId: user.id, body, createdAt: isoSec(nowMs) }
      comments.push(c)
      tick()
      return c.id
    },
    /** 別のタブ（本人）が消した状態を作る */
    removeCommentBehindTheScenes(id: number) {
      const i = comments.findIndex((c) => c.id === id)
      if (i >= 0) comments.splice(i, 1)
    },
    /** その人がそのレシピに付けているか（偽のサーバーの中身。画面が「付いたのは 1 行」を確かめるのに使う。レシピが消えていれば偽） */
    mineHas: (kind: MarkKind, user: FakeUser, recipe: FakeRecipe) => mineHasRow(kind, user.id, recipe.id),
    /** その人が付けている数（レシピが残っているものだけ。上限の数え方と同じ） */
    mineCount: (kind: MarkKind, user: FakeUser) => liveMine(kind, user.id).length,
    /**
     * いまの時点で、その人の一覧（GET /api/me/wants・/staples）が返す本文（{ items, nextBefore }）。before は前の返事の nextBefore。
     * 呼び出しの記録には残らない・札は要らない。「成功より古い中身」の返事を、あとで届けるために控えるのに使う（形の合わない before は例外）
     */
    mineBody: (kind: MarkKind, user: FakeUser, before?: string) => {
      const m = before === undefined ? null : /^(\d+)-([1-9]\d*)$/.exec(before)
      if (before !== undefined && !m) throw new Error(`目印の形がちがう：${before}`)
      return mineBodyFor(kind, user.id, m ? { sec: Number(m[1]), id: Number(m[2]) } : null)
    },
    /**
     * その人の全件のレシピの番号を、一覧（GET /api/me/wants・/staples）が返す順（付けた日時＝秒の新しい順・同じ秒は番号の大きい順）で返す。
     * 画面の一覧と「いまのサーバーの正しい並び」を比べるのに使う（呼び出しの記録には残らない・札は要らない）
     */
    mineIds: (kind: MarkKind, user: FakeUser) =>
      liveMine(kind, user.id)
        .sort((a, b) => mineSec(b) - mineSec(a) || b.recipeId - a.recipeId)
        .map((m) => m.recipeId),
    /**
     * 前から付いていた状態を作る（別のタブ・前の画面の出来事。上限・確認はしない）。付けた日時は atMs（既定はいまの時計）。
     * 同じ組がすでにあれば何もしない。呼ぶたびに時計を 1 秒進める（続けて仕込んだ行の日時が、秒で別になる）
     */
    seedMine(kind: MarkKind, user: FakeUser, recipe: FakeRecipe, p: { atMs?: number } = {}) {
      if (!mineRows[kind].some((m) => m.userId === user.id && m.recipeId === recipe.id)) {
        mineRows[kind].push({ userId: user.id, recipeId: recipe.id, atMs: p.atMs ?? nowMs })
      }
      tick()
    },
    // ---- フォロー（3-6） ----
    /** PUT／DELETE /api/users/:id/follow の呼び出し */
    followCalls: (method?: 'PUT' | 'DELETE') => calls.filter(isFollowChange(method)),
    /** GET /api/users/:id の呼び出し */
    userGets: (id?: number) => calls.filter(isUserGet(id)),
    /** GET /api/users/:id/followers・/following の呼び出し */
    peopleGets: (kind?: 'followers' | 'following') => calls.filter(isPeopleGet(kind)),
    /** その人をフォローしている人の数・その人がフォローしている人の数（そのつど数える。ユーザーを読む返事の followers・following と同じ数え方） */
    followersOf: (user: FakeUser) => followersOf(user.id),
    followingOf: (user: FakeUser) => followingOf(user.id),
    /** follower が followee をフォローしているか */
    isFollowing: (follower: FakeUser, followee: FakeUser) => followHas(follower.id, followee.id),
    /** 前からフォローしていた状態を作る（別のタブ・前の画面の出来事。上限・自分自身の確認はしない）。日時は atMs（既定はいまの時計）。同じ組があれば何もしない。呼ぶたびに時計を 1 秒進める */
    seedFollow(follower: FakeUser, followee: FakeUser, p: { atMs?: number } = {}) {
      if (!followRows.some((f) => f.followerId === follower.id && f.followeeId === followee.id)) {
        followRows.push({ followerId: follower.id, followeeId: followee.id, atMs: p.atMs ?? nowMs })
      }
      tick()
    },
    /** 別のタブ（本人）が外した状態を作る */
    removeFollowBehindTheScenes(follower: FakeUser, followee: FakeUser) {
      const i = followRows.findIndex((f) => f.followerId === follower.id && f.followeeId === followee.id)
      if (i >= 0) followRows.splice(i, 1)
    },
    /** 利用者が消えた状態を作る（その人の行も消える＝CASCADE。その人の札は 401。レシピは残す） */
    removeUserBehindTheScenes(user: FakeUser) {
      const i = users.findIndex((u) => u.id === user.id)
      if (i >= 0) users.splice(i, 1)
    },
    /** ユーザーを読む返事の最上段に、最後に上書きする欄（値が undefined の欄は返事から欠ける＝キーなし）。形が外れた値の確かめ用 */
    setUserRaw(user: FakeUser, raw: Record<string, unknown>) {
      userRaw.set(user.id, raw)
    },
    /** いまの時点の人の一覧の本文（呼び出しの記録に残らない・札は要らない）。before は前の返事の nextBefore */
    peopleBody: (user: FakeUser, kind: 'followers' | 'following', before?: string | null) => {
      const m = before ? /^(\d+)-(\d+)$/.exec(before) : null
      return followPeopleBody(user.id, kind, m ? { sec: Number(m[1]), id: Number(m[2]) } : null)
    },
    /** 別のタブ（本人）が外した状態を作る */
    removeMineBehindTheScenes(kind: MarkKind, user: FakeUser, recipe: FakeRecipe) {
      const i = mineRows[kind].findIndex((m) => m.userId === user.id && m.recipeId === recipe.id)
      if (i >= 0) mineRows[kind].splice(i, 1)
    },
    // ---- リベンジ待ち・物語・もう気にしない（3-3 ②-2）----
    /** GET /api/me/revenge-waiting・/api/me/stories の呼び出し */
    revengeGets: () => calls.filter(isRevengeGet),
    storiesGets: () => calls.filter(isStoriesGet),
    /** PUT／DELETE /api/cooks/:id/dismiss の呼び出し（method・id を渡すとその分だけ） */
    dismissCalls: (method?: 'PUT' | 'DELETE', id?: number) => calls.filter(isDismissChange(method, id)),
    /** いまの時点の一覧の本文（{ items, nextBefore }）。呼び出しの記録に残らない・札は要らない。「成功より古い中身」を控えるのに使う。before は前の返事の nextBefore（数）か、その文字 */
    revengeBody: (user: FakeUser, before?: string | number | null) => revengeBodyFor(user.id, before === undefined || before === null ? null : Number(before)),
    storiesBody: (user: FakeUser, before?: string | number | null) => storiesBodyFor(user.id, before === undefined || before === null ? null : Number(before)),
    /** 一覧が返す順の番号（リベンジ待ち＝cook.id・物語＝goodCook.id）。画面の「いまのサーバーの正しい並び」と比べる */
    revengeIds: (user: FakeUser) => waitingCooks(user.id).map((c) => c.id),
    storyIds: (user: FakeUser) => storiesOf(user.id).map((s) => s.good.id),
    /** その記録を外しているか（dismissed_at があるか） */
    isDismissed: (cookId: number) => !!cooks.find((c) => c.id === cookId)?.dismissedAt,
    /** 別のタブ（本人）が外した・戻した状態を作る */
    dismissBehindTheScenes(cookId: number, on = true) {
      const c = cooks.find((x) => x.id === cookId)
      if (!c) throw new Error(`cook ${cookId} がない`)
      c.dismissedAt = on ? now() : null
    },
    /** 別のタブ（本人）が記録そのものを消した状態を作る（外す・戻すは 404。物語は good を消すと成立しなくなる） */
    removeCookBehindTheScenes(cookId: number) {
      const i = cooks.findIndex((x) => x.id === cookId)
      if (i >= 0) cooks.splice(i, 1)
    },
    /** 失敗の記録 → リベンジ版 V の結びつき（V の作者を写しとして持つ） */
    seedRevengeLink(p: { failCook: FakeCook; version: FakeRecipe }) {
      revengeLinks.push({ cookId: p.failCook.id, recipeId: p.version.id, authorId: p.version.authorId })
    },
    /** 物語を 1 件仕込む：R への自分の失敗 → リベンジ版 V（自分の作）→ V への自分の最初の good */
    seedStory(p: { user: FakeUser; recipe: FakeRecipe; versionTitle?: string; reasons?: string[]; note?: string }) {
      const failCook = this.seedCook({ user: p.user, recipe: p.recipe, result: 'fail', reasons: p.reasons ?? ['moisture'], note: p.note })
      const version = seedRecipe({ author: p.user, title: p.versionTitle ?? `${p.recipe.title}のリベンジ版` })
      this.seedRevengeLink({ failCook, version })
      const goodCook = this.seedCook({ user: p.user, recipe: version, result: 'good' })
      return { failCook, version, goodCook }
    },
    /** 別のタブ（別の人）がなるほどを付けた・外した状態を作る（番号の確認はしない。コツがあれば足す） */
    thankBehindTheScenes(tipId: number, user: FakeUser, on = true) {
      if (on) thanks.add(`${tipId}:${user.id}`)
      else thanks.delete(`${tipId}:${user.id}`)
    },
    /** 別のタブ（本人）がコツを消した状態を作る（記録は残る。なるほども消える） */
    removeTipBehindTheScenes(cookId: number) {
      const c = cooks.find((x) => x.id === cookId)
      if (!c) throw new Error(`cook ${cookId} がない`)
      c.tip = ''
      tipIdOf(c)
    },
    /**
     * コツのある成功の記録を仕込む（記録と同時にコツが付いた形）。thankedBy の人のなるほども付ける。戻り値の tipId は、いまのコツの番号。
     * 作者本人以外が付けるなるほどだけを入れられる（自分のコツへのなるほどは本物にない）
     */
    seedTip(p: { user: FakeUser; recipe: FakeRecipe; body: string; thankedBy?: FakeUser[] }): { cook: FakeCook; tipId: number } {
      const c = this.seedCook({ user: p.user, recipe: p.recipe, result: 'good' })
      c.tip = p.body
      const tipId = tipIdOf(c)!
      for (const u of p.thankedBy ?? []) {
        if (u.id === p.user.id) throw new Error('自分のコツへのなるほどは仕込めない')
        thanks.add(`${tipId}:${u.id}`)
      }
      return { cook: c, tipId }
    },
    seedCook(p: { user: FakeUser; recipe: FakeRecipe; result?: 'good' | 'fail'; reasons?: string[]; note?: string }): FakeCook {
      const c: FakeCook = {
        id: nextCookId++,
        userId: p.user.id,
        recipeId: p.recipe.id,
        recipeTitle: p.recipe.title,
        result: p.result ?? 'good',
        reasons: p.reasons ?? [],
        note: p.note ?? '',
        tip: '',
        createdAt: now(),
      }
      cooks.push(c)
      tick()
      return c
    },
  }
}

export type FakeApi = ReturnType<typeof createFakeApi>
