// 画面が受付（stash.ts）の書き手で預かりに書く・外す行の、分かれ道の見張り（2026-12-01、4-1 の C-F6 の再レビュー 1 回目のあと、
// ユーザー決定 A′：「画面が計画を書き手で当てはめ、受付は守りだけ持つ」形のまま、画面に新しい分かれ道が黙って増えるのを機械で止める）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」と、docs/checklist-before-writing.md の C5
// 「預かりを書く所は 1 か所にまとめる」。どちらを書くかの分かれ道は、計画の関数（postPlan.ts・editPlan.ts・cookPlan.ts など）に置く。
// testing/sourceAst.ts の構文解析で、本体（テストと testing/ と stash.ts を除く .ts・.vue）の全部を見る：
//  1. 書き手（useStash() か ….stash.writer() の結果を入れた名前）で書く・外す呼び出しの、いちばん近い分かれ道
//     （if・三項・&&・||・??・for…of・switch・catch）の条件に、計画（plan という名前か、plan で始まる関数の呼び出し）が出れば通す
//  2. そうでない呼び出し（分かれ道がない・計画でない条件で分けている）は、ファイルと囲む関数ごとの件数が、下の一覧 UNPLANNED とちょうど同じ
//     （増えても減っても落ちる。増やすときは、計画の関数に移せないかを先に考え、移せなければ理由つきで一覧を直す＝変更がレビューに見える）
//  3. 書き手や、その置き場の部分（st.post など）を、呼ばずに値として使わない（別名・引数・返す＝この見張りの外で書ける道を作らない）。
//     作ってみたの計画を当てはめる applyCookPlan(st.cook, …)（cookExec.ts）だけは許す（中は計画どおりに当てはめるだけ＝cooks-exec-matrix の表）
// 限界（見ない）：計画の名前を、計画でない値に付ける形（故意の回避）・Reflect.get・キーを変数で作る形。
// 離れた画面が新しい画面の直しを上書きしないことは、この見張りでなく受付の守り（stash.test.ts・left-hidden-matrix の表 2）が確かめる
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, scriptOf, templateText, walk } from './testing/sourceAst'

/** 書き手の置き場 → 書く・外す名前（stash-writers-static の WRITERS と同じ分け方。読むだけ・メモリの印は見ない） */
const WRITE_NAMES: Record<string, readonly string[]> = {
  draft: ['save', 'clear', 'discardIfOtherUser'],
  post: ['upsert', 'remove', 'discardIfOtherUser'],
  edit: ['save', 'remove', 'discardIfOtherUser'],
  cook: ['put', 'dropPendingCook', 'markPendingSent', 'dropPendingTip', 'discardIfOtherUser'],
}
const AREAS = Object.keys(WRITE_NAMES)

/** 囲む関数の名前（関数の宣言・変数に入れた関数・メソッド。どれでもなければ「（上の段）」） */
function enclosingName(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text
    if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isPropertyAssignment(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text
  }
  return '（上の段）'
}
const isFunctionLike = (n: ts.Node) => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)

/** 書き手を入れた名前（const st = useStash()・const st = cs.stash.writer()） */
function writerNames(sf: ts.SourceFile): Set<string> {
  const out = new Set<string>()
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isIdentifier(n.name)) return
    const init = n.initializer
    if (!ts.isCallExpression(init)) return
    const c = init.expression
    if (ts.isIdentifier(c) && c.text === 'useStash') out.add(n.name.text)
    if (ts.isPropertyAccessExpression(c) && c.name.text === 'writer' && ts.isPropertyAccessExpression(c.expression) && c.expression.name.text === 'stash') out.add(n.name.text)
  })
  return out
}

