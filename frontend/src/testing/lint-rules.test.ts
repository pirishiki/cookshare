// テスト品質の lint（eslint.config.js）の規則が、本当に効いているかを確かめるテスト。
// 決まりの本体は docs/test-quality-lint.md。
// 悪い例で「必ず止まる」こと、良い例で「止まらない」こと（「ある」の対）を、ESLint を本物で動かして確かめる。
// 規則を設定から消したり、効かない書き方に変えたりすると、ここが落ちる。
// さらに、規則を黙らせる disable コメントが「理由つき・決まった件数」だけであることを、全ファイルを読んで確かめる。
import { describe, it, expect, vi } from 'vitest'
import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'
import { readFileSync, readdirSync } from 'node:fs'

// このファイルのテストは、中で ESLint を何度も動かすので、1 件の上限を 30 秒にする（ほかのファイルは 5 秒のまま。
// 2026-12-02、PR #49 の CI：遅い機械で「src の全ファイルの eslint 設定コメント」が 5 秒を超えた。ユーザー決定）
vi.setConfig({ testTimeout: 30_000 })

// frontend/ の直下（eslint.config.js がある場所）。__dirname は src/testing/（node の型は node-fs.d.ts のとおり、入れずに済ませている）
const root = `${__dirname}/../..`

/** 文字列のテストコードを、指定の場所のファイルとして lint し、出た規則の名前の一覧を返す（ファイルは作らない） */
async function ruleIdsOf(code: string, file = 'src/__fixture__.test.ts'): Promise<string[]> {
  const eslint = new ESLint({ cwd: root })
  const [res] = await eslint.lintText(code, { filePath: `${root}/${file}` })
  // ruleId が null のメッセージ（使われていない disable の報告）は、文字列の 'null' に直す
  return res.messages.map((m) => String(m.ruleId))
}

const head = "import { describe, it, expect, vi } from 'vitest'\n"
const ok = "expect(1).toBe(1)"

