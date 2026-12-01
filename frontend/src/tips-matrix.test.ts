// 第 3 段階 3-2 の PR ③（画面）：全マスの表 3 つ（「なるほど」・「消す」・読み進め）。
// 決まりの本体は docs/screen-design-stage3.md の 2.1 節の 3 つの全マスの表と、「読み直しの返事と、なるほど・消すの成功の順番」「失敗の扱い」「コツを消す」「読み進め」。
// CLAUDE.md の 4 節の 8（状態を持つ作りは、最初に全マスの表を作り、設計書と 1 マスずつ突き合わせ、表にないマスが落ちるテストにする）。
// 雛形：cooks-matrix.test.ts・cooks-exec-matrix.test.ts。
// 作り（3 つの表とも同じ。マスの数・ありえないマスの数は、各表の describe の toBe がちょうどで縛る。ここには書かない）：
//  1. 軸の直積を自動で作り、設計書の表（題ごとに matrixAxesAfter で読む）の軸と、1 つずつ突き合わせる（expectAxesMatch。設計書に値が増えたら落ちる）。
//  2. 各マスを、行の表のちょうど 1 行に当てる（どの行にも当たらない・2 行に当たる・どのマスにも当たらない行があれば落ちる。matrixRows.ts）。
//  3. 「ありえない」の行は理由つき（黙って除かない）。ありえないマスは、実行しない。
//  4. ありえなくないマスを、1 つずつ画面で実行して確かめる（assertCell・assertDel・assertRead）。
// 経緯：2026-11-23 の最初のレビュー（必須 2）で状況「読み直した」と、消す・読み進めの表を足した。再レビュー（必須 1・作りの見直し・推奨 1）で、
// 順番の軸（読み直しの返事が、なるほど・消すの返事の前か・あとか）と、状況「読み直しが失敗した」、読み方「続きの失敗のあとの先頭から」を足した。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mountAt, settle, click, isDisabled } from './testing/harness'
import { isThanksAny, isTipsGet, isTipDelete, json, MSG, type FakeRequest } from './testing/fakeApi'
import { alertText, switchUser, CK } from './testing/cooksScenes'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { describeNeverProofs, fakeLogin, send } from './testing/neverProofs'
import {
  tipsWorld, needSection, needRow, needThanksBtn, thanksBtn, deleteBtn, isPressed, thanksCountOf, rowIds, rowText, tipRow, sectionText, urlOf, expectRowMatchesServer,
} from './testing/tipsScenes'
import {
  thanksUnsure, nextThanksCount, TIP_ROW_GONE, TIPS_RECIPE_GONE, thanksLeftMessage, TIP_DELETED, TIP_ALREADY_GONE, TIP_DELETE_UNSURE, deleteLeftMessage,
  TIPS_MORE_FAIL, TIPS_LOAD_FAIL, TIPS_RETRY,
} from './tipText'
import type { Ctx } from './testing/harness'

/** 一覧の下の「先頭から読み直す」を押す（状況「読み直した」） */
const pressReload = (ctx: Ctx) => {
  const b = ctx.container.querySelector<HTMLElement>('[data-testid="tips-reload"]')
  if (!b) throw new Error('「先頭から読み直す」（data-testid="tips-reload"）が出ていない')
  click(b)
}
/** 先頭からの一覧の GET（目印なし） */
const isHead = (r: FakeRequest) => isTipsGet(r) && r.query.before === undefined
/**
 * なるほど・消すのマスが「成功が確定する」マスか（設計書の 2.1 節「読み直しの返事と、なるほど・消すの成功の順番」：
 * なるほどの 204・401 の取り直しのあとの 204・コツだけ消えていた 404、消すの 204・404・401 の取り直しのあとの 204）
 */
function successish(c: Cell): boolean {
  if ('出来事' in c) return (c.対象 === 'other' && (c.結果 === '204' || c.結果 === '401r')) || (c.対象 === 'gone' && (c.結果 === '404tip' || c.結果 === '401r'))
  return c.結果 === '204' || c.結果 === '404' || c.結果 === '401r'
}
/**
 * 送っている間に「先頭から読み直す」を押す（状況「読み直した」「読み直しが失敗した」）。
 * 順番「前」：読み直しの返事（成功か通信切れ）を、ここで届けきる。順番「あと」：読み直しの GET を止めておき、なるほど・消すの返事のあとに届ける
 * （返すのは、押した時点のサーバーの中身＝成功より古い中身。成功でないマスは、そのまま通す）。戻り値は「あとで届ける」関数
 */
async function startReread(
  w: ReturnType<typeof tipsWorld>,
  ctx: Ctx,
  kind: 'ok' | 'fail',
  order: 'before' | 'after',
  success: boolean,
  /** 古い返事に使う中身（裏で消す前の一覧。消えていたコツのマスで、古い返事にも行があるようにする＝推奨 2）。なければ押した時点の中身 */
  staleOverride?: unknown,
): Promise<() => Promise<void>> {
  if (order === 'before') {
    if (kind === 'fail') w.api.networkDown(isHead)
    pressReload(ctx)
    await settle(6)
    if (kind === 'fail') expect(sectionText(ctx), '前提：読み直しが失敗した').toContain(TIPS_LOAD_FAIL)
    return async () => {}
  }
  const g = w.api.hold(isHead)
  pressReload(ctx)
  await settle(4)
  expect(g.pending, '読み直しの要求が本当に止まっている').toBe(1)
  // 押した時点の中身（ログインなしで読んだもの。成功より古い）。成功のマスでは、これを古い返事として返す
  const stale = staleOverride ?? (await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json())
  return async () => {
    if (kind === 'fail') g.fail()
    else if (success) g.respond(200, stale)
    else g.release()
    await settle(10)
  }
}
const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec21 = sectionOf(doc, '## 2.1 ')

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------- 軸（設計書の「軸 | 値」の表と 1 つずつ突き合わせる）
const AXES = {
  出来事: ['put', 'delete'],
  結果: ['204', 'unsure', '404tip', '404recipe', '401r', '401n', '403'],
  状況: ['here', 'left', 'changed', 'reread', 'rfail', 'login'],
  対象: ['other', 'own', 'gone'],
  順番: ['none', 'before', 'after'],
} as const
/** 設計書の値の頭の文字（設計書の値は、この文字で始まる） */
const DOC_HEAD: Record<keyof typeof AXES, readonly string[]> = {
  出来事: ['付ける', '外す'],
  結果: ['204', '結果が分からない', '404（コツがない）', '404（レシピがない）', '401（取り直せる）', '401（取り直せない）', '403'],
  状況: ['この画面にいる同じ人', '離れた', '人が変わった', '読み直した', '読み直しが失敗した', '同じ画面のまま別の人がログイン'],
  対象: ['他人のコツ', '自分のコツ', 'もう消えたコツ'],
  順番: ['読み直しなし', '読み直しの返事が返事の前', '読み直しの返事が返事のあと'],
}
/** 読み直さない状況・読み直す状況（順番の軸の組み合わせに使う。なるほど・消すの表で同じ） */
const PLAIN = ['here', 'left', 'changed']
const REREADS = ['reread', 'rfail']
/**
 * 順番の軸の組み合わせを、行ごとに足す（なるほど・消すの表で同じ作り）。もとの行（ありえない行以外）を 2 つの「ある」行と 2 つの「ありえない」行に分ける：
 * 読み直さない状況 × 読み直しなし・読み直す状況 × 前／あと がある。読み直さない状況 × 前／あと・読み直す状況 × 読み直しなし はありえない（理由つき）
 */
function withOrder(rows: Row[]): Row[] {
  const mapped = rows.flatMap((r) =>
    r.impossible
      ? // もとからありえない行は、製品にある状況（下の「同じ画面のまま別の人がログイン」以外）だけに当てる（その状況は 1 行でまとめて除く）
        [{ ...r, m: { ...r.m, 状況: [...PLAIN, ...REREADS] } }]
      : [
          { name: `${r.name}×読み直しなし`, m: { ...r.m, 状況: PLAIN, 順番: ['none'] } },
          { name: `${r.name}×読み直した`, m: { ...r.m, 状況: REREADS, 順番: ['before', 'after'] } },
          { name: `ありえない：${r.name}×読み直さないのに順番`, m: { ...r.m, 状況: PLAIN, 順番: ['before', 'after'] }, impossible: '定義上ない：読み直していない状況には、読み直しの返事がないので、前・あとの順番がない（時点：状況は、送ってから返事が届くまでの間に起きたこと。その間に読み直していなければ、比べる返事がない）' },
          { name: `ありえない：${r.name}×読み直したのに順番なし`, m: { ...r.m, 状況: REREADS, 順番: ['none'] }, impossible: '定義上ない：読み直した状況には、読み直しの返事が必ずあり、なるほど・消すの返事の前か・あとかのどちらか（時点：順番は、送っている間に出した読み直しの返事が届いた時点と、この返事が届いた時点の前後。読み直しの失敗も返事として数える）' },
        ],
  )
  return [...mapped, LOGIN_IN_PLACE]
}
/**
 * 状況「同じ画面のまま別の人がログイン」：製品にない道（2026-11-23。再レビュー 4 回目の R1。設計書の 2.1 節の「3 つの表の『同じ画面のまま別の人がログイン』」）。
 * 念のための守りは、判定の関数の表（tipsLoadGuard.test.ts）と、tips-thanks.test.ts の手書きの場面で確かめる
 */
