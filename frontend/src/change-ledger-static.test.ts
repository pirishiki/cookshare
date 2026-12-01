// 変える道は台帳を通る（決まりの本体は docs/change-ledger.md の 8 節「機械の検査」）。
// 本体の .ts・.vue を testing/sourceAst.ts の構文解析で読み、次を止める：
//   1. cs.session.call を、第 1 引数が文字の 'GET' でない形で呼ぶ（変える道は changeLedger.ts の write を通す）
//   2. session.call を、呼ばずに値として取り出す（別名にして呼ぶと 1 をすり抜けるため）
//   3. notifyList・rereadListAfter・emitChange を、台帳の外で直接呼ぶ（一覧と写真への橋は write が渡す。呼んでよい所は一覧と理由つき）
//   4. 道の名前（changeKeys.ts の ROADS）のうち、本体のどこでも `road: '名前'` として使っていないもの
// 名前のない書き方（cs['session']['call'] のような、キーを文字で書く形の別名）は見ない。限界は sourceAst.ts の冒頭と同じく人が見る
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, walk } from './testing/sourceAst'
import { ROADS } from './changeKeys'

type Problem = { file: string; line: number; what: string }

/** 1 つのファイルの問題と、`road: '名前'` で使った道の名前。純粋な関数（下の悪い例で止まることを確かめる） */
/** write の呼び出し 1 つ（道の名前・メソッド・パスの頭。文字で決まらないものは null） */
export type WriteCall = { file: string; line: number; road: string | null; method: string | null; path: string | null }

export function ledgerProblems(src: string, file: string): { problems: Problem[]; roads: string[]; writes: WriteCall[] } {
  const sf = parse(src, file)
  const problems: Problem[] = []
  const roads: string[] = []
  const writes: WriteCall[] = []
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const inLedger = file === 'changeLedger.ts'
  walk(sf, (n) => {
    // session.call の取り出し（呼び出しの頭でない所）
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'call' && isSession(n.expression)) {
      const p = n.parent
      const isCallee = ts.isCallExpression(p) && p.expression === n
      if (!isCallee) {
        if (!inLedger) problems.push({ file, line: lineOf(n), what: 'session.call を呼ばずに取り出している' })
        return
      }
      const first = p.arguments[0]
      // 文字の 'GET' だけ（テンプレートの `GET` は止める。lint と同じ）
      const isGet = first !== undefined && ts.isStringLiteral(first) && first.text === 'GET'
      if (!isGet && !inLedger) problems.push({ file, line: lineOf(n), what: `session.call を GET 以外（${first ? first.getText(sf) : '引数なし'}）で直接呼んでいる` })
    }
    // 台帳の外の notifyList・rereadListAfter・emitChange の呼び出し
    if (ts.isCallExpression(n) && !inLedger) {
      const name = calleeName(n.expression)
      if (name === 'notifyList' || name === 'rereadListAfter' || name === 'emitChange') problems.push({ file, line: lineOf(n), what: `${name} を直接呼んでいる` })
      // 手動の合図で送る write（7 つ目の引数）。合図を出し忘れても止まらないので、許した所だけ
      if (name === 'write' && n.arguments.length >= 7) problems.push({ file, line: lineOf(n), what: 'write を手動の合図で呼んでいる' })
      // write の道の名前・メソッド・パスの頭を集める（道と送り先の突き合わせ。2026-11-30、再レビュー 1 回目の R5）
      if (name === 'write' && n.arguments.length >= 4) writes.push({ file, line: lineOf(n), road: roadOf(n.arguments[1], sf), method: methodOf(n.arguments[2]), path: pathHead(n.arguments[3]) })
    }
    // road: '名前'
    if (ts.isPropertyAssignment(n) && nameOf(n.name) === 'road' && ts.isStringLiteralLike(n.initializer)) roads.push(n.initializer.text)
  })
  return { problems, roads, writes }
}
/**
 * 道の名前：{ road: '名前', … } の文字。変数のときは、同じファイルにその名前の const が 1 つだけあり、中身が { road: '名前', … }（as const も可）なら
 * そこから決める（DetailView・EditView の形。道の名前を取りちがえても形の突き合わせで落ちる。2026-11-30、再レビュー 3 回目の R-8）。
 * 包みの引数（MineTabPanel の sendChange のような、呼ぶ所ごとに変わる道）は決めないので null
 */
