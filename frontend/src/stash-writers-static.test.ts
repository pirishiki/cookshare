// 預かりを書く・外す呼び出しは、決めた所だけ（決まりの本体は docs/checklist-before-writing.md の C5「預かりを書く所は 1 か所にまとめる」。
// 2026-11-30、4-1 の C-F6：投稿・編集の預かりを書く所が、画面の中の 30 か所あまりに散らばっていた）。
// どうするか（預ける・外す・何もしない）は計画の関数（cookPlan.ts・postPlan.ts・editPlan.ts）が決め、画面はその計画を当てはめるだけにする。
// この見張りは testing/sourceAst.ts の構文解析で、本体の .ts・.vue の `cs.<置き場>.<書く名前>(…)` を全部拾い、ファイル × 囲む関数ごとの件数が
// 下の一覧とちょうど同じかを見る（増えても減っても落ちる。足すときは、その関数が計画を当てはめる所か＝自分で決めていないかを見て、一覧と理由を直す）。
// すり抜ける書き方は「止める形」で止める（2026-12-01、C-F6 のレビューの推奨 R4）：cs['draft']・(cs.draft as any)・cs.draft!・置き場を値として使う
// （別名・引数・分割代入の元）・書く名前を呼ばずに取り出す（.call・.bind・別名）・置き場の名前の分割代入・<template> の中の置き場の名前。
// cookExec.ts の applyCookPlan は、置き場を引数（cooks）で受け取って計画を当てはめる部品なので、そのファイルだけ引数の cooks の書く呼び出しも数える。
// 限界（見ない）：Reflect.get・キーを変数で作る形・eval（故意の回避。test-quality-lint.md の「故意の回避は止めない」と同じ考え）。
// cooks.noteMade・setSending・setTipSending は預かり（sessionStorage）でなく、この画面のメモリの印なので数えない
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, templateText, walk } from './testing/sourceAst'

/** 置き場 → 書く・外す名前（読むだけの名前＝get・peek・find・has・newestFor・takeBroken・persisted などは見ない） */
const WRITERS: Record<string, readonly string[]> = {
  draft: ['save', 'clear'],
  pendingPost: ['upsert', 'remove', 'discardIfOtherUser'],
  pendingEdit: ['save', 'remove', 'discardIfOtherUser'],
  cooks: ['put', 'adoptKey', 'dropKey', 'dropPendingCook', 'markPendingSent', 'dropPendingTip', 'discardIfOtherUser'],
}

/** 囲む関数の名前（関数の宣言・変数に入れた関数・メソッド。どれでもなければ「（上の段）」） */
function enclosingName(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text
    if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isCallExpression(p.parent)) {
      // watch(…, () => …)・onBeforeUnmount(() => …) のような、呼び出しに渡した関数：呼んだ名前で数える
      const callee = p.parent.expression
      if (ts.isIdentifier(callee)) return `${callee.text}(…)`
    }
  }
  return '（上の段）'
}

const STORES = Object.keys(WRITERS)
/** かっこ・型の断言・非 null をはずす */
function bare(e: ts.Expression): ts.Expression {
  let x = e
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x) || ts.isSatisfiesExpression(x) || ts.isTypeAssertionExpression(x)) x = x.expression
  return x
}
/** 置き場の式か（cs.<置き場>。cookExec.ts では引数の cooks も）。置き場の名前を返す */
function storeOf(e: ts.Expression, file: string): string | null {
  const x = bare(e)
  if (ts.isPropertyAccessExpression(x) && ts.isIdentifier(bare(x.expression)) && (bare(x.expression) as ts.Identifier).text === 'cs' && STORES.includes(x.name.text)) return x.name.text
  if (file === 'cookExec.ts' && ts.isIdentifier(x) && x.text === 'cooks') return 'cooks'
  return null
}
/** 外側のかっこ・型の断言・非 null を上へたどった先 */
function upward(n: ts.Node): ts.Node {
  let p = n
  while (p.parent && (ts.isParenthesizedExpression(p.parent) || ts.isAsExpression(p.parent) || ts.isNonNullExpression(p.parent) || ts.isSatisfiesExpression(p.parent))) p = p.parent
  return p
}

/**
 * 1 つのファイルの `cs.<置き場>.<書く名前>(…)` を囲む関数ごとに数え、すり抜ける書き方を problems に集める。純粋な関数（下の悪い例で確かめる）
 */