const LOGIN_IN_PLACE: Row = {
  name: 'ありえない：同じ画面のまま別の人がログイン',
  m: { 状況: ['login'] },
  impossible:
    '製品にない道：同じ画面のままログインする道がない（ログインはログイン画面＝別のルートへ移って行うので部品が外れる＝離れた。別のタブとの同期もない）。判定の関数と tips-thanks.test.ts の手書きの場面で、念のための守りとして確かめる（時点：送っている間でも返事のあとでも、同じ画面のままではログインできない）（確かめ：「SC87：ログインなし・札切れ（401）」・「別の人なら、引き継がずログイン画面へ」）',
}

// ---------------------------------------------------------------- 行の表（どのマスも、ちょうど 1 行に当たる）
const NOT_OWN = ['other', 'gone']
const ROWS: Row[] = withOrder([
  // ありえない（理由つき。ありえないマスは実行しない）
  { name: 'ありえない：自分のコツ', m: { 対象: ['own'] }, impossible: '押せない：自分のコツには「なるほど」を押せるボタンがない（設計書の表の注：ありえない）。403 の守りは、対象「他人のコツ」×結果 403 で確かめる（時点：自分のコツかどうかは、コツを書いた人で決まり、時点によらない）（確かめ：「SC88：自分のコツ・人が変わる・403」）' },
  // 「返らない」の主張は道ごと（付ける PUT・外す DELETE）に書く。コツの道は本物の一覧にないので、偽のサーバーで流して確かめる（下の describeNeverProofs）
  ...(['put', 'delete'] as const).flatMap((ev): Row[] => [
    {
      name: `ありえない：生きているコツへの 404（${ev}）`,
      m: { 出来事: [ev], 対象: ['other'], 結果: ['404tip', '404recipe'] },
      impossible: '返らない：コツが生きていれば、サーバーは 404 を返さない（コツの確認と付け外しは 1 つのトランザクション。api-design-stage3.md の 4 節）。消えていれば対象は「もう消えたコツ」（時点：対象は、サーバーがこの要求を読んだ時点のコツの状態）',
      never: { road: `${ev === 'put' ? 'PUT' : 'DELETE'} /api/tips/{id}/thanks`, status: [404], when: '他人のコツが生きている', realTest: 'TestNever_ThanksStatuses' },
    },
    {
      name: `ありえない：消えたコツへの 204・403（${ev}）`,
      m: { 出来事: [ev], 対象: ['gone'], 結果: ['204', '403'] },
      impossible: '返らない：コツがなければ、付けるも外すも 404（自分のコツへの DELETE の 204 は、コツがあるとき）。403 は自分のコツがあるときだけ（時点：対象は、サーバーがこの要求を読んだ時点のコツの状態）',
      never: { road: `${ev === 'put' ? 'PUT' : 'DELETE'} /api/tips/{id}/thanks`, status: [204, 403], when: 'コツが消えた', realTest: 'TestNever_ThanksStatuses' },
    },
  ]),
  {
    name: 'ありえない：外すの 403',
    m: { 出来事: ['delete'], 対象: ['other'], 結果: ['403'] },
    impossible: '返らない：自分のコツへの DELETE は 204 で何も起きない（api-design-stage3.md の 4 節）。サーバーは外すときに 403 を返さない（時点：対象は、サーバーがこの要求を読んだ時点のコツの状態）',
    never: { road: 'DELETE /api/tips/{id}/thanks', status: [403] },
  },
  // 他人のコツ
  { name: '他人×204', m: { 対象: ['other'], 結果: ['204'] } },
  { name: '他人×結果が分からない', m: { 対象: ['other'], 結果: ['unsure'] } },
  { name: '他人×401（取り直せる）', m: { 対象: ['other'], 結果: ['401r'] } },
  { name: '他人×401（取り直せない）', m: { 対象: ['other'], 結果: ['401n'] } },
  { name: '他人×403（付けるだけ）', m: { 出来事: ['put'], 対象: ['other'], 結果: ['403'] } },
  // もう消えたコツ
  { name: '消えた×結果が分からない', m: { 対象: ['gone'], 結果: ['unsure'] } },
  { name: '消えた×404（コツがない）', m: { 対象: ['gone'], 結果: ['404tip'] } },
  { name: '消えた×404（レシピがない）', m: { 対象: ['gone'], 結果: ['404recipe'] } },
  { name: '消えた×401（取り直せる）', m: { 対象: ['gone'], 結果: ['401r'] } },
  { name: '消えた×401（取り直せない）', m: { 対象: ['gone'], 結果: ['401n'] } },
])
const label = (c: Cell) => `${c.出来事}×${c.結果}×${c.状況}×${c.対象}×${c.順番}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況', '順番', '対象'], untimed: ['出来事', '結果'] }) // 状況＝送ってから返事までに起きたこと・順番＝読み直しの返事との前後・対象＝サーバーが読んだ時点のコツ
const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const realCells = cells.filter((c) => !impossible.has(label(c)))

// 「返らない」の主張を、偽のサーバー（本物と同じ判定の順。testing/fakeApi.ts の thanks の道）で流して確かめる
async function thanksStatuses(alive: boolean, roads: ('PUT' | 'DELETE')[]): Promise<number[]> {
  const w = tipsWorld()
  const a = w.api.seedTip({ user: w.other, recipe: w.r1, body: '付けていないコツ' })
  const b = w.api.seedTip({ user: w.other, recipe: w.r2, body: '付けてあるコツ', thankedBy: [w.me] })
  if (!alive) {
    // コツを消す（作者が、本物と同じ道で消す）
    const author = await fakeLogin(w.api, w.other)
    for (const t of [a, b]) expect(await send(w.api, 'DELETE', `/api/cooks/${t.cook.id}/tip`, { token: author }), '前提：コツを消した').toBe(204)
  }
  const token = await fakeLogin(w.api, w.me)
  const got: number[] = []
  for (const m of roads) for (const t of [a, b]) got.push(await send(w.api, m, `/api/tips/${t.tipId}/thanks`, { token }))
  return got
}
describeNeverProofs('なるほどの全マスの表', ROWS, {
  'ありえない：生きているコツへの 404（put）': () => thanksStatuses(true, ['PUT']),
  'ありえない：生きているコツへの 404（delete）': () => thanksStatuses(true, ['DELETE']),
  'ありえない：消えたコツへの 204・403（put）': () => thanksStatuses(false, ['PUT']),
  'ありえない：消えたコツへの 204・403（delete）': () => thanksStatuses(false, ['DELETE']),
  // 外すの 403：他人のコツ（付けていない・付けてある）と、自分のコツへの DELETE
  'ありえない：外すの 403': async () => {
    const w = tipsWorld()
    const mine = w.api.seedTip({ user: w.me, recipe: w.r2, body: '自分のコツ' })
    const got = await thanksStatuses(true, ['DELETE'])
    got.push(await send(w.api, 'DELETE', `/api/tips/${mine.tipId}/thanks`, { token: await fakeLogin(w.api, w.me) }))
    return got
  },
})

describe('全マスの表：軸と行（検査の部品と表そのものの確かめ）', () => {
  it('設計書の軸の表（5 つの軸）と、ここの軸の値が、1 つずつ同じ（値が増える・減る・並びがちがうと落ちる）', () => {
    expectAxesMatch(matrixAxesAfter(sec21, '「なるほど」の全マスの表'), AXES, DOC_HEAD)
  })
  it('軸の直積は 出来事 × 結果 × 状況 × 対象 × 順番 のマス。どのマスも、ちょうど 1 行に当たる。どのマスにも当たらない行はない', () => {
    expect(cells).toHaveLength(2 * 7 * 6 * 3 * 3)
    expect(cells).toHaveLength(756)
    expect(result.unmatched.map(label), '表にないマス').toEqual([])
    expect(result.multi.map((m) => `${label(m.cell)}：${m.rows.join('・')}`), '2 行に当たるマス').toEqual([])
    expect(result.unusedRows, '使われない行').toEqual([])
  })
  it('ありえないマスと実際に確かめるマスの数（ちょうど）。ありえない行には、どれも理由がある（空でない）', () => {
    // 確かめるマス＝ある組み合わせ（出来事・結果・対象）×（読み直さない状況 × 読み直しなし ＋ 読み直す状況 × 前・あと）
    expect(impossible.size).toBe(623)
    expect(realCells).toHaveLength(133)
    for (const r of ROWS.filter((x) => x.name.startsWith('ありえない'))) {
      expect(r.impossible?.trim().length ?? 0, `${r.name} の理由`).toBeGreaterThan(10)
    }
    // 対：ありえない行以外の行は、理由を持たない（確かめる行に「ありえない」が混ざらない）
    expect(ROWS.filter((r) => !r.name.startsWith('ありえない') && r.impossible)).toEqual([])
  })
  it('確かめるマスは、出来事・状況の全部の値に当たる（どの出来事・状況も空振りでない）', () => {
    // 状況「同じ画面のまま別の人がログイン」は、製品にない道なので確かめるマスがない（ちょうど 0。ほかの値は 1 つ以上）
    for (const axis of ['出来事', '状況', '順番'] as const)
      for (const v of AXES[axis]) {
        const n = realCells.filter((c) => c[axis] === v).length
        if (v === 'login') expect(n, `${axis}=${v}`).toBe(0)
        else expect(n, `${axis}=${v}`).toBeGreaterThan(0)
      }
    // 確かめるマスの対象は「他人のコツ」「もう消えたコツ」だけ（自分のコツは全部ありえない）
    expect(new Set(realCells.map((c) => c.対象))).toEqual(new Set(NOT_OWN))
    expect(realCells.filter((c) => c.出来事 === 'put')).toHaveLength(70)
    expect(realCells.filter((c) => c.出来事 === 'delete')).toHaveLength(63)
  })
})

/** 設計書の表の軸（名前・並び・値の数・各値の頭の文字）と、テストの軸が、1 つずつ同じか */
function expectAxesMatch(docAxes: Record<string, string[]>, axes: Record<string, readonly string[]>, heads: Record<string, readonly string[]>) {
  expect(Object.keys(docAxes)).toEqual(Object.keys(axes))
  for (const axis of Object.keys(axes)) {
    expect(docAxes[axis], `軸「${axis}」の値の数`).toHaveLength(axes[axis].length)
    expect(heads[axis], `軸「${axis}」の頭の文字の数`).toHaveLength(axes[axis].length)
    docAxes[axis].forEach((v, i) => expect(v.startsWith(heads[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${heads[axis][i]}」で始まる`).toBe(true))
  }
}

