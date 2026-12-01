// 機械の検査：札切れ（SessionExpiredError）を受ける所は、どれも tipsLoadGuard.ts の判定（judgeExpiry・inLogoutWindow・judgeReply）を通っていること。
// 同じ形の指摘が 2 回続いた（ログアウトの窓で、人がいなければログイン画面へ、と画面ごとに別々に書いていた）ための機械化。
// 画面の部品（frontend/src の .vue・.ts。テストと testing/ は除く）を読み、次を調べる：
//  A. 「SessionExpiredError」と書いてあるファイルは、判定の部品を呼んでいるか、許す一覧（ALLOW_A。理由つき）にあること。
//  B. 通信（session.call）を呼ぶのに「SessionExpiredError」を書いていないファイルは、許す一覧（ALLOW_B_NOAUTH・ALLOW_B_AUTH。理由つき）にあること。
//     札が要らない読み取り（auth: true を付けない）のファイルに auth: true が出たら止める（札切れが起きうるようになったのに、一覧に残さない）。
//  C. 許す一覧の行が、いまも当てはまっている（消えたファイル・書き方が変わったファイルの行を残さない）。
//  D. 通信を呼ぶ try の「束縛のない catch {}」は、札切れを見ずに握りつぶす恐れがあるので、「札切れ：…」の印のコメント（理由）を必須にする。
//  E. ファイルごとの「instanceof SessionExpiredError」の数をちょうどで縛る（受け皿が増えたら、ここで気づく）。
// 調べる部分は純粋な関数に取り出し、悪い例の表（わざと壊した入力）で「止まる」ことを確かめる。実物にだけ当てると、部品が壊れても緑になる。
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'