export function stashScan(src: string, file: string): { counts: Record<string, number>; problems: string[] } {
  const counts: Record<string, number> = {}
  const problems: string[] = []
  const sf = parse(src, file)
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  walk(sf, (n) => {
    // cs['draft']：キーを字で書く読み方
    if (ts.isElementAccessExpression(n) && ts.isIdentifier(bare(n.expression)) && (bare(n.expression) as ts.Identifier).text === 'cs') {
      problems.push(`${file}:${lineOf(n)}：cs を添え字で読んでいる（置き場は cs.<名前>.<書く名前>(…) の形で呼ぶ）`)
      return
    }
    // 置き場の名前の分割代入（const { draft } = useCookShare() など）
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
      const key = n.propertyName && ts.isIdentifier(n.propertyName) ? n.propertyName.text : ts.isIdentifier(n.name) ? n.name.text : null
      if (key !== null && STORES.includes(key)) problems.push(`${file}:${lineOf(n)}：置き場 ${key} を分割代入で取り出している`)
      return
    }
    // 置き場の式そのもの（いちばん内側の cs.<置き場>。外側のかっこ・型の断言は upward でたどる＝同じ呼び出しを 2 回数えない）
    if (!ts.isPropertyAccessExpression(n) && !ts.isIdentifier(n)) return
    if (ts.isIdentifier(n) && ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return // 名前の側（x.cooks の cooks）
    if (ts.isIdentifier(n) && (ts.isParameter(n.parent) || ts.isVariableDeclaration(n.parent)) && n.parent.name === n) return // 宣言の名前（cookExec.ts の引数 cooks）
    const store = storeOf(n, file)
    if (store === null) return
    // 置き場の式は、すぐ後ろに .名前 が続く形だけ（値として使う＝別名・引数・return は止める）
    const top = upward(n)
    const parent = top.parent
    // ただし、計画を置き場に当てはめる部品（cookExec.ts の applyCookPlan）に置き場を渡すのは許す（その中の書く呼び出しは、cookExec.ts で数える）
    if (parent && ts.isCallExpression(parent) && ts.isIdentifier(parent.expression) && parent.expression.text === 'applyCookPlan' && parent.arguments[0] === top) return
    if (!parent || !ts.isPropertyAccessExpression(parent) || parent.expression !== top) {
      // cs.draft の cs だけを見たときの内側の節（cs そのもの）はここに来ない。置き場の式そのものが値として使われている
      problems.push(`${file}:${lineOf(n)}：置き場 ${store} を値として使っている（別名・引数・分割代入の元）`)
      return
    }
    const method = parent.name.text
    if (!WRITERS[store].includes(method)) return
    const call = upward(parent).parent
    if (!call || !ts.isCallExpression(call) || bare(call.expression) !== parent) {
      problems.push(`${file}:${lineOf(n)}：書く名前 ${store}.${method} を呼ばずに取り出している（.call・.bind・別名）`)
      return
    }
    const k = `${enclosingName(call)}：${store}.${method}`
    counts[k] = (counts[k] ?? 0) + 1
  })
  // <template> の中の置き場の名前（イベントの式で直接書く形）
  const tpl = templateText(src, file)
  if (new RegExp(`\\bcs\\s*(\\[|\\.\\s*(${STORES.join('|')})\\b)`).test(tpl) || new RegExp(`\\b(${STORES.join('|')})\\s*\\.\\s*(${[...new Set(Object.values(WRITERS).flat())].join('|')})\\b`).test(tpl)) {
    problems.push(`${file}：<template> の中で置き場を書いている（script の、計画を当てはめる関数から呼ぶ）`)
  }
  return { counts, problems }
}
/** 件数だけ（前の形の名前） */
export const stashWriters = (src: string, file: string) => stashScan(src, file).counts