const isPlanCall = (e: ts.Expression): boolean => ts.isCallExpression(e) && ts.isIdentifier(e.expression) && /^plan[A-Z]/.test(e.expression.text)
/** 名前 x を宣言した所（いちばん内側の関数の引数・変数から外へ。入れ子の関数の中の宣言は見ない） */
function declarationOf(from: ts.Node, name: string): ts.ParameterDeclaration | ts.VariableDeclaration | null {
  for (let p: ts.Node | undefined = from; p; p = p.parent) {
    if (!isFunctionLike(p) && !ts.isSourceFile(p)) continue
    if (isFunctionLike(p)) for (const prm of (p as ts.FunctionLikeDeclaration).parameters) if (ts.isIdentifier(prm.name) && prm.name.text === name) return prm
    let hit: ts.VariableDeclaration | null = null
    const body = ts.isSourceFile(p) ? p : (p as ts.FunctionLikeDeclaration).body
    if (!body) continue
    const look = (n: ts.Node) => {
      if (hit || (n !== body && isFunctionLike(n))) return
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name) hit = n
      ts.forEachChild(n, look)
    }
    look(body)
    if (hit) return hit
  }
  return null
}
/**
 * 名前が計画か：宣言の型が …Plan・plan…() の呼び出しで作った・計画の欄から取った（const saving = plan.save）。
 * 名前（plan・p）だけでは決めない（CookSection の p は、関数によって計画だったり画面のパネルだったりする）
 */
function isPlanName(id: ts.Identifier, depth = 0): boolean {
  if (depth > 5) return false
  const d = declarationOf(id, id.text)
  if (!d) return false
  if (d.type && ts.isTypeReferenceNode(d.type) && /Plan$/.test(d.type.typeName.getText())) return true
  const init = d.initializer
  if (!init) return false
  if (isPlanCall(init)) return true
  let root: ts.Expression = init
  while (ts.isPropertyAccessExpression(root) || ts.isNonNullExpression(root)) root = root.expression
  return root !== init && ts.isIdentifier(root) && isPlanName(root, depth + 1)
}
/** 式の中に計画が出るか（計画の名前・plan で始まる関数の呼び出し） */
function mentionsPlan(e: ts.Node): boolean {
  let found = false
  walk(e, (n) => {
    if (found) return
    if (ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && isPlanName(n)) found = true
    if (ts.isCallExpression(n) && isPlanCall(n)) found = true
  })
  return found
}

/** いちばん近い分かれ道の条件（関数の境までに分かれ道がなければ null。catch は条件のない分かれ道＝計画でないと数える） */
function nearestBranchTest(n: ts.Node): ts.Node | 'catch' | null {
  for (let c: ts.Node = n, p = n.parent; p; c = p, p = p.parent) {
    if (isFunctionLike(p)) return null
    if (ts.isIfStatement(p) && c !== p.expression) return p.expression
    if (ts.isConditionalExpression(p) && c !== p.condition) return p.condition
    if (ts.isBinaryExpression(p) && c === p.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) return p.left
    if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && c === p.statement) return p.expression
    if (ts.isCaseClause(p) && ts.isSwitchStatement(p.parent.parent)) return p.parent.parent.expression
    if (ts.isCatchClause(p)) return 'catch'
  }
  return null
}