export type Source = { name: string; text: string }
/** 判定の部品を「呼んでいる」書き方（コメントの中の名前だけでは足りない。呼び出しの括弧まで見る） */
const GUARD_CALL = /\b(judgeExpiry|inLogoutWindow|judgeReply)\(/
const MENTIONS = (t: string) => t.includes('SessionExpiredError')
const CALLS_API = (t: string) => /session\.call\b/.test(t)
const HAS_AUTH = (t: string) => t.includes('auth: true')
/** 札切れの印のコメント（束縛のない catch の理由）：「札切れ：」で始まる */
const EXPIRY_MARK = /札切れ[：:]/

export type Allow = { a: Record<string, string>; bNoAuth: Record<string, string>; bAuth: Record<string, string> }

/** ファイルごとの「instanceof SessionExpiredError」の数（0 のファイルは入れない） */
export function countExpiredReceivers(files: Source[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of files) {
    const n = (f.text.match(/instanceof\s+SessionExpiredError/g) ?? []).length
    if (n > 0) out[f.name] = n
  }
  return out
}

/** 違反の一覧（空なら OK）。allow は「ファイル名 → 理由」（理由が空の行は違反）。expectedCounts は E の「ちょうど」の数 */
export function auditSessionExpiredSites(files: Source[], allow: Allow, expectedCounts?: Record<string, number>): string[] {
  const out: string[] = []
  const byName = new Map(files.map((f) => [f.name, f.text]))
  const allowed = (n: string) => n in allow.a || n in allow.bNoAuth || n in allow.bAuth
  for (const f of files) {
    if (MENTIONS(f.text)) {
      if (!GUARD_CALL.test(f.text) && !(f.name in allow.a)) out.push(`${f.name}：SessionExpiredError を受けるが、判定の部品（judgeExpiry・inLogoutWindow・judgeReply）を呼んでいない（許す一覧にもない）`)
    } else if (CALLS_API(f.text) && !(f.name in allow.bNoAuth) && !(f.name in allow.bAuth)) {
      out.push(`${f.name}：session.call を呼ぶが、SessionExpiredError の扱いも許す一覧（ALLOW_B）への理由もない`)
    }
    // D：通信を呼ぶ try の、束縛のない catch {}（許す一覧のファイルは、理由で見ているので除く）
    if (!allowed(f.name)) {
      for (const m of f.text.matchAll(/catch\s*\{/g)) {
        const at = m.index ?? 0
        const tryAt = f.text.lastIndexOf('try {', at)
        const seg = tryAt >= 0 ? f.text.slice(tryAt, at) : ''
        if (/session\.call\b|fetchPage\(/.test(seg) && !EXPIRY_MARK.test(f.text.slice(at, at + 200))) {
          out.push(`${f.name}：通信を呼ぶ try の「catch {}」に、札切れの印のコメント（「札切れ：…」で、札切れをどう扱うかの理由）がない`)
        }
      }
    }
  }
  for (const [name, why] of Object.entries(allow.a)) {
    const t = byName.get(name)
    if (why.trim() === '') out.push(`${name}：ALLOW_A の理由が空`)
    if (t === undefined) out.push(`${name}：ALLOW_A にあるが、ファイルがない（古い行）`)
    else if (!MENTIONS(t)) out.push(`${name}：ALLOW_A にあるが、SessionExpiredError を書いていない（古い行）`)
  }
  for (const [name, why] of Object.entries({ ...allow.bNoAuth, ...allow.bAuth })) {
    const t = byName.get(name)
    if (why.trim() === '') out.push(`${name}：ALLOW_B の理由が空`)
    if (t === undefined) out.push(`${name}：ALLOW_B にあるが、ファイルがない（古い行）`)
    else if (!CALLS_API(t) || MENTIONS(t)) out.push(`${name}：ALLOW_B にあるが、session.call を呼ぶだけのファイルではなくなった（古い行）`)
  }
  for (const name of Object.keys(allow.bNoAuth)) {
    const t = byName.get(name)
    if (t !== undefined && HAS_AUTH(t)) out.push(`${name}：札なしの読み取りとして許してあるが、auth: true が出た（札切れが起きうる。ALLOW_B_AUTH へ移して理由を書き直すか、札切れを扱う）`)
  }
  for (const name of Object.keys(allow.bAuth)) {
    const t = byName.get(name)
    if (t !== undefined && !HAS_AUTH(t)) out.push(`${name}：札つきの読み取りとして許してあるが、auth: true がない（ALLOW_B_NOAUTH へ移す。古い行）`)
  }
  if (expectedCounts) {
    const actual = countExpiredReceivers(files)
    for (const name of new Set([...Object.keys(actual), ...Object.keys(expectedCounts)])) {
      if ((actual[name] ?? 0) !== (expectedCounts[name] ?? 0)) out.push(`${name}：instanceof SessionExpiredError の数が ${actual[name] ?? 0}（決めた数は ${expectedCounts[name] ?? 0}）。受け皿が増減した：判定の部品を通っているか確かめて、数を直す`)
    }
  }
  return out
}

// ---------------------------------------------------------------- 許す一覧（理由つき）
const ALLOW: Allow = {
  a: {
    'session.ts': '札切れの例外を投げる側（取り直しの失敗）と、restore・verify（画面を動かさず、ログインの状態だけを決める）。受け皿ではない',
    'saveError.ts': '「結果が分からない失敗」の分類だけ（札切れは確かな失敗＝false）。画面を動かさない',
    'changeLedger.ts': '変わったものの台帳の返事の分け方（outcomeOf）だけ（札切れはサーバーが変えていない＝合図を出さない。docs/change-ledger.md の 5.1 節）。画面を動かさない。エラーは write がそのまま呼ぶ側へ投げ、受け皿は呼ぶ側',
    'postPlan.ts': '投稿の失敗の返事の分け方（postFailureOf）だけ（札切れは expired。4-1 の C-F6 のレビューの R1 で NewView の catch から移した）。画面を動かさない。受け皿は NewView で、ログアウトを押したあとの窓は inLogoutWindow で見分ける',
    'editPlan.ts': '保存の失敗の返事の分け方（editFailureOf）だけ（postPlan.ts と同じ。R1 で EditView の catch から移した）。受け皿は EditView で、inLogoutWindow で見分ける',
  },
  bNoAuth: {
    'views/DiffView.vue': '札を付けない読み取り（auth: true なし）なので、札切れは起きない。読めなかったときは読み込み失敗の画面にするだけ',
    'views/FamilyView.vue': '札を付けない読み取り（auth: true なし）なので、札切れは起きない。読めなかったときは読み込み失敗の画面にするだけ',
    'views/ListView.vue': '札を付けない読み取り（auth: true なし）なので、札切れは起きない。読めなかったときは読み込み失敗の表示にするだけ',
    'views/FollowListView.vue': '札を付けない読み取り（auth: true なし。3-6 の G11：中身はだれが見ても同じなので、札切れ・人の入れかわりで動きを変えない）なので、札切れは起きない。読めなかったときは読み込み失敗の表示にするだけ',
  },
  bAuth: {
    'components/ReceivedSection.vue': '札つきの読み取り（auth: true）なので札切れは起きうるが、失敗は静かに「届いたことを読み込めませんでした」だけ（通信切れと同じ。ログイン画面へ動かさず、一言も出さない。設計書 2.1 節の「届いたこと」）',
  },
}
/** E：ファイルごとの instanceof SessionExpiredError の数（ちょうど）。session.ts・saveError.ts は ALLOW_A の理由で見る */
const EXPECTED_COUNTS: Record<string, number> = {
  // 3-4 の手順 9：コメントの一覧の先頭からの読み込み（札切れなら読み直しを繰り返さない。judgeReply に expired を渡す。みんなのコツと同じ）
  // 3-4 の手順 11：コメントを書く（行き先は judgeExpiry。ログイン画面へ・何もしない・結果が分からないと同じ）
  // 3-4 の手順 12：コメントを消す（同じく judgeExpiry。みんなのコツの消すと同じ）
  'components/CommentsSection.vue': 3,
  'components/CookSection.vue': 2,
  'components/MineTabPanel.vue': 3,
  'components/PhotoSection.vue': 2,
  'components/TipsSection.vue': 4,
  'changeLedger.ts': 1, // 4-1 の C-F3・F4：台帳の返事の分け方（ALLOW_A の理由で見る）
  'mineToggle.ts': 1,
  'saveError.ts': 1,
  'session.ts': 2,
  // 4-1 の C-F3：静かな読み直し（docs/change-ledger.md の 5.2 節）。札切れなら札なしで読み直し、一言も出さず・ログイン画面へも動かさない（受ける 4）
  'views/DetailView.vue': 4,
  // 4-1 の C-F6 のレビューの R1：投稿・保存の失敗の分け方を、画面の catch から postPlan.ts・editPlan.ts へ移した（画面は 0。数は同じ）
  'postPlan.ts': 1,
  'editPlan.ts': 1,
  // 3-6：ユーザーの画面。札切れなら札なしで読み直し（受ける 1）、本物の札切れのときだけ一言（inLogoutWindow で判定。詳細の画面と同じ形。受ける 2）
  'views/UserView.vue': 2,
}

/** frontend/src の画面の部品（.vue・.ts。テスト・testing/ ・型の宣言は除く）を読む */
function readSources(): Source[] {
  const root = `${__dirname}`
  const out: Source[] = []
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (e.name === 'testing') continue
        walk(`${dir}/${e.name}`, rel === '' ? e.name : `${rel}/${e.name}`)
      } else if ((e.name.endsWith('.vue') || e.name.endsWith('.ts')) && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts')) {
        out.push({ name: rel === '' ? e.name : `${rel}/${e.name}`, text: readFileSync(`${dir}/${e.name}`, 'utf8') })
      }
    }
  }
  walk(root, '')
  return out
}

