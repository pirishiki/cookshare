// 全マスの表の「ありえない」の行を確かめる部品（testing/matrixRows.ts の impossibleProblems・checkNever）を、
// 悪い例の表（わざと壊した行）で止まることを確かめる。実物の表にだけ当てると、部品が壊れても緑になる（チェックリスト共通 3）。
// なぜ要るか：「ありえない」で除いたマスは流さないので、除きすぎると、起きるマスが黙って確かめられない（3-4 で 2 回。review-findings の「除きすぎ」の型）。
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { checkNever, checkNeverReal, impossibleProblems, classify, crossProduct, proofMismatch, reasonProblems, seenOf, sweepImpossibleSource, testTitles, timedProblems, timeNote, type Row } from './testing/matrixRows'
import { goTestProblems, loadRoadStatuses, loadRoadStatusesWhen } from './testing/neverProofs'
import { before, classifyOrders, permutations } from './testing/orderMatrix'

const roads = {
  'POST /api/recipes/{id}/comments': [201, 200, 400, 401, 404, 409, 429],
  'DELETE /api/comments/{id}': [204, 401, 403, 404],
}

describe('impossibleProblems（ありえない行の理由の形）', () => {
  const ok: Row[] = [
    { name: 'ふつうの行', m: {} },
    { name: '押せない', m: {}, impossible: '押せない：送っている間は「コメントする」を押せない（確かめ：「2 回押しは 1 回だけ送る」）' },
    { name: '製品にない道', m: {}, impossible: '製品にない道：同じ画面のままログインする道がない（確かめ：「ログイン画面へ移る場面」・「離れた先に一言を出す」）' },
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
    expect(() => classify(crossProduct(axes), [{ name: 'a', m: { x: ['a'] } }, { name: 'b', m: { x: ['b'] }, impossible: '理由' }], { timed: [], untimed: ['x'] })).toThrow('種類')
    expect(() => classify(crossProduct(axes), [{ name: 'a', m: { x: ['a'] } }, { name: 'b', m: { x: ['b'] }, impossible: '押せない：b は押すボタンがない（確かめ：「b は押すボタンがない場面」）' }], { timed: [], untimed: ['x'] })).not.toThrow()
  })
  it('時点の軸（2026-11-28 の F1）：時点の入る軸に触れて除く行は「（時点：…）」がないと止まる。触れない行・時点を書いた行は通る。表にない軸を時点にすると止まる', () => {
    const axes = { 状況: ['here', 'left'], 押す: ['none', 'yes'] }
    const cells = crossProduct(axes)
    const run: Row = { name: '流す', m: { 押す: ['none'] } }
    const bad: Row = { name: '除く', m: { 状況: ['left'], 押す: ['yes'] }, impossible: '押せない：離れたあとは押せない（確かめ：「b は押すボタンがない場面」）' }
    const good: Row = { ...bad, impossible: '押せない：離れたあとは押せない（時点：押すのは離れたあと）（確かめ：「b は押すボタンがない場面」）' }
    const rest: Row = { name: '残り', m: { 状況: ['here'], 押す: ['yes'] } }
    expect(() => classify(cells, [run, bad, rest], { timed: ['状況'], untimed: ['押す'] })).toThrow('時点')
    expect(() => classify(cells, [run, good, rest], { timed: ['状況'], untimed: ['押す'] })).not.toThrow()
    expect(() => classify(cells, [run, bad, rest], { timed: [], untimed: ['状況', '押す'] }), '時点の軸がなければ止めない').not.toThrow()
    expect(() => classify(cells, [run, good, rest], { timed: ['ない軸'], untimed: ['状況', '押す'] })).toThrow('表の軸にない')
    // 2026-11-28、再レビュー 3 回目の小さい指摘：時点の軸を timed に書き忘れると、時点の検査をすり抜けた。どの軸もちょうど片方に書かせる
    expect(() => classify(cells, [run, bad, rest], { timed: [], untimed: ['押す'] }), '状況を書き忘れた').toThrow('timed にも untimed にもない')
    expect(() => classify(cells, [run, good, rest], { timed: ['状況'], untimed: ['状況', '押す'] }), '両方に書いた').toThrow('両方にある')
    expect(() => classify(cells, [run, good, rest], { timed: ['状況'], untimed: ['押す', 'ない軸'] })).toThrow('表の軸にない')
    // （時点：…）の中身が空・短いものは止める
    const empty: Row = { ...bad, impossible: '押せない：離れたあとは押せない（時点：）（確かめ：「b は押すボタンがない場面」）' }
    const short: Row = { ...bad, impossible: '押せない：離れたあとは押せない（時点：あと）（確かめ：「b は押すボタンがない場面」）' }
    expect(() => classify(cells, [run, empty, rest], { timed: ['状況'], untimed: ['押す'] })).toThrow('中身が短い')
    expect(() => classify(cells, [run, short, rest], { timed: ['状況'], untimed: ['押す'] })).toThrow('中身が短い')
    // 2026-11-28、再レビュー 4 回目：入れ子のかっこは中身に数えず、閉じていないものは止める
    expect(timeNote('押せない：x（時点：返事（遅れた）が届いた時点のあとで押す）')).toBe('返事が届いた時点のあとで押す')
    expect(timeNote('押せない：x（時点：abcdefghij')).toBe('unclosed')
    expect(timeNote('押せない：x（時点：（確かめ：「abcdefgh」））')).toBe('')
    expect(timeNote('押せない：時点の書きのない理由')).toBeNull()
    const nestedOnly: Row = { ...bad, impossible: '押せない：離れたあとは押せない（時点：（確かめ：「b は押すボタンがない場面」））' }
    expect(() => classify(cells, [run, nestedOnly, rest], { timed: ['状況'], untimed: ['押す'] })).toThrow('中身が短い')
    const unclosed: Row = { ...bad, impossible: '押せない：離れたあとは押せない（確かめ：「b は押すボタンがない場面」）（時点：押すのは離れたあと' }
    expect(() => classify(cells, [run, unclosed, rest], { timed: ['状況'], untimed: ['押す'] })).toThrow('閉じていない')
  })
  it('時点の軸（2026-11-28 の R1）：時点の軸を m に書かない除く行は、その軸の全部の値を巻き込むので止まる。ふつうの行・時点を書いた行は通る', () => {
    const noTimed: Row = { name: 'x', m: { 押す: ['yes'] }, impossible: '押せない：押すボタンがない行（確かめ：「b は押すボタンがない場面」）' }
    const p = timedProblems([noTimed], ['状況'], ['状況', '押す'])
    expect(p).toHaveLength(1)
    expect(p[0]).toContain('m に書かず、全部の値を巻き込んで除く')
    expect(p[0]).toContain('状況')
    expect(timedProblems([{ ...noTimed, impossible: `${noTimed.impossible}（時点：いつの状況でも押すボタンがない）` }], ['状況'], ['状況', '押す'])).toEqual([])
    expect(timedProblems([{ name: 'ふつう', m: { 押す: ['yes'] } }], ['状況'], ['状況', '押す']), '流す行は止めない').toEqual([])
    // 書いた軸と書かない軸が両方あるときは、両方を名前で知らせる
    const both = timedProblems([{ ...noTimed, m: { 状況: ['left'] } }], ['状況', '届く順'], ['状況', '届く順', '押す'])
    expect(both[0]).toContain('（状況）に触れて除く')
    expect(both[0]).toContain('（届く順）を m に書かず')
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
    const r = checkNever([row('書く403', 'POST /api/recipes/{id}/comments', [403]), { name: 'x', m: {}, impossible: '押せない：押すボタンがない行（確かめ：「x の押すボタンがない場面」）' }], roads)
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

describe('checkNeverReal（偽のサーバーで流す条件つきの主張を、本物の側と結びつける。2026-11-28 の R2）', () => {
  const whenRoads = { 'DELETE /api/comments/{id}': { 'レシピが消えた': [401, 404, 500] } }
  const row = (never: Row['never']): Row => ({ name: 'x', m: {}, impossible: '返らない：テスト用の理由の文（十分な長さ）', never })
  it('良い例：表がある道は real、表がない道は realTest。条件なしの行は見ない', () => {
    expect(checkNeverReal([row({ road: 'DELETE /api/comments/{id}', status: [403, 204], when: '消えた', real: 'レシピが消えた' })], whenRoads)).toEqual([])
    expect(checkNeverReal([row({ road: 'PUT /api/tips/{id}/thanks', status: [404], when: '生きている', realTest: 'TestNever_X' })], whenRoads)).toEqual([])
    expect(checkNeverReal([row({ road: 'DELETE /api/comments/{id}', status: [403] })], whenRoads)).toEqual([])
  })
  const bad: [string, Row['never'], string][] = [
    ['表がある道で real がない', { road: 'DELETE /api/comments/{id}', status: [403], when: '消えた' }, 'real'],
    ['表にない条件の名前', { road: 'DELETE /api/comments/{id}', status: [403], when: '消えた', real: 'ちがう条件' }, 'にない'],
    ['本物の表は、その条件で返す', { road: 'DELETE /api/comments/{id}', status: [404], when: '消えた', real: 'レシピが消えた' }, '404 を返す'],
    ['表がある道に realTest を書いた', { road: 'DELETE /api/comments/{id}', status: [403], when: '消えた', real: 'レシピが消えた', realTest: 'TestX' }, 'realTest ではなく'],
    ['表がない道で realTest がない', { road: 'PUT /api/tips/{id}/thanks', status: [404], when: '生きている' }, 'realTest'],
    ['表がない道に real を書いた', { road: 'PUT /api/tips/{id}/thanks', status: [404], when: '生きている', real: 'x', realTest: 'TestX' }, 'real ではなく'],
    ['表がない道で realTest が空の一覧', { road: 'PUT /api/tips/{id}/thanks', status: [404], when: '生きている', realTest: [] }, 'realTest'],
  ]
  it.each(bad)('悪い例「%s」を止める', (_n, nv, want) => {
    const p = checkNeverReal([row(nv)], whenRoads)
    expect(p.length, JSON.stringify(nv)).toBeGreaterThan(0)
    expect(p.join('／')).toContain(want)
  })
  it('loadRoadStatusesWhen（本物の表から作った条件つきの一覧）を読める。コメントを消す道の「レシピが消えた」は 403・204 を返さない', () => {
    const w = loadRoadStatusesWhen()
    expect(w['DELETE /api/comments/{id}']['レシピが消えた']).toEqual([401, 404, 500])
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
  it('状態を渡すと、本体（コメントを除く）にその数字があるかも見る（2026-11-28 の F7）。1404 のような別の数の一部は数えない', () => {
    const s = 'func TestX(t *testing.T) {\n\tif code == 404 { t.Error("x") }\n\t// 429 はコメントの中\n\t_ = 1204\n}\n'
    expect(goTestProblems(s, 'TestX', undefined, undefined, [404])).toEqual([])
    expect(goTestProblems(s, 'TestX', undefined, undefined, [429]).join('／'), 'コメントの中の数字は数えない').toContain('429')
    expect(goTestProblems(s, 'TestX', undefined, undefined, [204]).join('／'), '1204 の一部は数えない').toContain('204')
  })
})

describe('loadRoadStatuses（本物のサーバーの表から作った一覧を読む）', () => {
  it('7 つの道（3-6 のフォローの 2 つを足した）があり、消す道は 401・403・404・204 と 500 を返す（Go の TestRoadStatuses_MatchMatrix が表と同じことを縛る）', () => {
    const r = loadRoadStatuses()
    expect(Object.keys(r).sort()).toEqual([
      'DELETE /api/comments/{id}',
      'DELETE /api/recipes/{id}/favorite',
      'DELETE /api/users/{id}/follow',
      'GET /api/recipes/{id}/comments',
      'POST /api/recipes/{id}/comments',
      'PUT /api/recipes/{id}/favorite',
      'PUT /api/users/{id}/follow',
    ])
    expect(r['DELETE /api/users/{id}/follow']).toEqual([204, 400, 401, 404, 500]) // 外すは上限で断らない（429 がない）
    expect(r['DELETE /api/comments/{id}']).toEqual([204, 401, 403, 404, 500])
  })
})

describe('sweepImpossibleSource（テストのファイルの文字から、ありえない行の理由を読み出して調べる）', () => {
  it('良い例：種類つきの理由は、引用符の種類（\' " `）によらず読めて、問題なし', () => {
    const src = [
      'const rows = [',
      "{ name: 'a', m: {}, impossible: '押せない：送っている間は押せない（確かめ：「2 回押しは 1 回だけ送る」）' },",
      '{ name: "b", m: {}, impossible: "定義上ない：読み直していないので返事がない" },',
      '{ name: `c`, m: {}, impossible: `製品にない道：同じ画面のままログインする道がない（確かめ：「離れた先に一言を出す」）` },',
      "{ name: 'd', m: {},\n    impossible:\n      '返らない：書く道は 403 を返さない', never: { road: 'POST /api/x', status: [403] } },",
      ']',
      'describeNeverProofs(ROWS, {})',
    ].join('\n')
    expect(sweepImpossibleSource(src)).toEqual({ count: 4, problems: [], seen: ['2 回押しは 1 回だけ送る', '離れた先に一言を出す'] })
  })
  it('悪い例：種類のない理由・「結果が同じ」の言い回しを、文の頭つきで出す', () => {
    const r = sweepImpossibleSource("const rows = [{ impossible: '書く道は 403 を返さない' },\n{ impossible: '定義上ない：札切れでも結果が同じなので除く行' }]")
    expect(r.count).toBe(2)
    expect(r.problems.join('／')).toContain('書く道は 403')
    expect(r.problems.join('／')).toContain('結果が同じ')
  })
  it('名前 1 つの値は、同じファイルの const の文字を読んで調べる（良い文なら通り、悪い文なら止める）', () => {
    expect(sweepImpossibleSource("const WHY = '押せない：送っている間は押せない（確かめ：「2 回押しは 1 回だけ送る」）'\nrow({ impossible: WHY })")).toEqual({ count: 1, problems: [], seen: ['2 回押しは 1 回だけ送る'] })
    const bad = sweepImpossibleSource("const WHY = 'ボタンがない'\nrow({ impossible: WHY })")
    expect(bad.problems.join('／')).toContain('ボタンがない')
  })
  it('悪い例：理由が文字でない（const のない名前・式）と読めないので止める（数え漏れにしない）', () => {
    const r = sweepImpossibleSource('const rows = [{ impossible: WHY },\n{ impossible: cond ? "a" : "b" }]')
    expect(r.count).toBe(2)
    expect(r.problems.filter((p) => p.includes('文字で書く'))).toHaveLength(2)
    // 式（cond ? … : …）の理由の欄は、構文解析の網も「マスを除く宣言」として止める（理由の欄は文字か名前 1 つだけ）。名前 1 つ（WHY）は止めない
    expect(r.problems.filter((p) => p.includes('マスを除く宣言'))).toHaveLength(1)
    expect(r.problems).toHaveLength(3)
  })
  it('悪い例：「返らない」の行があるのに describeNeverProofs を呼ばないファイルは止める', () => {
    const r = sweepImpossibleSource("const row = { impossible: '返らない：書く道は 403 を返さない行' }")
    expect(r.problems.join('／')).toContain('describeNeverProofs')
  })
  it('悪い例：Row に「流さない印」の欄（same・skip・defer・later）を足した表は止める（impossible 以外で除く道を作らない）', () => {
    for (const f of ['same', 'skip', 'deferred', 'later']) {
      const r = sweepImpossibleSource(`type MRow = Row & { ${f}?: string }\nconst x = 1`)
      expect(r.problems.join('／'), f).toContain('流さない印')
    }
    expect(sweepImpossibleSource('type PlanRow = Row & { want?: CommentPlan }').problems, '期待の欄（want）は止めない').toEqual([])
  })
  it('悪い例：「impossible:」の行以外の書き方でマスを除く宣言（配列・関数・数え）を止める（2026-11-28 の M3。網から漏れた 2 つの表の形）', () => {
    // 例は、構文解析できる完全なコードで書く（2026-11-28、再レビュー 3 回目の推奨 2 で、検査を TypeScript の構文解析にした。読めないソースは止まる）
    const bads = [
      'const IMPOSSIBLE: { name: string; hit: (c: Cell) => boolean }[] = []',
      'const impossible = (c: { 結果: string }) => true',
      'function isImpossible(c: Cell) {}',
      'let impossible = 0',
      'const excluded = cells.filter((c) => c.a === 1)',
      'export const 除くマス = new Set()',
      'const ありえない組 = [1, 2]',
      // 2026-11-28、再レビュー 1 回目の F4 で足した悪い例（前はすり抜けた）
      'const 除外マス = new Set()',
      'const SKIP_CELLS = [1]',
      'const unreachable = cells.filter((c) => c.a)',
      'const NOT_POSSIBLE = [1]',
      'const 対象外 = [1]',
      'const IMPOSSIBLE = [1] // r.impossible',
      'const IMPOSSIBLE = rows.concat(rows.map((r) => r.impossible))',
      'const a = 1, impossible = 2',
      'const { impossible } = x',
      // 2026-11-28、再レビュー 2 回目の R6 で足した悪い例（前はすり抜けた 7 通り）
      'async function isImpossible(c: Cell) {}',
      'export default function excludeCells(c: Cell) {}',
      'const {\n  a,\n  impossible,\n} = x',
      'foo(); const impossible = new Set()',
      'const impossible = new Set(ROWS.filter((r) => r.impossible || r.name === "x"))',
      'const { a: impossibleCells } = x',
      'import { classify as excludeCells } from "./x"',
      'let a = 1; let impossible = 2',
      // 2026-11-28、再レビュー 3 回目の推奨 2 で足した悪い例（字で拾う形ではすり抜けた）
      'class A { isImpossible(c: Cell) { return true } }',
      'const o = { excludeCell(c: Cell) { return true } }',
      'const o = { excludeCell: (c: Cell) => true }',
      'import { impossibleCells } from "./x"',
      'obj.impossibleCells = cells.filter((c) => c.a)',
      "const re = /'/; const impossible = (c: Cell) => true; const z = 'a'",
      'const re = /"/; const impossible = 1',
      'const re = /\\//; const impossible = 1',
      'function t() { const excluded = cells.filter((c) => c.a) }',
      'const r = { impossible: (c: Cell) => c.a === 1 }',
      'const impossibleCells = cells.filter((c) => c.a)',
      'const t = { impossibleCells: cells.filter((c) => c.a) }',
      "describe('x', () => { const skipped = new Set(cells.filter((c) => c.a)) })",
      // 2026-11-28、再レビュー 4 回目の推奨 4：Row から作った一覧のふりをして、別の一覧を混ぜる形
      'const impossibleCells = ROWS.filter((r) => r.impossible).concat(OTHER)',
      'const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap(() => OTHER))',
      'const impossible = ROWS.filter((r) => r.impossible).map(() => 1).concat([1])',
      'const impossible = OTHER.filter((r) => r.impossible)',
      'const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)).concat(OTHER))',
      // 2026-11-28、再レビュー 4 回目の小さい指摘：網が見ていなかった書き方
      'enum Impossible { A }',
      'enum E { impossible }',
      'namespace impossible { export const a = 1 }',
      'impossible: for (const c of cells) { break impossible }',
      'const o = { [`impossible${k}`]: (c: Cell) => true }',
      'Object.defineProperty(o, "impossible", { value: 1 })',
      'Reflect.set(o, "excluded", cells)',
      '[o.impossible] = [cells]',
      '({ x: o.impossible } = y)',
      'class A { constructor(public impossible = (c: Cell) => true) {} }',
      "const m = { 'impossible.ts': (c: Cell) => true }", // ファイルの名前のキーでも、値が文字でなければ止める
      // 2026-11-28、再レビュー 5 回目の推奨 3：網が見ていなかった書き方
      'for (o.impossible of xs) use(o)',
      "for (o['excluded'] in m) use(o)",
      'export * as impossible from "./x"',
      'import impossible = require("./x")',
    ]
    // 止まらなかった例を全部並べる（最初の 1 つで止めない。どの例がすり抜けたかが全部分かる）
    const missed = bads.filter((b) => !sweepImpossibleSource(b).problems.join('／').includes('マスを除く宣言'))
    expect(missed).toEqual([])
  })
  it('良い例：Row の impossible から作った一覧・読む所・型は止めない', () => {
    const goods = [
      'const impossible = new Set(ROWS.filter((r) => r.impossible).flatMap((r) => result.byRow.get(r.name)!.map(label)))',
      'const impossibleDel = namesOf((r) => !!r.impossible)',
      'if (row.impossible) continue',
      'type Row = { impossible?: string }',
      "  // const IMPOSSIBLE はコメントの中の言葉（行頭が // なので宣言ではない）",
      // 2026-11-28 の R6：文字・行の途中のコメントの中の宣言の形は、宣言ではない
      "const why = 'const impossible = 1 は文字'",
      'const a = 1 /* const impossible = 2 */',
      'for (const [name, cells] of byRow) use(name, cells)',
      // 2026-11-28、再レビュー 3 回目の推奨 2：構文解析にしたあとも止めない形
      "const re = /'/; const x = 1",
      'const t = { cells: 0, impossibleCells: 0 }; t2.impossibleCells += t.impossibleCells',
      "describeNeverProofs('表', ROWS, { 'ありえない：もう気にしないの 429': { goTest: 'TestNever_DismissNo429' } })",
      "const rule = { name: 'a', impossible: '定義上ない：1 は並びに出てこない決まり', violates: (c: { v: number }) => c.v === 1 }",
      'const s = `テンプレートの ${`入れ子の const impossible = 1`} 中`',
    ]
    for (const g of goods) expect(sweepImpossibleSource(g).problems, g).toEqual([])
    // ファイルの名前のキーと文字の値は、source-readers.test.ts の一覧のときだけ許す（2026-11-28、再レビュー 5 回目の小さい指摘）
    const legacy = "const LEGACY = { 'matrix-impossible.test.ts': 'テストのファイル全部を読む' }"
    expect(sweepImpossibleSource(legacy, 'source-readers.test.ts').problems).toEqual([])
    expect(sweepImpossibleSource(legacy, 'other.test.ts').problems.join('／'), 'ほかのファイルでは止める').toContain('マスを除く宣言')
  })
  it('文字の中の ${…}（テンプレート）は、読んだまま調べる（頭の種類は文字で書く）', () => {
    expect(sweepImpossibleSource('const row = { impossible: `押せない：${tag} のときは、押すボタンがない（確かめ：「押せないことを確かめる」）` }').problems).toEqual([])
    expect(sweepImpossibleSource('const row = { impossible: `${kind}：押すボタンがない（頭が式）` }').problems).toHaveLength(1)
    // 2026-11-28、再レビュー 4 回目：構文解析で読むので、コメント・文字の中の impossible: は理由に数えない。ラベル文の impossible: は網が止める
    expect(sweepImpossibleSource("// impossible: '書く道は 403 を返さない'\nconst s = \"impossible: '書く道は 403'\"")).toEqual({ count: 0, problems: [], seen: [] })
    expect(sweepImpossibleSource("impossible: 'ラベルの形'").problems.join('／')).toContain('ラベル')
    // 2026-11-28、再レビュー 5 回目の推奨 2：計算キーで書いた理由の欄も、数えて理由の形を見る
    const computed = sweepImpossibleSource("const row = { name: 'x', m: {}, ['impossible']: '定義上ない：結果が同じなので除く行' }")
    expect(computed.count).toBe(1)
    expect(computed.problems.join('／')).toContain('結果が同じ')
  })
  it('悪い例：「押せない」「製品にない道」の理由に、確かめのテストの題がないと止める（2026-11-28 の R3）。「返らない」「定義上ない」は要らない', () => {
    for (const why of ['押せない：送っている間は押せないボタン', '製品にない道：同じ画面のままログインする道がない', '押せない：送っている間は押せない（確かめ：）', '押せない：途中に（確かめ：「x の押すボタンがない場面」）があっても終わりでない']) {
      expect(reasonProblems(why).join('／'), why).toContain('確かめ')
    }
    expect(reasonProblems('定義上ない：読み直していない状況には返事がない')).toEqual([])
    expect(seenOf('押せない：ボタンがない（確かめ：「2 回押し」・「離れたあと」）')).toEqual(['2 回押し', '離れたあと'])
    // 短い題の一部は止める（2026-11-28 の F5）。8 字ちょうどは通る
    expect(reasonProblems('押せない：送っている間は押せないボタン（確かめ：「2 回押し」）').join('／')).toContain('短い')
    expect(reasonProblems('押せない：送っている間は押せないボタン（確かめ：「一二三四五六七八」）')).toEqual([])
  })
})

describe('testTitles（テストの題を取り出す。確かめの題がテストにあるかを見る部品）', () => {
  it('it・describe・test と、.each(…)(…) の題を、引用符の種類によらず読む。ふつうの呼び出しの文字は題にしない', () => {
    const src = [
      "describe('外の題', () => {",
      '  it("中の題 A", () => {})',
      '  it.each([[1], [2]])(`each の題 %s`, () => {})',
      "  it.each(cells.map((c) => [c.name, c] as const))('%s', () => {})",
      "  test.skip('飛ばす題', () => {})",
      "  expect(f('ただの文字')).toBe(1)",
      '})',
    ].join('\n')
    expect(testTitles(src)).toEqual(['外の題', '中の題 A', 'each の題 %s', '%s'])
  })
  it('悪い例（2026-11-28 の F5）：コメント・文字列の中の it(…)・it.skip / it.only / it.todo・ふつうの関数の f(a)(…)・obj.it(…) は題にしない', () => {
    const src = [
      "// it('コメントの中の題')",
      "/* describe('囲みのコメントの題') */",
      "const s = \"it('文字の中の題')\"",
      "const t = `describe('テンプレートの中の題')`",
      "it.skip('飛ばしている題', () => {})",
      "it.only('ひとつだけの題', () => {})",
      "it.todo('まだの題')",
      "foo(a)('関数の呼び出しの文字')",
      "obj.it('ほかのものの it')",
      "submit('itではない')",
      "it('本物の題', () => {})",
    ].join('\n')
    expect(testTitles(src)).toEqual(['本物の題'])
  })
})

describe('実物：画面のテストのファイル全部の、ありえない行の理由', () => {
  // src の下の *.test.ts と testing/*.ts を全部読む（このファイル自身は悪い例を書いてあるので除く。matrixRows.ts・orderMatrix.ts は、
  // impossible の欄の型を書いた部品そのもので、理由の文を持たない）
  const files = [
    ...readdirSync(__dirname, { withFileTypes: true }).filter((d) => !d.isDirectory() && d.name.endsWith('.test.ts')).map((d) => d.name),
    ...readdirSync(`${__dirname}/testing`, { withFileTypes: true }).filter((d) => !d.isDirectory() && d.name.endsWith('.ts')).map((d) => `testing/${d.name}`),
  ].filter((f) => f !== 'matrix-impossible.test.ts' && f !== 'testing/matrixRows.ts' && f !== 'testing/orderMatrix.ts')
  // 全部のファイルを 1 回だけ読んで構文解析する（構文解析にしてから重くなり、テストごとに読み直すと、ほかのテストと並んだとき
  // 既定の時間切れ 5 秒を超えた。2026-11-28。読むのはテストを集める段で、テストの時間には入らない）
  const swept = files.map((f) => {
    const src = readFileSync(`${__dirname}/${f}`, 'utf8')
    return { f, r: sweepImpossibleSource(src, f), titles: testTitles(src) }
  })
  it('どのファイルの理由も、種類つきで「結果が同じ」の形がない', () => {
    const problems = swept.flatMap(({ f, r }) => r.problems.map((p) => `${f}：${p}`))
    expect(problems).toEqual([])
  })
  it('「押せない」「製品にない道」の確かめの題は、どれも本当にどこかのテストの題にある（題を書きかえたら、理由の確かめも直す）', () => {
    const titles = swept.flatMap((s) => s.titles)
    const missing = swept.flatMap(({ f, r }) => r.seen.filter((s) => !titles.some((t) => t.includes(s))).map((s) => `${f}：「${s}」`))
    expect(missing).toEqual([])
  })
  it('読んだ理由の数は、ファイルごとにちょうど（読み出しが壊れて 0 件で緑にならない。表の行を足し引きしたら、ここも直す）', () => {
    const counts = Object.fromEntries(swept.map(({ f, r }) => [f, r.count] as const).filter(([, n]) => n > 0))
    expect(counts).toEqual({
      'changeLedger.test.ts': 4, // 4-1 の C-F3・F4：変わったものの台帳の出来事の並びの順番の決まり（読み込みの順・成功は済ませたあと・出し直しの順・開く前に離れない。docs/change-ledger.md の 9 節）
      'comment-list-matrix.test.ts': 3,
      'commentPlan.test.ts': 15,
      'comments-matrix.test.ts': 12,
      'cooks-matrix.test.ts': 12,
      'favorite-toggle-matrix.test.ts': 4,
      'follow-count-matrix.test.ts': 6, // 3-6：数の読み直しの出来事の並びの順番の決まり（押すのは離れる前・R1 が 404 のあとは押せない・返事は押したあと・R2 の 3 つ）
      'follow-list-focus-matrix.test.ts': 1, // 3-6：人の一覧の印の行き先の全マスの表のありえない行（先頭からの読み込みに重なりはない）
      'follow-toggle-matrix.test.ts': 4, // 3-6：フォローの全マスの表のありえない行（ログイン・外すの 429・400×自分自身でない相手 2 つ）
      'edit-hidden-matrix.test.ts': 1, // 4-1 の C-F2c（U18〜U20）：読んだ内容のままでログアウトすると画面が外れる
      'post-hidden-matrix.test.ts': 1, // 4-1 の C-F2a（U18・U19）：変えていない形でログアウトすると画面が外れる
      'login-leave-matrix.test.ts': 3, // 4-1 の C-F1（F41）：ログインを送っている間の出来事の並びの順番の決まり（戻るのは離れたあと・別の人のログイン・ログアウトは人がいるとき）
      'mine-dismiss-matrix.test.ts': 7,
      'mine-list-matrix.test.ts': 4,
      'mine-remove-matrix.test.ts': 7,
      'mine-revenge-matrix.test.ts': 7,
      'mine-toggle-matrix.test.ts': 5,
      'new-revenge-matrix.test.ts': 23,
      'photo-matrix.test.ts': 1,
      'tips-doc.test.ts': 1,
      'tips-matrix.test.ts': 8,
      'toggleCount.test.ts': 8, // 出来事の並びの順番の決まり：全マスの表 5 つ・2 回目の押下の表 3 つ（testing/orderMatrix.ts。2026-11-28、再レビュー 3 回目の推奨 1 で作り直し、4 回目の推奨 1・2 で足した）
    })
  })
})

describe('orderMatrix の部品（悪い例で止まる）', () => {
  it('permutations は n! 通りで、重なりがない。同じ要素は止める', () => {
    const p = permutations(['a', 'b', 'c', 'd'])
    expect(p).toHaveLength(24)
    expect(new Set(p.map((x) => x.join(''))).size).toBe(24)
    expect(permutations([])).toEqual([[]])
    expect(() => permutations(['a', 'a'])).toThrow('同じ要素')
  })
  it('before は、並びにない出来事を比べると止まる（ない出来事を「前」と取りちがえない）', () => {
    expect(before(['A', 'B'], 'A', 'B')).toBe(true)
    expect(before(['A', 'B'], 'B', 'A')).toBe(false)
    expect(() => before(['A'], 'A', 'Q')).toThrow('並びにない')
  })
  it('classifyOrders は、理由の形が外れた決まり・効いていない決まり・名前の重なりを problems に出す', () => {
    const cs = [{ v: 1 }, { v: 2 }]
    const ok = classifyOrders(cs, [{ name: 'a', impossible: '定義上ない：1 は並びに出てこない決まり', violates: (c) => c.v === 1 }])
    expect(ok.problems).toEqual([])
    expect(ok.kept).toEqual([{ v: 2 }])
    expect(classifyOrders(cs, [{ name: 'a', impossible: '1 はない', violates: (c) => c.v === 1 }]).problems.join('／')).toContain('種類')
    expect(classifyOrders(cs, [{ name: 'a', impossible: '定義上ない：結果が同じなので除く決まり', violates: (c) => c.v === 1 }]).problems.join('／')).toContain('結果が同じ')
    expect(classifyOrders(cs, [{ name: 'a', impossible: '定義上ない：3 は並びに出てこない決まり', violates: (c) => c.v === 3 }]).problems.join('／')).toContain('効いていない')
    const dup = { name: 'a', impossible: '定義上ない：1 は並びに出てこない決まり', violates: (c: { v: number }) => c.v === 1 }
    expect(classifyOrders(cs, [dup, dup]).problems.join('／')).toContain('重なって')
  })
})
