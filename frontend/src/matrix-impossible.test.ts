// 全マスの表の「ありえない」の行を確かめる部品（testing/matrixRows.ts の impossibleProblems・checkNever）を、
// 悪い例の表（わざと壊した行）で止まることを確かめる。実物の表にだけ当てると、部品が壊れても緑になる（チェックリスト共通 3）。
// なぜ要るか：「ありえない」で除いたマスは流さないので、除きすぎると、起きるマスが黙って確かめられない（3-4 で 2 回。review-findings の「除きすぎ」の型）。
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { checkNever, impossibleProblems, classify, crossProduct, proofMismatch, sweepImpossibleSource, type Row } from './testing/matrixRows'
import { goTestProblems, loadRoadStatuses } from './testing/neverProofs'

const roads = {
  'POST /api/recipes/{id}/comments': [201, 200, 400, 401, 404, 409, 429],
  'DELETE /api/comments/{id}': [204, 401, 403, 404],
}

describe('impossibleProblems（ありえない行の理由の形）', () => {
  const ok: Row[] = [
    { name: 'ふつうの行', m: {} },
    { name: '押せない', m: {}, impossible: '押せない：送っている間は「コメントする」を押せない' },
    { name: '製品にない道', m: {}, impossible: '製品にない道：同じ画面のままログインする道がない' },
    { name: '定義上ない', m: {}, impossible: '定義上ない：読み直していない状況には、読み直しの返事がない' },
    { name: '返らない', m: {}, impossible: '返らない：書く道は 403・204 を返さない', never: { road: 'POST /api/recipes/{id}/comments', status: [403, 204] } },
  ]
  it('良い行は、どれも問題なし', () => {
    for (const r of ok) expect(impossibleProblems(r), r.name).toEqual([])
  })

  // 悪い例：[行, 出るはずの問題の一部]
  const bad: [Row, string][] = [
    [{ name: '種類なし', m: {}, impossible: '書く道は 403 を返さない' }, '種類'],
    [{ name: '知らない種類', m: {}, impossible: 'たぶんない：そういうことは起きない' }, '種類'],
    [{ name: '全角でないコロン', m: {}, impossible: '押せない:送っている間は押せない' }, '種類'],
    [{ name: '理由が短い', m: {}, impossible: '押せない：ない' }, '短い'],
    [{ name: '結果が同じ', m: {}, impossible: '定義上ない：その返事をもとから捨てるので、札切れでも結果が同じ' }, '結果が同じ'],
    [{ name: '効かない', m: {}, impossible: '定義上ない：離れたあとの返事は捨てる。順番は効かない' }, '効かない'],
    [{ name: '同じ判定', m: {}, impossible: '定義上ない：読み方によらず同じ判定を通るので、開くのマスで見る' }, '同じ判定を通る'],
    [{ name: '区別', m: {}, impossible: '定義上ない：札切れと人が変わったの区別がつかないので除く' }, '区別がつかない'],
    [{ name: '返らないの道なし', m: {}, impossible: '返らない：書く道は 403 を返さない' }, 'never'],
    [{ name: '道の形が変', m: {}, impossible: '返らない：書く道は 403 を返さない', never: { road: 'comments', status: [403] } }, '道'],
    [{ name: '状態が空', m: {}, impossible: '返らない：書く道は何も返さない', never: { road: 'POST /api/recipes/{id}/comments', status: [] } }, '状態'],
    [{ name: '状態が範囲外', m: {}, impossible: '返らない：書く道は 4030 を返さない', never: { road: 'POST /api/recipes/{id}/comments', status: [4030] } }, '状態'],
    [{ name: 'ほかの種類に never', m: {}, impossible: '押せない：送っている間は押せない', never: { road: 'POST /api/recipes/{id}/comments', status: [403] } }, 'never'],
    [{ name: 'ふつうの行に never', m: {}, never: { road: 'POST /api/recipes/{id}/comments', status: [403] } }, 'never'],
  ]
  it.each(bad.map(([r, w]) => [r.name, r, w] as const))('悪い例「%s」を止める', (_n, row, want) => {
    const p = impossibleProblems(row)
    expect(p.length, `問題が出ない：${JSON.stringify(row)}`).toBeGreaterThan(0)
    expect(p.join('／')).toContain(want)
  })
  it('classify は、理由の形が悪い行があると例外で止まる（classify を通る表は、全部この検査を通る）', () => {
    const axes = { x: ['a', 'b'] }
    expect(() => classify(crossProduct(axes), [{ name: 'a', m: { x: ['a'] } }, { name: 'b', m: { x: ['b'] }, impossible: '理由' }])).toThrow('種類')
    expect(() => classify(crossProduct(axes), [{ name: 'a', m: { x: ['a'] } }, { name: 'b', m: { x: ['b'] }, impossible: '押せない：b は押すボタンがない' }])).not.toThrow()
  })
})