// ---------------------------------------------------------------- 1 マスの実行
async function assertCell(c: Cell) {
  const putting = c.出来事 === 'put'
  const w = tipsWorld()
  // 対象のコツ（他人 = other が書いた）。外すときは、見ている人（me）も付けている。third は常に付けている
  const tip = w.api.seedTip({ user: w.other, recipe: w.r1, body: '対象のコツ', thankedBy: putting ? [w.third] : [w.third, w.me] })
  const stay = w.api.seedTip({ user: w.third, recipe: w.r1, body: 'ほかのコツ' }) // 巻き込まれないことの確認
  const r2tip = w.api.seedTip({ user: w.other, recipe: w.r2, body: '別のレシピのコツ' })
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  needSection(ctx)
  needRow(ctx, tip.tipId)
  const before = { pressed: isPressed(ctx, tip.tipId), count: thanksCountOf(ctx, tip.tipId) }
  expect(before.pressed, '前提：外すときは押した状態から').toBe(!putting)

  // 準備（押す前に、サーバーを仕込む）。裏で消す前の一覧を、読み直しの古い返事に使うため控えておく（推奨 2）
  const beforeRemoval = c.対象 === 'gone' ? await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json() : undefined
  if (c.対象 === 'gone' && c.結果 !== '404recipe') w.api.removeTipBehindTheScenes(tip.cook.id)
  if (c.結果 === '404recipe') w.api.removeBehindTheScenes(w.r1.id) // レシピごと消える（コツも消える）
  // 札の仕込み。読み直した（reread）ときは、読み直しの GET が札切れにならないよう、読み直したあとに仕込む（止めた要求の返事は 401 を直接返すので、効くのは取り直しから）
  const prepTokens = () => {
    if (c.結果 === '401r') w.api.expireAccessTokens()
    if (c.結果 === '401n') w.api.revokeAllSessions()
  }
  const rereads = REREADS.includes(c.状況)
  if (!rereads) prepTokens()

  // 押す（要求は止めておく。本当に止まっているかを確かめる）
  const gate = w.api.hold(isThanksAny)
  w.api.clearCalls()
  click(needThanksBtn(ctx, tip.tipId))
  await settle(4)
  expect(gate.pending, '要求が本当に止まっている').toBe(1)
  expect(gate.requests[0].method).toBe(putting ? 'PUT' : 'DELETE')

  // 状況
  /** 読み直しの返事を、なるほどの返事のあとに返す（順番「あと」のときだけ中身がある） */
  let finishReread = async () => {}
  if (c.状況 === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (c.状況 === 'changed') {
    await switchUser(ctx, w.owner, urlOf(w.r1))
    await settle(6)
  } else if (rereads) {
    finishReread = await startReread(w, ctx, c.状況 === 'rfail' ? 'fail' : 'ok', c.順番 as 'before' | 'after', successish(c), beforeRemoval)
    // 送っている間に読み直した（必須 1）：読み直した行も、送っている間は押せず、押した向きで見せる（行が出ているとき）
    if (c.対象 === 'other' && tipRow(ctx, tip.tipId)) {
      expect(isDisabled(needThanksBtn(ctx, tip.tipId)), '読み直した行も、送っている間は押せない').toBe(true)
      expect(isPressed(ctx, tip.tipId), '読み直した行も、押した向きで見せる').toBe(putting)
    }
    if (c.状況 === 'reread' && c.順番 === 'before' && c.対象 === 'gone' && c.結果 !== '404recipe') {
      expect(tipRow(ctx, tip.tipId), '消えていたコツは、読み直した一覧にない').toBeNull()
    }
    prepTokens()
  }
  // 403 の再現：このあとの読み直しの返事だけ、その行を「自分のコツ」にして返す（サーバーが 403 を返した事情）
  if (c.結果 === '403' && (c.状況 === 'here' || rereads))
    w.api.intercept(
      isTipsGet,
      async (_req, next) => {
        const body = await (await next()).clone().json()
        for (const it of body.items) if (it.id === tip.tipId) Object.assign(it, { mine: true, cookId: tip.cook.id })
        return json(200, body)
      },
      { times: 1 },
    )

  // 結果（止めていた要求に、決めた返事を返す）
  const reread = () => w.api.tipsGets().length
  const readsBefore = reread()
  switch (c.結果) {
    case 'unsure':
      gate.fail()
      break
    case '403':
      gate.respond(403, { code: 'forbidden', detail: MSG.forbidden })
      break
    case '401r':
    case '401n':
      gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
      break
    case '204':
      // 人が変わったあとの 204：ログアウトで前の人の札が使えなくなり、そのまま通すと 401 になって成功の経路に入らないので、
      // 成功の返事そのものを返す（消すの表と同じ。再レビュー 3 回目の必須 1）。ほかの状況はサーバーに任せる
      if (c.状況 === 'changed') gate.respond(204)
      else gate.release()
      break
    default:
      gate.release() // 404（コツがない・レシピがない）はサーバーが決める
  }
  await settle(10)
  await finishReread() // 順番「あと」：読み直しの返事が、なるほどの返事よりあとに届く
  const calls = w.api.thanksCalls().length
  const mineHas = w.api.thankedBy(tip.tipId).includes(w.me.id)
  // サーバーの付け外しが、押す前のまま（届いていない・やり直していない）か。消えたコツは、なるほどごと消えているので、付いていない
  const serverUnchanged = c.対象 === 'gone' ? !mineHas : mineHas === before.pressed
  const recipeUrl = `/recipes/${w.r1.id}`

  // ---- 期待（設計書の 2.1 節「失敗の扱い」「人が変わったとき」）
  if (c.状況 === 'changed') {
    // 人が変わったら、返事（成功も失敗も）は、いまの行に混ぜない。前の人の意図を、新しい人の札で送り直さない
    expect(calls, `${label(c)}：新しい人の札で送り直さない`).toBe(1)
    expect(w.api.thankedBy(tip.tipId), '新しい人の名前でなるほどが付かない').not.toContain(w.owner.id)
    expect(alertText(ctx), '前の人の一言を出さない').not.toContain(thanksUnsure(putting))
    expect(ctx.text(), '前の人の「消えました」を出さない').not.toContain(TIP_ROW_GONE)
    if (c.結果 !== '404recipe') {
      // レシピごと消えたマス以外は、新しい人の欄がサーバーの読んだ時点のとおり（付けた人は owner ではない）
      needSection(ctx)
      if (c.対象 === 'other') {
        expect(isPressed(ctx, tip.tipId), '新しい人は付けていない').toBe(false)
        expect(thanksCountOf(ctx, tip.tipId), '数は、新しい人が読んだ時点のまま（前の人の返事を足さない）').toBe(before.count)
      } else {
        expect(tipRow(ctx, tip.tipId), '消えたコツは、新しい人の一覧にない').toBeNull()
      }
    }
    return
  }

  if (c.状況 === 'left') {
    // 離れた画面（r2）には何も混ぜない。離れたあとの一言だけ出す。r2 の行・数は変わらない
    if (c.結果 === '401n') {
      expect(calls, `${label(c)}：取り直せないので、送り直さない`).toBe(1)
      expect(serverUnchanged, 'サーバーは押す前のまま（付けるとき付いていない・外すとき外れていない）').toBe(true)
      return
    }
    expect(rowIds(ctx), '離れた先の一覧は、そのレシピのコツだけ').toEqual([r2tip.tipId])
    expect(isPressed(ctx, r2tip.tipId)).toBe(false)
    expect(thanksCountOf(ctx, r2tip.tipId)).toBe(0)
    expect(needSection(ctx).textContent, '前のレシピの一言を、この欄に混ぜない').not.toContain(thanksUnsure(putting))
    const left = (kind: 'unsure' | 'tipGone' | 'recipeGone') => ctx.has(thanksLeftMessage(kind, putting, '肉じゃが'))
    if (c.結果 === 'unsure') {
      expect(left('unsure'), '離れた画面に一言だけ出す').toBe(true)
      expect(calls).toBe(1)
      expect(serverUnchanged).toBe(true)
    } else if (c.結果 === '404tip' || (c.結果 === '401r' && c.対象 === 'gone')) {
      expect(left('tipGone')).toBe(true)
      expect(calls).toBe(c.結果 === '401r' ? 2 : 1)
    } else if (c.結果 === '404recipe') {
      expect(left('recipeGone')).toBe(true)
      expect(calls).toBe(1)
    } else if (c.結果 === '403') {
      expect(calls, '送り直さない').toBe(1)
      expect(serverUnchanged).toBe(true)
    } else {
      // 204・401（取り直せる）で他人のコツ：やり直して届く（401 は 1 回だけ取り直して送り直すので、要求は 2 回）
      expect(calls).toBe(c.結果 === '401r' ? 2 : 1)
      expect(mineHas, '付けた・外した').toBe(putting)
    }
    return
  }

  // ---- 状況：読み直しが失敗した（rfail）で、欄が「読み込めませんでした」のまま終わるマス（設計書の 2.1 節「なるほど」の表の期待）：
  //      順番「前」、または「あと」でもなるほどが成功していない（分からない）とき。レシピごと消えた・ログイン画面へ・403 の読み直しは、この画面と同じ
  const loadFailStays = c.状況 === 'rfail' && (c.順番 === 'before' || !successish(c)) && !['404recipe', '401n', '403'].includes(c.結果)
  if (loadFailStays) {
    expect(sectionText(ctx), '欄は「読み込めませんでした」のまま').toContain(TIPS_LOAD_FAIL)
    expect(rowIds(ctx), '行は空のまま（なるほどの返事は、行には何もしない）').toEqual([])
    if (c.結果 === 'unsure') {
      expect(alertText(ctx)).toContain(thanksUnsure(putting))
      expect(serverUnchanged).toBe(true)
    } else expect(alertText(ctx)).toBe('')
    if (c.対象 === 'other' && c.結果 !== 'unsure') expect(mineHas, 'サーバーには付いた・外れた').toBe(putting)
    expect(calls).toBe(c.結果 === '401r' ? 2 : 1)
    return
  }

  // ---- 状況：here（この画面にいる同じ人）と、読み直した 2 つの状況（期待は here と同じ。順番「あと」で成功していたら、
  //      読み直しの返事を捨てて読み直し直したあとの画面＝サーバーのいまの中身。ただし消えていたコツは、読み直した一覧にもう行がないので、
  //      行の置きかえ・行の状態は確かめず「行がない」ことを確かめる）
  const goneAtReread = rereads && c.対象 === 'gone'
  const stayRow = () => {
    expect(rowIds(ctx), 'ほかの行は変わらない').toContain(stay.tipId)
    expect(isPressed(ctx, stay.tipId)).toBe(false)
    expect(thanksCountOf(ctx, stay.tipId)).toBe(0)
  }
  switch (c.結果) {
    case '204':
    case '401r':
      if (c.対象 === 'other') {
        expect(isPressed(ctx, tip.tipId)).toBe(putting)
        expect(thanksCountOf(ctx, tip.tipId)).toBe(nextThanksCount(before.count, before.pressed, putting))
        expect(isDisabled(needThanksBtn(ctx, tip.tipId)), '返事のあとは、また押せる').toBe(false)
        expect(mineHas).toBe(putting)
        expect(alertText(ctx)).toBe('')
        expectRowMatchesServer(ctx, w.api, tip.tipId, w.me)
        expect(calls).toBe(c.結果 === '401r' ? 2 : 1)
        stayRow()
      } else {
        // 401（取り直せる）で消えたコツ：取り直して送り直し、404 になる
        if (goneAtReread) expect(tipRow(ctx, tip.tipId)).toBeNull()
        else expect(rowText(ctx, tip.tipId)).toContain(TIP_ROW_GONE)
        expect(calls).toBe(2)
        stayRow()
      }
      break
    case 'unsure':
      if (goneAtReread) {
        expect(tipRow(ctx, tip.tipId), '読み直した一覧に、消えていたコツの行はない').toBeNull()
        // 押し直す行がないので「もう一度押せます」を出さない（読み直しの前後どちらでも。screen-design-stage3.md の 2.1 節の表）
        expect(alertText(ctx), '行のない一言を出さない').toBe('')
      } else {
        expect(alertText(ctx)).toContain(thanksUnsure(putting))
        expect(isPressed(ctx, tip.tipId), '押す前の状態に戻す').toBe(before.pressed)
        expect(thanksCountOf(ctx, tip.tipId), '押す前の数に戻す').toBe(before.count)
        expect(isDisabled(needThanksBtn(ctx, tip.tipId)), 'もう一度押せる').toBe(false)
      }
      expect(calls).toBe(1)
      expect(serverUnchanged, '通信が届いていないので、サーバーは変わらない').toBe(true)
      stayRow()
      break
    case '404tip':
      if (goneAtReread) expect(tipRow(ctx, tip.tipId), '読み直した一覧に行がない（何も足さない）').toBeNull()
      else expect(rowText(ctx, tip.tipId), '行を 1 行に置きかえる（黙って消さない）').toContain(TIP_ROW_GONE)
      expect(thanksBtn(ctx, tip.tipId), '数・ボタンは出さない').toBeNull()
      expect(alertText(ctx)).not.toContain(thanksUnsure(putting))
      expect(sectionText(ctx)).not.toContain(TIPS_RECIPE_GONE)
      expect(calls).toBe(1)
      stayRow()
      break
    case '404recipe':
      expect(sectionText(ctx)).toContain(TIPS_RECIPE_GONE)
      expect(rowIds(ctx)).toEqual([])
      expect(calls).toBe(1)
      break
    case '401n':
      expect(ctx.pathname(), '取り直せなければ、ログイン画面へ').toBe('/login')
      expect(ctx.query().redirect, '戻る先は同じレシピ').toBe(recipeUrl)
      expect(calls, '送り直さない').toBe(1)
      expect(serverUnchanged, 'ログイン後に自動では付けない・外さない').toBe(true)
      break
    case '403':
      expect(calls, '送り直さない').toBe(1)
      expect(reread() - readsBefore, 'その行を読み直す（1 回）').toBe(1)
      expect(thanksBtn(ctx, tip.tipId), 'mine になったので、ボタンは出ない').toBeNull()
      expect(deleteBtn(ctx, tip.tipId), '代わりに「消す」が出る').not.toBeNull()
      stayRow()
      break
  }
}

describe('全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(realCells.map((c) => [label(c), c] as const))('%s', async (_name, c) => {
    await assertCell(c)
  })
})