describe('stashWriters（拾う・拾わない）', () => {
  it('書く名前を、囲む関数ごとに数える', () => {
    const src = [
      'function a() { cs.draft.clear(); cs.draft.clear() }',
      'const b = () => cs.pendingPost.upsert(x)',
      "watch(form, () => { cs.pendingEdit.remove(1) })",
      'cs.cooks.put(1, 2, {}, 3)',
    ].join('\n')
    expect(stashWriters(src, 'x.ts')).toEqual({ 'a：draft.clear': 2, 'b：pendingPost.upsert': 1, 'watch(…)：pendingEdit.remove': 1, '（上の段）：cooks.put': 1 })
  })
  it('読むだけの名前・cs でない入れ物は拾わない', () => {
    expect(stashWriters('cs.draft.peek(); cs.pendingPost.find(k); other.draft.clear(); cs.flash.clear()', 'x.ts')).toEqual({})
  })
  it.each([
    ['添え字', "cs['draft'].clear()"],
    ['別名', 'const d = cs.draft\nd.clear()'],
    ['引数で渡す', 'helper(cs.pendingPost)'],
    ['分割代入', 'const { draft } = useCookShare()\ndraft.clear()'],
    ['別の名前の分割代入', 'const { draft: d } = cs\nd.clear()'],
    ['.call', 'cs.draft.clear.call(null)'],
    ['.bind', 'const f = cs.pendingEdit.remove.bind(cs.pendingEdit)\nf(1)'],
    ['書く名前の別名', 'const f = cs.cooks.put\nf(1, 2, {}, 3)'],
  ])('すり抜ける形「%s」は止まる', (_n, code) => {
    expect(stashScan(code, 'x.ts').problems.length, code).toBeGreaterThan(0)
  })
  it('型の断言つきでも、呼んでいれば数える（止めずに数える＝見えない所を作らない）', () => {
    expect(stashScan('(cs.draft as any).clear()', 'x.ts').counts).toEqual({ '（上の段）：draft.clear': 1 })
  })
  it('<template> の中の置き場の名前は止まる', () => {
    expect(stashScan('<template><button @click="cs.draft.clear()">x</button></template>\n<script setup lang="ts">\nconst a = 1\n</script>\n', 'x.vue').problems.join('／')).toContain('<template>')
  })
  it('applyCookPlan に置き場を渡すのは許す（ほかの関数に渡すのは止める）', () => {
    expect(stashScan('applyCookPlan(cs.cooks, p, a)', 'x.ts').problems).toEqual([])
    expect(stashScan('other(cs.cooks, p, a)', 'x.ts').problems.length).toBe(1)
  })
  it('cookExec.ts だけは、引数の cooks の書く呼び出しも数える', () => {
    expect(stashScan('function applyCookPlan(cooks) { cooks.put(1, 2, {}, 3) }', 'cookExec.ts').counts).toEqual({ 'applyCookPlan：cooks.put': 1 })
    expect(stashScan('function f(cooks) { cooks.put(1, 2, {}, 3) }', 'other.ts').counts).toEqual({})
  })
  it('良い例：読むだけ・ふつうの呼び出しは止めない', () => {
    expect(stashScan('const p = cs.pendingPost.find(k)\ncs.draft.clear()\nconst u = cs.session.state.user', 'x.ts').problems).toEqual([])
  })
  it('.vue の script の中も拾う', () => {
    expect(stashWriters('<template><p /></template>\n<script setup lang="ts">\ncs.draft.save(d)\n</script>\n', 'x.vue')).toEqual({ '（上の段）：draft.save': 1 })
  })
})

/** src の下の本体の .ts・.vue（テスト・テストの部品・置き場そのものを除く） */
function sourceFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (d.name !== 'testing') visit(p)
      } else if (/\.(ts|vue)$/.test(d.name) && !/\.(test|spec)\.ts$/.test(d.name) && !d.name.endsWith('.d.ts')) out.push(p)
    }
  }
  visit('')
  return out.sort()
}

/**
 * ファイル → 囲む関数：置き場.名前 → 件数（ちょうど）。どの関数も「計画を当てはめる」所か、計画のない決まった後始末（理由は各ファイルのコメント）。
 * CookSection：runCook・runTip が計画（planCook・planTip）、restore が planRestore を当てはめる。
 * NewView：writePending・dropPending・noteSent・stashWhileSending・undoSendingStash・dropPendingIfUnchanged・handOffAlreadySaved が置き場を書く部品で、
 *   どれを呼ぶかは postPlan.ts の計画が決める。上の段は開いたときの ①・②（planPostDraft・planPostPending）。
 *   applyParentRead・handOverKeptInput は planPostParent、goLoginKeeping は planPostLogin・planPostLoginStayed を当てはめる（2026-12-01、レビューの R2）
 * EditView：writePendingEdit・dropPendingEdit・stashWhileSending・undoSendingStash が書く部品で、どれを呼ぶかは editPlan.ts の計画が決める。
 *   load は開いたときの ①・②、restoreForDeleted は planEditDeleted、afterSaved・save は planEditReply を当てはめる。
 *   onBeforeUnmount・repost は planEditRepost、save の札切れの ① は planEditLogin・planEditLoginStayed を当てはめる（R2）
 * afterLogin.ts：ログインしたときに、別の人の預かりを捨てる（3 つの置き場をまとめて片づける所）。
 * createCookShare.ts は cs を通さず置き場を直接持つので、ここには出ない（ログイン画面の預かりを編集の預かりに移す所）
 */