export type Unplanned = { fn: string; line: number; call: string }
/** 1 つのファイルの、計画で分けていない書く・外す呼び出しと、書き手を値として使う所。純粋な関数（下の悪い例で確かめる） */
export function stashBranchScan(src: string, file: string): { unplanned: Unplanned[]; valueUses: string[] } {
  const code = file.endsWith('.vue') ? scriptOf(src, file) : src
  const sf = parse(code, file.endsWith('.vue') ? 'x.ts' : file)
  const writers = writerNames(sf)
  const unplanned: Unplanned[] = []
  const valueUses: string[] = []
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  walk(sf, (n) => {
    if (!ts.isIdentifier(n) || !writers.has(n.text)) return
    const p = n.parent
    // 宣言そのもの（const st = …）は見ない
    if (ts.isVariableDeclaration(p) && p.name === n) return
    // st.<置き場> 以外の使い方（st を渡す・返す・st[x]・st.leave 以外の名前を値で）
    if (!(ts.isPropertyAccessExpression(p) && p.expression === n)) {
      valueUses.push(`${file}:${lineOf(n)}：書き手 ${n.text} を値として使っている（${p.getText(sf).slice(0, 60)}）`)
      return
    }
    const area = p.name.text
    if (!AREAS.includes(area)) return
    const q = p.parent
    // st.cook を applyCookPlan の 1 つ目の引数に渡すのだけ許す
    if (ts.isCallExpression(q) && q.arguments[0] === p && ts.isIdentifier(q.expression) && q.expression.text === 'applyCookPlan') return
    if (!(ts.isPropertyAccessExpression(q) && q.expression === p)) {
      valueUses.push(`${file}:${lineOf(n)}：${n.text}.${area} を値として使っている（${q.getText(sf).slice(0, 60)}）`)
      return
    }
    if (ts.isPropertyAccessExpression(q.name)) return
    const name = q.name.text
    const call = q.parent
    // 名前を呼ばずに値で使う（const f = st.post.remove など）
    if (!(ts.isCallExpression(call) && call.expression === q)) {
      if (WRITE_NAMES[area].includes(name)) valueUses.push(`${file}:${lineOf(n)}：${n.text}.${area}.${name} を呼ばずに値として使っている`)
      return
    }
    if (!WRITE_NAMES[area].includes(name)) return
    judge(call, `${n.text}.${area}.${name}`, new Set())
  })
  /**
   * 1 か所を判定する。いちばん近い分かれ道が計画なら通す。分かれ道がない所が名前のある関数の中なら、決めているのは「その関数を呼ぶ所」なので、
   * 同じファイルでその名前を使う所（呼ぶ・値で渡す）を全部、同じように判定する（小さな関数を通して計画でない条件で分ける抜け道をふさぐ）。
   * 名前を使う所がない（テンプレートからだけ・外へ出す・名前のない関数）ときは、その関数で数える
   */
  function judge(site: ts.Node, call: string, seen: Set<string>) {
    const test = nearestBranchTest(site)
    if (test !== null && test !== 'catch' && mentionsPlan(test)) return
    const fn = enclosingName(site)
    const decl = test === null ? namedFunctionOf(site) : null
    if (decl && !seen.has(decl.text)) {
      const refs = referencesOf(sf, decl)
      const inTemplate = file.endsWith('.vue') && new RegExp(`\\b${decl.text}\\b`).test(templateText(src, file))
      if (refs.length > 0 && !inTemplate) {
        const next = new Set(seen).add(decl.text)
        for (const r of refs) judge(r, `${decl.text}() → ${call}`, next)
        return
      }
    }
    unplanned.push({ fn, line: lineOf(site), call })
  }
  return { unplanned, valueUses }
}

/** 囲む関数のうち、名前で呼べるもの（関数の宣言・変数に入れた関数）の名前。いちばん内側の関数に名前がなければ null */
function namedFunctionOf(n: ts.Node): ts.Identifier | null {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (!isFunctionLike(p)) continue
    if (ts.isFunctionDeclaration(p) && p.name) return p.name
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name
    return null
  }
  return null
}
/** 同じファイルの中で、名前を使う所（宣言の名前そのものを除く）。同じ名前の別の宣言（影）は区別しない＝多めに拾う側 */
function referencesOf(sf: ts.SourceFile, decl: ts.Identifier): ts.Identifier[] {
  const out: ts.Identifier[] = []
  walk(sf, (n) => {
    if (!ts.isIdentifier(n) || n === decl || n.text !== decl.text) return
    if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return
    out.push(n)
  })
  return out
}

/** 一覧の形に数える（ファイル → 関数 → 件数） */
function countByFn(file: string, u: Unplanned[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const x of u) out[`${file}／${x.fn}`] = (out[`${file}／${x.fn}`] ?? 0) + 1
  return out
}