describe('テスト品質の lint：悪い例は止まる', () => {
  const bad: Array<[string, string, string]> = [
    // 飛ばす
    ['it.skip', `it.skip('x', () => { ${ok} })`, 'vitest/no-disabled-tests'],
    ['describe.skip', `describe.skip('x', () => { it('y', () => { ${ok} }) })`, 'vitest/no-disabled-tests'],
    ['xit', `xit('x', () => { ${ok} })`, 'vitest/no-disabled-tests'],
    ['テストの中の ctx.skip()', `it('x', (ctx) => { ctx.skip(); ${ok} })`, 'no-restricted-syntax'],
    ['it.skipIf(条件)', `it.skipIf(process.platform === 'win32')('x', () => { ${ok} })`, 'no-restricted-syntax'],
    ['it.runIf(条件)', `it.runIf(process.platform === 'linux')('x', () => { ${ok} })`, 'no-restricted-syntax'],
    ['it.fails', `it.fails('x', () => { ${ok} })`, 'no-restricted-syntax'],
    ['別名にした skip（呼ばずに取り出す）', `const s = it.skip\ns('x', () => { ${ok} })`, 'no-restricted-syntax'],
    ["添え字の skip（ctx['skip']）", `it('x', (ctx) => { ctx['skip'](); ${ok} })`, 'no-restricted-syntax'],
    ['分割代入の skip', `it('x', (ctx) => { const { skip } = ctx; skip(); ${ok} })`, 'no-restricted-syntax'],
    ["添え字の only（it['only']）", `it['only']('x', () => { ${ok} })`, 'no-restricted-syntax'],
    ['分割代入の only', `const { only } = it\nonly('x', () => { ${ok} })`, 'no-restricted-syntax'],
    ['テンプレート文字列の skip（ctx[`skip`]）', "it('x', (ctx) => { ctx[`skip`](); " + ok + ' })', 'no-restricted-syntax'],
    // 絞る
    ['it.only',`it.only('x', () => { ${ok} })`, 'vitest/no-focused-tests'],
    ['describe.only', `describe.only('x', () => { it('y', () => { ${ok} }) })`, 'vitest/no-focused-tests'],
    // 確かめない
    ['expect のないテスト', "it('x', () => { const a = 1 + 1; void a })", 'vitest/expect-expect'],
    ['空のテスト', "it('x', () => {})", 'vitest/expect-expect'],
    ['名前が assert〜 でない補助関数の中にしか expect がない', `const helper = () => { ${ok} }\nit('x', () => { helper() })`, 'vitest/expect-expect'],
    ['matcher を付け忘れた expect', "it('x', () => { expect(1) })", 'vitest/valid-expect'],
    // 時間まかせの待ち：呼び方によらず、名前の参照そのものを止める
    ['setTimeout の直接呼び', `it('x', async () => { await new Promise((r) => setTimeout(r, 10)); ${ok} })`, 'no-restricted-globals'],
    ['setInterval の直接呼び', `it('x', () => { setInterval(() => {}, 10); ${ok} })`, 'no-restricted-globals'],
    ['別名へ移した setTimeout', `it('x', () => { const t = setTimeout; void t; ${ok} })`, 'no-restricted-globals'],
    ['setTimeout.call(null, …)', `it('x', () => { setTimeout.call(null, () => {}, 10); ${ok} })`, 'no-restricted-globals'],
    ['(0, setTimeout)(…)', `it('x', () => { (0, setTimeout)(() => {}, 10); ${ok} })`, 'no-restricted-globals'],
    ['引数に渡した setTimeout', `const run = (f: unknown) => f\nit('x', () => { run(setTimeout); ${ok} })`, 'no-restricted-globals'],
    ['あとから代入した setTimeout', `let t: unknown\nit('x', () => { t = setTimeout; void t; ${ok} })`, 'no-restricted-globals'],
    ['globalThis.setTimeout', `it('x', () => { globalThis.setTimeout(() => {}, 10); ${ok} })`, 'no-restricted-properties'],
    ['window.setTimeout', `it('x', () => { window.setTimeout(() => {}, 10); ${ok} })`, 'no-restricted-properties'],
    ["globalThis['setTimeout']", `it('x', () => { globalThis['setTimeout'](() => {}, 10); ${ok} })`, 'no-restricted-properties'],
    ['分割代入した setTimeout', `it('x', () => { const { setTimeout: st } = globalThis; void st; ${ok} })`, 'no-restricted-syntax'],
    ['全体の入れ物を別名に（const g = globalThis）', `it('x', () => { const g = globalThis; g.setTimeout(() => {}, 10); ${ok} })`, 'no-restricted-syntax'],
    ['あとから別名に（g = window）', `let g: unknown\nit('x', () => { g = window; void g; ${ok} })`, 'no-restricted-syntax'],
    ['変数の名前で読む（globalThis[k]）', `it('x', () => { const k = 'setTimeout'; (globalThis as any)[k](() => {}, 10); ${ok} })`, 'no-restricted-syntax'],
    ["文字の足し算で作った名前（globalThis['set' + 'Timeout']）", `it('x', () => { (globalThis as any)['set' + 'Timeout'](() => {}, 10); ${ok} })`, 'no-restricted-syntax'],
    ['動的な取り込み（import(timers)）', `it('x', async () => { const m = await import('node:timers/promises'); await m.setTimeout(10); ${ok} })`, 'no-restricted-syntax'],
    ['型の断言つきの入れ物（(globalThis as any).setTimeout）', `it('x', () => { (globalThis as any).setTimeout(() => {}, 10); ${ok} })`, 'no-restricted-syntax'],
    ['型の断言つきの window（(window as any).setTimeout）', `it('x', () => { (window as any).setTimeout(() => {}, 10); ${ok} })`, 'no-restricted-syntax'],
    ['二重の型断言の別名（globalThis as unknown as Window）', `it('x', () => { const g = globalThis as unknown as Window; g.setTimeout(() => {}, 10); ${ok} })`, 'no-restricted-syntax'],
    ['テストの options の skip（it(名前, { skip: true }, fn)）', `it('x', { skip: true }, () => { ${ok} })`, 'no-restricted-syntax'],
    ['テストの options の skip（最後の引数）', `it('x', () => { ${ok} }, { skip: true })`, 'no-restricted-syntax'],
    ['テストの options の only', `it('x', { only: true }, () => { ${ok} })`, 'no-restricted-syntax'],
    ['テストの options の skip（it.each の表のあと）', `it.each([1])('x', { skip: true }, () => { ${ok} })`, 'no-restricted-syntax'],
    ['テストの options の skip（it.concurrent.each の表のあと）', `it.concurrent.each([1])('x', { skip: true }, () => { ${ok} })`, 'no-restricted-syntax'],
    ['待つ道具の取り込み（timers/promises）', `import { setTimeout as sleep } from 'node:timers/promises'\nit('x', async () => { await sleep(10); ${ok} })`, 'no-restricted-imports'],
    // 使われていない disable
    ['使われていない eslint-disable', `// eslint-disable-next-line no-restricted-globals -- 理由\nit('x', () => { ${ok} })`, 'null'],
  ]
  for (const [name, code, ruleId] of bad) {
    it(`${name} は ${ruleId === 'null' ? '「使われていない disable」として' : ruleId + ' で'}止まる`, async () => {
      expect(await ruleIdsOf(head + code)).toContain(ruleId)
    })
  }

  // 規則の対象が、*.test.ts だけでなく、.spec.ts・テストの部品（src/testing/）にも及ぶこと
  it('.spec.ts の it.skip も止まる', async () => {
    expect(await ruleIdsOf(head + `it.skip('x', () => { ${ok} })`, 'src/__fixture__.spec.ts')).toContain('vitest/no-disabled-tests')
  })
  it('テストの部品（src/testing/）の it.skip・it.only も止まる', async () => {
    expect(await ruleIdsOf(head + `it.skip('x', () => { ${ok} })`, 'src/testing/__fixture__.ts')).toContain('vitest/no-disabled-tests')
    expect(await ruleIdsOf(head + `it.only('x', () => { ${ok} })`, 'src/testing/__fixture__.ts')).toContain('vitest/no-focused-tests')
  })

  // 2026-11-28、再レビュー 5 回目の推奨 1：ソースを読む見張り（src/source-readers.test.ts）が数えられない読み方を、lint で止める
  it.each([
    ['名前空間の import（fs.readFileSync）', "import * as fs from 'node:fs'\nvoid fs.readFileSync('a.ts', 'utf8')"],
    ['既定の import（fs.readFileSync）', "import fs from 'fs'\nvoid fs.readFileSync('a.ts', 'utf8')"],
    ['readFileSync の別名', "import { readFileSync as rf } from 'node:fs'\nvoid rf('a.ts', 'utf8')"],
    ['fs/promises の readFile', "import { readFile } from 'node:fs/promises'\nvoid readFile('a.ts', 'utf8')"],
    ['Vite の ?raw の取り込み', "import src from './x.ts?raw'\nvoid src"],
    ['import.meta.glob', "void import.meta.glob('./*.ts', { query: '?raw' })"],
    ['require', "void require('node:fs')"],
  ])('ソースを読む見張りが数えられない読み方：%s は止まる（テストのファイルと、テストの部品の両方）', async (_n, code) => {
    expect(await ruleIdsOf(head + code)).toContain('no-restricted-syntax')
    expect(await ruleIdsOf(head + code, 'src/testing/__fixture__.ts')).toContain('no-restricted-syntax')
  })
  it('対：readFileSync を名前のまま import して読むのは止めない', async () => {
    expect(await ruleIdsOf(head + `import { readFileSync, readdirSync } from 'node:fs'\nit('x', () => { void readFileSync('a.md', 'utf8'); void readdirSync('.'); ${ok} })`)).toEqual([])
  })
})

