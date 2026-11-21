// テスト品質の lint（eslint.config.js）の規則が、本当に効いているかを確かめるテスト。
// 決まりの本体は docs/test-quality-lint.md。
// 悪い例で「必ず止まる」こと、良い例で「止まらない」こと（「ある」の対）を、ESLint を本物で動かして確かめる。
// 規則を設定から消したり、効かない書き方に変えたりすると、ここが落ちる。
// さらに、規則を黙らせる disable コメントが「理由つき・決まった件数」だけであることを、全ファイルを読んで確かめる。
import { describe, it, expect } from 'vitest'
import { ESLint } from 'eslint'
import { readFileSync, readdirSync } from 'node:fs'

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
    // 絞る
    ['it.only', `it.only('x', () => { ${ok} })`, 'vitest/no-focused-tests'],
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
})

describe('テスト品質の lint：良い例は止まらない（「ある」の対）', () => {
  const good: Array<[string, string]> = [
    ['普通のテスト', `it('x', () => { ${ok} })`],
    ['expect の第 2 引数（説明文）', "it('x', () => { expect(1, '説明').toBe(1) })"],
    ['it.todo（後回しの記録。skip とはちがう）', "it.todo('x')"],
    ['assert〜 で始まる補助関数の中に expect', `const assertOne = () => { ${ok} }\nit('x', () => { assertOne() })`],
    ['偽の時計の指定（呼びではなく文字の並び）', `it('x', () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); ${ok} })`],
    ['偽の時計を進める', `it('x', () => { vi.useFakeTimers(); vi.advanceTimersByTime(10); vi.useRealTimers(); ${ok} })`],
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
 * eslint の設定コメント（disable・enable・規則の設定を書き換えるもの・global の宣言）の行を拾う。
 * startOnly が真なら、行の頭（空白のあと）が // か /* の行だけを見る（このファイルのように、例の文字列を持つファイル用）
 */
function findEslintComments(src: string, startOnly: boolean): string[] {
  const hits: string[] = []
  for (const raw of src.replace(/\r/g, '').split('\n')) {
    const line = raw.trim()
    const isComment = line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')
    if (startOnly && !isComment) continue
    if (/eslint-(disable|enable)|\/\*\s*(eslint\s|globals?\s)/.test(line)) hits.push(line)
  }
  return hits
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
    ]
    for (const l of badLines) {
      it(`「${l}」は、許す形に当てはまらない`, () => {
        const hits = findEslintComments(l, false)
        expect(hits.length, '拾う').toBe(1)
        expect(ALLOWED_DISABLE.test(hits[0]), '許す形ではない').toBe(false)
      })
    }
    it('許す形（直後の 1 行・規則を名指し・理由つき）は許す', () => {
      const l = '// eslint-disable-next-line no-restricted-globals -- 理由：偽の時計の上で遅れを作る'
      expect(ALLOWED_DISABLE.test(findEslintComments(l, false)[0])).toBe(true)
    })
    it('理由が短すぎる（8 字未満）・規則名がちがうものは許さない', () => {
      expect(ALLOWED_DISABLE.test('// eslint-disable-next-line no-restricted-globals -- 理由：なし')).toBe(false)
      expect(ALLOWED_DISABLE.test('// eslint-disable-next-line vitest/no-disabled-tests -- 理由：偽の時計の上で遅れを作る')).toBe(false)
    })
    it('設定コメントのない普通のコードは拾わない', () => {
      expect(findEslintComments("it('x', () => { expect(1).toBe(1) })", false)).toEqual([])
    })
  })

  it('src の全ファイルの eslint 設定コメントが、許す形で、ファイルごとの件数が一覧のとおり', () => {
    const files = walk(`${root}/src`)
    expect(files.length, '調べるファイルがある（検査が空振りしていない）').toBeGreaterThan(50)
    const found: Record<string, number> = {}
    const problems: string[] = []
    for (const f of files) {
      const name = f.slice(`${root}/src/`.length)
      const hits = findEslintComments(readFileSync(f, 'utf8'), name === 'testing/lint-rules.test.ts')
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
