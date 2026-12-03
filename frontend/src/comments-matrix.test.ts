// 3-4 の画面の手順 11・12：コメントの「書く・消すの全マスの表」（表 3）。
// 決まりの本体は docs/screen-design-social.md の 2 節「書く」「削除」と、預かりの「決まり」（書くのテストは預かりの中身も見る）。
// 作りは comment-list-matrix.test.ts と同じ：
//  1. 軸の直積を作り、設計書の表の軸と 1 つずつ突き合わせる（設計書に値が増えたら落ちる）。
//  2. 各マスを、行の表のちょうど 1 行に当てる（matrixRows.ts）。ありえない行は理由つき。
//  3. 確かめるマスを、1 つずつ画面で実行する（書くは assertCell・消すは assertDeleteCell）。結果が分からないマスは、6 通りの作り方を全部流す。
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mountAt, settle, click, isDisabled, squash } from './testing/harness'
import { COMMENT_TEXT, KEY_CONFLICT_DETAIL, MSG, errorResponse, isCommentDelete, isCommentPost, networkError, type FakeRequest } from './testing/fakeApi'
import { UNCERTAIN_KINDS, domHas } from './testing/cooksScenes'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { describeNeverProofs, fakeLogin, send, type NeverProof } from './testing/neverProofs'
import { COMMENT_LIMIT } from './testing/fakeApi' // 1 つのレシピのコメントの数の上限（文字数の上限 validate.ts の COMMENT_LIMIT とは別）
import {
  commentsWorld, seedComments, needSection, rowIds, byTestId, urlOf, needReload, isHead, headIdsNow, CM,
  needInput, needSubmit, typeComment, inputValue, bandText, errorText, sentKeys, pendingOf, deleteBtn, rowMsg, pressDelete,
} from './testing/commentsScenes'
import {
  COMMENT_UNSURE, COMMENT_WRITE_GONE, COMMENTS_RECIPE_GONE, COMMENT_DELETE_OTHER, COMMENT_DELETE_UNSURE, commentLeftMessage, commentDeleteLeftMessage,
} from './socialText'
import { LATE_DROPPED } from './errorsOnEdit'

vi.setConfig({ testTimeout: 60000 })