describe('stashBranchScan（悪い例で止まる・良い例は通る）', () => {
  const ts_ = (body: string) => `import { useStash } from './context'\nconst st = useStash()\n${body}\n`
  it.each([
    ['分かれ道なし', 'function a() { st.post.remove("k") }'],
    ['計画でない条件の if', 'function a(ok: boolean) { if (ok) st.draft.clear() }'],
    ['計画でない条件の三項', 'function a(ok: boolean) { ok ? st.edit.remove(1) : undefined }'],
    ['計画でない &&', 'function a(ok: boolean) { ok && st.post.upsert(x) }'],
    ['計画でない ||', 'function a(ok: boolean) { ok || st.post.upsert(x) }'],
    ['計画でない ??', 'function a(v: number | null) { v ?? st.edit.remove(1) }'],
    ['計画でない for…of', 'function a(ks: string[]) { for (const k of ks) st.post.remove(k) }'],
    ['計画でない switch', 'function a(k: string) { switch (k) { case "x": st.draft.clear() } }'],
    ['catch の中', 'async function a() { try { await f() } catch { st.draft.clear() } }'],
    ['計画の if の中の、計画でない if（近いほうで見る）', 'function a(ok: boolean) { const plan = planX(); if (plan.clear) { if (ok) st.draft.clear() } }'],
    ['plan の欄の名前だけ（x.plan）は計画と数えない', 'function a() { if (x.plan) st.draft.clear() }'],
    ['作ってみたの置き場', 'function a() { st.cook.put(1, 2, {}, 3) }'],
    ['書き手を引数でもらった名前（cs.stash.writer()）', 'function a(cs: any) { const w = cs.stash.writer(); w.draft.discardIfOtherUser(1) }'],
    ['矢印関数', 'const a = () => st.edit.save(x)'],
    ['plan という名前でも、計画で作っていない', 'function a() { const plan = 1; if (plan) st.draft.clear() }'],
    ['p が計画でない（画面のパネル）', 'function a() { const p = panel.value; if (p) st.draft.clear() }'],
    ['小さな関数を、計画でない条件で呼ぶ', 'function drop(k: string) { st.post.remove(k) }\nfunction a(ok: boolean) { if (ok) drop("k") }'],
    ['小さな関数を、名前のない関数から分かれ道なしで呼ぶ', 'function drop(k: string) { st.post.remove(k) }\nonMounted(() => drop("k"))'],
    ['小さな関数の小さな関数（2 段）', 'function drop(k: string) { st.post.remove(k) }\nfunction drop2() { drop("k") }\nfunction a(ok: boolean) { if (ok) drop2() }'],
    ['小さな関数を値で渡す（呼ぶ所が見えない）', 'function drop() { st.draft.clear() }\nwatch(x, drop)'],
  ])('止まる：%s', (_n, body) => {
    expect(stashBranchScan(ts_(body), 'x.ts').unplanned).toHaveLength(1)
  })
  it.each([
    ['plan の if', "function a() { const plan = planX(); if (plan === 'remove') st.post.remove('k') }"],
    ['plan の欄の if', 'function a() { const plan = planX(); if (plan.clear) st.draft.clear() }'],
    ['plan で始まる関数を条件で呼ぶ', 'function a() { if (planEditRepost({})) st.draft.clear() }'],
    ['else if の続き', "function a() { const plan = planX(); if (plan === 'a') {} else if (plan === 'remove') st.edit.remove(1) }"],
    ['plan の三項', "function a() { const plan = planX(); plan === 'x' ? st.post.remove('k') : null }"],
    ['plan の for…of', 'function a() { const plan = planX(); for (const id of plan.dropTips) st.cook.dropPendingTip(1, 2, id, 3) }'],
    ['plan の switch', "function a() { const plan = planX(); switch (plan) { case 'remove': st.post.remove('k') } }"],
    ['plan の && で別の条件も', "function a(ok: boolean) { const plan = planX(); if (ok && plan === 'remove') st.post.remove('k') }"],
    ['読むだけ（find・get・peek）', "function a() { st.post.find('k'); st.edit.get(1); st.draft.peek() }"],
    ['メモリの印（setSending・adoptKey）', "function a() { st.cook.setSending(1, 2, true); st.cook.adoptKey(1, 2, 'k') }"],
    ['書く呼び出しが if の条件の中（その if の外の分かれ道で見る）', 'function a() { const plan = planX(); if (plan.save) { if (!st.draft.save(x)) f() } }'],
    ['applyCookPlan に st.cook を渡す', 'function a() { applyCookPlan(st.cook, p, 1, 2) }'],
    ['型が …Plan の引数', 'function a(p: TipPlan) { if (p.drop) st.cook.dropPendingTip(1, 2, 3, 4) }'],
    ['計画の欄から取った名前', 'function a() { const plan = planX(); const saving = plan.save; if (saving) st.draft.save(x) }'],
    ['名前のちがう計画（pendingPlan）', "function a() { const pendingPlan = planEditPending({}); if (pendingPlan === 'drop') st.edit.remove(1) }"],
    ['小さな関数を、計画の条件で呼ぶ', "function drop(k: string) { st.post.remove(k) }\nfunction a() { const plan = planX(); if (plan === 'remove') drop('k') }"],
  ])('通る：%s', (_n, body) => {
    const r = stashBranchScan(ts_(body), 'x.ts')
    expect(r.unplanned).toEqual([])
    expect(r.valueUses).toEqual([])
  })
  it.each([
    ['書き手を渡す', 'function a() { f(st) }'],
    ['書き手を返す', 'function a() { return st }'],
    ['置き場の別名', 'function a() { const p = st.post; p.remove("k") }'],
    ['置き場を渡す（applyCookPlan 以外）', 'function a() { other(st.cook) }'],
    ['書く名前を値で', 'function a() { const r = st.post.remove; r("k") }'],
    ['添え字', 'function a() { st["post"].remove("k") }'],
    ['分割代入', 'function a() { const { post } = st; post.remove("k") }'],
  ])('値として使うと止まる：%s', (_n, body) => {
    expect(stashBranchScan(ts_(body), 'x.ts').valueUses.length).toBeGreaterThan(0)
  })
  it('.vue の script を読む（0 件で緑にしない）', () => {
    const vue = `<template><p /></template>\n<script setup lang="ts">\nimport { useStash } from '../context'\nconst st = useStash()\nfunction a() { st.post.remove('k') }\n</script>\n`
    expect(stashBranchScan(vue, 'x.vue').unplanned).toEqual([{ fn: 'a', line: 5, call: 'st.post.remove' }])
  })
  it('.vue：テンプレートから呼ぶ小さな関数は、その関数で数える（テンプレートの分かれ道は見えない）', () => {
    const vue = `<template><button @click="drop">x</button></template>\n<script setup lang="ts">\nimport { useStash } from '../context'\nconst st = useStash()\nfunction drop() { st.draft.clear() }\nfunction b() { const plan = planX(); if (plan.ok) drop() }\n</script>\n`
    expect(stashBranchScan(vue, 'x.vue').unplanned.map((u) => u.fn)).toEqual(['drop'])
  })
})