describe('テスト品質の lint：良い例は止まらない（「ある」の対）', () => {
  const good: Array<[string, string]> = [
    ['普通のテスト', `it('x', () => { ${ok} })`],
    ['expect の第 2 引数（説明文）', "it('x', () => { expect(1, '説明').toBe(1) })"],
    ['it.todo（後回しの記録。skip とはちがう）', "it.todo('x')"],
    ['assert〜 で始まる補助関数の中に expect', `const assertOne = () => { ${ok} }\nit('x', () => { assertOne() })`],
    ['偽の時計の指定（呼びではなく文字の並び）', `it('x', () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); ${ok} })`],
    ['偽の時計を進める', `it('x', () => { vi.useFakeTimers(); vi.advanceTimersByTime(10); vi.useRealTimers(); ${ok} })`],
    ['ふつうの関数に渡す skip の欄（api.list({ skip: 0 })）', `it('x', () => { expect(api.list({ skip: 0, only: true })).toBeTruthy() })`],
    ['expect の期待値の中の skip（toEqual({ skip: 0 })）', `it('x', () => { expect(1).toEqual({ skip: 0 } as never) })`],
    ['理由つきの eslint-disable で許した setTimeout', `it('x', () => {\n  // eslint-disable-next-line no-restricted-globals -- 理由\n  setTimeout(() => {}, 10)\n  ${ok}\n})`],
  ]
  for (const [name, code] of good) {
    it(`${name} は 1 件も止まらない`, async () => {
      expect(await ruleIdsOf(head + code)).toEqual([])
    })
  }
  it('テストの部品（src/testing/）の setTimeout は止めない（fakeApi.ts・harness.ts が意図して使う）', async () => {
    expect(await ruleIdsOf(head + 'export const wait = () => new Promise((r) => setTimeout(r, 1))', 'src/testing/__fixture__.ts')).toEqual([])
  })
})

// ---------------------------------------------------------------- disable コメントの理由と件数
// lint は「使われていない disable」しか見ない。ファイルの先頭に書く全部の規則を止める disable や、理由のない disable は、
// 規則を丸ごと黙らせられる。そこで、全ファイルを読み、許す形・許す件数を、Go の allowedSkips と同じく一覧で固定する。