const AXES = {
  出来事: ['write', 'delete'],
  結果: ['c201', 'c200', 'c400', 'c404', 'c409', 'rate', 'full', 'coll', 'c403', 'c204', 'r401ok', 'r401ng', 'unc'],
  状況: ['same', 'left', 'aba', 'changed', 'more', 'reread', 'login'],
  対象: ['normal', 'resend', 'gone', 'own'],
  順番: ['none', 'before', 'after'],
} as const
/** 設計書の表の各値の頭の文字（並びも同じ） */
const HEADS: Record<keyof typeof AXES, readonly string[]> = {
  出来事: ['書く', '消す'],
  結果: ['201', '200', '400', '404', '409', '429 write_rate', '429 storage_full', '429 collection_limit', '403', '204', '401（取り直せる）', '401（取り直せない）', '結果が分からない'],
  状況: ['この画面にいる同じ人', '離れた', 'A→B→A', '人が変わった', '送っている間に欄を打ち足した', '送っている間に先頭から読み直した', '同じ画面のまま別の人がログイン'],
  対象: ['普通', '送り直し', 'レシピが消えた', '自分のレシピのコメント'],
  順番: ['読み直しなし', '読み直しの返事が書く／消すの返事の前', 'あと'],
}
const POST_ROAD = 'POST /api/recipes/{id}/comments'
const DEL_ROAD = 'DELETE /api/comments/{id}'
const PLAIN = ['same', 'left', 'aba', 'changed', 'more']
/** 消すの「読み直しなし」の状況（「欄を打ち足した」は書くだけ） */
const PLAIN_D = ['same', 'left', 'aba', 'changed']
const ORDERED = ['before', 'after']
/** 消すの行（状況 × 順番の組ごと） */
function deleteRows(tag: string, m: Record<string, readonly string[]>): Row[] {
  const D = { 出来事: ['delete'], ...m }
  return [
    { name: `消す・${tag}：普通・自分のレシピ`, m: { ...D, 対象: ['normal', 'own'], 結果: ['c204', 'c404', 'c403', 'r401ok', 'r401ng', 'unc'] } },
    { name: `消す・${tag}：レシピが消えた`, m: { ...D, 対象: ['gone'], 結果: ['c404', 'r401ok', 'r401ng', 'unc'] } },
    {
      name: `ありえない：消す・${tag}：201・200・400・409・429`,
      m: { ...D, 結果: ['c201', 'c200', 'c400', 'c409', 'rate', 'full', 'coll'] },
      impossible: '返らない：消す道は 401・404・403・204 だけを返す（backend/social.go。上限・満杯では断らない）（時点：サーバーが返す状態は、送っている間に画面で起きたこと〔状況・順番〕によらない）',
      never: { road: DEL_ROAD, status: [201, 200, 400, 409, 429] },
    },
    {
      name: `ありえない：消す・${tag}：送り直し`,
      m: { ...D, 対象: ['resend'], 結果: ['c204', 'c404', 'c403', 'r401ok', 'r401ng', 'unc'] },
      // 結果が分からなかったあとにもう一度「削除」を押すのは、ふつうの削除（対象「普通」のマス。comment-delete.test.ts の手書きの場面でも確かめる）
      impossible: '定義上ない：対象「送り直し」は、前の送信の結果が分からない番号札で送り直すこと（設計書の対象の軸）。消すは番号札を持たない（時点：対象は送るときに決まる。送っている間に画面で起きたことによらない）',
    },
    {
      name: `ありえない：消す・${tag}：レシピが消えた × 403・204`,
      m: { ...D, 対象: ['gone'], 結果: ['c403', 'c204'] },
      impossible: '返らない：コメントもレシピと一緒に消えるので、コメントがあるかの確認で 404 になる（自分のか・他人のかの確認より前）（時点：サーバーが返す状態は、送っている間に画面で起きたこと〔状況・順番〕によらない）',
      never: { road: DEL_ROAD, status: [403, 204], when: 'レシピが消えた（コメントはレシピと一緒に消えた）', real: 'レシピが消えた' },
    },
  ]
}
/** 状況 × 順番の組（読み直しなしの 5 つの状況と、先頭から読み直した × 前・あと）ごとに、結果 × 対象の行を作る */
function resultRows(tag: string, m: Record<string, readonly string[]>): Row[] {
  const W = { 出来事: ['write'], ...m }
  return [
    { name: `${tag}：普通・自分のレシピ`, m: { ...W, 対象: ['normal', 'own'], 結果: ['c201', 'c400', 'rate', 'full', 'coll', 'r401ok', 'r401ng', 'unc'] } },
    { name: `${tag}：送り直し`, m: { ...W, 対象: ['resend'], 結果: ['c201', 'c200', 'c400', 'c404', 'c409', 'rate', 'full', 'coll', 'r401ok', 'r401ng', 'unc'] } },
    { name: `${tag}：レシピが消えた`, m: { ...W, 対象: ['gone'], 結果: ['c404', 'c400', 'r401ok', 'r401ng', 'unc'] } },
    {
      name: `ありえない：${tag}：書く × 403・204`,
      m: { ...W, 結果: ['c403', 'c204'] },
      impossible: '返らない：書く道は 403・204 を返さない（backend/social.go）（時点：サーバーが返す状態は、送っている間に画面で起きたこと〔状況・順番〕によらない）',
      never: { road: POST_ROAD, status: [403, 204] },
    },
    {
      name: `ありえない：${tag}：200・409 × 送り直し以外`,
      m: { ...W, 結果: ['c200', 'c409'], 対象: ['normal', 'own', 'gone'] },
      impossible: '返らない：200・409 は済みの番号札があるときだけ返る。この画面は、送り直し以外では 1 回の書き込みにつき新しい札を作る（時点：サーバーが返す状態は、送っている間に画面で起きたこと〔状況・順番〕によらない）',
      never: { road: POST_ROAD, status: [200, 409], when: '新しい番号札', real: '新しい番号札' },
    },
    {
      name: `ありえない：${tag}：404 × 普通・自分のレシピ`,
      m: { ...W, 結果: ['c404'], 対象: ['normal', 'own'] },
      impossible: '返らない：レシピがあり番号札が新しいと 404 は返らない（レシピが消えたときは対象「レシピが消えた」）（時点：サーバーが返す状態は、送っている間に画面で起きたこと〔状況・順番〕によらない）',
      never: { road: POST_ROAD, status: [404], when: 'レシピがあり、番号札が新しい', real: 'レシピがあり、番号札が新しい' },
    },
    {
      name: `ありえない：${tag}：レシピが消えた × 201・429`,
      m: { ...W, 結果: ['c201', 'rate', 'full', 'coll'], 対象: ['gone'] },
      impossible: '返らない：レシピがなければ保存できない。レシピの確認（404）は上限（429）より前（本物の判定の順は social_matrix_test.go の CP9 が CP10〜12 より上）（時点：サーバーが返す状態は、送っている間に画面で起きたこと〔状況・順番〕によらない）',
      never: { road: POST_ROAD, status: [201, 429], when: 'レシピが消えた（コメントが上限の数あった）', real: 'レシピが消えた・番号札が新しい' },
    },
  ]
}
const ROWS: Row[] = [
  {
    name: 'ありえない：同じ画面のまま別の人がログイン',
    m: { 状況: ['login'] },
    impossible: '製品にない道：同じ画面のままログインする道がない（ログインはログイン画面＝別のルートで行うので部品が外れる＝離れた）（時点：送っている間でも返事のあとでも、同じ画面のままではログインできない）（確かめ：「ログインなしのとき：欄の代わりに」・「別の人なら、引き継がずログイン画面へ」）',
  },
  {
    name: 'ありえない：読み直しなし × 送っている間に先頭から読み直した',
    m: { 状況: ['reread'], 順番: ['none'] },
    impossible: '定義上ない：読み直したなら、その返事は書く・消すの返事の前かあとのどちらか（みんなのコツの表と同じ形）（時点：順番は、送っている間に出した読み直しの返事が届いた時点と、書く・消すの返事が届いた時点の前後。読み直しの失敗も返事として数える）',
  },
  {
    name: 'ありえない：書く・前・あと × 読み直していない状況',
    m: { 出来事: ['write'], 状況: PLAIN, 順番: ORDERED },
    impossible: '定義上ない：読み直していないので、読み直しの返事との順番がない（みんなのコツの表と同じ形）（時点：状況は、送ってから返事が届くまでの間に起きたこと。その間に読み直していなければ、比べる返事がない）',
  },
  {
    name: 'ありえない：消す・前・あと × 読み直していない状況',
    m: { 出来事: ['delete'], 状況: PLAIN_D, 順番: ORDERED },
    impossible: '定義上ない：読み直していないので、読み直しの返事との順番がない（みんなのコツの表と同じ形）（時点：状況は、送ってから返事が届くまでの間に起きたこと。その間に読み直していなければ、比べる返事がない）',
  },
  {
    name: 'ありえない：消す × 送っている間に欄を打ち足した',
    m: { 出来事: ['delete'], 状況: ['more'] },
    impossible: '定義上ない：「欄を打ち足した」は書く欄の状況。消すには欄がない（時点：消しを送ってから返事が届くまでの間。消す操作には、打ち足す欄がいつもない）',
  },
  ...resultRows('読み直しなし', { 状況: PLAIN, 順番: ['none'] }),
  ...resultRows('先頭から読み直した', { 状況: ['reread'], 順番: ORDERED }),
  ...deleteRows('読み直しなし', { 状況: PLAIN_D, 順番: ['none'] }),
  ...deleteRows('先頭から読み直した', { 状況: ['reread'], 順番: ORDERED }),
]
const label = (c: Cell) => `${c.出来事}×${c.結果}×${c.状況}×${c.対象}×${c.順番}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況', '順番', '対象'], untimed: ['出来事', '結果'] }) // 状況＝送ってから返事が届くまでに起きたこと・順番＝読み直しの返事との前後・対象＝サーバーが読んだ時点のレシピ（消えたか）と、送るときの札（2026-11-28、再レビュー 4 回目：ほかの表と揃えた）
const namesOf = (pred: (r: Row) => boolean) => new Set(ROWS.filter(pred).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const impossible = namesOf((r) => !!r.impossible)
const real = cells.filter((c) => !impossible.has(label(c)))

// 「返らない」の条件つきの主張を、偽のサーバー（本物と同じ判定の順。testing/fakeApi.ts の createComment・deleteComment）で流して確かめる
const proofFor: Record<string, NeverProof> = {
  // レシピが消えたあと：自分のコメント・他人のコメントを消す
  'レシピが消えた（コメントはレシピと一緒に消えた）': async () => {
    const w = commentsWorld()
    const mine = w.api.seedComment(w.r1, w.me, '私の')
    const theirs = w.api.seedComment(w.r1, w.other, '他人の')
    w.api.removeBehindTheScenes(w.r1.id)
    const token = await fakeLogin(w.api, w.me)
    return [await send(w.api, 'DELETE', `/api/comments/${mine}`, { token }), await send(w.api, 'DELETE', `/api/comments/${theirs}`, { token })]
  },
  // 新しい番号札：普通・自分のレシピ・レシピが消えた
  新しい番号札: async () => {
    const w = commentsWorld()
    const own = w.api.seedRecipe({ author: w.me, title: '自分の' })
    const token = await fakeLogin(w.api, w.me)
    const post = (id: number) => send(w.api, 'POST', `/api/recipes/${id}/comments`, { token, body: { body: 'おいしい' }, key: true })
    const got = [await post(w.r1.id), await post(own.id)]
    w.api.removeBehindTheScenes(w.r2.id)
    got.push(await post(w.r2.id))
    return got
  },
  'レシピがあり、番号札が新しい': async () => {
    const w = commentsWorld()
    const own = w.api.seedRecipe({ author: w.me, title: '自分の' })
    const token = await fakeLogin(w.api, w.me)
    const post = (id: number) => send(w.api, 'POST', `/api/recipes/${id}/comments`, { token, body: { body: 'おいしい' }, key: true })
    return [await post(w.r1.id), await post(own.id)]
  },
  // 上限の数のコメントがあるレシピが消えた：上限より先にレシピの確認で 404
  'レシピが消えた（コメントが上限の数あった）': async () => {
    const w = commentsWorld()
    for (let i = 0; i < COMMENT_LIMIT; i++) w.api.seedComment(w.r1, w.other, `c${i}`)
    const token = await fakeLogin(w.api, w.me)
    const before = await send(w.api, 'POST', `/api/recipes/${w.r1.id}/comments`, { token, body: { body: 'おいしい' }, key: true })
    expect(before, '前提：消える前は上限で断られる').toBe(429)
    w.api.removeBehindTheScenes(w.r1.id)
    return [await send(w.api, 'POST', `/api/recipes/${w.r1.id}/comments`, { token, body: { body: 'おいしい' }, key: true })]
  },
}
describeNeverProofs(
  '書く・消すの全マスの表',
  ROWS,
  Object.fromEntries(ROWS.filter((r) => r.never?.when).map((r) => [r.name, proofFor[r.never!.when!]])),
)

const doc = readFileSync(`${__dirname}/../../docs/screen-design-social.md`, 'utf8')
const sec2 = sectionOf(doc, '## 2. ')

describe('書く・消すの全マスの表（表 3）：軸と行', () => {
  it('設計書の「書く・消すの全マスの表」の軸と、ここの軸が 1 つずつ同じ（名前・並び・値の数・頭の文字）', () => {
    const docAxes = matrixAxesAfter(sec2, '書く・消すの全マスの表')
    expect(Object.keys(docAxes)).toEqual(Object.keys(AXES))
    for (const axis of Object.keys(AXES) as (keyof typeof AXES)[]) {
      expect(docAxes[axis], `軸「${axis}」の値の数`).toHaveLength(AXES[axis].length)
      docAxes[axis].forEach((v, i) => expect(v.startsWith(HEADS[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${HEADS[axis][i]}」で始まる`).toBe(true))
    }
  })
  it('2 × 13 × 7 × 4 × 3 ＝ 2,184 マス。どのマスもちょうど 1 行に当たる。確かめる 320（書く 224・消す 96）・ありえない 1,864（ちょうど）', () => {
    expect(cells).toHaveLength(2184)
    expect(result.unmatched.map(label)).toEqual([])
    expect(result.multi).toEqual([])
    expect(result.unusedRows).toEqual([])
    expect(real.filter((c) => c.出来事 === 'write')).toHaveLength(224)
    expect(real.filter((c) => c.出来事 === 'delete')).toHaveLength(96)
    expect(impossible.size).toBe(1864)
  })
  it('結果が分からないの作り方は、標準の場面の 6 通り（UNCERTAIN_KINDS）と同じ名前・並び（新しい作り方が増えたら、ここにも足す）', () => {
    expect(UNC.map((u) => u.name)).toEqual(UNCERTAIN_KINDS.map((u) => u.name))
  })
})