describe('checkNever（「返らない」を、本物のサーバーの表から作った一覧と突き合わせる）', () => {
  const row = (name: string, road: string, status: number[], when?: string): Row => ({
    name,
    m: {},
    impossible: `返らない：${name}（テスト用の理由の文）`,
    never: when ? { road, status, when } : { road, status },
  })
  it('一覧にない状態だけを「返らない」と言う行は通る。ほかの種類の行は見ない', () => {
    const r = checkNever([row('書く403', 'POST /api/recipes/{id}/comments', [403]), { name: 'x', m: {}, impossible: '押せない：押すボタンがない行' }], roads)
    expect(r).toEqual({ wrong: [], needProof: [] })
  })
  it('悪い例：一覧にある状態を「返らない」と言う（本物は返す）→ wrong に、その状態つきで出る', () => {
    const r = checkNever([row('消す404', 'DELETE /api/comments/{id}', [418, 404])], roads)
    expect(r.wrong).toEqual(['消す404：DELETE /api/comments/{id} は 404 を返す（本物のサーバーの表）'])
  })
  it('条件つき（when）と、一覧にない道は、偽のサーバーで流す確かめ（needProof）に回す', () => {
    const r = checkNever(
      [row('条件つき', 'DELETE /api/comments/{id}', [404], 'コメントが生きているとき'), row('一覧にない道', 'PUT /api/me/dismissed/{id}', [429])],
      roads,
    )
    expect(r).toEqual({ wrong: [], needProof: ['条件つき', '一覧にない道'] })
  })
  it('欄つきの主張（field。「fields.revengeOf の 400 は返らない」）は、道全体の状態の一覧では確かめられないので、偽のサーバーで流す', () => {
    const r = checkNever([{ name: '欄つき', m: {}, impossible: '返らない：revengeOf を送らないので、その欄の 400 は返らない', never: { road: 'POST /api/recipes/{id}/comments', status: [400], field: 'revengeOf' } }], roads)
    expect(r).toEqual({ wrong: [], needProof: ['欄つき'] })
  })
  it('悪い例：欄の名前が空の主張は止める', () => {
    expect(impossibleProblems({ name: 'x', m: {}, impossible: '返らない：その欄の 400 は返らない（テスト）', never: { road: 'POST /api/recipes', status: [400], field: '' } }).join('／')).toContain('欄')
  })
  it('条件つきでも、一覧にない状態なら、条件によらず返らないので wrong にしない（needProof にだけ回す）', () => {
    const r = checkNever([row('条件つき 418', 'DELETE /api/comments/{id}', [418], 'いつでも')], roads)
    expect(r).toEqual({ wrong: [], needProof: ['条件つき 418'] })
  })
})

describe('proofMismatch（偽のサーバーで流す確かめが、要る行とちょうど同じか）', () => {
  it('同じなら空', () => {
    expect(proofMismatch(['a', 'b'], ['b', 'a'])).toEqual({ missing: [], extra: [] })
  })
  it('悪い例：要るのに確かめがない行（missing）・要らない行の確かめ（extra）を出す', () => {
    expect(proofMismatch(['a', 'b'], ['b', 'c'])).toEqual({ missing: ['a'], extra: ['c'] })
    expect(proofMismatch([], ['x'])).toEqual({ missing: [], extra: ['x'] })
  })
})