// 許す形はこの 1 つだけ：直後の 1 行・規則を名指し・「-- 理由：」つき
const ALLOWED_DISABLE = /^\/\/ eslint-disable-next-line (no-restricted-globals|no-restricted-properties|no-restricted-syntax) -- 理由：.{8,}$/
// 許すファイルと件数（足すときは、偽の時計の上で使うなど、「待たない」理由が本当にあるかを見る）
const ALLOWED_COUNTS: Record<string, number> = { 'form-review.test.ts': 1 }

/**
 * eslint の設定コメント（disable・enable・規則の設定を書き換えるもの・global の宣言）を拾い、コメントの文字を返す。
 * .ts・.tsx は構文木（パーサーが返すコメント）で読む：行末のコメントも、例の文字列を持つこのファイルも、同じ方法で正しく見られる
 * （行の頭だけを見る方法だと、行末の disable でこのファイル自身を黙らせられた。再レビューの指摘）。
 * .vue・.js・.mjs は構文木で読まないので、行の中に設定コメントの語があれば拾う。
 */
function findEslintComments(src: string, file = 'x.ts'): string[] {
  if (/\.(ts|tsx)$/.test(file)) {
    // パーサーの型は、parseForESLint を 1 引数・ast を unknown としてしか公開していないので、使う分だけ型を書く
    type Parser = { parseForESLint(code: string, options: object): { ast: { comments?: Array<{ type: string; value: string }> } } }
    const { ast } = (tseslint.parser as unknown as Parser).parseForESLint(src, { sourceType: 'module', ecmaVersion: 'latest', comment: true, range: true })
    const hits: string[] = []
    for (const c of ast.comments ?? []) {
      const isLine = String(c.type) === 'Line'
      // 行コメントは disable・enable の語を、ブロックコメントはそれに加えて先頭の「eslint 規則: …」「global 名前」を設定と見る
      const isConfig = isLine ? /eslint-(disable|enable)/.test(c.value) : /eslint-(disable|enable)|^\s*(eslint|globals?|exported)\s/.test(c.value)
      if (isConfig) hits.push(isLine ? `//${c.value}` : `/*${c.value}*/`)
    }
    return hits
  }
  return src
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /eslint-(disable|enable)|\/\*\s*(eslint\s|globals?\s)/.test(l))
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...walk(p))
    else if (/\.(ts|tsx|vue|js|mjs)$/.test(e.name)) out.push(p)
  }
  return out
}