describe('SessionExpiredError を受ける全部の所が、判定の部品を通っている（実物）', () => {
  const files = readSources()
  it('画面の部品を、十分な数読んでいる（読み落としていない）', () => {
    expect(files.length).toBeGreaterThan(30)
    expect(files.some((f) => f.name === 'components/TipsSection.vue')).toBe(true)
  })
  it('SessionExpiredError を書いたファイルは、ちょうど 16 個（許す一覧の 5 つ・判定の部品の定義 1 つ・受け皿 10 つ。3-6 で views/UserView.vue、4-1 で changeLedger.ts・postPlan.ts・editPlan.ts を足した）。新しい受け皿が増えたら、ここで気づく', () => {
    const names = files.filter((f) => MENTIONS(f.text)).map((f) => f.name).sort()
    expect(names).toEqual(
      ['changeLedger.ts', 'editPlan.ts', 'postPlan.ts', 'components/CommentsSection.vue', 'components/CookSection.vue', 'components/MineTabPanel.vue', 'components/PhotoSection.vue', 'components/TipsSection.vue', 'mineToggle.ts', 'saveError.ts', 'session.ts', 'tipsLoadGuard.ts', 'views/DetailView.vue', 'views/EditView.vue', 'views/NewView.vue', 'views/UserView.vue'].sort(),
    )
  })
  it('ファイルごとの instanceof SessionExpiredError の数がちょうど（13 ファイル・合計 27。R1 で画面の 2 つを分け方の 2 つへ移した）', () => {
    expect(countExpiredReceivers(files)).toEqual(EXPECTED_COUNTS)
    expect(Object.values(EXPECTED_COUNTS).reduce((a, b) => a + b, 0)).toBe(27)
  })
  it('許す一覧は、札なし 4・札つき 1・A 5（合計 10 行。4-1 で台帳の返事の分け方 changeLedger.ts を A に足し、C-F6 の R1 で投稿・保存の失敗の分け方 postPlan.ts・editPlan.ts を A に足した。3-6 で人の一覧 views/FollowListView.vue を札なしに足した。ユーザーの画面 views/UserView.vue は受け皿として inLogoutWindow を通すので、許す一覧には足さない）', () => {
    expect([Object.keys(ALLOW.a).length, Object.keys(ALLOW.bNoAuth).length, Object.keys(ALLOW.bAuth).length]).toEqual([5, 4, 1])
  })
  it('違反なし（判定の部品・許す一覧・札切れの印・数・札の有無）', () => {
    expect(auditSessionExpiredSites(files, ALLOW, EXPECTED_COUNTS)).toEqual([])
  })
})

