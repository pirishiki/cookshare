// 第 3 段階 3-3 の ②-1（画面）：「📌 作りたい」「⭐ 定番にする」の付ける・外すの全マスの表（SC94〜SC97。全マスの本体は設計書 2.2 節「付ける・外すの全マスの表」）。
// CLAUDE.md の 4 節の 8（状態を持つ作りは、最初に全マスの表を作り、設計書と 1 マスずつ突き合わせ、表にないマスが落ちるテストにする）。
// 雛形：tips-matrix.test.ts・cooks-matrix.test.ts。部品は src/testing/matrixRows.ts（軸の直積・マスを行の表のちょうど 1 行に当てる）。
// 作り：
//  1. 軸の直積を作り、設計書の表（題で matrixAxesAfter が読む）の軸と、1 つずつ突き合わせる（設計書に値が増えたら落ちる）。
//  2. 各マスを、行の表のちょうど 1 行に当てる（どの行にも当たらない・2 行に当たる・どのマスにも当たらない行があれば落ちる）。
//  3. 「ありえない」の行は理由つき（黙って除かない）。ありえないマスは実行しない。マスの数は toBe の「ちょうど」で縛る。
//  4. ありえなくないマスを、1 つずつ画面で実行して確かめる（assertMineCell）。「形が外れた値」は、設計書の 4 つ（null・文字・数・配列）を全部、1 マスの中で別々に実行する。
// 実装の画面（作りたい＝DetailView の上の段・定番＝成功の画面）がまだ無い間は、実行するマスが全部落ちる（落ちるテストを先に）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { settle, click, isDisabled, squash } from './testing/harness'
import { MINE_LIMIT_DETAIL, MSG, isMineChange } from './testing/fakeApi'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import { describeNeverProofs } from './testing/neverProofs'
import {
  openMine, needMineBtn, isMinePressed, stapleBtn, shownMineMessages, mineRequests, alertText, switchUser, urlOf, BAD_VALUES, UNSURE_WORD, TITLE_R1,
  type Init, type MineKind,
} from './testing/mineScenes'
import { MINE_RECIPE_GONE, mineUnsure, mineLeftMessage } from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec22 = sectionOf(doc, '## 2.2 ')

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

// ---------------------------------------------------------------- 軸（設計書の「軸 | 値」の表と 1 つずつ突き合わせる）
const AXES = {
  対象: ['want', 'staple'],
  出来事: ['put', 'delete'],
  結果: ['204', 'unsure', '429', '404', '401r', '401n'],
  状況: ['here', 'left', 'changed', 'login', 'reread'],
  最初の状態: ['off', 'on', 'bad', 'nokey'],
} as const
/** 設計書の値の頭の文字（設計書の値は、この文字で始まる）。状況は、設計書が「ありえない」の 2 つを 3 つ目の値の説明の中に書くので、頭は 3 つだけ */
const DOC_HEAD: Record<keyof typeof AXES, readonly string[]> = {
  対象: ['作りたい', '定番'],
  出来事: ['付ける', '外す'],
  結果: ['204', '結果が分からない', '429', '404', '401（取り直せる）', '401（取り直せない）'],
  状況: ['この画面にいる同じ人', '離れた', '人が変わった'],
  最初の状態: ['押していない', '押している', '形が外れた値', 'キーなし'],
}