// 本体の「変える道は台帳を通る」の lint（2026-11-30、C-F3・F4 の再レビュー 1 回目の R3・ユーザー決定 A。決まりの本体は docs/change-ledger.md の 8 節）。
// 構文解析の見張り（src/change-ledger-static.test.ts）がすり抜けた形（別名・分割代入・展開・fetch）を、参照そのもので止める
describe('本体の lint：変える道は台帳（write）を通る', () => {
  const vue = (s: string) => `<script setup lang="ts">\n${s}\n</script>\n<template><p>x</p></template>\n`
  it.each([
    ['session を別名に入れる', 'const s = cs.session\nvoid s'],
    ['session.call の分割代入', 'const { call } = cs.session\nvoid call'],
    ['session を代入', 'let s: unknown\ns = cs.session'],
    ['session.call を呼ばずに取り出す', 'const c = cs.session.call\nvoid c'],
    ['session.call を bind で取り出す', 'const c = cs.session.call.bind(cs.session)\nvoid c'],
    ['session.call を GET 以外で呼ぶ', "void cs.session.call('PUT', '/api/x')"],
    ['session.call のメソッドを式で決める', "const m = 'POST'\nvoid cs.session.call(m, '/api/x')"],
    ['fetch を直接', "void fetch('/api/x', { method: 'POST' })"],
    ['window.fetch', "void window.fetch('/api/x')"],
    ['sendBeacon', "navigator.sendBeacon('/api/x', 'a')"],
    ['XMLHttpRequest', 'const x = new XMLHttpRequest()\nvoid x'],
    ['write を展開で呼ぶ', 'const a: never[] = []\nvoid write(...a)'],
    ['同じ名前で取り出した session.call を GET 以外で', "const { session } = useCookShare()\nvoid session.call('DELETE', '/api/x')"],
    ['同じ名前で取り出した session.call を取り出す', 'const { session } = useCookShare()\nconst c = session.call\nvoid c'],
    ['別の名前で取り出す（{ session: s }）', 'const { session: s } = useCookShare()\nvoid s'],
    ['session から call を分割代入', 'const { session } = useCookShare()\nconst { call } = session\nvoid call'],
    // 2026-11-30、再レビュー 2 回目の推奨 4（許す形の一覧にした）：前の「止める形」ではすり抜けた書き方
    ['as で包む', 'const s = cs.session as unknown\nvoid s'],
    ['非 null で包む', "void cs.session!.call('PUT', '/api/x')"],
    ['三項', 'const s = ok ? cs.session : null\nvoid s'],
    ['関数の引数', 'helper(cs.session)'],
    ['オブジェクトの値', 'const o = { s: cs.session }\nvoid o'],
    ['return', 'function f() { return cs.session }\nvoid f'],
    ['配列', 'const a = [cs.session]\nvoid a'],
    ['?. で GET 以外', "void cs.session?.call('PUT', '/api/x')"],
    ['決めていない名前を読む', 'void cs.session.refresh'],
    ['取り出した session を引数に', 'const { session } = useCookShare()\nhelper(session)'],
    ['テンプレートの GET', 'void cs.session.call(`GET`, "/api/x")'],
    // 2026-11-30、再レビュー 3 回目の R-3：添え字の変数の名前が許す名前と同じだと、名前の比べをすり抜けた
    ['添え字に、許す名前と同じ名前の変数', "const state = 'call'\nvoid cs.session[state]('PUT', '/api/x')"],
    ['添え字に文字', "void cs.session['call']('PUT', '/api/x')"],
    ['取り出した session に添え字', "const { session } = useCookShare()\nconst call = 'call'\nvoid session[call]('PUT', '/api/x')"],
  ])('%s：.ts でも .vue でも止まる', async (_n, code) => {
    expect(await ruleIdsOf(code, 'src/__fixture__.ts'), '.ts').toContain('no-restricted-syntax')
    expect(await ruleIdsOf(vue(code), 'src/components/__Fixture__.vue'), '.vue').toContain('no-restricted-syntax')
  })
  it.each([
    ['GET を直接', "void cs.session.call('GET', '/api/x')"],
    ['session の状態を読む', 'const u = cs.session.state.user\nvoid u'],
    ['ログインの取り直しを待つ', 'void cs.session.whenReady()'],
    ['write で送る', "void write(cs, { road: 'putTip', id: 1 }, 'PUT', '/api/x')"],
    ['同じ名前で取り出してログアウト・状態（AppHeader の形）', "const { session, flash } = useCookShare()\nvoid session.logout()\nvoid session.state.user\nvoid flash\nvoid session.call('GET', '/api/x')"],
    ['ログイン・登録（session の中で送る道）', "void cs.session.loginIf(a, b)\nvoid cs.session.loginIfNone(a)\nvoid cs.session.register(r)"],
    ['?. で状態を読む', 'void cs.session?.state.user'],
    ['型の中の名前（context.ts の形）', 'export type C = { session: ReturnType<typeof createSession> }'],
  ])('良い例：%s は止まらない', async (_n, code) => {
    expect(await ruleIdsOf(code, 'src/__fixture__.ts')).toEqual([])
    expect(await ruleIdsOf(vue(code), 'src/components/__Fixture__.vue')).toEqual([])
  })
  it('通信の部品・台帳・組み立ての所（session.ts・changeLedger.ts・createCookShare.ts・main.ts）は止めない', async () => {
    for (const f of ['src/session.ts', 'src/changeLedger.ts', 'src/createCookShare.ts', 'src/main.ts']) {
      // 対象外のファイルは、規則の名前のない「対象外」の知らせだけが出る（変える道の規則は出ない）
      expect(await ruleIdsOf("void fetch('/x')\nvoid cs.session.call('PUT', '/x')", f), f).not.toContain('no-restricted-syntax')
    }
  })
})