// ---------------------------------------------------------------- 悪い例の表
describe('auditSessionExpiredSites：悪い例（わざと壊した入力）で止まる', () => {
  const good = { name: 'views/Good.vue', text: 'catch (e) { if (e instanceof SessionExpiredError) { const x = judgeExpiry(t, now) } }' }
  const NONE: Allow = { a: {}, bNoAuth: {}, bAuth: {} }
  const plainCatch = (mark: string) => ({ name: 'views/Read.vue', text: `try {\n  await cs.session.call('GET', p)\n} catch {\n  ${mark}\n  failed.value = true\n}` })
  const CASES: { name: string; files: Source[]; allow?: Partial<Allow>; counts?: Record<string, number>; want: number }[] = [
    { name: '良い例：判定の部品を呼んでいる', files: [good], want: 0 },
    { name: '良い例：inLogoutWindow・judgeReply でもよい', files: [{ name: 'a.vue', text: 'SessionExpiredError inLogoutWindow(s, st)' }, { name: 'b.vue', text: 'SessionExpiredError judgeReply(t, n)' }], want: 0 },
    { name: '悪い例：新しい受け皿が、部品を通らず自分で「人がいなければログイン画面へ」と決めている', files: [{ name: 'views/New.vue', text: 'if (e instanceof SessionExpiredError) { if (state.user === null) goLogin() }' }], want: 1 },
    { name: '悪い例：部品の名前をコメントに書いただけ（呼んでいない）', files: [{ name: 'views/New.vue', text: '// judgeExpiry を使う予定\nif (e instanceof SessionExpiredError) goLogin()' }], want: 1 },
    { name: '良い例：許す一覧（理由つき）にあれば、部品を呼ばなくてよい', files: [{ name: 'x.ts', text: 'throw new SessionExpiredError()' }], allow: { a: { 'x.ts': '投げる側' } }, want: 0 },
    { name: '悪い例：許す一覧の理由が空', files: [{ name: 'x.ts', text: 'throw new SessionExpiredError()' }], allow: { a: { 'x.ts': ' ' } }, want: 1 },
    { name: '悪い例：許す一覧に古い行（ファイルがない）', files: [good], allow: { a: { 'gone.ts': '理由' } }, want: 1 },
    { name: '悪い例：許す一覧に古い行（SessionExpiredError を書かなくなった）', files: [good, { name: 'x.ts', text: 'const a = 1' }], allow: { a: { 'x.ts': '理由' } }, want: 1 },
    { name: '悪い例：session.call を呼ぶのに、札切れの扱いも許す一覧への理由もない', files: [{ name: 'views/Read.vue', text: "await cs.session.call('GET', p)" }], want: 1 },
    { name: '良い例：session.call だけでも、許す一覧（札なし）に理由があればよい', files: [{ name: 'views/Read.vue', text: "await cs.session.call('GET', p)" }], allow: { bNoAuth: { 'views/Read.vue': '札なしの読み取り' } }, want: 0 },
    { name: '悪い例：許す一覧に古い行（SessionExpiredError を書くようになった）', files: [{ name: 'views/Read.vue', text: 'session.call SessionExpiredError judgeReply(t, n)' }], allow: { bNoAuth: { 'views/Read.vue': '理由' } }, want: 1 },
    { name: '悪い例：許す一覧の理由が空・ファイルがない（2 件）', files: [{ name: 'views/Read.vue', text: 'session.call(' }], allow: { bNoAuth: { 'views/Read.vue': '', 'gone.vue': '理由' } }, want: 2 },
    { name: '悪い例：札なしの読み取りとして許したファイルに auth: true が出た', files: [{ name: 'views/Read.vue', text: "session.call('GET', p, { auth: true })" }], allow: { bNoAuth: { 'views/Read.vue': '札なし' } }, want: 1 },
    { name: '悪い例：札つきとして許したファイルから auth: true が消えた（古い行）', files: [{ name: 'views/Read.vue', text: "session.call('GET', p)" }], allow: { bAuth: { 'views/Read.vue': '札つき' } }, want: 1 },
    { name: '良い例：札つきとして許したファイルに auth: true がある', files: [{ name: 'views/Read.vue', text: "session.call('GET', p, { auth: true })" }], allow: { bAuth: { 'views/Read.vue': '札つき' } }, want: 0 },
    { name: '悪い例：通信を呼ぶ try の素の catch {}（札切れの印がない）', files: [plainCatch('// 読めなかった')], allow: { bNoAuth: {}, bAuth: {} }, want: 2 },
    { name: '悪い例：素の catch {} が 2 つ（1 つだけ印がある）', files: [{ name: 'views/Read.vue', text: "try {\n await cs.session.call('GET', a)\n} catch {\n // 札切れ：人が null になり読み直す\n}\ntry {\n const p = await fetchPage(null)\n} catch {\n failed.value = true\n}" }], want: 2 },
    { name: '良い例：素の catch {} に「札切れ：…」の印のコメントがある', files: [{ name: 'views/Read.vue', text: `${plainCatch('// 札切れ：人が null になり judgeReply が userChanged を返し、読み直しは別の所が行う').text}\n// SessionExpiredError judgeReply(a, b)` }], want: 0 },
    { name: '悪い例：印のコメントが catch から遠い（200 字より先）は印と認めない', files: [{ name: 'views/Read.vue', text: `${plainCatch(`${'あ'.repeat(210)}// 札切れ：遠い`).text}\n// SessionExpiredError judgeReply(a, b)` }], want: 1 },
    { name: '良い例：通信を呼ばない try の素の catch {} は対象外', files: [{ name: 'views/Move.vue', text: 'try {\n  await router.replace(p)\n} catch {\n  failed = true\n}' }], want: 0 },
    { name: '悪い例：受け皿の数が決めた数とちがう（1 つ増えた）', files: [good], counts: { 'views/Good.vue': 0 }, want: 1 },
    { name: '悪い例：受け皿の数が決めた数とちがう（決めたファイルがなくなった）', files: [good], counts: { 'views/Good.vue': 1, 'gone.vue': 2 }, want: 1 },
    { name: '良い例：受け皿の数が決めた数と同じ', files: [good], counts: { 'views/Good.vue': 1 }, want: 0 },
  ]
  it.each(CASES)('$name → 違反 $want 件', ({ files, allow, counts, want }) => {
    expect(auditSessionExpiredSites(files, { ...NONE, ...allow }, counts)).toHaveLength(want)
  })
  it('表は 23 行ちょうどで、違反 0 の行と 1 件以上の行の両方を使う', () => {
    expect(CASES).toHaveLength(23)
    expect(CASES.some((c) => c.want === 0) && CASES.some((c) => c.want > 0)).toBe(true)
  })
})