// ====================================================================== 「消す」の全マスの表（結果 × 状況。2026-11-23・必須 2）
// 決まりの本体は docs/screen-design-stage3.md の 2.1 節「「消す」の全マスの表」と「コツを消す」。自分のコツだけ（他人のコツには「消す」がない）
const AXES_DEL = {
  結果: ['204', 'unsure', '404', '401r', '401n'],
  状況: ['here', 'left', 'changed', 'reread', 'rfail', 'login'],
  順番: ['none', 'before', 'after'],
} as const
const HEAD_DEL: Record<keyof typeof AXES_DEL, readonly string[]> = {
  結果: ['204', '結果が分からない', '404（すでに消えていた）', '401（取り直せる）', '401（取り直せない）'],
  状況: ['この画面にいる同じ人', '離れた', '人が変わった', '読み直した', '読み直しが失敗した', '同じ画面のまま別の人がログイン'],
  順番: ['読み直しなし', '読み直しの返事が返事の前', '読み直しの返事が返事のあと'],
}
// 結果ごとに 1 行を、順番の軸の組み合わせで分ける（ありえないのは、読み直しと順番の食いちがう組み合わせだけ）
const ROWS_DEL: Row[] = withOrder(AXES_DEL.結果.map((r) => ({ name: `消す×${r}`, m: { 結果: [r] } })))
const labelDel = (c: Cell) => `消す×${c.結果}×${c.状況}×${c.順番}`
const cellsDel = crossProduct(AXES_DEL as unknown as Record<string, readonly string[]>)
const resultDel = classify(cellsDel, ROWS_DEL, { timed: ['状況', '順番'], untimed: ['結果'] }) // 状況＝送ってから返事までに起きたこと・順番＝読み直しの返事との前後
const impossibleDel = new Set(ROWS_DEL.filter((r) => r.impossible).flatMap((r) => resultDel.byRow.get(r.name)!.map(labelDel)))
const realDel = cellsDel.filter((c) => !impossibleDel.has(labelDel(c)))