/** 設計書の表の軸（名前・並び・値の数・各値の頭の文字）と、テストの軸が、1 つずつ同じか */
function expectAxesMatch(docAxes: Record<string, string[]>, axes: Record<string, readonly string[]>, heads: Record<string, readonly string[]>) {
  expect(Object.keys(docAxes), '軸の名前と並び').toEqual(Object.keys(axes))
  for (const axis of Object.keys(axes)) {
    // 状況だけは、設計書の値が 3 つ（「ありえない」の 2 つは 3 つ目の説明の中）。ほかの軸は、軸の値と設計書の値が 1 対 1
    const n = axis === '状況' ? 3 : axes[axis].length
    expect(docAxes[axis], `軸「${axis}」の値の数`).toHaveLength(n)
    expect(heads[axis], `軸「${axis}」の頭の文字の数`).toHaveLength(n)
    docAxes[axis].forEach((v, i) => expect(v.startsWith(heads[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${heads[axis][i]}」で始まる`).toBe(true))
  }
}

// ---------------------------------------------------------------- 行の表（どのマスも、ちょうど 1 行に当たる）
const PLAY = ['here', 'left', 'changed'] // 製品にある状況
const REAL_RESULTS = AXES.結果
const ROWS: Row[] = [
  // ありえない（理由つき。ありえないマスは実行しない）
  {
    name: 'ありえない：同じ画面のまま別の人がログイン',
    m: { 状況: ['login'] },
    impossible: '製品にない道：同じ画面のままログインする道がない（ログインはログイン画面＝別のルートへ移って行うので部品が外れる＝「離れた」。別のタブとの同期もない）。念のための守りは、mine-toggle.test.ts の手書きの場面で確かめる（時点：送っている間でも返事のあとでも、同じ画面のままではログインできない）（確かめ：「ログインなし：ボタンは出る（押していない）。押すとログイン画面へ」・「別の人なら、引き継がずログイン画面へ」）',
  },
  {
    name: 'ありえない：詳細を読み直す道',
    m: { 状況: ['reread'] },
    impossible: '製品にない道：開いたあとの詳細を同じ画面のまま読み直すのは、このレシピの削除の合図のときだけで、そのときは「見つかりませんでした」になり部品は外れる（押した結果は画面の中で持つ。設計書 2.2 節の表の注）。開き直す・人が変わるのは「離れた」「人が変わった」、送っている間に出た読み込みは mine-toggle-start の表で確かめる（時点：送っている間でも返事のあとでも、同じ画面のまま詳細を読み直すのは削除の合図のときだけ。送っている間に出た読み込みが返事のあとに届く並びは mine-toggle-start の表）（確かめ：「PE6：削除の合図が来ると、詳細が読み直されて」・「詳細を同じ画面のまま読み直すのは、番号が変わった」）',
  },
  {
    name: 'ありえない：押している（on）のに付ける',
    m: { 状況: PLAY, 出来事: ['put'], 最初の状態: ['on'] },
    impossible: '定義上ない：押している（aria-pressed が真）ボタンを押すと、外す側（DELETE）を送る。付ける（PUT）は押していない状態からだけ（出来事は最初の状態から決まる）（時点：最初の状態は押した時点の状態。状況は返事が届く時点のことで、この組み合わせには関わらない）',
  },
  {
    name: 'ありえない：押していない（off・bad・nokey）のに外す',
    m: { 状況: PLAY, 出来事: ['delete'], 最初の状態: ['off', 'bad', 'nokey'] },
    impossible: '定義上ない：形が外れた値・キーなしは「押していない」扱いなので、押すと付ける側（PUT）を送る。外す（DELETE）は押している状態からだけ（時点：最初の状態は押した時点の状態。状況は返事が届く時点のことで、この組み合わせには関わらない）',
  },
  // 外すの 429：道（作りたい・定番）ごとに主張を書く。本物の外す道（backend/mine.go の deleteMark）は上限・満杯・速さを見ない
  ...(['want', 'staple'] as const).map(
    (k): Row => ({
      name: `ありえない：外すの 429（${k}）`,
      m: { 対象: [k], 状況: PLAY, 出来事: ['delete'], 最初の状態: ['on'], 結果: ['429'] },
      impossible: '返らない：外す道は上限で断らない（api-design-stage3.md の 5 節・8 節。外す（DELETE）は常に通る）。設計書の表の注：外すはありえない（時点：外すの返事は、届く時点の状況によらず、上限で断る形にならない）',
      never: { road: `DELETE /api/recipes/{id}/${k}`, status: [429] },
    }),
  ),
  // ある：付ける（押していない状態から）× 結果 6 つ
  ...REAL_RESULTS.map((r): Row => ({ name: `付ける×${r}`, m: { 状況: PLAY, 出来事: ['put'], 最初の状態: ['off', 'bad', 'nokey'], 結果: [r] } })),
  // ある：外す（押している状態から）× 結果 5 つ（429 を除く）
  ...REAL_RESULTS.filter((r) => r !== '429').map((r): Row => ({ name: `外す×${r}`, m: { 状況: PLAY, 出来事: ['delete'], 最初の状態: ['on'], 結果: [r] } })),
]
const label = (c: Cell) => `${c.対象}×${c.出来事}×${c.結果}×${c.状況}×${c.最初の状態}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況'], untimed: ['対象', '出来事', '結果', '最初の状態'] }) // 状況＝付け外しの返事が届く時点の状況
const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const realCells = cells.filter((c) => !impossible.has(label(c)))
// 「返らない」の主張は、本物のサーバーの Go のテスト（上限 200 件・満杯でも外す）で確かめる（偽のサーバーの外すは、いつも 204 を返す作りなので確かめにならない）
describeNeverProofs('付け外しの全マスの表', ROWS, {
  'ありえない：外すの 429（want）': { goTest: ['TestMine_MR11_Limit', 'TestMine_MR24_FullStorageDoesNotBlockMarks'] },
  'ありえない：外すの 429（staple）': { goTest: ['TestMine_MR11_Limit', 'TestMine_MR24_FullStorageDoesNotBlockMarks'] },
})
/** 1 つのマスの実行：「形が外れた値」のマスは、設計書の 4 つの値を別々に実行する（truthy で読む実装を落とすため） */
const runs = realCells.flatMap((c) =>
  c.最初の状態 === 'bad' ? BAD_VALUES.map((v) => ({ name: `${label(c)}（${JSON.stringify(v)}）`, c, v })) : [{ name: label(c), c, v: undefined as unknown }],
)

describe('全マスの表：軸と行（検査の部品と表そのものの確かめ）', () => {
  it('設計書の軸の表（5 つの軸）と、ここの軸の値が、1 つずつ同じ（値が増える・減る・並びがちがうと落ちる）', () => {
    const axes = matrixAxesAfter(sec22, '付ける・外すの全マスの表')
    expectAxesMatch(axes, AXES, DOC_HEAD)
    // 状況の「ありえない」の 2 つは、設計書の 3 つ目の値の説明の中にある（ここの login・reread の理由と同じものを指している）
    expect(axes.状況[2], '設計書が「同じ画面のまま別の人がログイン」をありえないと書いている').toContain('同じ画面のまま別の人がログイン')
    expect(axes.状況[2], '設計書が「詳細を読み直す道」をありえないと書いている').toContain('詳細を読み直す道')
    expect(axes.状況[2].match(/ありえない/g), '「ありえない」は 2 回（login・reread）').toHaveLength(2)
    // 形が外れた値の中身（4 つ）と、結果の 429 の注（外すはありえない）も、設計書の文字と同じ
    expect(axes.最初の状態[2]).toContain('null・文字・数・配列')
    expect(axes.結果[2]).toContain('外すはありえない')
    expect(BAD_VALUES, '形が外れた値は設計書の 4 つ（null・文字・数・配列）').toHaveLength(4)
  })

  it('軸の直積は 2 × 2 × 6 × 5 × 4 = 480 マス。どのマスも、ちょうど 1 行に当たる。どのマスにも当たらない行はない', () => {
    expect(cells).toHaveLength(2 * 2 * 6 * 5 * 4)
    expect(cells).toHaveLength(480)
    expect(result.unmatched.map(label), '表にないマス').toEqual([])
    expect(result.multi.map((m) => `${label(m.cell)}：${m.rows.join('・')}`), '2 行に当たるマス').toEqual([])
    expect(result.unusedRows, '使われない行').toEqual([])
  })

  it('ありえないマスと実際に確かめるマスの数（ちょうど）。ありえない行には、どれも理由がある（空でない）', () => {
    // ありえない：login 96 ＋ reread 96 ＋ 押している×付ける 36 ＋ 押していない×外す 108 ＋ 外す×429 6 ＝ 342
    expect(impossible.size).toBe(342)
    expect(result.byRow.get('ありえない：同じ画面のまま別の人がログイン')).toHaveLength(96)
    expect(result.byRow.get('ありえない：詳細を読み直す道')).toHaveLength(96)
    expect(result.byRow.get('ありえない：押している（on）のに付ける')).toHaveLength(36)
    expect(result.byRow.get('ありえない：押していない（off・bad・nokey）のに外す')).toHaveLength(108)
    expect(result.byRow.get('ありえない：外すの 429（want）')).toHaveLength(3)
    expect(result.byRow.get('ありえない：外すの 429（staple）')).toHaveLength(3)
    // 確かめるマス：付ける 2 対象 × 3 最初の状態 × 6 結果 × 3 状況 ＝ 108 ＋ 外す 2 対象 × 5 結果 × 3 状況 ＝ 30 ＝ 138
    expect(realCells).toHaveLength(138)
    expect(realCells).toHaveLength(480 - 342)
    // 「形が外れた値」の 36 マスは、4 つの値を別々に実行する：138 − 36 + 36 × 4 ＝ 246 回
    expect(runs).toHaveLength(246)
    for (const r of ROWS.filter((x) => x.name.startsWith('ありえない'))) {
      expect(r.impossible?.trim().length ?? 0, `${r.name} の理由`).toBeGreaterThan(10)
    }
    // 対：ありえない行以外の行は、理由を持たない（確かめる行に「ありえない」が混ざらない）
    expect(ROWS.filter((r) => !r.name.startsWith('ありえない') && r.impossible)).toEqual([])
  })

  it('確かめるマスは、軸の全部の値に当たる（どの値も空振りでない）。数もちょうど', () => {
    const count = (axis: keyof typeof AXES, v: string) => realCells.filter((c) => c[axis] === v).length
    expect(count('対象', 'want')).toBe(69)
    expect(count('対象', 'staple')).toBe(69)
    expect(count('出来事', 'put')).toBe(108)
    expect(count('出来事', 'delete')).toBe(30)
    for (const [r, n] of [['204', 24], ['unsure', 24], ['429', 18], ['404', 24], ['401r', 24], ['401n', 24]] as const) expect(count('結果', r), `結果 ${r}`).toBe(n)
    for (const [s, n] of [['here', 46], ['left', 46], ['changed', 46], ['login', 0], ['reread', 0]] as const) expect(count('状況', s), `状況 ${s}`).toBe(n)
    for (const [s, n] of [['off', 36], ['on', 30], ['bad', 36], ['nokey', 36]] as const) expect(count('最初の状態', s), `最初の状態 ${s}`).toBe(n)
  })
})

// ---------------------------------------------------------------- 1 マスの実行
async function assertMineCell(c: Cell, bad: unknown) {
  const kind = c.対象 as MineKind
  const putting = c.出来事 === 'put'
  const init = c.最初の状態 as Init
  const startedOn = init === 'on'
  const other: MineKind = kind === 'want' ? 'staple' : 'want'
  // 作者（別の人に変わる先）にも、いまの種類が付いている状態にしておく（外すのとき）。前の人の返事が、新しい人の状態を書きかえたら見える
  const w = await openMine({ kind, init, bad, ownerHas: !putting })
  const { api, ctx, me, owner, r1, r2 } = w
  const path = `/api/recipes/${r1.id}/${kind}`
  expect(isMinePressed(ctx, kind), `前提：最初の状態（${init}）は、押している（真のときだけ）`).toBe(startedOn)
  if (c.結果 === '401n') api.revokeAllSessions() // 札を取り直せない

  // 要求は止めておく（本当に止まっているかを確かめる）
  const gate = api.hold(isMineChange(kind))
  api.clearCalls()
  click(needMineBtn(ctx, kind))
  await settle(4)
  expect(gate.pending, '要求が本当に止まっている').toBe(1)
  expect(gate.requests[0].method).toBe(putting ? 'PUT' : 'DELETE')
  expect(gate.requests[0].path).toBe(path)
  expect(isMinePressed(ctx, kind), '押した瞬間に、次の状態になる').toBe(putting)
  expect(isDisabled(needMineBtn(ctx, kind)), '送っている間は押せない').toBe(true)

  // 状況
  if (c.状況 === 'left') {
    await ctx.router.push(urlOf(r2))
    await settle(6)
  } else if (c.状況 === 'changed') {
    await switchUser(ctx, owner, urlOf(r1))
    await settle(6)
  }
  // 結果（止めていた要求に、決めた返事を返す）。人が変わったあとの 204 は、ログアウトで前の人の札が使えなくなり、そのまま通すと 401 になって成功の経路に入らないので、成功の返事そのものを返す
  switch (c.結果) {
    case 'unsure':
      gate.fail()
      break
    case '429':
      gate.respond(429, { code: 'collection_limit', detail: MINE_LIMIT_DETAIL[kind] })
      break
    case '404':
      gate.respond(404, { code: 'not_found', detail: MSG.notFound })
      break
    case '401r':
    case '401n':
      gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
      break
    case '204':
      if (c.状況 === 'changed') gate.respond(204)
      else gate.release()
      break
  }
  await settle(10)

  const requests = mineRequests(api, kind)
  const mineNow = api.mineHas(kind, me, r1)
  expect(api.mineHas(other, me, r1), 'もう一方の種類（別の表・別の数）は、巻き込まれない').toBe(true)
  expect(mineRequests(api, other), 'もう一方の種類の要求は送らない').toBe(0)
  const succeeded = c.結果 === '204' || c.結果 === '401r'
  const unchanged = !succeeded // 失敗・断られた・送り直さなかったときは、サーバーは押す前のまま

  // ---- 状況：人が変わった（設計書 2.2 節「送っている間に人が変わった」）：いまの画面に何も混ぜず、一言も出さず、新しい人の札で送り直さない
  if (c.状況 === 'changed') {
    expect(requests, '新しい人の札で送り直さない（要求は 1 回だけ）').toBe(1)
    expect(api.mineHas(kind, owner, r1), '新しい人の付け外しが変わらない（前の人の意図を、新しい人の名前で送らない）').toBe(!putting)
    expect(shownMineMessages(ctx), '前の人の一言を、新しい人の画面に出さない').toEqual([])
    expect(alertText(ctx), '前の人の帯を、新しい人の画面に出さない').toBe('')
    expect(ctx.pathname(), '新しい人の詳細に居る（ログイン画面へ引きもどさない）').toBe(`/recipes/${r1.id}`)
    // 新しい人の画面は、新しい人の状態（前の人の返事で書きかえない）
    if (kind === 'want') expect(isMinePressed(ctx, 'want'), '新しい人の押した状態のまま').toBe(!putting)
    else expect(stapleBtn(ctx), '新しい人の画面に、前の人の成功の画面（⭐）が残らない').toBeNull()
    return
  }

  // ---- 状況：離れた（別のレシピへ移った）
  if (c.状況 === 'left') {
    expect(ctx.pathname(), '移った先に居る（401 で取り直せなくても、別の画面から引きもどさない）').toBe(`/recipes/${r2.id}`)
    expect(isMinePressed(ctx, 'want'), '移った先の作りたいは押していない（前の画面の結果を混ぜない）').toBe(false)
    expect(stapleBtn(ctx), '移った先に ⭐ は出ない').toBeNull()
    expect(api.mineHas(kind, me, r2), '移った先のレシピには何も付かない').toBe(false)
    // 一言：成功（204）は出さない。結果が分からない・429・404 のときだけ、移った先に出す（設計書 2.2 節の表「離れた先」）
    const want: string[] =
      c.結果 === 'unsure' ? [mineLeftMessage('unsure', kind, TITLE_R1)] : c.結果 === '404' ? [mineLeftMessage('gone', kind, TITLE_R1)] : c.結果 === '429' ? [MINE_LIMIT_DETAIL[kind]] : []
    expect(shownMineMessages(ctx), `離れた先の一言（${c.結果}）`).toEqual(want)
    expect(ctx.has(mineUnsure(kind, putting)), 'いまの画面の言い方（もう一度押せます）は、移った先に出さない').toBe(false)
    expect(requests, c.結果 === '401r' ? '取り直して 1 回だけやり直す（要求は 2 回）' : '送り直さない（要求は 1 回）').toBe(c.結果 === '401r' ? 2 : 1)
    expect(mineNow, succeeded ? '成功は反映済みで消えない' : 'サーバーは押す前のまま').toBe(unchanged ? startedOn : putting)
    return
  }

  // ---- 状況：この画面にいる同じ人
  if (c.結果 === '401n') {
    expect(ctx.pathname(), '取り直せなければ、ログイン画面へ').toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じレシピ').toBe(`/recipes/${r1.id}`)
    expect(requests, '送り直さない').toBe(1)
    expect(mineNow, 'サーバーは押す前のまま').toBe(startedOn)
    // ログイン後に自動では付けない・外さない
    await ctx.logIn(me)
    await settle(8)
    expect(ctx.pathname(), 'ログインしたら同じレシピへ戻る').toBe(`/recipes/${r1.id}`)
    expect(mineRequests(api, kind), 'ログイン後に自動では付けない・外さない（要求は増えない）').toBe(1)
    expect(api.mineHas(kind, me, r1)).toBe(startedOn)
    if (kind === 'want') expect(isMinePressed(ctx, 'want'), '戻った画面は、サーバーの状態のとおり').toBe(startedOn)
    return
  }
  expect(ctx.pathname()).toBe(`/recipes/${r1.id}`)
  const btn = needMineBtn(ctx, kind)
  expect(requests, c.結果 === '401r' ? '札を取り直して 1 回だけやり直す（要求は 2 回）' : '要求は 1 回').toBe(c.結果 === '401r' ? 2 : 1)
  expect(mineNow, succeeded ? 'サーバーに付いた・外れた' : '通信が届いていない・断られたので、サーバーは押す前のまま').toBe(succeeded ? putting : startedOn)
  switch (c.結果) {
    case '204':
    case '401r':
      expect(isMinePressed(ctx, kind), '204 で確定').toBe(putting)
      expect(isDisabled(btn), '返事のあとは、また押せる').toBe(false)
      expect(alertText(ctx)).toBe('')
      expect(shownMineMessages(ctx)).toEqual([])
      break
    case 'unsure':
      expect(isMinePressed(ctx, kind), '押す前の状態に戻す').toBe(startedOn)
      expect(isDisabled(btn), 'そのまま押し直せる').toBe(false)
      expect(alertText(ctx), '一言を帯に出す').toContain(mineUnsure(kind, putting))
      expect(shownMineMessages(ctx), 'ほかの一言を重ねない').toEqual([mineUnsure(kind, putting)])
      expect(alertText(ctx), '結果が分からないので、できなかったとは言い切らない').not.toContain('できませんでした')
      break
    case '429':
      expect(isMinePressed(ctx, kind), '押す前の状態に戻す').toBe(startedOn)
      expect(isDisabled(btn), 'そのまま押し直せる').toBe(false)
      expect(alertText(ctx), 'detail をそのまま帯に出す（alertText は空白を除いた文字なので、detail も空白を除いて比べる）').toContain(squash(MINE_LIMIT_DETAIL[kind]))
      expect(alertText(ctx), '「分かりません」を付けない').not.toContain(UNSURE_WORD)
      expect(shownMineMessages(ctx)).toEqual([MINE_LIMIT_DETAIL[kind]])
      break
    case '404':
      expect(isMinePressed(ctx, kind), '「付いていない」の状態に落ち着く').toBe(false)
      expect(alertText(ctx), '「このレシピは削除されました」').toContain(MINE_RECIPE_GONE)
      expect(alertText(ctx), '404 に「分かりません」を付けない').not.toContain(UNSURE_WORD)
      expect(shownMineMessages(ctx)).toEqual([MINE_RECIPE_GONE])
      break
  }
}

describe('全マスの表：確かめるマスを 1 つずつ画面で実行する（形が外れた値は 4 つの値を別々に）', () => {
  it.each(runs.map((r) => [r.name, r] as const))('%s', async (_name, r) => {
    await assertMineCell(r.c, r.v)
  })
})