function roadOf(e: ts.Expression, sf: ts.SourceFile): string | null {
  while (ts.isAsExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression
  if (ts.isIdentifier(e)) {
    const name = e.text
    const decls: ts.VariableDeclaration[] = []
    walk(sf, (m) => {
      if (ts.isVariableDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name) decls.push(m)
    })
    const d = decls[0]
    const isConst = d && ts.isVariableDeclarationList(d.parent) && (d.parent.flags & ts.NodeFlags.Const) !== 0
    if (decls.length !== 1 || !isConst || !d.initializer) return null
    return roadOf(d.initializer, sf)
  }
  if (!ts.isObjectLiteralExpression(e)) return null
  for (const p of e.properties) if (ts.isPropertyAssignment(p) && nameOf(p.name) === 'road' && ts.isStringLiteralLike(p.initializer)) return p.initializer.text
  return null
}
/** メソッド：'PUT' などの文字。三項（putting ? 'PUT' : 'DELETE'）は両方を「|」でつなぐ */
function methodOf(e: ts.Expression): string | null {
  if (ts.isStringLiteralLike(e)) return e.text
  if (ts.isConditionalExpression(e)) {
    const a = methodOf(e.whenTrue)
    const b = methodOf(e.whenFalse)
    return a && b ? [a, b].sort().join('|') : null
  }
  if (ts.isAsExpression(e)) return methodOf(e.expression)
  return null
}
/** パスの頭：文字・テンプレートの最初の固定の部分（`/api/recipes/${id}/photo` なら /api/recipes/ と、残りの固定の部分を * でつなぐ） */
function pathHead(e: ts.Expression): string | null {
  if (ts.isStringLiteralLike(e)) return e.text
  if (ts.isTemplateExpression(e)) return [e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join('*')
  return null
}

/** 道の名前ごとの、メソッドとパスの形（api-design*.md の道）。write の呼び出しは、この形とちょうど合う */
export const ROAD_ROUTES: Record<string, { methods: string; path: RegExp }> = {
  editRecipe: { methods: 'PUT', path: /^\/api\/recipes\/\*$/ },
  postRecipe: { methods: 'POST', path: /^\/api\/recipes$/ },
  deleteRecipe: { methods: 'DELETE', path: /^\/api\/recipes\/\*$/ },
  putPhoto: { methods: 'PUT', path: /^\/api\/recipes\/\*\/photo$/ },
  deletePhoto: { methods: 'DELETE', path: /^\/api\/recipes\/\*\/photo$/ },
  postCook: { methods: 'POST', path: /^\/api\/recipes\/\*\/cooks$/ },
  putTip: { methods: 'PUT', path: /^\/api\/cooks\/\*\/tip$/ },
  deleteTip: { methods: 'DELETE', path: /^\/api\/cooks\/\*\/tip$/ },
  toggleThanks: { methods: 'DELETE|PUT', path: /^\/api\/tips\/\*\/thanks$/ },
  postComment: { methods: 'POST', path: /^\/api\/recipes\/\*\/comments$/ },
  deleteComment: { methods: 'DELETE', path: /^\/api\/comments\/\*$/ },
}
/** write の呼び出しを、道の名前ごとの形と突き合わせる（道の名前・メソッド・パスが文字で決まらないものは、理由つきの一覧 WRITE_DYNAMIC で許す） */
export function routeProblems(w: WriteCall, dynamic: Record<string, [number, string]>): string[] {
  const at = `${w.file}:${w.line}`
  if (w.road === null || w.method === null || w.path === null) {
    if (!dynamic[w.file]) return [`${at}：道の名前・メソッド・パスが文字で決まらない（理由つきの一覧 WRITE_DYNAMIC にもない）`]
    // 道の名前だけが変数でも、メソッドとパスが文字なら、どれかの道の形に合うことは確かめる（再レビュー 2 回目の推奨 5）
    if (w.method !== null && w.path !== null && !Object.values(ROAD_ROUTES).some((r) => r.methods === w.method && r.path.test(w.path!))) {
      return [`${at}：メソッド ${w.method}・パス ${w.path} が、どの道の形にも合わない`]
    }
    return []
  }
  const r = ROAD_ROUTES[w.road]
  if (!r) return [`${at}：道 ${w.road} の送り先の形が ROAD_ROUTES にない`]
  const out: string[] = []
  if (w.method !== r.methods) out.push(`${at}：道 ${w.road} のメソッド ${w.method} が、決めた形 ${r.methods} とちがう`)
  if (!r.path.test(w.path)) out.push(`${at}：道 ${w.road} のパス ${w.path} が、決めた形 ${r.path} とちがう`)
  return out
}
/** session（cs.session・o.cs.session・session など、最後の名前が session のもの） */
function isSession(e: ts.Expression): boolean {
  if (ts.isIdentifier(e)) return e.text === 'session'
  if (ts.isPropertyAccessExpression(e)) return e.name.text === 'session'
  return false
}
function calleeName(e: ts.Expression): string | null {
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return null
}
function nameOf(n: ts.PropertyName): string | null {
  return ts.isIdentifier(n) || ts.isStringLiteralLike(n) ? n.text : null
}

// ---------------------------------------------------------------- 悪い例で止まる
describe('ledgerProblems の部品（悪い例で止まる・良い例は通る）', () => {
  const whats = (src: string, file = 'x.ts') => ledgerProblems(src, file).problems.map((p) => p.what)
  it.each([
    ['PUT を直接', "await cs.session.call('PUT', '/api/x', { auth: true })", 'session.call を GET 以外'],
    ['式で決めるメソッド', "await cs.session.call(putting ? 'PUT' : 'DELETE', p)", 'session.call を GET 以外'],
    ['定数のメソッド', 'await cs.session.call(REMOVE_METHOD, p)', 'session.call を GET 以外'],
    ['o.cs.session の形', "await o.cs.session.call('POST', p)", 'session.call を GET 以外'],
    ['別名に取り出す', 'const call = cs.session.call; await call("POST", p)', 'session.call を呼ばずに取り出している'],
    ['bind で取り出す', "const c = cs.session.call.bind(cs.session); await c('POST', p)", 'session.call を呼ばずに取り出している'],
    ['一覧の合図を直接', 'cs.notifyList([1])', 'notifyList を直接呼んでいる'],
    ['遅れた読み直しを直接', 'cs.rereadListAfter(e)', 'rereadListAfter を直接呼んでいる'],
    ['台帳の合図を直接', "emitChange(cs, ['x'], 'changed')", 'emitChange を直接呼んでいる'],
    ['手動の合図で送る', "await write(cs, road, 'DELETE', p, {}, owner, 'manual')", 'write を手動の合図で呼んでいる'],
  ])('%s', (_n, src, want) => {
    expect(whats(src).join('／')).toContain(want)
  })
  it('台帳のファイルかは、src からの道で比べる（別の階層の同じ名前は許さない）', () => {
    expect(whats("await cs.session.call('PUT', p)", 'views/changeLedger.ts').join('／')).toContain('session.call を GET 以外')
  })
  it('良い例：GET の直接・write・台帳の中の呼び出しは通る', () => {
    expect(whats("await cs.session.call('GET', '/api/x')")).toEqual([])
    // テンプレートの GET は止める（lint の ledgerSelectors と同じ。再レビュー 2 回目の推奨 4：前はこちらだけ許していて、対が食いちがっていた）
    expect(whats("await cs.session.call(`GET`, '/api/x')").join('／')).toContain('session.call を GET 以外')
    expect(whats("await write(cs, { road: 'putTip', id: 1 }, 'PUT', p)")).toEqual([])
    expect(whats("await cs.session.call(method, path); emitChange(cs, keys, 'changed'); cs.notifyList(kids)", 'changeLedger.ts')).toEqual([])
  })
  it('.vue の <script> の中も読む', () => {
    const vue = "<template><p>x</p></template>\n<script setup lang=\"ts\">\nawait cs.session.call('DELETE', p)\n</script>\n"
    expect(ledgerProblems(vue, 'X.vue').problems).toEqual([{ file: 'X.vue', line: 3, what: "session.call を GET 以外（'DELETE'）で直接呼んでいる" }])
  })
  it('道と送り先の突き合わせ（悪い例で止まる・良い例は通る）', () => {
    const one = (src: string) => ledgerProblems(src, 'x.ts').writes.flatMap((w) => routeProblems(w, {}))
    expect(one("write(cs, { road: 'putTip', id }, 'PUT', `/api/cooks/${c}/tip`)")).toEqual([])
    expect(one("write(cs, { road: 'toggleThanks', id }, p ? 'PUT' : 'DELETE', `/api/tips/${t}/thanks`)")).toEqual([])
    expect(one("write(cs, { road: 'putTip', id }, 'DELETE', `/api/cooks/${c}/tip`)").join('／')).toContain('メソッド')
    expect(one("write(cs, { road: 'putTip', id }, 'PUT', `/api/recipes/${c}/photo`)").join('／')).toContain('パス')
    expect(one("write(cs, { road: 'nope', id }, 'PUT', '/x')").join('／')).toContain('ROAD_ROUTES にない')
    expect(one("write(cs, road, 'PUT', '/x')").join('／')).toContain('文字で決まらない')
    // 道の名前が変数でも、許した所のメソッドとパスが文字なら、どれかの道の形に合うことを確かめる
    const dyn = (src: string) => ledgerProblems(src, 'd.ts').writes.flatMap((w) => routeProblems(w, { 'd.ts': [1, '例'] }))
    expect(dyn("write(cs, road, 'DELETE', `/api/recipes/${id}`)")).toEqual([])
    expect(dyn("write(cs, road, 'PUT', '/api/別の道')").join('／')).toContain('どの道の形にも合わない')
    // 道を const の変数に入れてから送る形（DetailView・EditView）：変数の中身から道を決め、ちょうどの形と突き合わせる（再レビュー 3 回目の R-8）
    expect(one("const road = { road: 'deleteRecipe', recipe } as const\nwrite(cs, road, 'DELETE', `/api/recipes/${id}`)")).toEqual([])
    expect(one("const road = { road: 'editRecipe', recipe } as const\nwrite(cs, road, 'DELETE', `/api/recipes/${id}`)").join('／'), '道の取りちがえ').toContain('メソッド')
    expect(one("let road = { road: 'deleteRecipe', recipe }\nwrite(cs, road, 'DELETE', `/api/recipes/${id}`)").join('／'), 'let は決めない').toContain('文字で決まらない')
    expect(
      one("const road = { road: 'deleteRecipe', recipe }\nfunction f() { const road = { road: 'editRecipe', recipe } }\nwrite(cs, road, 'DELETE', `/api/recipes/${id}`)").join('／'),
      '同じ名前の const が 2 つなら決めない',
    ).toContain('文字で決まらない')
  })
  it('道の名前を拾う', () => {
    expect(ledgerProblems("write(cs, { road: 'putTip', id }, 'PUT', p); const r = { 'road': 'postCook', id }", 'x.ts').roads).toEqual(['putTip', 'postCook'])
  })
})

// ---------------------------------------------------------------- 実物
/** 本体のファイル（*.test.ts・testing/・型の宣言を除く .ts と .vue。下の階層も） */
function sourceFiles(): string[] {
  const all: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) visit(p)
      else all.push(p)
    }
  }
  visit('')
  return all
    .filter((f) => (f.endsWith('.ts') || f.endsWith('.vue')) && !f.endsWith('.test.ts') && !f.endsWith('.d.ts') && !f.startsWith('testing/'))
    .sort()
}
// 移す前の一覧（手順 5 で道を台帳へ移すたびに消し、最後は空にする。docs/change-ledger.md の 3 節の「送る所」）。
// 行の番号は書かない（行が増えるとずれる）。ファイルごとの数で縛る
const NOT_YET: Record<string, number> = {
}
// まだ本体で使っていない道の名前（移したら消す。最後は空）
const NOT_YET_ROADS: string[] = []
// write の外で emitChange を呼んでよい所（ファイル → [数, 理由]）。docs/change-ledger.md の 5.1 節
const EMIT_ALLOWED: Record<string, [number, string]> = {
  'views/EditView.vue': [1, '409 で「先に保存された内容が自分の送った内容と同じ」＝前の送信が保存されていた。write から見ると変わっていないので、成功と同じ合図を出す'],
  'views/NewView.vue': [1, 'アレンジの親の家族の位置が分からないまま送って成功したとき、できた子の元の番号で、元の「家系図（N 件）」と家系図に合図を足す'],
  'views/DetailView.vue': [1, '削除は、台帳の合図を削除の合図（announceGone）と同じ瞬間に出す（一覧が 2 つをまとめて受け、読み進めた分から消えた行を外すため）'],
  'components/PhotoSection.vue': [2, '写真の合図を出す返事の決まりは photo-design.md の 5.4 節の表（2xx なのに読めない・札切れの窓も出す）で、write の返事の分け方とちがう。もう 1 つはレシピが消えていたときの一覧の合図だけ'],
}
// 手動の合図で送ってよい所（ファイル → [数, 理由]）。write は送るだけで、合図は同じファイルの emitChange が出す
const MANUAL_ALLOWED: Record<string, [number, string]> = {
  'views/DetailView.vue': [1, '削除：合図を削除の合図と同じ瞬間に出す（EMIT_ALLOWED と同じ理由）'],
  'components/PhotoSection.vue': [2, '写真を付ける・消す：合図は photo-design.md の 5.4 節の表で出す（EMIT_ALLOWED と同じ理由）'],
}
// 道の名前・メソッド・パスを、包みの関数で式から決める write（ファイル → 理由）。中の道は、それぞれのテストの全マスで確かめる
// [文字で決まらない write の数（ちょうど）, 理由]。数で縛る：同じファイルにもう 1 つ別の道の write を足すと落ちる（再レビュー 2 回目の推奨 5）
const WRITE_DYNAMIC: Record<string, [number, string]> = {
  'mineToggle.ts': [1, '作りたい・♡・定番・フォローを 1 つの部品で送る（道は roadOf、パスは toggleRoads、メソッドは付ける・外すで決まる）'],
  'components/MineTabPanel.vue': [1, '外す・戻すを sendChange で包む（道は呼ぶ所の road、パスは changePath、メソッドはタブで決まる）'],
}
// DetailView・EditView は、道を const の変数に入れてから送るが、roadOf が変数の中身から道を決めるので、ここには入れない（ちょうどの形と突き合わせる）
// 台帳の外で呼んでよい所（ファイル → 理由）。session.ts は通信の部品そのもの、createCookShare.ts は notifyList・rereadListAfter の本体
const ALLOWED_FILES: Record<string, string> = {
  'session.ts': '通信の部品そのもの（ログイン・取り直しの POST）',
  'createCookShare.ts': 'notifyList・rereadListAfter の本体（中で自分を呼ぶ）',
}