describe('「消す」の全マスの表：軸と行', () => {
  it('設計書の「消す」の表の軸と、ここの軸が 1 つずつ同じ', () => {
    expectAxesMatch(matrixAxesAfter(sec21, '「消す」の全マスの表'), AXES_DEL, HEAD_DEL)
  })
  it('結果 × 状況 × 順番 のマス。どのマスもちょうど 1 行に当たる。確かめるマス＝結果 × 状況と順番 7（ちょうど）', () => {
    expect(cellsDel).toHaveLength(90)
    expect(resultDel.unmatched.map(labelDel)).toEqual([])
    expect(resultDel.multi).toEqual([])
    expect(resultDel.unusedRows).toEqual([])
    expect(impossibleDel.size).toBe(55)
    expect(realDel).toHaveLength(35)
  })
})

async function assertDel(c: Cell) {
  const w = tipsWorld()
  const t = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ', thankedBy: [w.other] })
  const stay = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ほかのコツ' })
  const r2tip = w.api.seedTip({ user: w.third, recipe: w.r2, body: '別のレシピのコツ' })
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  needRow(ctx, t.tipId)
  // 裏で消す前の一覧を、読み直しの古い返事に使うため控えておく（推奨 2：古い返事にも消す行がある）
  const beforeRemoval = c.結果 === '404' ? await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json() : undefined
  if (c.結果 === '404') w.api.removeTipBehindTheScenes(t.cook.id) // 別のタブで先に消した
  const prepTokens = () => {
    if (c.結果 === '401r') w.api.expireAccessTokens()
    if (c.結果 === '401n') w.api.revokeAllSessions()
  }
  const rereads = REREADS.includes(c.状況)
  if (!rereads) prepTokens()
  const gate = w.api.hold(isTipDelete)
  w.api.clearCalls()
  click(deleteBtn(ctx, t.tipId))
  await settle(4)
  expect(gate.pending, '要求が本当に止まっている').toBe(1)
  let finishReread = async () => {}
  if (c.状況 === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (c.状況 === 'changed') {
    await switchUser(ctx, w.owner, urlOf(w.r1))
    await settle(6)
  } else if (rereads) {
    finishReread = await startReread(w, ctx, c.状況 === 'rfail' ? 'fail' : 'ok', c.順番 as 'before' | 'after', successish(c), beforeRemoval)
    if (c.状況 === 'reread' && c.順番 === 'before' && c.結果 === '404') expect(tipRow(ctx, t.tipId), '先に消えていたコツは、読み直した一覧にない').toBeNull()
    else if (tipRow(ctx, t.tipId)) {
      expect(isDisabled(deleteBtn(ctx, t.tipId)), '読み直した行の「消す」も、送っている間は押せない').toBe(true)
      click(deleteBtn(ctx, t.tipId))
      await settle(4)
      expect(w.api.tipDeleteCalls(), '読み直した行を押しても、2 本目を送らない').toHaveLength(1)
    }
    prepTokens()
  }
  if (c.結果 === 'unsure') gate.fail()
  else if (c.結果 === '401r' || c.結果 === '401n') gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
  // 人が変わったあとの 204：ログアウトで前の人の札が使えなくなり、そのまま通すと 401 になるので、成功の返事そのものを返す
  else if (c.状況 === 'changed' && c.結果 === '204') gate.respond(204)
  else gate.release()
  await settle(10)
  await finishReread() // 順番「あと」：読み直しの返事が、消すの返事よりあとに届く
  const calls = w.api.tipDeleteCalls().length
  const deleted = w.api.tipIdOf(t.cook) === null
  const text = ctx.text()
  const leftMsg = deleteLeftMessage('肉じゃが')

  if (c.状況 === 'changed') {
    // 人が変わった：いまの画面に何も混ぜない。新しい人の札で送り直さない
    expect(calls).toBe(1)
    for (const m of [TIP_DELETED, TIP_ALREADY_GONE, TIP_DELETE_UNSURE, leftMsg]) expect(text, `前の人の一言「${m}」を出さない`).not.toContain(m)
    expect(deleteBtn(ctx, t.tipId), '新しい人（作者）には、前の人のコツの「消す」は出ない').toBeNull()
    expect(deleted, 'サーバー：先に消えていた 404 のときだけ消えている（204 は返事だけを返した）').toBe(c.結果 === '404')
    return
  }
  if (c.状況 === 'left') {
    expect(rowIds(ctx), '離れた先の一覧は、そのレシピのコツだけ').toEqual([r2tip.tipId])
    expect(text, '離れた画面に「消しました」「すでに消えていました」は出さない').not.toContain(TIP_DELETED)
    expect(text).not.toContain(TIP_ALREADY_GONE)
    expect(ctx.has(leftMsg), '分からないときだけ、移った先に一言').toBe(c.結果 === 'unsure')
    expect(calls).toBe(c.結果 === '401r' ? 2 : 1)
    expect(deleted).toBe(c.結果 === '204' || c.結果 === '404' || c.結果 === '401r')
    return
  }
  // 読み直しが失敗した（rfail）で、欄が「読み込めませんでした」のまま終わるマス：順番「前」、または「あと」でも消すが成功していない
  if (c.状況 === 'rfail' && (c.順番 === 'before' || !successish(c)) && c.結果 !== '401n') {
    expect(sectionText(ctx)).toContain(TIPS_LOAD_FAIL)
    expect(rowIds(ctx), '行は空のまま').toEqual([])
    if (c.結果 === 'unsure') {
      expect(alertText(ctx)).toContain(TIP_DELETE_UNSURE)
      expect(deleted).toBe(false)
    } else {
      // 成功・404 は一言だけ（外す行がない）
      expect(ctx.has(c.結果 === '404' ? TIP_ALREADY_GONE : TIP_DELETED)).toBe(true)
      expect(alertText(ctx)).toBe('')
      expect(deleted).toBe(true)
    }
    expect(calls).toBe(c.結果 === '401r' ? 2 : 1)
    return
  }
  // here・読み直した 2 つの状況（期待は同じ。読み直した一覧の行に当たる。順番「あと」で成功していれば、読み直し直したあとの画面）
  const stayRow = () => expect(rowIds(ctx), 'ほかの行は残る').toContain(stay.tipId)
  switch (c.結果) {
    case '204':
    case '401r':
      expect(tipRow(ctx, t.tipId), '行を外す').toBeNull()
      expect(ctx.has(TIP_DELETED)).toBe(true)
      expect(alertText(ctx)).toBe('')
      expect(calls).toBe(c.結果 === '401r' ? 2 : 1)
      expect(deleted).toBe(true)
      stayRow()
      break
    case '404':
      expect(tipRow(ctx, t.tipId)).toBeNull()
      expect(ctx.has(TIP_ALREADY_GONE)).toBe(true)
      expect(ctx.has(TIP_DELETED)).toBe(false)
      expect(alertText(ctx)).toBe('')
      expect(calls).toBe(1)
      stayRow()
      break
    case 'unsure':
      expect(tipRow(ctx, t.tipId), '行を残す').not.toBeNull()
      expect(alertText(ctx)).toContain(TIP_DELETE_UNSURE)
      expect(isDisabled(deleteBtn(ctx, t.tipId)), 'もう一度押せる').toBe(false)
      expect(calls).toBe(1)
      expect(deleted).toBe(false)
      stayRow()
      break
    case '401n':
      expect(ctx.pathname()).toBe('/login')
      expect(ctx.query().redirect).toBe(`/recipes/${w.r1.id}`)
      expect(calls).toBe(1)
      expect(deleted).toBe(false)
      break
  }
}

describe('「消す」の全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(realDel.map((c) => [labelDel(c), c] as const))('%s', async (_name, c) => {
    await assertDel(c)
  })
})