describe('goTestProblems（「返らない」を本物のサーバーの Go のテストで確かめる、と書いた行の指す先）', () => {
  const src = 'func TestNever_A(t *testing.T) {\n\tif _, bad := f["revengeOf"]; bad {}\n}\n\nfunc TestOther(t *testing.T) {\n\t_ = "parentRecipeId"\n}\n'
  it('ある名前で、その本体に欄の名前があれば問題なし', () => {
    expect(goTestProblems(src, 'TestNever_A', 'revengeOf')).toEqual([])
  })
  it('悪い例：ない名前・本体に欄の名前がない（ほかのテストにだけある）を止める', () => {
    expect(goTestProblems(src, 'TestNever_B', 'revengeOf').join('／')).toContain('ない')
    expect(goTestProblems(src, 'TestNever_A', 'parentRecipeId').join('／')).toContain('parentRecipeId')
  })
  it('道のメソッドを渡すと、本体にそのメソッド（"DELETE" など）があるかも見る（ほかの道のテストを指していたら止める）', () => {
    const s = 'func TestMine(t *testing.T) {\n\tmark(k, "DELETE", tok)\n}\n'
    expect(goTestProblems(s, 'TestMine', undefined, 'DELETE')).toEqual([])
    expect(goTestProblems(s, 'TestMine', undefined, 'PUT').join('／')).toContain('PUT')
  })
})

describe('loadRoadStatuses（本物のサーバーの表から作った一覧を読む）', () => {
  it('5 つの道があり、消す道は 401・403・404・204 と 500 を返す（Go の TestRoadStatuses_MatchMatrix が表と同じことを縛る）', () => {
    const r = loadRoadStatuses()
    expect(Object.keys(r).sort()).toEqual([
      'DELETE /api/comments/{id}',
      'DELETE /api/recipes/{id}/favorite',
      'GET /api/recipes/{id}/comments',
      'POST /api/recipes/{id}/comments',
      'PUT /api/recipes/{id}/favorite',
    ])
    expect(r['DELETE /api/comments/{id}']).toEqual([204, 401, 403, 404, 500])
  })
})