describe('実物：変える道は台帳を通る', () => {
  const files = sourceFiles()
  // ファイルは src からの道で渡す（台帳のファイルかを、名前だけでなく道で比べる＝別の階層の同じ名前を許さない。再レビュー 1 回目の S5）
  const results = files.map((f) => ({ f, ...ledgerProblems(readFileSync(`${__dirname}/${f}`, 'utf8'), f) }))
  it('読んだファイルの数（読み出しが壊れて 0 件で緑にならない）', () => {
    expect(files.length).toBeGreaterThanOrEqual(60)
    expect(files).toContain('views/DetailView.vue')
    expect(files).toContain('changeLedger.ts')
  })
  it('台帳を通らない所は、移す前の一覧とちょうど同じ（許した所を除く）', () => {
    const counts: Record<string, number> = {}
    const emits: Record<string, number> = {}
    const manuals: Record<string, number> = {}
    for (const { f, problems } of results) {
      if (ALLOWED_FILES[f] !== undefined) continue
      // emitChange・手動の write は、許した所でちょうどの数だけ数えから外す（ほかの問題は外さない）
      const e = problems.filter((p) => p.what === 'emitChange を直接呼んでいる').length
      const m = problems.filter((p) => p.what === 'write を手動の合図で呼んでいる').length
      if (e > 0) emits[f] = e
      if (m > 0) manuals[f] = m
      const rest = problems.length - (EMIT_ALLOWED[f] !== undefined ? e : 0) - (MANUAL_ALLOWED[f] !== undefined ? m : 0)
      if (rest > 0) counts[f] = rest
    }
    expect(counts).toEqual(NOT_YET)
    const numbers = (o: Record<string, [number, string]>) => Object.fromEntries(Object.entries(o).map(([f, [n]]) => [f, n]))
    expect(emits, 'emitChange を呼ぶ所と数は、許した一覧とちょうど同じ').toEqual(numbers(EMIT_ALLOWED))
    expect(manuals, '手動の write の所と数は、許した一覧とちょうど同じ').toEqual(numbers(MANUAL_ALLOWED))
    for (const [f, [, why]] of [...Object.entries(EMIT_ALLOWED), ...Object.entries(MANUAL_ALLOWED)]) expect(why.length, `${f} の理由`).toBeGreaterThan(10)
  })
  it('write の呼び出しは、道の名前ごとの送り先の形とちょうど合う（R5）', () => {
    const writes = results.flatMap((r) => r.writes.map((w) => ({ ...w, file: r.f })))
    expect(writes.length, '読んだ write の数（0 件で緑にならない）').toBeGreaterThanOrEqual(10)
    expect(writes.flatMap((w) => routeProblems(w, WRITE_DYNAMIC))).toEqual([])
    const dynamicCounts: Record<string, number> = {}
    for (const w of writes) if (w.road === null || w.method === null || w.path === null) dynamicCounts[w.file] = (dynamicCounts[w.file] ?? 0) + 1
    expect(dynamicCounts, '文字で決まらない write の数は、ファイルごとにちょうど').toEqual(Object.fromEntries(Object.entries(WRITE_DYNAMIC).map(([f, [n]]) => [f, n])))
    for (const [f, [, why]] of Object.entries(WRITE_DYNAMIC)) expect(why.length, `${f} の理由`).toBeGreaterThan(10)
  })
  it('道の名前は、どれも本体で使う（移す前の道は、移したら NOT_YET_ROADS から消す）', () => {
    const used = new Set(results.flatMap((r) => r.roads))
    expect(ROADS.filter((r) => !used.has(r))).toEqual(NOT_YET_ROADS)
  })
})