// ====================================================================== 読み進めの全マスの表（読み方 × 結果 × 状況 × 順番）
// 決まりの本体は docs/screen-design-stage3.md の 2.1 節「読み進めの全マスの表」「読み進め」「読み直しの返事と、なるほど・消すの成功の順番」
const AXES_READ = {
  読み方: ['more', 'head', 'moreFailHead'],
  結果: ['ok', 'fail', 'expired'],
  状況: ['as_is', 'changed', 'overlap', 'left', 'during_head', 'login'],
  順番: ['none', 'before', 'after'],
} as const
const HEAD_READ: Record<keyof typeof AXES_READ, readonly string[]> = {
  読み方: ['続き', '先頭から', '続きの失敗のあとの先頭から'],
  結果: ['成功', '失敗', '札切れ'],
  状況: ['そのまま', '人が変わった', '別の読み直しが重なった', '離れた', '読み直し中の続き', '同じ画面のまま別の人がログイン'],
  順番: ['なるほどの成功なし', '返事がなるほどの成功の前', '返事がなるほどの成功のあと'],
}
const OK_FAIL = ['ok', 'fail']
// 2026-11-27：「別のマスで確かめる」「札切れでも結果が同じ」で除いていたマス（ほかの状況 × 順番・札切れ、読み直し中の続き × 順番・札切れ、
// 札切れ × そのまま × 順番）は、どれも起きるので確かめる行に移した（assertReadCombined が流す）
const ROWS_READ: Row[] = [
  { name: '読み進め×そのまま', m: { 状況: ['as_is'] } },
  { name: '読み進め×ほかの状況', m: { 状況: ['changed', 'overlap', 'left'] } },
  // 読み直し中の続き（2026-11-23。再レビュー 2 回目の必須 1。ユーザーが A で決定：先頭から読み直している間は「もっと見る」を押せない）
  { name: '読み進め×読み直し中の続き', m: { 読み方: ['more'], 状況: ['during_head'] } },
  {
    name: 'ありえない：先頭から読み直している間に、先頭からを重ねて押す',
    m: { 読み方: ['head', 'moreFailHead'], 状況: ['during_head'] },
    impossible: '押せない：先頭から読み直している間は「先頭から読み直す」も押せない（2 回押しは 1 回）ので、読み直し中に先頭からを重ねられない（時点：先頭からの読み直しを待っている間に、もう 1 本の先頭からを始める操作）（確かめ：「読んでいる間は押せない（aria-disabled）。2 回押しても要求は 1 つ。読み終えたら、また押せる」）',
  },
  // 同じ画面のまま別の人がログイン：製品にない道（3 つの表で同じ理由。LOGIN_IN_PLACE）
  { ...LOGIN_IN_PLACE, name: 'ありえない：同じ画面のまま別の人がログイン（読み進め）' },
]
const labelRead = (c: Cell) => `${c.読み方}×${c.結果}×${c.状況}×${c.順番}`
const cellsRead = crossProduct(AXES_READ as unknown as Record<string, readonly string[]>)
const resultRead = classify(cellsRead, ROWS_READ, { timed: ['状況', '順番'], untimed: ['読み方', '結果'] }) // 状況＝この読み込みを待っている間に起きたこと・順番＝なるほど・消すの成功との前後
const impossibleRead = new Set(ROWS_READ.filter((r) => r.impossible).flatMap((r) => resultRead.byRow.get(r.name)!.map(labelRead)))
const realRead = cellsRead.filter((c) => !impossibleRead.has(labelRead(c)))

describe('読み進めの全マスの表：軸と行', () => {
  it('設計書の「読み進め」の表の軸と、ここの軸が 1 つずつ同じ', () => {
    expectAxesMatch(matrixAxesAfter(sec21, '読み進めの全マスの表'), AXES_READ, HEAD_READ)
  })
  it('読み方 × 結果 × 状況 × 順番 のマス。どのマスもちょうど 1 行に当たる。確かめるマス＝（そのまま 1 ＋ ほか 3）× 読み方 3 × 結果 3 × 順番 3 ＋ 読み直し中の続き 9（ちょうど）', () => {
    // 確かめる：4 × 27 ＋ 9 ＝ 117。ありえない：読み直し中 × 先頭から 2 × 9 ＝ 18・同じ画面のまま別の人がログイン 27 ＝ 45
    expect(cellsRead).toHaveLength(162)
    expect(resultRead.unmatched.map(labelRead)).toEqual([])
    expect(resultRead.multi).toEqual([])
    expect(resultRead.unusedRows).toEqual([])
    expect(impossibleRead.size).toBe(45)
    expect(realRead).toHaveLength(117)
  })
})

