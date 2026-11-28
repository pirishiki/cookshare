// 3-6 の画面：フォローを付ける・外すの全マスの表（SO9。決まりの本体は docs/screen-design-social.md の 3 節「フォローの全マスの表」）。
// 雛形は favorite-toggle-matrix.test.ts（♡）。軸の直積 → 設計書の表と 1 つずつ突き合わせ → 各マスを行の表のちょうど 1 行に当てる →
// ありえない行は理由つきで実行しない → 残りを画面で実行する。
// 設計書の表との対応（設計書の表の軸は 5 つ。ここの表は、最後の「出来事の並び」を持たない＝それは follow-count-matrix.test.ts が数の読み直しの並びとして流す）：
//   出来事＝フォローする（PUT）・外す（DELETE）。どちらかは最初の状態で決まる（押している → 外す）
//   結果＝204・結果が分からない（6 通り）・400（自分自身）・404・401（取り直せる／取り直せない＝2 つに分ける）・429
//   状況＝同じ人・離れた・人が変わった・ログアウトを押した窓・別のユーザーの画面へ移った＋（設計書の表にない 2 つ）A→B→A で戻った・同じ画面のまま別の人がログイン（製品にない道）
//   対象＝普通の相手・自分自身（ボタンなし。古い画面の 400）・別のタブで先にフォロー／解除されていた（204 で落ち着く）・相手が消えた（404）
// 設計書の表の「送っている間に数を読み直した（前の読み直しが出ていた）」は、数の読み直しの届く順そのものなので follow-count-matrix.test.ts で流す。
// 落ちる理由（今）：src/followText.ts・views/UserView.vue・/users/:id の道がまだない。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { settle, click, isDisabled, squash } from './testing/harness'
import {
  createFakeApi, FOLLOW_LIMIT, FOLLOW_LIMIT_DETAIL, FOLLOW_SELF_DETAIL, MSG, isFollowChange, isUserGet, type FakeApi, type Gate,
} from './testing/fakeApi'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { describeNeverProofs, fakeLogin, send } from './testing/neverProofs'
import { UNSURE_WORD } from './testing/mineScenes'
import {
  openFollow, needFollowBtn, isFollowPressed, followersText, followersOf, followBtn, showsGone, shownFollowMessages, alertText, switchUser, userUrl,
  countNoteShown,
} from './testing/followScenes'
import { followUnsure, followLeftMessage } from './followText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-social.md`, 'utf8')
const sec3 = sectionOf(doc, '## 3. ')

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const AXES = {
  出来事: ['put', 'delete'],
  結果: ['204', 'unsure', '400', '404', '401r', '401n', '429'],
  状況: ['here', 'left', 'moved', 'changed', 'window', 'back', 'login'],
  対象: ['normal', 'self', 'othertab', 'gone'],
} as const
/** 設計書の表の値（先頭の字で比べる）。ここの値の並びごとに、対応する設計書の値の番号（401r・401n は設計書では 1 つ「401（取り直せる／取り直せない）」） */
const DOC_AXES: Record<keyof typeof AXES, { head: readonly string[]; map: readonly number[] }> = {
  出来事: { head: ['フォローする', '外す'], map: [0, 1] },
  結果: { head: ['204', '結果が分からない', '400', '404', '401', '429'], map: [0, 1, 2, 3, 4, 4, 5] },
  // 設計書の状況 6 つのうち「送っている間に数を読み直した」は、follow-count-matrix.test.ts が流す（ここの値にしない）。A→B→A・同じ画面のまま別の人がログインは設計書の表にない
  状況: { head: ['この画面にいる同じ人', '離れた', '人が変わった', 'ログアウトを押した窓', '別のユーザーの画面へ移った', '送っている間に数を読み直した'], map: [0, 1, 4, 2, 3, -1, -1] },
  対象: { head: ['普通の相手', '自分自身', '別のタブで先に', '相手が消えた'], map: [0, 1, 2, 3] },
}