const EXPECTED: Record<string, Record<string, number>> = {
  // applyCookPlan：planCook の計画を、渡された置き場に当てはめる部品（CookSection の runCook から呼ぶ）
  'cookExec.ts': {
    'applyCookPlan：cooks.dropKey': 1,
    'applyCookPlan：cooks.dropPendingCook': 1,
    'applyCookPlan：cooks.markPendingSent': 1,
    'applyCookPlan：cooks.put': 1,
  },
  'afterLogin.ts': {
    'settleDraftsAfterLogin：cooks.discardIfOtherUser': 1,
    'settleDraftsAfterLogin：pendingEdit.discardIfOtherUser': 1,
    'settleDraftsAfterLogin：pendingPost.discardIfOtherUser': 1,
  },
  'components/CookSection.vue': {
    // restore：planRestore の計画を当てはめる（期限切れ・札を使う・中身のないコツ・ほかの記録のコツ）
    'restore：cooks.adoptKey': 1,
    'restore：cooks.dropKey': 1,
    'restore：cooks.dropPendingTip': 2,
    'restore：cooks.put': 1,
    // runTip：planTip の計画を当てはめる（記録の計画は cookExec.ts の applyCookPlan が当てはめる）
    'runTip：cooks.dropPendingTip': 1,
    'runTip：cooks.put': 1,
  },
  'views/EditView.vue': {
    'afterSaved：pendingEdit.remove': 1,
    'dropPendingEdit：pendingEdit.remove': 1,
    'load：draft.clear': 1,
    'load：pendingEdit.remove': 3,
    'onBeforeUnmount(…)：draft.clear': 1,
    'repost：draft.clear': 1,
    'repost：draft.save': 1,
    'restoreForDeleted：draft.clear': 1,
    'restoreForDeleted：pendingEdit.remove': 1,
    'save：draft.clear': 1,
    'save：draft.save': 1,
    'save：pendingEdit.remove': 1,
    'save：pendingEdit.save': 1,
    'stashWhileSending：pendingEdit.save': 1,
    'undoSendingStash：pendingEdit.remove': 1,
    'undoSendingStash：pendingEdit.save': 2, // 送る前の預かりに戻す・送っていない書きかけとして残す（M1）
    'writePendingEdit：pendingEdit.save': 1,
  },
  'views/NewView.vue': {
    'dropPendingIfUnchanged：pendingPost.remove': 1,
    'dropPending：pendingPost.remove': 1,
    'goLoginKeeping：draft.clear': 1,
    'goLoginKeeping：draft.save': 1,
    'handOffAlreadySaved：pendingEdit.save': 1,
    'handOverKeptInput：draft.clear': 1,
    'handOverKeptInput：draft.save': 1,
    'handOverKeptInput：pendingPost.remove': 1,
    'handOverKeptInput：pendingPost.upsert': 1,
    'noteSent：pendingPost.upsert': 1,
    'applyParentRead：draft.clear': 1, // planPostParent の ok の計画を当てはめる
    'applyParentRead：pendingPost.remove': 1,
    'stashWhileSending：pendingPost.upsert': 1,
    'undoSendingStash：pendingPost.remove': 1,
    'undoSendingStash：pendingPost.upsert': 2, // 送る前の預かりに戻す・送っていない書きかけとして残す（M1）
    'writePending：pendingPost.upsert': 1,
    '（上の段）：draft.clear': 1,
    '（上の段）：pendingPost.discardIfOtherUser': 1,
    '（上の段）：pendingPost.remove': 1,
  },
}

describe('実物：預かりを書く呼び出しは、決めた所だけ', () => {
  const actual = Object.fromEntries(
    sourceFiles()
      .filter((f) => !['draft.ts', 'cookStore.ts', 'commentStore.ts'].includes(f))
      .map((f) => [f, stashWriters(readFileSync(`${__dirname}/${f}`, 'utf8'), f)] as const)
      .filter(([, m]) => Object.keys(m).length > 0),
  )
  it('ファイル × 囲む関数ごとの件数が、一覧とちょうど同じ', () => {
    expect(actual).toEqual(EXPECTED)
  })
  it('すり抜ける書き方が、本体のどこにもない', () => {
    const problems = sourceFiles()
      .filter((f) => !['draft.ts', 'cookStore.ts', 'commentStore.ts'].includes(f))
      .flatMap((f) => stashScan(readFileSync(`${__dirname}/${f}`, 'utf8'), f).problems)
    expect(problems).toEqual([])
  })
})