// 本体の「預かりは受付を通す」の lint（2026-12-01、4-1 の C-F6 の再レビュー 1 回目の推奨 1・ユーザー決定 A。決まりの本体は docs/screen-design.md の 2.4 節
// 「預かりの受付（離れた画面の後始末）」）。置き場は CookShare の型にないので、画面が預かりの枠に触る残りの道は、Storage を直接読むことだけ
describe('本体の lint：sessionStorage・localStorage を直接読まない', () => {
  const vue = (s: string) => `<script setup lang="ts">\n${s}\n</script>\n<template><p>x</p></template>\n`
  it.each([
    ['sessionStorage を直接', "sessionStorage.setItem('cookshare.pendingPost', '[]')", 'no-restricted-globals'],
    ['localStorage を直接', "void localStorage.getItem('x')", 'no-restricted-globals'],
    ['別名に入れる', 'const s = sessionStorage\nvoid s', 'no-restricted-globals'],
    ['引数に渡す', 'helper(sessionStorage)', 'no-restricted-globals'],
    ['window.sessionStorage', "window.sessionStorage.removeItem('x')", 'no-restricted-properties'],
    ["globalThis['localStorage']", "void globalThis['localStorage']", 'no-restricted-properties'],
    ['window からの分割代入', 'const { sessionStorage: s } = window\nvoid s', 'no-restricted-properties'],
    // 2026-12-01、再レビュー 5 回目の推奨 1・ユーザー決定「名前そのものを止める」：前は入れ物の名前（window・document など）の字面だけを見ていた
    ['window.top から', "window.top!.sessionStorage.setItem('cookshare.pendingEdit', '{}')", 'no-restricted-syntax'],
    ['document.defaultView から', 'void document.defaultView!.sessionStorage', 'no-restricted-syntax'],
    ['出来事の view から', 'export function f(e: Event) { void (e as UIEvent).view!.localStorage }', 'no-restricted-syntax'],
    ['添え字の文字', "void window['sessionStorage']", 'no-restricted-syntax'],
    ['添え字のテンプレート', 'void window[`localStorage`]', 'no-restricted-syntax'],
    ['分割代入（入れ物が別の名前）', 'export function f(w: Window) { const { sessionStorage } = w; void sessionStorage }', 'no-restricted-syntax'],
  ])('%s：.ts でも .vue でも止まる', async (_n, code, rule) => {
    expect(await ruleIdsOf(code, 'src/__fixture__.ts'), '.ts').toContain(rule)
    expect(await ruleIdsOf(vue(code), 'src/components/__Fixture__.vue'), '.vue').toContain(rule)
  })
  it.each([
    ['型の中の名前（Deps の形）', 'export type D = { sessionStorage: Storage; localStorage: Storage }'],
    ['受け取った storage の setItem（draft.ts の形）', "export function f(storage: Storage) { storage.setItem('k', 'v') }"],
  ])('良い例：%s は止まらない', async (_n, code) => {
    expect(await ruleIdsOf(code, 'src/__fixture__.ts')).toEqual([])
    expect(await ruleIdsOf(vue(code), 'src/components/__Fixture__.vue')).toEqual([])
  })
  // 2026-12-02、再レビュー 6 回目の推奨 R4・ユーザー決定「決めたファイルの引数の deps だけ許す」：前は deps という名前なら、どのファイルでも
  // 何でも通した（const deps: any = window; deps.sessionStorage）。deps の欄を許すのは、受け取った deps を渡す 3 つのファイルだけ
  // （その 3 つでも deps が関数の引数であることは src/stash-imports-static.test.ts が確かめる）
  const DEPS_CODE = 'export function f(deps: { sessionStorage: Storage }) { return createStash({ sessionStorage: deps.sessionStorage }) }'
  it('deps の欄は、決めたファイル（stash.ts・createCookShare.ts・session.ts）では止まらない', async () => {
    for (const f of ['src/stash.ts', 'src/createCookShare.ts', 'src/session.ts']) expect(await ruleIdsOf(DEPS_CODE, f), f).not.toContain('no-restricted-syntax')
  })
  it.each([
    ['ほかのファイルの deps の欄', DEPS_CODE],
    ['deps という名前の別名（window）', 'const deps: any = window\nexport const s = deps.sessionStorage'],
    ['deps という名前の別名（window.top）', 'const deps: any = window.top\nexport const s = deps.localStorage'],
  ])('止まる：%s（決めたファイルの外）', async (_n, code) => {
    expect(await ruleIdsOf(code, 'src/__fixture__.ts'), '.ts').toContain('no-restricted-syntax')
    expect(await ruleIdsOf(vue(code), 'src/components/__Fixture__.vue'), '.vue').toContain('no-restricted-syntax')
  })
  it('組み立て・通信の部品（台帳の決まりの外のファイル）でも、名前そのものの決まりは効く', async () => {
    for (const f of ['src/createCookShare.ts', 'src/session.ts', 'src/changeLedger.ts'])
      expect(await ruleIdsOf('void window.top!.sessionStorage', f), f).toContain('no-restricted-syntax')
  })
  it('Storage を選ぶ所（main.ts）とテストは止めない', async () => {
    for (const f of ['src/main.ts', 'src/__fixture__.test.ts', 'src/testing/__fixture__.ts']) {
      const ids = await ruleIdsOf("void window.sessionStorage\nvoid localStorage.getItem('x')", f)
      expect(ids, f).not.toContain('no-restricted-globals')
      expect(ids, f).not.toContain('no-restricted-properties')
    }
  })
})