async function assertRead(c: Cell) {
  const w = tipsWorld()
  const ids = Array.from({ length: 45 }, (_v, i) => w.api.seedTip({ user: w.other, recipe: w.r1, body: `コツ${i + 1}` }).tipId)
  const r2tips = Array.from({ length: 3 }, (_v, i) => w.api.seedTip({ user: w.other, recipe: w.r2, body: `別${i + 1}` }).tipId)
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  const more = () => click(ctx.container.querySelector<HTMLElement>('[data-testid="tips-more"]'))
  const target = ids[ids.length - 1] // 1 ページ目のいちばん上のコツ（なるほどを付ける相手。順番の軸）
  if (c.状況 === 'during_head') {
    // 読み直し中の続き（必須 1）：先頭からの GET と続きの GET を別々に止め、「先頭から読み直す」を押し、続けて「もっと見る」を押す
    const gHead = w.api.hold(isHead)
    const gMore = w.api.hold((r: FakeRequest) => isTipsGet(r) && r.query.before !== undefined)
    pressReload(ctx)
    await settle(4)
    expect(gHead.pending, '読み直しの要求が本当に止まっている').toBe(1)
    const moreBtn = ctx.container.querySelector<HTMLElement>('[data-testid="tips-more"]')
    expect(isDisabled(moreBtn), '読み直している間は「もっと見る」を押せない').toBe(true)
    more()
    await settle(4)
    expect(gMore.pending, '続きの要求は送らない').toBe(0)
    w.api.thankBehindTheScenes(ids[0], w.third) // いちばん古いコツが、裏で先頭へ動く（目印がずれる場面）
    if (c.結果 === 'ok') gHead.releaseAll()
    else gHead.fail()
    await settle(8)
    const sec = needSection(ctx).textContent ?? ''
    if (c.結果 === 'ok') {
      const headNow = ((await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json()) as { items: { id: number }[] }).items.map((x) => x.id)
      expect(rowIds(ctx), '先頭からの読み直しの結果だけ（古い目印の続きは混ざらない）').toEqual(headNow)
      expect(isDisabled(ctx.container.querySelector<HTMLElement>('[data-testid="tips-more"]')), '読み終えたら、また押せる').toBe(false)
      // 対：読み終えてから押す続きは、新しい目印で読む（抜けがない）
      gMore.remove()
      more()
      await settle(6)
      // サーバーのいまの並びの先頭 40 件と、順番まで同じ（件数・重複なしだけでは、古い目印で 1 件抜けて 1 件ずれる形を見分けられない。推奨 2）
      const p1 = (await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json()) as { items: { id: number }[]; nextBefore: string }
      const p2 = (await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips?before=${p1.nextBefore}`)).json()) as { items: { id: number }[] }
      expect(rowIds(ctx), '先頭 40 件の全順番（20 番目の次のコツも抜けない）').toEqual([...p1.items, ...p2.items].map((x) => x.id))
    } else {
      expect(sec).toContain(TIPS_LOAD_FAIL)
      expect(rowIds(ctx)).toEqual([])
    }
    expect(w.api.tipsGets().filter((r) => r.query.before !== undefined && r.headers['authorization'] !== undefined).length, '読み直しの間に続きを送っていない').toBe(c.結果 === 'ok' ? 1 : 0)
    return
  }
  if (c.読み方 === 'head') {
    // 先頭からの読み直しが「読み進めた分を閉じる」ことが見えるよう、先に 40 件まで読み進めておく
    more()
    await settle(6)
    expect(rowIds(ctx)).toHaveLength(40)
  } else if (c.読み方 === 'moreFailHead') {
    // 続きの失敗のあと（「つづきを読み込めませんでした」と「もう一度読む」が出ている）に、先頭から読み直す（推奨 1）
    w.api.networkDown((r: FakeRequest) => isTipsGet(r) && r.query.before !== undefined)
    more()
    await settle(6)
    expect(needSection(ctx).textContent, '前提：続きが失敗した').toContain(TIPS_MORE_FAIL)
  }
  const match = (r: FakeRequest) => isTipsGet(r) && (c.読み方 === 'more' ? r.query.before !== undefined : r.query.before === undefined)
  const gate = w.api.hold(match) // 最初の 1 本だけ止める（あとの読み直しは通る）
  if (c.読み方 === 'more') more()
  else pressReload(ctx)
  await settle(4)
  expect(gate.pending, '要求が本当に止まっている').toBe(1)
  const held = gate.requests[0]
  // 順番の軸：読んでいる間に、1 ページ目のコツに「なるほど」を付ける（PUT は止めておき、返事の前か・あとかで成功を確定させる）
  const put = c.順番 !== 'none' ? w.api.hold(isThanksAny) : null
  if (put) {
    click(needThanksBtn(ctx, target))
    await settle(4)
    expect(put.pending, 'なるほどの要求が本当に止まっている').toBe(1)
  }
  // 読み始めた時点の中身（成功より古い。ログインなしで読む＝押した状態は出ない）
  const staleBody = await (await w.api.fetch(`${held.path}${held.search}`)).json()
  if (c.結果 === 'expired') {
    // 札切れ（R1）：止めた読み込みに 401 を返し、取り直しもだめにする（ログアウトの状態になる）
    w.api.revokeAllSessions()
    gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
    await settle(10)
    const sec = needSection(ctx).textContent ?? ''
    expect(ctx.pathname(), '同じ画面のまま（詳細はログインなしでも読める）').toBe(`/recipes/${w.r1.id}`)
    if (c.読み方 === 'more') {
      // 続きの札切れ：人が変わった（ログインなし）として、ログインなしで先頭から読み直す。続きの失敗の一言は出さない
      expect(sec).not.toContain(TIPS_MORE_FAIL)
      expect(sec).not.toContain(TIPS_LOAD_FAIL)
      const anonHead = ((await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json()) as { items: { id: number }[] }).items.map((x) => x.id)
      expect(rowIds(ctx), 'ログインなしで先頭から読み直した 1 ページ目').toEqual(anonHead)
    } else {
      // 先頭からの札切れ：ログアウトの状態になり、「読み込めませんでした」。読み直しを繰り返さない
      expect(sec).toContain(TIPS_LOAD_FAIL)
      expect(rowIds(ctx)).toEqual([])
      const reads = w.api.tipsGets().filter((r) => r.query.before === undefined && r.headers['authorization'] === undefined && r !== held).length
      expect(reads, 'ログインなしで読み直さない（テストが取った中身の 1 本だけ）').toBe(1)
    }
    return
  }
  if (c.状況 === 'changed') {
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(ctx.pathname(), '同じ画面のまま').toBe(`/recipes/${w.r1.id}`)
  } else if (c.状況 === 'overlap') {
    if (c.読み方 === 'more') pressReload(ctx) // 続きを待っている間に、先頭からの読み直し
    else {
      // 先頭から読んでいる間に、もう 1 本の先頭からの読み直し（成功の画面からコツを送って 204 になる＝SC90）
      await ctx.press(CK.GOOD)
      await ctx.type(CK.TIP_LABEL, '重なりのコツ')
      await ctx.press(CK.TIP_SEND)
    }
    await settle(8)
  } else if (c.状況 === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  }
  // 返事：成功は、読み始めた時点の中身を返す（ログアウトのあとでも 401 にせず、成功の返事を確かめるため。順番「あと」では成功より古い中身）
  const answer = async () => {
    if (c.結果 === 'ok') gate.respond(200, staleBody)
    else gate.fail()
    await settle(8)
  }
  if (c.順番 === 'after') {
    put!.releaseAll() // なるほどの成功が、読み直しの返事より先に確定する
    await settle(6)
  }
  await answer()
  if (c.順番 === 'before') {
    put!.releaseAll() // 読み直しの返事のあとに、なるほどの成功が確定する
    await settle(6)
  }
  const sec = needSection(ctx).textContent ?? ''
  const headNow = async () => ((await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json()) as { items: { id: number }[] }).items.map((x) => x.id)

  if (c.状況 === 'as_is') {
    const isHeadRead = c.読み方 !== 'more'
    if (c.順番 === 'after') {
      // 返事が成功のあと：その返事（成功も失敗も）は捨てて、先頭から読み直し直す。終わりの画面はサーバーのいまの中身どおり（読み進めた分も閉じる）
      expect(rowIds(ctx), '先頭から読み直し直した 1 ページ目').toEqual(await headNow())
      expect(sec).not.toContain(TIPS_MORE_FAIL)
      expect(sec).not.toContain(TIPS_LOAD_FAIL)
      expectRowMatchesServer(ctx, w.api, target, w.me)
      expect(isPressed(ctx, target), '古い中身で、付けたなるほどを消さない').toBe(true)
      return
    }
    if (!isHeadRead && c.結果 === 'ok') expect(rowIds(ctx)).toEqual(ids.slice(-40).reverse())
    if (!isHeadRead && c.結果 === 'fail') {
      expect(rowIds(ctx), '行は残す').toEqual(ids.slice(-20).reverse())
      expect(sec).toContain(TIPS_MORE_FAIL)
    }
    if (isHeadRead && c.結果 === 'ok') {
      expect(rowIds(ctx), '読み進めた分は閉じる').toEqual(ids.slice(-20).reverse())
      expect(sec, '続きの失敗の一言も消える').not.toContain(TIPS_MORE_FAIL)
    }
    // 先頭からの失敗は、行を消して「読み込めませんでした」と「もう一度読む」（2026-11-23 にユーザーが A で決定）
    if (isHeadRead && c.結果 === 'fail') {
      expect(sec).toContain(TIPS_LOAD_FAIL)
      expect(sec).toContain(TIPS_RETRY)
      expect(rowIds(ctx), '行は消す').toEqual([])
    }
    // 返事が成功の前：返事のあとに成功が当たる（行が出ていれば、付いた状態で終わる）
    if (c.順番 === 'before' && rowIds(ctx).includes(target)) {
      expect(isPressed(ctx, target)).toBe(true)
      expectRowMatchesServer(ctx, w.api, target, w.me)
    }
    return
  }
  // ほかの 3 つの状況：その返事を、いまの一覧に混ぜない（失敗の一言も出さない）
  expect(sec, '古い返事の失敗の一言を出さない').not.toContain(TIPS_MORE_FAIL)
  expect(sec).not.toContain(TIPS_LOAD_FAIL)
  if (c.状況 === 'left') {
    expect(rowIds(ctx), '離れた先の一覧は、そのレシピのコツだけ').toEqual([...r2tips].reverse())
    return
  }
  // 人が変わった・重なった：あとから始まった先頭からの読み直しの結果（サーバーのいまの 1 ページ目）だけが出る
  expect(rowIds(ctx), 'あとから始まった先頭からの読み直しの結果').toEqual(await headNow())
}

/** assertRead の道（札切れ・順番・状況を別々に流す）に乗らない組み合わせ：状況 × 順番・状況 × 札切れ・そのまま × 札切れ × 順番 */
const isCombinedRead = (c: Cell) =>
  (c.状況 !== 'as_is' && (c.順番 !== 'none' || c.結果 === 'expired')) || (c.状況 === 'as_is' && c.結果 === 'expired' && c.順番 !== 'none')
/** ヘッダーの「＋ 投稿」はログインしている間だけ出る（AppHeader.vue） */
const headerLoggedIn = (ctx: Ctx) => ctx.container.querySelector('a[href="/recipes/new"]') !== null

/** なるほどの返事だけを止める（サーバーは届いた時点で付ける。止めている間にログアウト・札の無効があっても、付けは済んでいる） */
function holdThanksReply(w: ReturnType<typeof tipsWorld>) {
  let open!: () => void
  const opened = new Promise<void>((r) => (open = r))
  let hits = 0
  w.api.intercept(
    isThanksAny,
    async (_req, next) => {
      hits++
      const early = next()
      early.catch(() => {})
      await opened
      return early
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

/**
 * 組み合わせのマスを画面で流す（コメントの一覧の comment-list-matrix.test.ts の assertCombined と同じ決まり。screen-design-stage3.md の 2.1 節「読み進め」）：
 *  - 離れた・人が変わった・追い越された読み込みの返事は、中身を見ずに捨てる。いまの一覧は、あとから始まった読み直し（または離れた先）の結果
 *  - 札切れ（取り直しもだめ）は、捨てる返事でもログアウトの状態にする（札そのものが使えない。決まりの本体は screen-design-stage3.md の 2.1 節「読み進め」の S34）
 *  - なるほどの成功より前に送った読み込みの返事は捨て、先頭から読み直す
 */
async function assertReadCombined(c: Cell) {
  const w = tipsWorld()
  const ids = Array.from({ length: 45 }, (_v, i) => w.api.seedTip({ user: w.other, recipe: w.r1, body: `コツ${i + 1}` }).tipId)
  const r2tips = Array.from({ length: 3 }, (_v, i) => w.api.seedTip({ user: w.other, recipe: w.r2, body: `別${i + 1}` }).tipId)
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  const more = () => click(ctx.container.querySelector<HTMLElement>('[data-testid="tips-more"]'))
  const target = ids[ids.length - 1]
  const isMoreReq = (r: FakeRequest) => isTipsGet(r) && r.query.before !== undefined
  let gate: ReturnType<typeof w.api.hold>
  if (c.状況 === 'during_head') {
    gate = w.api.hold(isHead)
    const gMore = w.api.hold(isMoreReq)
    pressReload(ctx)
    await settle(4)
    more()
    await settle(4)
    expect(gMore.pending, '続きの要求は送らない').toBe(0)
    gMore.remove()
  } else {
    if (c.読み方 === 'head') {
      more()
      await settle(6)
      expect(rowIds(ctx)).toHaveLength(40)
    } else if (c.読み方 === 'moreFailHead') {
      const down = w.api.networkDown(isMoreReq)
      more()
      await settle(6)
      down.remove()
      expect(needSection(ctx).textContent, '前提：続きが失敗した').toContain(TIPS_MORE_FAIL)
    }
    gate = w.api.hold((r: FakeRequest) => isTipsGet(r) && (c.読み方 === 'more' ? r.query.before !== undefined : r.query.before === undefined))
    if (c.読み方 === 'more') more()
    else pressReload(ctx)
  }
  await settle(4)
  expect(gate.pending, '読み込みの要求が本当に止まっている').toBe(1)
  const held = gate.requests[0]
  const staleBody = await (await w.api.fetch(`${held.path}${held.search}`)).json()

  // ---- なるほど（返事だけを止める）。状況を作る前に押す
  const withThanks = c.順番 !== 'none'
  const tg = withThanks ? holdThanksReply(w) : null
  if (tg) {
    click(needThanksBtn(ctx, target))
    await settle(4)
    expect(tg.hits, 'なるほどの要求が本当に止まっている').toBe(1)
    expect(w.api.thankedBy(target), '前提：サーバーは付けた').toHaveLength(1)
  }

  // ---- 状況
  if (c.状況 === 'changed') {
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
  } else if (c.状況 === 'overlap') {
    if (c.読み方 === 'more') pressReload(ctx)
    else {
      await ctx.press(CK.GOOD)
      await ctx.type(CK.TIP_LABEL, '重なりのコツ')
      await ctx.press(CK.TIP_SEND)
    }
    await settle(8)
  } else if (c.状況 === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  }

  // ---- 返事の順番
  const expired = c.結果 === 'expired'
  const answer = async () => {
    if (c.結果 === 'ok') gate.respond(200, staleBody)
    else if (c.結果 === 'fail') gate.fail()
    else {
      w.api.revokeAllSessions()
      gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
    }
    await settle(10)
  }
  if (c.順番 === 'after') {
    tg!.release()
    await settle(8)
  }
  await answer()
  if (c.順番 === 'before') {
    tg!.release()
    await settle(8)
  }

  // ---- 期待
  const sec = needSection(ctx).textContent ?? ''
  const headNow = async () => ((await (await w.api.fetch(`/api/recipes/${w.r1.id}/tips`)).json()) as { items: { id: number }[] }).items.map((x) => x.id)
  const noStale = (why: string) => {
    expect(sec, `${why}：続きの失敗の一言を出さない`).not.toContain(TIPS_MORE_FAIL)
    expect(sec, `${why}：読み込みの失敗の一言を出さない`).not.toContain(TIPS_LOAD_FAIL)
  }
  const loginState = (why: string) => expect(headerLoggedIn(ctx), `${why}：札切れのときだけログアウトの状態`).toBe(!expired && c.状況 !== 'changed')
  if (c.状況 === 'left') {
    expect(ctx.pathname(), '離れたあとの返事（札切れも）で、ログイン画面へ動かさない').toBe(`/recipes/${w.r2.id}`)
    noStale('離れた')
    loginState('離れた先')
    expect(rowIds(ctx), '離れた先の一覧は、そのレシピのコツだけ').toEqual([...r2tips].reverse())
    return
  }
  expect(ctx.pathname(), '同じ画面のまま（詳細はログインなしでも読める）').toBe(`/recipes/${w.r1.id}`)
  loginState('この画面')
  if (c.状況 === 'changed' || c.状況 === 'overlap') {
    // 人が変わった・重なった：古い返事を混ぜず、あとから始まった読み直し（札切れ・ログアウトならログインなし）の結果
    noStale(c.状況 === 'changed' ? '人が変わった' : '追い越された')
    expect(rowIds(ctx)).toEqual(await headNow())
    return
  }
  // そのまま・読み直し中の続き（止めたのは、そのまま×続きのときだけ続き。ほかは先頭から）
  if (expired) {
    // 読み込みの札切れ：なるほどの成功の前でもあとでも、先頭からはログアウトの状態で「読み込めませんでした」、続きはログインなしで読み直す
    if (c.読み方 === 'more' && c.状況 === 'as_is') {
      noStale('続きの札切れ')
      expect(rowIds(ctx)).toEqual(await headNow())
    } else {
      expect(sec).toContain(TIPS_LOAD_FAIL)
      expect(rowIds(ctx), '前の人のなるほどの成功で行を出さない').toEqual([])
    }
    return
  }
  // 読み直し中の続き × 成功・失敗 × 前・あと（先頭からの読み直しと、なるほどの成功の重なり。そのまま×先頭からと同じ決まり）
  if (c.順番 === 'after') {
    noStale('成功より古い返事')
    expect(rowIds(ctx), '先頭から読み直し直した 1 ページ目').toEqual(await headNow())
    expect(isPressed(ctx, target), '古い中身で、付けたなるほどを消さない').toBe(true)
    return
  }
  if (c.結果 === 'ok') {
    expect(rowIds(ctx), '読んだ 20 件').toEqual(ids.slice(-20).reverse())
    expect(isPressed(ctx, target), '返事のあとに成功が当たる').toBe(true)
    expectRowMatchesServer(ctx, w.api, target, w.me)
  } else {
    expect(sec).toContain(TIPS_LOAD_FAIL)
    expect(rowIds(ctx), '先頭からの失敗は行を消す').toEqual([])
  }
}

describe('読み進めの全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(realRead.map((c) => [labelRead(c), c] as const))('%s', async (_name, c) => {
    await (isCombinedRead(c) ? assertReadCombined(c) : assertRead(c))
  })
})