/**
 * 計画で分けていない書く・外す呼び出しの、ファイルと囲む関数ごとのちょうどの件数（2026-12-01 の実物から作った。理由は 1 行ずつ）。
 * 足すときは、先に計画の関数へ移せないかを考える。
 */
const UNPLANNED: Record<string, { count: number; why: string }> = {
  // 人で必ずすること（分かれ道ではない。決まりの本体は screen-design.md の 2.4 節）
  'afterLogin.ts／finishLogin': { count: 4, why: 'ログインのあと、4 つの置き場の別の人の預かりを必ず捨てる（settleDraftsAfterLogin を通る）' },
  // NewView の上の段：開いたときに別の人の投稿の預かりを捨てる（1）・pagehide で隠れるときに入力を預ける stashOnHide の登録と外し（2）
  'views/NewView.vue／（上の段）': { count: 3, why: '開いたときに別の人の預かりを捨てる・隠れるとき（pagehide）に入力を預ける関数の登録と外し' },
  'views/NewView.vue／onVisibilityChange': { count: 1, why: '隠れたとき（visibilitychange）に入力を預ける。条件は「隠れたか」だけで、預かりの状態では分けない' },
  // 押したボタンの意味そのもの
  'views/EditView.vue／discardPending': { count: 1, why: '「預かりを捨てる」を押した：このレシピの預かりを外す' },
  'views/EditView.vue／useTheirs': { count: 1, why: '「先に保存された内容を使う」を押した：自分の入力は捨てると選んだので預かりも外す' },
  'views/EditView.vue／repost': { count: 1, why: '「新しいレシピとして投稿し直す」を押した：入力を投稿画面への預かりに書く（移れなかったときの後始末は planEditRepost）' },
  // 画面の状態で分けている（計画の関数に移せる候補。2026-12-01 は条件が 1 つなので一覧に残した）
  'views/EditView.vue／load': { count: 1, why: '① の続き（restoredDraft かつ heldSince あり）のとき、預かりの中身を ① の入力に合わせる（writePendingEdit）' },
  'views/EditView.vue／（上の段）': { count: 1, why: '削除の合図を受けたとき、入力を直していれば（dirty）削除の状態にする（markDeleted が預かりを外す）' },
  'views/EditView.vue／save': { count: 1, why: '送っている間に削除の合図が来ていた（goneDuringSend）：送り終えたあとに削除の状態にする（markDeleted が預かりを外す）' },
  'views/NewView.vue／postAsNew': { count: 1, why: '前の番号札が 400・404 で断られた：その札の預かりがある（heldSince あり）ときだけ外す' },
  'views/NewView.vue／submit': { count: 1, why: 'リベンジの帯を外して送る：前の番号札の預かりがある（heldSince あり）ときだけ外す' },
}