// ---------------------------------------------------------------- 1 マスの実行
const TEXT = 'ほくほくでした'
const MORE_TEXT = 'ほくほくでした。次は甘めに'
const STORAGE_FULL = 'いま、保存の場所がいっぱいで、新しい登録・投稿を受け付けられません。運営が対応するまで、しばらくお待ちください'
const html = (status: number) => new Response('<html><body><h1>ログインしてください</h1></body></html>', { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } })
type Produce = (req: FakeRequest, next: () => Promise<Response>) => Promise<Response> | Response
/** 結果が分からない 6 通り（UNCERTAIN_KINDS と同じ作り方を、止めた要求の返事として作る）。saved＝サーバーには残る */
const UNC: { name: string; saved: boolean; produce: Produce }[] = [
  { name: '通信切れ（届いていない）', saved: false, produce: () => networkError() },
  {
    name: '返事だけ消えた（サーバーには保存済み）',
    saved: true,
    produce: async (_r, next) => {
      await next()
      return networkError()
    },
  },
  { name: '500', saved: false, produce: () => errorResponse(500, 'internal', '調子が悪いようです') },
  { name: '2xx なのに読めない返事（HTML）', saved: false, produce: () => html(200) },
  { name: 'JSON でも code もない 4xx（HTML の 403）', saved: false, produce: () => html(403) },
  { name: 'code のない JSON の 4xx（detail だけ）', saved: false, produce: () => new Response('{"detail":"x"}', { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8' } }) },
]
const LIMITS: Record<string, { code: string; detail: string }> = {
  rate: { code: 'write_rate', detail: COMMENT_TEXT.rate },
  full: { code: 'storage_full', detail: STORAGE_FULL },
  coll: { code: 'collection_limit', detail: COMMENT_TEXT.limit },
}

/** 返事の種類（画面と預かりの期待を決める） */
type Cls = 'ok' | 'bad' | 'limit' | 'gone' | 'expired' | 'unc'
function clsOf(c: Cell): Cls {
  switch (c.結果) {
    case 'c201':
    case 'c200':
      return 'ok'
    case 'r401ok':
      // 取り直して送り直す：送り直しの返事のとおり。ログアウトしたあとは取り直せない（札切れと同じ）
      return c.状況 === 'changed' ? 'expired' : c.対象 === 'gone' ? 'gone' : 'ok'
    case 'c400':
      return 'bad'
    case 'c404':
    case 'c409':
      return 'gone'
    case 'r401ng':
      return 'expired'
    case 'unc':
      return 'unc'
    default:
      return 'limit'
  }
}

/** 書くの要求を 1 本だけ止め、放したときに、マスの結果の返事を作る */
function gateWrite(w: ReturnType<typeof commentsWorld>, c: Cell, unc: (typeof UNC)[number] | null) {
  let open!: () => void
  const opened = new Promise<void>((r) => (open = r))
  let hits = 0
  const produce: Produce = (req, next) => {
    switch (c.結果) {
      case 'c400':
        return errorResponse(400, 'invalid', MSG.invalid, { body: COMMENT_TEXT.long })
      case 'c409':
        return errorResponse(409, 'conflict', KEY_CONFLICT_DETAIL, { idempotencyKey: '番号札が別のレシピで使われています' })
      case 'rate':
      case 'full':
      case 'coll':
        return errorResponse(429, LIMITS[c.結果].code, LIMITS[c.結果].detail)
      case 'r401ok':
        w.api.expireAccessTokens() // 401 → 画面が札を取り直して、同じ札で送り直す（その 1 本は止めない）
        return next()
      case 'r401ng':
        w.api.revokeAllSessions() // 401 → 取り直しもだめ
        return next()
      case 'unc':
        return unc!.produce(req, next)
      default:
        return next() // 201・200・404（送り直しのコメントが消えた・レシピが消えた）は、偽のサーバーの本物の返事
    }
  }
  w.api.intercept(
    isCommentPost,
    async (req, next) => {
      hits++
      // サーバーの処理は要求が届いた時点（止めるのは返事だけ）。止めている間のログアウトで札が消されても、保存は済んでいる。
      // 401 の 2 つだけは、放す時点で札を無効にしてから処理する（届いた時点で無効にすると、ほかの読み込みまで札切れになる）
      const late = c.結果 === 'r401ok' || c.結果 === 'r401ng'
      const early = late ? null : Promise.resolve().then(() => produce(req, next))
      early?.catch(() => {}) // 放す前に失敗が決まっても、未処理の失敗として知らせない（下の await で受ける）
      await opened
      return early ?? produce(req, next)
    },
    { times: 1 },
  )
  return {
    release: () => open(),
    get hits() {
      return hits
    },
  }
}

async function assertCell(c: Cell, unc: (typeof UNC)[number] | null) {
  const w = commentsWorld()
  const recipe = c.対象 === 'own' ? w.api.seedRecipe({ author: w.me, title: '自分の肉じゃが' }) : w.r1
  seedComments(w, 3, recipe)
  const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
  needSection(ctx)
  const oldIds = rowIds(ctx)
  expect(oldIds, '前提：3 件が出ている').toHaveLength(3)
  await typeComment(ctx, TEXT)
  let firstKey: string | null = null
  if (c.対象 === 'resend') {
    // 前の送信の結果が分からない：200・送り直しの 404 は「返事だけ消えた」（届いている）、ほかは「通信切れ」（届いていない）
    const savedFirst = c.結果 === 'c200' || c.結果 === 'c404'
    if (savedFirst) w.api.lostReply(isCommentPost)
    else w.api.networkDown(isCommentPost)
    click(needSubmit(ctx))
    await settle(8)
    expect(bandText(ctx), '前提：前の送信は結果が分からない').toContain(squash(COMMENT_UNSURE))
    firstKey = sentKeys(w.api)[0]
    if (c.結果 === 'c404') w.api.removeCommentBehindTheScenes(w.api.commentIds(recipe)[0]) // 届いていたコメントを、別のタブで消した
  }
  if (c.対象 === 'gone') w.api.removeBehindTheScenes(recipe.id)
  const before = w.api.commentCount(recipe)

  const g = gateWrite(w, c, unc)
  const n0 = sentKeys(w.api).length
  click(needSubmit(ctx))
  await settle(4)
  expect(g.hits, '書くの要求が本当に止まっている').toBe(1)
  const sentKey = sentKeys(w.api).at(-1)!
  if (firstKey !== null) expect(sentKey, '送り直しは同じ札').toBe(firstKey)
  else expect(sentKeys(w.api), '新しい札（前に使っていない）').toHaveLength(1)
  expect(isDisabled(needSubmit(ctx)), '送っている間は「コメントする」を押せない').toBe(true)
  expect(needInput(ctx).readOnly, '送っている間も打てる（読み取り専用にしない）').toBe(false)

  let reread: ReturnType<typeof w.api.hold> | null = null
  if (c.状況 === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (c.状況 === 'aba') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    await ctx.router.push(urlOf(recipe))
    await settle(8)
    if (c.対象 === 'gone') expect(byTestId(ctx, CM.SECTION), '前提：レシピが消えたので、戻った詳細は「見つかりません」').toBeNull()
    else {
      expect(inputValue(ctx), '戻った画面の欄に、預かりから文が戻る').toBe(TEXT)
      expect(isDisabled(needSubmit(ctx)), '戻った画面でも、返事まで「コメントする」を押せない').toBe(true)
    }
  } else if (c.状況 === 'changed') {
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(ctx.pathname()).toBe(urlOf(recipe))
  } else if (c.状況 === 'more') {
    await typeComment(ctx, MORE_TEXT)
  } else if (c.状況 === 'reread') {
    reread = w.api.hold(isHead)
    click(needReload(ctx))
    await settle(4)
    expect(reread.pending, '先頭からの読み直しが本当に止まっている').toBe(1)
  }
  if (c.順番 === 'before') {
    reread!.releaseAll()
    await settle(8)
  }
  g.release()
  await settle(12)
  if (c.順番 === 'after') {
    reread!.releaseAll()
    await settle(12)
  }

  const cls = clsOf(c)
  // ---- サーバーの記録の数（2 回送らない・失敗で増えない）
  // 結果が分からない「返事だけ消えた」は、サーバーが処理した分だけ残る（レシピが消えていれば 404 で、何も残らない）
  const added = cls === 'ok' ? (c.結果 === 'c200' ? 0 : 1) : cls === 'unc' && unc!.saved && c.対象 !== 'gone' ? 1 : 0
  expect(w.api.commentCount(recipe) - before, '記録の数').toBe(added)
  expect(sentKeys(w.api).slice(n0), '同じ札で 2 本送らない（札の取り直しの送り直しは同じ札で 1 本だけ）').toEqual(
    c.結果 === 'r401ok' && c.状況 !== 'changed' ? [sentKey, sentKey] : [sentKey],
  )

  // ---- 預かり（決まりの「返事」）
  const field = c.状況 === 'more' ? MORE_TEXT : TEXT
  const sentBefore = c.対象 === 'resend' // 前の送信の結果が分からなかった札は sent: true のまま送った
  const p = pendingOf(ctx, w.me, recipe)
  if (cls === 'ok') {
    if (c.状況 === 'more') expect(p, '打ち足した文は、新しい札の sent: false で預ける（S10）').toMatchObject({ body: MORE_TEXT, sent: false })
    else expect(p, '成功したら外す').toBeNull()
    if (p) expect(p.key).not.toBe(sentKey)
  } else if (cls === 'gone') {
    expect(p).toMatchObject({ body: field, sent: false })
    expect(p!.key, '404・409 は札を捨てる').not.toBe(sentKey)
  } else if (cls === 'unc') {
    expect(p).toMatchObject({ key: sentKey, body: field, sent: true })
  } else {
    expect(p, 'サーバーは記録していない：送った札で、送る前の sent に戻す').toMatchObject({ key: sentKey, body: field, sent: sentBefore })
  }

  // ---- 画面
  const title = recipe.title
  const LEFT = { unc: commentLeftMessage('unsure', title), fail: commentLeftMessage('failed', title) }
  const leftWant = cls === 'ok' ? null : cls === 'unc' ? LEFT.unc : LEFT.fail
  if (c.状況 === 'left') {
    expect(ctx.pathname()).toBe(urlOf(w.r2))
    for (const m of Object.values(LEFT)) expect(domHas(ctx, m), `移った先の一言「${m}」`).toBe(m === leftWant)
    expect(bandText(ctx), '移った先のコメントの欄に帯を出さない').toBe('')
    return
  }
  if (c.状況 === 'changed') {
    // 人が変わった：何も混ぜない・一言も出さない。欄は空にして「ログインするとコメントできます」
    expect(ctx.pathname()).toBe(urlOf(recipe))
    for (const m of Object.values(LEFT)) expect(domHas(ctx, m)).toBe(false)
    expect(bandText(ctx)).toBe('')
    expect(errorText(ctx)).toBe('')
    expect(byTestId(ctx, CM.INPUT)).toBeNull()
    expect(byTestId(ctx, CM.LOGIN)).not.toBeNull()
    if (c.対象 === 'gone') expect(byTestId(ctx, CM.GONE)?.textContent?.trim()).toBe(COMMENTS_RECIPE_GONE)
    else expect(rowIds(ctx), 'ログインなしで読み直した一覧').toEqual(await headIdsNow(w, recipe))
    return
  }
  if (c.状況 === 'aba') {
    expect(ctx.pathname()).toBe(urlOf(recipe))
    for (const m of Object.values(LEFT)) expect(domHas(ctx, m), `戻った画面の一言「${m}」`).toBe(m === leftWant)
    if (c.対象 === 'gone') return // 詳細が「見つかりません」なので、コメントの欄はない
    if (cls === 'expired') {
      // 札切れ（取り直せない）でログアウトの状態になった：戻った画面は、欄を預けて空にし、ログインのリンクに替える
      expect(byTestId(ctx, CM.INPUT)).toBeNull()
      expect(byTestId(ctx, CM.LOGIN)).not.toBeNull()
      return
    }
    expect(isDisabled(needSubmit(ctx)), '返事のあとは押せる').toBe(false)
    if (cls === 'ok') {
      expect(inputValue(ctx), '送った文と同じなので空にする').toBe('')
      expect(rowIds(ctx), '戻った画面は一覧を読み直す（書いたコメントが先頭）').toEqual(await headIdsNow(w, recipe))
      expect(rowIds(ctx)[0]).toBe(w.api.commentIds(recipe)[0])
      return
    }
    expect(inputValue(ctx), '文は欄に残す').toBe(TEXT)
    // 札は、預かりから読み直す：もう一度押すと、404・409 は新しい札、ほかは同じ札で送る
    click(needSubmit(ctx))
    await settle(8)
    const again = sentKeys(w.api).at(-1)
    if (cls === 'gone') expect(again).not.toBe(sentKey)
    else expect(again).toBe(sentKey)
    return
  }
  // この画面にいる（同じ人・打ち足した・読み直した）
  if (cls === 'expired') {
    expect(ctx.pathname(), '書いた文を預けてから、ログイン画面へ（S21）').toBe('/login')
    return
  }
  expect(ctx.pathname()).toBe(urlOf(recipe))
  for (const m of Object.values(LEFT)) expect(domHas(ctx, m), 'この画面にいるので、離れたときの一言は出さない').toBe(false)
  const band = bandText(ctx)
  if (cls === 'ok') {
    expect(band).toBe('')
    expect(errorText(ctx)).toBe('')
    expect(inputValue(ctx), c.状況 === 'more' ? '送っている間に打ち足した文は消さない（S10）' : '送った文と同じなので空にする').toBe(c.状況 === 'more' ? MORE_TEXT : '')
    const newest = w.api.commentIds(recipe)[0]
    if (c.状況 === 'reread') expect(rowIds(ctx), '読み直しと重なっても、サーバーの先頭の 1 ページ目（1 件のまま）').toEqual(await headIdsNow(w, recipe))
    else expect(rowIds(ctx), '一覧の先頭に足す（読み直さない）').toEqual([newest, ...oldIds])
    return
  }
  expect(inputValue(ctx), '文は欄に残す').toBe(field)
  if (cls === 'bad') {
    if (c.状況 === 'more') {
      // 送っている間に打ち足した：400 の理由は送った文へのものなので、打ち足した文（画面の確かめを通る）の欄の下には出さず、
      // 代わりの一言を帯に出す（黙らない。screen-design.md の 5 節の項目「理由は、直したら消す」・screen-design-social.md の「書く」の 400）
      expect(errorText(ctx), '打ち足した文の欄の下に、送った文への理由を出さない').toBe('')
      expect(band, '理由を出さない代わりの一言を帯に').toBe(squash(LATE_DROPPED))
    } else {
      expect(errorText(ctx), '400 の fields.body は欄の下に').toContain(squash(COMMENT_TEXT.long))
      expect(band).toBe('')
    }
  } else if (cls === 'limit') {
    expect(band, '429 は detail をそのまま帯に').toContain(squash(LIMITS[c.結果].detail))
  } else if (cls === 'gone') {
    expect(band, '404・409 はサーバーの 404 の文を帯に（S15・S16）').toContain(squash(COMMENT_WRITE_GONE))
  } else {
    expect(band).toContain(squash(COMMENT_UNSURE))
    expect(band, '結果が分からないときに「送れませんでした」と言わない').not.toContain(squash(COMMENT_WRITE_GONE))
    expect(byTestId(ctx, CM.RESEND), '「もう一度送る」を出す').not.toBeNull()
  }
  if (cls !== 'unc') expect(byTestId(ctx, CM.RESEND), '確かな失敗に「もう一度送る」を出さない').toBeNull()
  if (c.状況 === 'reread') {
    if (c.対象 === 'gone') expect(byTestId(ctx, CM.GONE)?.textContent?.trim()).toBe(COMMENTS_RECIPE_GONE)
    else expect(rowIds(ctx)).toEqual(await headIdsNow(w, recipe))
  } else {
    expect(rowIds(ctx), '失敗では一覧を変えない').toEqual(oldIds)
  }
}

// ---------------------------------------------------------------- 消す（手順 12）
/** 消すの返事の種類 */
type DCls = 'ok' | 'forbidden' | 'expired' | 'unc'
function dclsOf(c: Cell): DCls {
  if (c.結果 === 'c204' || c.結果 === 'c404') return 'ok' // 404（もう消えている）も成功と同じ
  if (c.結果 === 'c403') return 'forbidden'
  if (c.結果 === 'r401ok') return c.状況 === 'changed' ? 'expired' : 'ok' // 取り直して送り直す。ログアウトしたあとは取り直せない
  if (c.結果 === 'r401ng') return 'expired'
  return 'unc'
}
/** 消すの要求を 1 本だけ止める（サーバーの処理は届いた時点。401 の 2 つだけ放す時点。書くの gateWrite と同じ作り） */
function gateDelete(w: ReturnType<typeof commentsWorld>, c: Cell, unc: (typeof UNC)[number] | null) {
  let open!: () => void
  const opened = new Promise<void>((r) => (open = r))
  let hits = 0
  const produce: Produce = (req, next) => {
    switch (c.結果) {
      case 'c403':
        return errorResponse(403, 'forbidden', COMMENT_TEXT.other)
      case 'r401ok':
        w.api.expireAccessTokens()
        return next()
      case 'r401ng':
        w.api.revokeAllSessions()
        return next()
      case 'unc':
        return unc!.produce(req, next)
      default:
        return next() // 204・404（別のタブで消した・レシピごと消えた）は、偽のサーバーの本物の返事
    }
  }
  w.api.intercept(
    isCommentDelete,
    async (req, next) => {
      hits++
      const late = c.結果 === 'r401ok' || c.結果 === 'r401ng'
      const early = late ? null : Promise.resolve().then(() => produce(req, next))
      early?.catch(() => {})
      await opened
      return early ?? produce(req, next)
    },
    { times: 1 },
  )
  return {
    release: () => open(),
    get hits() {
      return hits
    },
  }
}

async function assertDeleteCell(c: Cell, unc: (typeof UNC)[number] | null) {
  const w = commentsWorld()
  const recipe = c.対象 === 'own' ? w.api.seedRecipe({ author: w.me, title: '自分の肉じゃが' }) : w.r1
  seedComments(w, 2, recipe)
  const mineId = w.api.seedComment(recipe, w.me, '消すコメント')
  const otherId = w.api.seedComment(recipe, w.other, 'あとから書かれた')
  const ctx = await mountAt(urlOf(recipe), { api: w.api, user: w.me })
  needSection(ctx)
  const oldIds = rowIds(ctx)
  expect(oldIds, '前提：4 件が出ている').toHaveLength(4)
  expect(deleteBtn(ctx, otherId), '他人のコメントに「削除」は出さない（作者でも）').toBeNull()
  if (c.対象 === 'gone') w.api.removeBehindTheScenes(recipe.id)
  else if (c.結果 === 'c404') w.api.removeCommentBehindTheScenes(mineId) // 別のタブで、もう消していた

  const g = gateDelete(w, c, unc)
  const n0 = w.api.commentDeletes().length
  await pressDelete(ctx, mineId)
  await settle(4)
  expect(g.hits, '消すの要求が本当に止まっている').toBe(1)
  expect(w.api.commentDeletes().slice(n0).map((r) => r.path)).toEqual([`/api/comments/${mineId}`])
  expect(isDisabled(deleteBtn(ctx, mineId)), '消している間は、その行の「削除」を押せない').toBe(true)

  let reread: ReturnType<typeof w.api.hold> | null = null
  if (c.状況 === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (c.状況 === 'aba') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    await ctx.router.push(urlOf(recipe))
    await settle(8)
    if (c.対象 !== 'gone' && rowIds(ctx).includes(mineId)) expect(isDisabled(deleteBtn(ctx, mineId)), '戻った画面でも、消している間は押せない').toBe(true)
  } else if (c.状況 === 'changed') {
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
  } else if (c.状況 === 'reread') {
    reread = w.api.hold(isHead)
    click(needReload(ctx))
    await settle(4)
    expect(reread.pending, '先頭からの読み直しが本当に止まっている').toBe(1)
  }
  if (c.順番 === 'before') {
    reread!.releaseAll()
    await settle(8)
  }
  g.release()
  await settle(12)
  if (c.順番 === 'after') {
    reread!.releaseAll()
    await settle(12)
  }

  const cls = dclsOf(c)
  // ---- サーバー：消せたのは 1 件だけ（ほかのコメントは残る）
  const stillThere = w.api.commentIds(recipe).includes(mineId)
  const wantThere = c.対象 === 'gone' || c.結果 === 'c404' ? false : cls === 'ok' ? false : cls === 'unc' ? !unc!.saved : true
  expect(stillThere, 'サーバーに自分のコメントが残っているか').toBe(wantThere)
  if (c.対象 !== 'gone') expect(w.api.commentIds(recipe).includes(otherId), '他人のコメントは残る').toBe(true)
  const n1 = c.結果 === 'r401ok' && c.状況 !== 'changed' ? 2 : 1
  expect(w.api.commentDeletes().slice(n0), '2 本送らない（札の取り直しの送り直しは 1 本だけ）').toHaveLength(n1)

  const LEFT = commentDeleteLeftMessage(recipe.title)
  const msgs = [squash(COMMENT_DELETE_UNSURE), squash(COMMENT_DELETE_OTHER)]
  if (c.状況 === 'left') {
    expect(ctx.pathname()).toBe(urlOf(w.r2))
    expect(domHas(ctx, LEFT), '移った先の一言は、結果が分からないときだけ').toBe(cls === 'unc')
    return
  }
  if (c.状況 === 'changed') {
    expect(ctx.pathname()).toBe(urlOf(recipe))
    expect(domHas(ctx, LEFT)).toBe(false)
    for (const m of msgs) expect(squash(ctx.text())).not.toContain(m)
    expect(deleteBtn(ctx, mineId), 'ログアウトしたので「削除」は出さない').toBeNull()
    if (c.対象 === 'gone') expect(byTestId(ctx, CM.GONE)?.textContent?.trim()).toBe(COMMENTS_RECIPE_GONE)
    else expect(rowIds(ctx), 'ログインなしで読み直した一覧').toEqual(await headIdsNow(w, recipe))
    return
  }
  if (c.状況 === 'aba') {
    expect(ctx.pathname()).toBe(urlOf(recipe))
    expect(domHas(ctx, LEFT), '戻った画面の一言は、結果が分からないときだけ').toBe(cls === 'unc')
    if (c.対象 === 'gone') return // 詳細が「見つかりません」
    if (cls === 'expired') {
      expect(deleteBtn(ctx, mineId), '札切れでログアウトの状態：「削除」は出さない').toBeNull()
      return
    }
    expect(rowIds(ctx), '戻った画面の一覧は、サーバーと同じ（消せたら行を出さない）').toEqual(await headIdsNow(w, recipe))
    if (rowIds(ctx).includes(mineId)) expect(isDisabled(deleteBtn(ctx, mineId)), '返事のあとは押せる').toBe(false)
    return
  }
  // この画面にいる（同じ人・読み直した）
  if (cls === 'expired') {
    expect(ctx.pathname(), '札切れ：ログイン画面へ').toBe('/login')
    return
  }
  expect(ctx.pathname()).toBe(urlOf(recipe))
  expect(domHas(ctx, LEFT), 'この画面にいるので、離れたときの一言は出さない').toBe(false)
  if (cls === 'ok') {
    expect(rowIds(ctx)).not.toContain(mineId)
    if (c.状況 === 'reread') {
      if (c.対象 === 'gone') expect(byTestId(ctx, CM.GONE)?.textContent?.trim()).toBe(COMMENTS_RECIPE_GONE)
      else expect(rowIds(ctx), '読み直しと重なっても、消した行を戻さない').toEqual(await headIdsNow(w, recipe))
    } else expect(rowIds(ctx), '消した行だけ外す').toEqual(oldIds.filter((id) => id !== mineId))
    for (const m of msgs) expect(squash(ctx.text())).not.toContain(m)
    return
  }
  if (c.状況 === 'reread' && c.対象 === 'gone') {
    expect(byTestId(ctx, CM.GONE)?.textContent?.trim()).toBe(COMMENTS_RECIPE_GONE)
    return
  }
  // 403・分からない：行は残し、行の中に一言。もう一度押せる（読み直したときは、読み直した一覧＝サーバーのいまの中身のとおり）
  if (c.状況 === 'reread') expect(rowIds(ctx)).toEqual(await headIdsNow(w, recipe))
  else expect(rowIds(ctx), '行は残す').toContain(mineId)
  if (rowIds(ctx).includes(mineId)) {
    expect(rowMsg(ctx, mineId)).toBe(cls === 'forbidden' ? squash(COMMENT_DELETE_OTHER) : squash(COMMENT_DELETE_UNSURE))
    expect(isDisabled(deleteBtn(ctx, mineId)), 'もう一度押せる').toBe(false)
  }
}

describe('書く・消すの全マスの表（表 3）：消すの確かめるマスを 1 つずつ画面で実行する', () => {
  const del = real.filter((c) => c.出来事 === 'delete')
  it.each(del.filter((c) => c.結果 !== 'unc').map((c) => [label(c), c] as const))('%s', async (_n, c) => {
    await assertDeleteCell(c, null)
  })
  const uncCells = del.filter((c) => c.結果 === 'unc').flatMap((c) => UNC.map((u) => [`${label(c)}（${u.name}）`, c, u] as const))
  it.each(uncCells)('%s', async (_n, c, u) => {
    await assertDeleteCell(c, u)
  })
})

describe('書く・消すの全マスの表（表 3）：書くの確かめるマスを 1 つずつ画面で実行する', () => {
  const plain = real.filter((c) => c.出来事 === 'write' && c.結果 !== 'unc')
  it.each(plain.map((c) => [label(c), c] as const))('%s', async (_n, c) => {
    await assertCell(c, null)
  })
  const uncCells = real.filter((c) => c.出来事 === 'write' && c.結果 === 'unc').flatMap((c) => UNC.map((u) => [`${label(c)}（${u.name}）`, c, u] as const))
  it.each(uncCells)('%s', async (_n, c, u) => {
    await assertCell(c, u)
  })
})

// 道具の対：止めずに送ると、返事のとおりに画面が変わる（gateWrite が要求を止めているだけで、結果を変えていないことの確かめ）
describe('書く・消すの全マスの表（表 3）：道具の対', () => {
  it('止めずに 201：一覧の先頭に足し、欄を空にする', async () => {
    const w = commentsWorld()
    seedComments(w, 2)
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    const old = rowIds(ctx)
    await typeComment(ctx, TEXT)
    click(needSubmit(ctx))
    await settle(8)
    expect(rowIds(ctx)).toEqual([w.api.commentIds(w.r1)[0], ...old])
    expect(inputValue(ctx)).toBe('')
  })
})