describe('sweepImpossibleSource（テストのファイルの文字から、ありえない行の理由を読み出して調べる）', () => {
  it('良い例：種類つきの理由は、引用符の種類（\' " `）によらず読めて、問題なし', () => {
    const src = [
      "{ name: 'a', m: {}, impossible: '押せない：送っている間は押せない' },",
      '{ name: "b", m: {}, impossible: "定義上ない：読み直していないので返事がない" },',
      '{ name: `c`, m: {}, impossible: `製品にない道：同じ画面のままログインする道がない` },',
      "{ name: 'd', m: {},\n    impossible:\n      '返らない：書く道は 403 を返さない', never: { road: 'POST /api/x', status: [403] } },",
      'describeNeverProofs(ROWS, {})',
    ].join('\n')
    expect(sweepImpossibleSource(src)).toEqual({ count: 4, problems: [] })
  })
  it('悪い例：種類のない理由・「結果が同じ」の言い回しを、文の頭つきで出す', () => {
    const r = sweepImpossibleSource("impossible: '書く道は 403 を返さない',\nimpossible: '定義上ない：札切れでも結果が同じなので除く行'")
    expect(r.count).toBe(2)
    expect(r.problems.join('／')).toContain('書く道は 403')
    expect(r.problems.join('／')).toContain('結果が同じ')
  })
  it('名前 1 つの値は、同じファイルの const の文字を読んで調べる（良い文なら通り、悪い文なら止める）', () => {
    expect(sweepImpossibleSource("const WHY = '押せない：送っている間は押せない'\nrow({ impossible: WHY })")).toEqual({ count: 1, problems: [] })
    const bad = sweepImpossibleSource("const WHY = 'ボタンがない'\nrow({ impossible: WHY })")
    expect(bad.problems.join('／')).toContain('ボタンがない')
  })
  it('悪い例：理由が文字でない（const のない名前・式）と読めないので止める（数え漏れにしない）', () => {
    const r = sweepImpossibleSource('impossible: WHY,\nimpossible: cond ? "a" : "b"')
    expect(r.count).toBe(2)
    expect(r.problems).toHaveLength(2)
    expect(r.problems.join('／')).toContain('文字で書く')
  })
  it('悪い例：「返らない」の行があるのに describeNeverProofs を呼ばないファイルは止める', () => {
    const r = sweepImpossibleSource("impossible: '返らない：書く道は 403 を返さない行'")
    expect(r.problems.join('／')).toContain('describeNeverProofs')
  })
  it('悪い例：Row に「流さない印」の欄（same・skip・defer・later）を足した表は止める（impossible 以外で除く道を作らない）', () => {
    for (const f of ['same', 'skip', 'deferred', 'later']) {
      const r = sweepImpossibleSource(`type MRow = Row & { ${f}?: string }\nconst x = 1`)
      expect(r.problems.join('／'), f).toContain('流さない印')
    }
    expect(sweepImpossibleSource('type PlanRow = Row & { want?: CommentPlan }').problems, '期待の欄（want）は止めない').toEqual([])
  })
  it('文字の中の ${…}（テンプレート）は、読んだまま調べる（頭の種類は文字で書く）', () => {
    expect(sweepImpossibleSource('impossible: `押せない：${tag} のときは、押すボタンがない`').problems).toEqual([])
    expect(sweepImpossibleSource('impossible: `${kind}：押すボタンがない（頭が式）`').problems).toHaveLength(1)
  })
})

describe('実物：画面のテストのファイル全部の、ありえない行の理由', () => {
  // src の下の *.test.ts と testing/*.ts を全部読む（このファイル自身は悪い例を書いてあるので除く）
  const files = [
    ...readdirSync(__dirname, { withFileTypes: true }).filter((d) => !d.isDirectory() && d.name.endsWith('.test.ts')).map((d) => d.name),
    ...readdirSync(`${__dirname}/testing`, { withFileTypes: true }).filter((d) => !d.isDirectory() && d.name.endsWith('.ts')).map((d) => `testing/${d.name}`),
  ].filter((f) => f !== 'matrix-impossible.test.ts' && f !== 'testing/matrixRows.ts')
  it('どのファイルの理由も、種類つきで「結果が同じ」の形がない', () => {
    const problems = files.flatMap((f) => sweepImpossibleSource(readFileSync(`${__dirname}/${f}`, 'utf8')).problems.map((p) => `${f}：${p}`))
    expect(problems).toEqual([])
  })
  it('読んだ理由の数は、ファイルごとにちょうど（読み出しが壊れて 0 件で緑にならない。表の行を足し引きしたら、ここも直す）', () => {
    const counts = Object.fromEntries(
      files.map((f) => [f, sweepImpossibleSource(readFileSync(`${__dirname}/${f}`, 'utf8')).count] as const).filter(([, n]) => n > 0),
    )
    expect(counts).toEqual({
      'comment-list-matrix.test.ts': 3,
      'commentPlan.test.ts': 15,
      'comments-matrix.test.ts': 12,
      'cooks-matrix.test.ts': 12,
      'favorite-toggle-matrix.test.ts': 4,
      'mine-dismiss-matrix.test.ts': 7,
      'mine-list-matrix.test.ts': 4,
      'mine-remove-matrix.test.ts': 7,
      'mine-revenge-matrix.test.ts': 7,
      'mine-toggle-matrix.test.ts': 5,
      'new-revenge-matrix.test.ts': 23,
      'tips-doc.test.ts': 1,
      'tips-matrix.test.ts': 8,
    })
  })
})