// 本体の「画面に鍵を渡さない」の lint（2026-12-01、4-1 の C-F6 の再レビュー 4 回目・ユーザー決定「鍵を渡さない形にする」。決まりの本体は
// docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」）。画面の口に書く口はないので、残る道は、受付の中身を引く口
// （createStash・frontOf・applyOp・useScreenStash）を import することと、読む先が式で決まる動的な import だけ。どれも import の形なので、ESLint の既製の決まりで全部止める
describe('本体の lint：受付の中身（書き手）を引く口を import しない', () => {
  const vue = (s: string) => `<script setup lang="ts">\n${s}\n</script>\n<template><p>x</p></template>\n`
  it.each([
    ['useScreenStash（離れる印を自分で付けない）', "import { useScreenStash } from './stash'\nvoid useScreenStash", 'no-restricted-imports'],
    ['createStash', "import { createStash } from '../stash'\nvoid createStash", 'no-restricted-imports'],
    ['frontOf', "import { frontOf } from './stash'\nvoid frontOf", 'no-restricted-imports'],
    ['applyOp', "import { applyOp } from '../stashOps'\nvoid applyOp", 'no-restricted-imports'],
    ['別名の import', "import { createStash as s } from './stash'\nvoid s", 'no-restricted-imports'],
    // 2026-12-01、再レビュー 5 回目の必須：拡張子・? つきの綴り（前の group: ['**/stash'] では通った。本体の判定は src/stash-imports-static.test.ts）
    ['拡張子つき（.js）', "import { frontOf } from './stash.js'\nvoid frontOf", 'no-restricted-imports'],
    ['拡張子つき（.ts）', "import { createStash } from '../stash.ts'\nvoid createStash", 'no-restricted-imports'],
    ['拡張子つきの依頼書の部品', "import { applyOp } from '../stashOps.js'\nvoid applyOp", 'no-restricted-imports'],
    ['? つき', "import { frontOf } from './stash?x'\nvoid frontOf", 'no-restricted-imports'],
    ['名前空間の import', "import * as s from './stash'\nvoid s", 'no-restricted-imports'],
    ['名前空間の import（依頼書の部品）', "import * as o from './stashOps'\nvoid o", 'no-restricted-imports'],
    ['書き出しで中継する', "export { createStash } from './stash'", 'no-restricted-imports'],
    ['動的な import（文字）', "void import('./stash')", 'no-restricted-syntax'],
    ['動的な import（式）', 'const p = "./st" + "ash"\nvoid import(p)', 'no-restricted-syntax'],
    // 2026-12-02、再レビュー 6 回目の必須：Vite のまとめて読み込む書き方と require（前は本体では止まらなかった）
    ['import.meta.glob', "const m = import.meta.glob('../stash.ts', { eager: true })\nvoid m", 'no-restricted-syntax'],
    ['require', "const x = require('../stash')\nvoid x", 'no-restricted-syntax'],
    // 2026-12-02、再レビュー 7 回目の推奨 2・小さい 4：import x = require・import.meta の別の形（許す形は import.meta.env だけ）・字を実行する道
    ['import x = require', "import s = require('../stash')\nvoid s", 'no-restricted-syntax'],
    ['import.meta の分割代入', 'const { glob } = import.meta as any\nvoid glob', 'no-restricted-syntax'],
    ['import.meta の添え字', "void (import.meta as any)['glob']('../stash.ts')", 'no-restricted-syntax'],
    ['import.meta の ?.', "void (import.meta as any)?.glob('../stash.ts')", 'no-restricted-syntax'],
    ['import.meta そのものを渡す', 'export const m = import.meta', 'no-restricted-syntax'],
    ['eval', "void eval(\"import('/src/stash.ts')\")", 'no-eval'],
    ['new Function', "void new Function('return import(\"/src/stash.ts\")')", 'no-new-func'],
    ['setTimeout に字', "setTimeout(\"import('/src/stash.ts')\", 0)", 'no-implied-eval'],
  ])('%s：.ts でも .vue でも止まる', async (_n, code, rule) => {
    expect(await ruleIdsOf(code, 'src/__fixture__.ts'), '.ts').toContain(rule)
    expect(await ruleIdsOf(vue(code), 'src/components/__Fixture__.vue'), '.vue').toContain(rule)
  })
  it.each([
    ['画面の口の型と useStash（画面の形）', "import type { ScreenStash } from '../stash'\nimport { useStash } from '../context'\nconst st: ScreenStash = useStash()\nvoid st"],
    ['依頼書の op（画面の形）', "import { op } from '../stashOps'\nimport { useStash } from '../context'\nconst st = useStash()\nst.run(op.postRemove('k'))"],
    ['import.meta.env（許す形）', 'export const dev = import.meta.env.DEV'],
  ])('良い例：%s は止まらない', async (_n, code) => {
    expect(await ruleIdsOf(code, 'src/__fixture__.ts')).toEqual([])
    expect(await ruleIdsOf(vue(code), 'src/components/__Fixture__.vue')).toEqual([])
  })
  it('組み立て（createCookShare.ts）は createStash・frontOf だけ使える（applyOp・useScreenStash は止める）', async () => {
    expect(await ruleIdsOf("import { createStash, frontOf } from './stash'\nvoid createStash\nvoid frontOf", 'src/createCookShare.ts')).not.toContain('no-restricted-imports')
    expect(await ruleIdsOf("import { useScreenStash } from './stash'\nvoid useScreenStash", 'src/createCookShare.ts')).toContain('no-restricted-imports')
    expect(await ruleIdsOf("import { applyOp } from './stashOps'\nvoid applyOp", 'src/createCookShare.ts')).toContain('no-restricted-imports')
  })
  it('画面の口をもらう所（context.ts）は useScreenStash だけ使える（createStash は止める）', async () => {
    expect(await ruleIdsOf("import { useScreenStash } from './stash'\nvoid useScreenStash", 'src/context.ts')).not.toContain('no-restricted-imports')
    expect(await ruleIdsOf("import { createStash } from './stash'\nvoid createStash", 'src/context.ts')).toContain('no-restricted-imports')
  })
  it('受付（stash.ts）は applyOp を使える。テストは createStash を使える', async () => {
    expect(await ruleIdsOf("import { applyOp } from './stashOps'\nvoid applyOp", 'src/stash.ts')).not.toContain('no-restricted-imports')
    for (const f of ['src/__fixture__.test.ts', 'src/testing/__fixture__.ts'])
      expect(await ruleIdsOf("import { createStash } from './stash'\nvoid createStash", f), f).not.toContain('no-restricted-imports')
  })
  it('入れ子の testing フォルダ（src/views/testing/）は本体として見る（lint が除くのは src/testing/ だけ）', async () => {
    expect(await ruleIdsOf("import { createStash } from '../../stash'\nvoid createStash", 'src/views/testing/__Fixture__.ts')).toContain('no-restricted-imports')
  })
})