const PLAY = ['here', 'left', 'moved', 'changed', 'window', 'back']
const ALL_TARGETS = ['normal', 'self', 'othertab', 'gone']
const NON_SELF = ['normal', 'othertab', 'gone']

const ROWS: Row[] = [
  {
    name: 'ありえない：同じ画面のまま別の人がログイン',
    m: { 状況: ['login'] },
    impossible:
      '製品にない道：ログインはログイン画面（別のルート）で行うので、部品が外れる＝「離れた」。同じ画面のままログインする道はない（時点：送っている間でも返事のあとでも、同じ画面のままではログインできない）（確かめ：「ログインなしで押すと、要求を送らずログイン画面へ移る」）',
  },
  {
    name: 'ありえない：外すの 429',
    m: { 状況: PLAY, 出来事: ['delete'], 結果: ['429'] },
    impossible:
      '返らない：外す道は上限で断らない（api-design-stage3.md の 7 節。偽のサーバーの changeFollow の DELETE もいつも 204 か 404・400＝fakeApi-follow.test.ts）（時点：外すの返事は、届く時点の状況によらず、上限で断る形にならない）',
    never: { road: 'DELETE /api/users/{id}/follow', status: [429] },
  },
  {
    name: 'ありえない：付けるの 400（自分自身でない相手）',
    m: { 状況: PLAY, 出来事: ['put'], 結果: ['400'], 対象: NON_SELF },
    impossible:
      '返らない：自分自身の 400 は、相手が自分自身のときだけ返る。自分自身でない相手には返らない（時点：相手が自分自身かは押した時点で決まり、返事が届く時点の状況には関わらない）',
    never: { road: 'PUT /api/users/{id}/follow', status: [400], when: '相手が自分自身でない', real: '相手が自分自身でない' },
  },
  {
    name: 'ありえない：外すの 400（自分自身でない相手）',
    m: { 状況: PLAY, 出来事: ['delete'], 結果: ['400'], 対象: NON_SELF },
    impossible:
      '返らない：自分自身の 400 は、外す道（DELETE）でも相手が自分自身のときだけ返る。自分自身でない相手には返らない（時点：相手が自分自身かは押した時点で決まり、返事が届く時点の状況には関わらない）',
    never: { road: 'DELETE /api/users/{id}/follow', status: [400], when: '相手が自分自身でない', real: '相手が自分自身でない' },
  },
  // 流すマス：出来事 × 結果ごとに 1 行（400 は自分自身だけ。ほかの結果は 4 つの対象すべて）。外すの 429 は上の行で除く
  ...AXES.出来事.flatMap((e) =>
    AXES.結果.filter((r) => !(e === 'delete' && r === '429')).map(
      (r): Row => ({ name: `${e === 'put' ? '付ける' : '外す'}×${r}`, m: { 状況: PLAY, 出来事: [e], 結果: [r], 対象: r === '400' ? ['self'] : ALL_TARGETS } }),
    ),
  ),
]
const label = (c: Cell) => `${c.出来事}×${c.結果}×${c.状況}×${c.対象}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況'], untimed: ['出来事', '結果', '対象'] }) // 状況＝付け外しの返事が届く時点の状況
const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const realCells = cells.filter((c) => !impossible.has(label(c)))

/** 結果が分からない 6 通り（cooksScenes.ts の UNCERTAIN_KINDS と同じ。止めた返事に、決めた返事を返す形で作る） */
const UNSURE_KINDS = ['通信切れ（届いていない）', '返事だけ消えた（サーバーには保存済み）', '500', '2xx なのに読めない返事（HTML）', 'JSON でも code もない 4xx（HTML の 403）', 'code のない JSON の 4xx（detail だけ）']
const runs = realCells.flatMap((c) =>
  c.結果 === 'unsure' ? UNSURE_KINDS.map((k, i) => ({ name: `${label(c)}（${k}）`, c, kind: i })) : [{ name: label(c), c, kind: -1 }],
)

// 「返らない」の主張は、フォローの道が本物の一覧（backend/testdata/road_statuses.json）にまだ載っていないので、偽のサーバーで実際に送って確かめる
// （偽のサーバーは fakeApi-follow.test.ts が、本物の backend/follow.go と同じ判定の順であることを設計書と突き合わせている）
async function twoUsers() {
  const api = createFakeApi()
  const a = api.seedUser()
  const b = api.seedUser()
  return { api, a, b, token: await fakeLogin(api, a) }
}
describeNeverProofs('フォローの全マスの表', ROWS, {
  'ありえない：外すの 429': async () => {
    const api = createFakeApi()
    const a = api.seedUser()
    const people = Array.from({ length: FOLLOW_LIMIT + 1 }, () => api.seedUser())
    for (const p of people.slice(0, FOLLOW_LIMIT)) api.seedFollow(a, p) // ちょうど上限
    const token = await fakeLogin(api, a)
    return [await send(api, 'DELETE', `/api/users/${people[FOLLOW_LIMIT].id}/follow`, { token }), await send(api, 'DELETE', `/api/users/${people[0].id}/follow`, { token })]
  },
  'ありえない：付けるの 400（自分自身でない相手）': async () => {
    const { api, b, token } = await twoUsers()
    return [await send(api, 'PUT', `/api/users/${b.id}/follow`, { token }), await send(api, 'PUT', `/api/users/${b.id}/follow`, { token }), await send(api, 'PUT', '/api/users/99999/follow', { token })]
  },
  'ありえない：外すの 400（自分自身でない相手）': async () => {
    const { api, b, token } = await twoUsers()
    return [await send(api, 'DELETE', `/api/users/${b.id}/follow`, { token }), await send(api, 'DELETE', '/api/users/99999/follow', { token })]
  },
})

describe('フォローの全マスの表：軸と行', () => {
  it('設計書の軸の表（5 つの軸）と、ここの軸の値が、設計書の値の番号どおりに同じ。設計書にだけある・ここにだけある値は決めた一覧のとおり', () => {
    const axes = matrixAxesAfter(sec3, 'フォローの全マスの表')
    expect(Object.keys(axes), '軸の名前と並び').toEqual([...Object.keys(AXES), '出来事の並び'])
    for (const axis of Object.keys(AXES) as (keyof typeof AXES)[]) {
      const d = DOC_AXES[axis]
      expect(axes[axis], `軸「${axis}」の設計書の値の数`).toHaveLength(d.head.length)
      d.head.forEach((h, i) => expect(axes[axis][i].startsWith(h), `設計書の「${axis}」の ${i + 1} つ目「${axes[axis][i]}」は「${h}」で始まる`).toBe(true))
      expect(d.map, `軸「${axis}」の対応表の長さ`).toHaveLength(AXES[axis].length)
    }
    // 設計書にあって、この表の値にしないもの：「送っている間に数を読み直した」（follow-count-matrix.test.ts が流す）
    const unused = DOC_AXES.状況.head.filter((_h, i) => !DOC_AXES.状況.map.includes(i))
    expect(unused).toEqual(['送っている間に数を読み直した'])
    // この表にあって、設計書の表にないもの：A→B→A（1 節「送っている間に離れて戻る」と同じ部品の決まり）・同じ画面のまま別の人がログイン（製品にない道）
    expect(AXES.状況.filter((_v, i) => DOC_AXES.状況.map[i] === -1)).toEqual(['back', 'login'])
    // 設計書の「出来事の並び」は数の読み直しの並び（orderMatrix の並び 1 つ）。ここの表は持たない
    expect(axes.出来事の並び[0]).toContain('数の読み直し')
  })

  it('392 マス。どのマスもちょうど 1 行に当たる。ありえない 116・確かめる 276・実行 516 回（ちょうど）', () => {
    expect(cells).toHaveLength(2 * 7 * 7 * 4)
    expect(result.unmatched.map(label), '表にないマス').toEqual([])
    expect(result.multi.map((m) => label(m.cell)), '2 行に当たるマス').toEqual([])
    expect(result.unusedRows, '使われない行').toEqual([])
    // ありえない：login 2×7×4＝56 ＋ 外す×429 6×4＝24 ＋ 400×自分自身でない（付ける・外す）2×6×3＝36 ＝ 116
    expect(result.byRow.get('ありえない：同じ画面のまま別の人がログイン')).toHaveLength(56)
    expect(result.byRow.get('ありえない：外すの 429')).toHaveLength(24)
    expect(result.byRow.get('ありえない：付けるの 400（自分自身でない相手）')).toHaveLength(18)
    expect(result.byRow.get('ありえない：外すの 400（自分自身でない相手）')).toHaveLength(18)
    expect(impossible.size).toBe(116)
    expect(realCells).toHaveLength(276)
    // 結果が分からないのマスは 2 出来事 × 6 状況 × 4 対象 ＝ 48 マスで、それぞれ 6 通り：276 − 48 ＋ 288 ＝ 516
    expect(realCells.filter((c) => c.結果 === 'unsure')).toHaveLength(48)
    expect(runs).toHaveLength(516)
  })
})

/** 結果が分からない 6 通りの返事を、止めた要求に返す。kind 1 は、サーバーには保存済みで返事だけ消えた形 */
function answerUnsure(gate: Gate, kind: number, saveToServer: () => void) {
  if (kind === 0) gate.fail()
  else if (kind === 1) {
    saveToServer()
    gate.fail()
  } else if (kind === 2) gate.respond(500, { code: 'internal', detail: '調子が悪いようです' })
  else if (kind === 3) gate.respondRaw(200, '<html><body><h1>ログインしてください</h1></body></html>', 'text/html; charset=utf-8')
  else if (kind === 4) gate.respondRaw(403, '<html><body>forbidden</body></html>', 'text/html; charset=utf-8')
  else gate.respondRaw(404, '{"detail":"x"}')
}

async function assertCell(c: Cell, kind: number) {
  const putting = c.出来事 === 'put'
  const startedOn = !putting
  const w = await openFollow({ init: putting ? 'off' : 'on', others: 2, thirdHas: !putting })
  const { api, ctx, me, t, t2, third } = w
  const removed = c.対象 === 'gone' || c.結果 === '404' // 押す前に、相手が消えている（404 のマス・相手が消えたマス）
  const initialCount = followersOf(api.followersOf(t))
  expect(isFollowPressed(ctx), '前提：最初の状態').toBe(startedOn)
  expect(followersText(ctx, t), '前提：開いたときの数').toBe(initialCount)

  // 対象の準備
  if (c.対象 === 'othertab') {
    if (putting) api.seedFollow(me, t) // 別のタブで先にフォローしていた
    else api.removeFollowBehindTheScenes(me, t) // 別のタブで先に外していた
  }
  if (removed) api.removeUserBehindTheScenes(t)
  if (c.結果 === '401n') api.revokeAllSessions()

  const gate = api.hold(isFollowChange())
  // 自分自身：古い画面の 400。送り直した要求（401 のあと）も 400 になる（止めた最初の要求は gate が受ける）
  if (c.対象 === 'self') api.replyError(isFollowChange(), 400, 'invalid', FOLLOW_SELF_DETAIL, undefined, { times: 10 })
  api.clearCalls()
  click(needFollowBtn(ctx))
  await settle(4)
  expect(gate.pending, '要求が本当に止まっている').toBe(1)
  expect(gate.requests[0].method).toBe(putting ? 'PUT' : 'DELETE')
  expect(gate.requests[0].path).toBe(`/api/users/${t.id}/follow`)
  expect(isFollowPressed(ctx), '押した瞬間に次の状態').toBe(putting)
  expect(isDisabled(needFollowBtn(ctx)), '送っている間は押せない').toBe(true)
  expect(followersText(ctx, t), '押しただけでは数を足し引きしない').toBe(initialCount)

  // 状況
  let logoutGate: Gate | null = null
  if (c.状況 === 'left') {
    await ctx.router.push('/')
    await settle(6)
  } else if (c.状況 === 'moved' || c.状況 === 'back') {
    await ctx.router.push(userUrl(t2))
    await settle(6)
  } else if (c.状況 === 'changed') {
    await switchUser(ctx, third, userUrl(t))
    await settle(6)
  } else if (c.状況 === 'window') {
    logoutGate = api.hold('POST /api/auth/logout')
    await ctx.openMenu()
    click(ctx.get('ログアウト'))
    await settle(6)
    expect(logoutGate.pending, '前提：ログアウトの通信が止まっている（窓の中）').toBe(1)
  }
  if (c.状況 === 'back') {
    await ctx.router.push(userUrl(t))
    await settle(6)
    // 相手が消えた・401（取り直せない）の戻った画面は、読み込みの 404・札切れで、送っている最中の画面ではない
    if (c.結果 !== '401n' && !removed) expect(isDisabled(needFollowBtn(ctx)), '戻った画面も、送っている間は押せない').toBe(true)
  }

  // 返事を返す。204 は、サーバーが処理する形（普通・別のタブ）か、決めた 204（自分自身・相手が消えた・人が変わった＝札が無効なので処理できない）
  const natural204 = (c.対象 === 'normal' || c.対象 === 'othertab') && c.状況 !== 'changed'
  const saveToServer = () => {
    if (removed) return
    if (putting) api.seedFollow(me, t)
    else api.removeFollowBehindTheScenes(me, t)
  }
  switch (c.結果) {
    case '204':
      if (natural204) gate.release()
      else gate.respond(204)
      break
    case 'unsure':
      answerUnsure(gate, kind, saveToServer)
      break
    case '400':
      gate.respond(400, { code: 'invalid', detail: FOLLOW_SELF_DETAIL })
      break
    case '404':
      gate.respond(404, { code: 'not_found', detail: MSG.notFound })
      break
    case '401r':
    case '401n':
      gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
      break
    case '429':
      gate.respond(429, { code: 'collection_limit', detail: FOLLOW_LIMIT_DETAIL })
      break
  }
  await settle(10)

  // 最後の結果（401 のあと取り直せるときは、送り直した要求の結果。自分自身は 400・相手が消えていれば 404・ほかは 204）
  const eff = c.結果 === '401r' ? (c.対象 === 'self' ? '400' : removed ? '404' : '204') : c.結果
  const sent = followRequestsOf(api)
  const wantRequests = c.結果 === '401r' && c.状況 !== 'window' && c.状況 !== 'changed' ? 2 : 1
  const want = (m: string[]) => expect(shownFollowMessages(ctx, w), '出ている一言').toEqual(m)

  if (c.状況 === 'changed') {
    expect(sent, '新しい人の札で送り直さない').toBe(1)
    expect(alertText(ctx), '前の人の帯を出さない').toBe('')
    if (removed) {
      expect(showsGone(ctx), '相手が消えていれば、新しい人の画面も「見つかりません」').toBe(true)
      want([])
      return
    }
    expect(api.isFollowing(third, t), '新しい人のフォローは変わらない').toBe(!putting)
    want([])
    expect(isFollowPressed(ctx), '新しい人の状態のまま').toBe(!putting)
    return
  }
  if (c.状況 === 'window') {
    // ログアウトを押した窓：何も出さず・ログイン画面へ動かさず・送り直さない（新しい人の札がない）。数は札なしで読むので、204 なら入れる
    expect(sent, '窓の中では送り直さない').toBe(1)
    expect(ctx.pathname(), 'ログイン画面へ動かさない').toBe(userUrl(t))
    expect(alertText(ctx)).toBe('')
    want([])
    if (removed) expect(showsGone(ctx)).toBe(true)
    else {
      expect(isFollowPressed(ctx), 'ログインなしは押していない').toBe(false)
      if (eff === '204') expect(followersText(ctx, t), '数は札なしで読み直して入れる').toBe(followersOf(api.followersOf(t)))
    }
    logoutGate!.releaseAll()
    await settle(8)
    expect(alertText(ctx), 'ログアウトが終わっても、何も出さない').toBe('')
    expect(ctx.pathname()).toBe(userUrl(t))
    return
  }
  if (c.状況 === 'left' || c.状況 === 'moved') {
    expect(ctx.pathname()).toBe(c.状況 === 'left' ? '/' : userUrl(t2))
    if (c.状況 === 'moved') {
      expect(isFollowPressed(ctx), '移った先のボタンは、移った先のユーザーの状態（押していない）').toBe(false)
      expect(api.isFollowing(me, t2), '移った先は付かない').toBe(false)
    }
    const names = t.displayName
    // 400（自分自身）・429 は detail をそのまま出す（♡ の 429 と同じ形に、400 も合わせる＝決めたこと）
    const msg =
      c.結果 === 'unsure' ? [followLeftMessage('unsure', names)] : eff === '404' ? [followLeftMessage('gone', names)] : eff === '429' ? [FOLLOW_LIMIT_DETAIL] : eff === '400' ? [FOLLOW_SELF_DETAIL] : []
    want(msg)
    expect(sent).toBe(wantRequests)
    expect(api.callsTo(isUserGet(t.id)), '離れたあとは、前のユーザーの数を読み直さない').toHaveLength(0)
    if (!removed && natural204 && c.結果 === '204') expect(api.isFollowing(me, t)).toBe(putting)
    return
  }
  if (c.状況 === 'back') {
    expect(ctx.pathname()).toBe(userUrl(t))
    expect(sent, '戻った画面から 2 本目を送らない').toBe(wantRequests)
    if (removed) {
      expect(showsGone(ctx), '相手が消えていれば、戻った画面は「見つかりません」').toBe(true)
      return
    }
    if (c.結果 === '401n') {
      expect(isFollowPressed(ctx), 'ログアウトの状態の画面は「押していない」').toBe(false)
      want([])
      return
    }
    // 戻った画面の状態：結果が分かったとき（204）は結果に、分からない・失敗のときは戻った詳細の中身（送る前のサーバー。別のタブで先に変えていれば、その状態）のまま
    const loadedOn = c.対象 === 'othertab' ? putting : startedOn
    expect(isFollowPressed(ctx), `戻った画面の状態（${c.結果}）`).toBe(eff === '204' ? putting : loadedOn)
    expect(isDisabled(needFollowBtn(ctx)), '返事のあとは押せる').toBe(false)
    if (eff === '204') expect(followersText(ctx, t), '結果のあとの数（読み直した数）').toBe(followersOf(api.followersOf(t)))
    return
  }
  // ここから：この画面にいる同じ人
  if (c.結果 === '401n') {
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じ /users/:id').toBe(userUrl(t))
    expect(sent).toBe(1)
    return
  }
  expect(ctx.pathname()).toBe(userUrl(t))
  expect(sent).toBe(wantRequests)
  if (eff === '404' || (removed && eff === '204')) {
    // 相手がいない（404）：画面を「このユーザーは見つかりません」に替える（F9。数とボタンは消す）。決めた 204 のあと相手が消えていれば、読み直しの 404 で同じ
    expect(showsGone(ctx)).toBe(true)
    expect(followBtn(ctx), 'ボタンは消す').toBeNull()
    expect(followersText(ctx, t), '数は消す').toBeNull()
    expect(ctx.has(UNSURE_WORD)).toBe(false)
    return
  }
  const btn = needFollowBtn(ctx)
  switch (eff) {
    case '204':
      expect(isFollowPressed(ctx), '204 で確定').toBe(putting)
      expect(isDisabled(btn)).toBe(false)
      expect(alertText(ctx)).toBe('')
      want([])
      expect(followersText(ctx, t), '204 のあと、読み直した数（ほかの人の分も入る）').toBe(followersOf(api.followersOf(t)))
      expect(api.callsTo(isUserGet(t.id)), '読み直しはちょうど 1 回').toHaveLength(1)
      expect(api.callsTo(isUserGet(t.id))[0].headers['authorization'], '読み直しは札なし').toBeUndefined()
      expect(countNoteShown(ctx)).toBe(false)
      break
    case 'unsure':
      expect(isFollowPressed(ctx), '押す前の状態に戻す').toBe(startedOn)
      expect(isDisabled(btn)).toBe(false)
      want([followUnsure(putting)])
      expect(alertText(ctx)).not.toContain('できませんでした')
      expect(followersText(ctx, t), '数は変えない').toBe(initialCount)
      break
    case '400':
    case '429':
      expect(isFollowPressed(ctx), '押す前の状態に戻す').toBe(startedOn)
      expect(isDisabled(btn)).toBe(false)
      expect(alertText(ctx)).toContain(squash(eff === '400' ? FOLLOW_SELF_DETAIL : FOLLOW_LIMIT_DETAIL))
      expect(alertText(ctx), '「分かりません」を付けない').not.toContain(UNSURE_WORD)
      expect(followersText(ctx, t), '数は変えない').toBe(initialCount)
      break
  }
}
const followRequestsOf = (api: FakeApi) => api.followCalls().length

describe('フォローの全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(runs.map((r) => [r.name, r] as const))('%s', async (_name, r) => {
    await assertCell(r.c, r.kind)
  })
})

describe('フォローの全マスの表：マスの外の確かめ（除いたマスの対・上限）', () => {
  it('ログインなしで押すと、要求を送らずログイン画面へ移る（戻る先は同じ /users/:id）。ログインしたあとに自動ではフォローしない', async () => {
    const w = await openFollow({ init: 'off', others: 1, as: 'anon' })
    w.api.clearCalls()
    click(needFollowBtn(w.ctx))
    await settle(6)
    expect(w.ctx.pathname()).toBe('/login')
    expect(w.ctx.query().redirect).toBe(userUrl(w.t))
    expect(w.api.followCalls(), '要求を送らない').toHaveLength(0)
  })

  it('429 のあとも外すは押せる（500 人に当たっていても、押している相手を外せる。外すは上限で断らない）', async () => {
    const w = await openFollow({ init: 'on', others: 1 })
    // 500 人をフォローしている状態を作る（t をふくむ）
    for (let i = 0; i < FOLLOW_LIMIT - 1; i++) w.api.seedFollow(w.me, w.api.seedUser())
    expect(w.api.followingOf(w.me)).toBe(FOLLOW_LIMIT)
    click(needFollowBtn(w.ctx))
    await settle(8)
    expect(isFollowPressed(w.ctx), '外せた').toBe(false)
    expect(w.api.isFollowing(w.me, w.t)).toBe(false)
    expect(alertText(w.ctx)).toBe('')
  })

  it('500 人に当たっているとき、付けると 429 の detail を帯に出して押す前の状態に戻す（本物の偽のサーバーの 429 で通す）', async () => {
    const w = await openFollow({ init: 'off', others: 1 })
    for (let i = 0; i < FOLLOW_LIMIT; i++) w.api.seedFollow(w.me, w.api.seedUser())
    click(needFollowBtn(w.ctx))
    await settle(8)
    expect(isFollowPressed(w.ctx)).toBe(false)
    expect(alertText(w.ctx)).toContain(squash(FOLLOW_LIMIT_DETAIL))
    expect(w.api.isFollowing(w.me, w.t)).toBe(false)
  })
})