/** src の下の本体の .ts・.vue を全部（テスト・testing/・型の宣言・stash.ts を除く） */
function bodyFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (d.name !== 'testing') visit(p)
      } else if (/\.(ts|vue)$/.test(d.name) && !/\.test\.ts$/.test(d.name) && !/\.d\.ts$/.test(d.name) && p !== 'stash.ts') out.push(p)
    }
  }
  visit('')
  return out.sort()
}

describe('実物：本体の .ts・.vue の全部', () => {
  const files = bodyFiles()
  const scans = files.map((f) => ({ f, r: stashBranchScan(readFileSync(`${__dirname}/${f}`, 'utf8'), f) }))
  it('ファイルを読めている（0 件で緑にしない）', () => expect(files.length).toBeGreaterThan(40))
  it('書き手を使うファイルを見つけている（0 件で緑にしない）', () => {
    const users = scans.filter((s) => writerNames(parse(s.f.endsWith('.vue') ? scriptOf(readFileSync(`${__dirname}/${s.f}`, 'utf8'), s.f) : readFileSync(`${__dirname}/${s.f}`, 'utf8'), 'x.ts')).size > 0).map((s) => s.f)
    expect(users).toEqual(expect.arrayContaining(['afterLogin.ts', 'components/CookSection.vue', 'views/EditView.vue', 'views/NewView.vue']))
  })
  it('書き手・置き場を値として使わない（applyCookPlan だけ許す）', () => {
    expect(scans.flatMap((s) => s.r.valueUses)).toEqual([])
  })
  it('計画で分けていない書く・外す呼び出しは、一覧とちょうど同じ', () => {
    const got: Record<string, number> = {}
    for (const s of scans) Object.assign(got, countByFn(s.f, s.r.unplanned))
    const want = Object.fromEntries(Object.entries(UNPLANNED).map(([k, v]) => [k, v.count]))
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      const lines = scans.flatMap((s) => s.r.unplanned.map((u) => `${s.f}:${u.line} ${u.fn} ${u.call}`))
      expect(got, lines.join('\n')).toEqual(want)
    }
  })
  it('一覧の理由は空でない', () => {
    for (const [k, v] of Object.entries(UNPLANNED)) expect(v.why.length, k).toBeGreaterThan(10)
  })
})