describe('eslint-disable は、理由つき・決まった件数だけ', () => {
  describe('拾う形（悪い例は拾う・良い例は許す）', () => {
    const badLines = [
      '/* eslint-disable */',
      '/* eslint-disable vitest/no-disabled-tests */',
      '// eslint-disable-next-line no-restricted-globals',
      '// eslint-disable-next-line',
      '// eslint-disable-line',
      '// eslint-enable',
      '/* eslint vitest/expect-expect: off */',
      '/* global setTimeout */',
      'it.skip("x", () => {}) // eslint-disable-line',
      '/** 説明 */ it.skip("x", () => {}) /* eslint-disable-line */',
    ]
    for (const l of badLines) {
      it(`「${l}」は、許す形に当てはまらない`, () => {
        const hits = findEslintComments(l)
        expect(hits.length, '拾う').toBe(1)
        expect(ALLOWED_DISABLE.test(hits[0]), '許す形ではない').toBe(false)
      })
    }
    it('許す形（直後の 1 行・規則を名指し・理由つき）は許す', () => {
      const l = '// eslint-disable-next-line no-restricted-globals -- 理由：偽の時計の上で遅れを作る'
      expect(ALLOWED_DISABLE.test(findEslintComments(l)[0])).toBe(true)
    })
    it('理由が短すぎる（8 字未満）・規則名がちがうものは許さない', () => {
      expect(ALLOWED_DISABLE.test('// eslint-disable-next-line no-restricted-globals -- 理由：なし')).toBe(false)
      expect(ALLOWED_DISABLE.test('// eslint-disable-next-line vitest/no-disabled-tests -- 理由：偽の時計の上で遅れを作る')).toBe(false)
    })
    it('設定コメントのない普通のコードは拾わない', () => {
      expect(findEslintComments("it('x', () => { expect(1).toBe(1) })")).toEqual([])
    })
  })

  it('src の全ファイルの eslint 設定コメントが、許す形で、ファイルごとの件数が一覧のとおり', () => {
    const files = walk(`${root}/src`)
    expect(files.length, '調べるファイルがある（検査が空振りしていない）').toBeGreaterThan(50)
    const found: Record<string, number> = {}
    const problems: string[] = []
    for (const f of files) {
      const name = f.slice(`${root}/src/`.length)
      const hits = findEslintComments(readFileSync(f, 'utf8'), name)
      if (hits.length > 0) found[name] = hits.length
      for (const h of hits) if (!ALLOWED_DISABLE.test(h)) problems.push(`${name}：許す形でない「${h.slice(0, 80)}」`)
    }
    expect(problems, '許す形でない設定コメント（規則を丸ごと黙らせられる）').toEqual([])
    // 件数は、ファイル名の最後の部分で一覧と比べる（form-review.test.ts は src 直下）
    const byBase: Record<string, number> = {}
    for (const [n, c] of Object.entries(found)) byBase[n] = c
    expect(byBase).toEqual(ALLOWED_COUNTS)
  })
})
