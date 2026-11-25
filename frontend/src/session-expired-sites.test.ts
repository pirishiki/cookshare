// 機械の検査：札切れ（SessionExpiredError）を受ける所は、どれも tipsLoadGuard.ts の判定（judgeExpiry・inLogoutWindow・judgeReply）を通っていること。
// 同じ形の指摘が 2 回続いた（ログアウトの窓で、人がいなければログイン画面へ、と画面ごとに別々に書いていた）ための機械化。
// 画面の部品（frontend/src の .vue・.ts。テストと testing/ は除く）を読み、次を調べる：
//  A. 「SessionExpiredError」と書いてあるファイルは、判定の部品を呼んでいるか、許す一覧（ALLOW_A。理由つき）にあること。
//  B. 通信（session.call）を呼ぶのに「SessionExpiredError」を書いていないファイルは、許す一覧（ALLOW_B。札切れを自分で見ない理由つき）にあること。
//  C. 許す一覧の行が、いまも当てはまっている（消えたファイル・書き方が変わったファイルの行を残さない）。
// 調べる部分は純粋な関数（auditSessionExpiredSites）に取り出し、悪い例の表（わざと壊した入力）で「止まる」ことを確かめる。実物にだけ当てると、部品が壊れても緑になる。
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'

export type Source = { name: string; text: string }
/** 判定の部品を「呼んでいる」書き方（コメントの中の名前だけでは足りない。呼び出しの括弧まで見る） */
const GUARD_CALL = /\b(judgeExpiry|inLogoutWindow|judgeReply)\(/
const MENTIONS = (t: string) => t.includes('SessionExpiredError')
const CALLS_API = (t: string) => /session\.call\b|\bsession\.call</.test(t)

/** 違反の一覧（空なら OK）。allowA・allowB は「ファイル名 → 理由」（理由が空の行は違反） */
export function auditSessionExpiredSites(files: Source[], allowA: Record<string, string>, allowB: Record<string, string>): string[] {
  const out: string[] = []
  const byName = new Map(files.map((f) => [f.name, f.text]))
  for (const f of files) {
    if (MENTIONS(f.text)) {
      if (!GUARD_CALL.test(f.text) && !(f.name in allowA)) out.push(`${f.name}：SessionExpiredError を受けるが、判定の部品（judgeExpiry・inLogoutWindow・judgeReply）を呼んでいない（許す一覧にもない）`)
    } else if (CALLS_API(f.text) && !(f.name in allowB)) {
      out.push(`${f.name}：session.call を呼ぶが、SessionExpiredError の扱いも許す一覧（ALLOW_B）への理由もない`)
    }
  }
  for (const [name, why] of Object.entries(allowA)) {
    const t = byName.get(name)
    if (why.trim() === '') out.push(`${name}：ALLOW_A の理由が空`)
    if (t === undefined) out.push(`${name}：ALLOW_A にあるが、ファイルがない（古い行）`)
    else if (!MENTIONS(t)) out.push(`${name}：ALLOW_A にあるが、SessionExpiredError を書いていない（古い行）`)
  }
  for (const [name, why] of Object.entries(allowB)) {
    const t = byName.get(name)
    if (why.trim() === '') out.push(`${name}：ALLOW_B の理由が空`)
    if (t === undefined) out.push(`${name}：ALLOW_B にあるが、ファイルがない（古い行）`)
    else if (!CALLS_API(t) || MENTIONS(t)) out.push(`${name}：ALLOW_B にあるが、session.call を呼ぶだけのファイルではなくなった（古い行）`)
  }
  return out
}

// ---------------------------------------------------------------- 許す一覧（理由つき）
const ALLOW_A: Record<string, string> = {
  'session.ts': '札切れの例外を投げる側（取り直しの失敗）と、restore・verify（画面を動かさず、ログインの状態だけを決める）。受け皿ではない',
  'saveError.ts': '「結果が分からない失敗」の分類だけ（札切れは確かな失敗＝false）。画面を動かさない',
}
const ALLOW_B: Record<string, string> = {
  'components/ReceivedSection.vue': '読めなかったときは静かに「届いたことを読み込めませんでした」だけ（札切れも通信切れと同じ。ログイン画面へ動かさず、一言も出さない）',
  'views/DiffView.vue': '読めなかったときは読み込み失敗の画面にするだけ（札切れも同じ。ログイン画面へ動かさない）',
  'views/FamilyView.vue': '読めなかったときは読み込み失敗の画面にするだけ（札切れも同じ。ログイン画面へ動かさない）',
  'views/ListView.vue': '読めなかったときは読み込み失敗の表示にするだけ（札切れも同じ。ログイン画面へ動かさない）',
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
  it('SessionExpiredError を書いたファイルは、ちょうど 10 個（許す一覧の 2 つ・判定の部品の定義 1 つ・受け皿 7 つ）。新しい受け皿が増えたら、ここで気づく', () => {
    const names = files.filter((f) => MENTIONS(f.text)).map((f) => f.name).sort()
    expect(names).toEqual(
      ['components/CookSection.vue', 'components/MineTabPanel.vue', 'components/TipsSection.vue', 'mineToggle.ts', 'saveError.ts', 'session.ts', 'tipsLoadGuard.ts', 'views/DetailView.vue', 'views/EditView.vue', 'views/NewView.vue'].sort(),
    )
  })
  it('違反なし', () => {
    expect(auditSessionExpiredSites(files, ALLOW_A, ALLOW_B)).toEqual([])
  })
})

// ---------------------------------------------------------------- 悪い例の表
describe('auditSessionExpiredSites：悪い例（わざと壊した入力）で止まる', () => {
  const good = { name: 'views/Good.vue', text: 'catch (e) { if (e instanceof SessionExpiredError) { const x = judgeExpiry(t, now) } }' }
  const CASES: { name: string; files: Source[]; allowA?: Record<string, string>; allowB?: Record<string, string>; want: number }[] = [
    { name: '良い例：判定の部品を呼んでいる', files: [good], want: 0 },
    { name: '良い例：inLogoutWindow・judgeReply でもよい', files: [{ name: 'a.vue', text: 'SessionExpiredError inLogoutWindow(s, st)' }, { name: 'b.vue', text: 'SessionExpiredError judgeReply(t, n)' }], want: 0 },
    { name: '悪い例：新しい受け皿が、部品を通らず自分で「人がいなければログイン画面へ」と決めている', files: [{ name: 'views/New.vue', text: 'if (e instanceof SessionExpiredError) { if (state.user === null) goLogin() }' }], want: 1 },
    { name: '悪い例：部品の名前をコメントに書いただけ（呼んでいない）', files: [{ name: 'views/New.vue', text: '// judgeExpiry を使う予定\nif (e instanceof SessionExpiredError) goLogin()' }], want: 1 },
    { name: '良い例：許す一覧（理由つき）にあれば、部品を呼ばなくてよい', files: [{ name: 'x.ts', text: 'throw new SessionExpiredError()' }], allowA: { 'x.ts': '投げる側' }, want: 0 },
    { name: '悪い例：許す一覧の理由が空', files: [{ name: 'x.ts', text: 'throw new SessionExpiredError()' }], allowA: { 'x.ts': ' ' }, want: 1 },
    { name: '悪い例：許す一覧に古い行（ファイルがない）', files: [good], allowA: { 'gone.ts': '理由' }, want: 1 },
    { name: '悪い例：許す一覧に古い行（SessionExpiredError を書かなくなった）', files: [good, { name: 'x.ts', text: 'const a = 1' }], allowA: { 'x.ts': '理由' }, want: 1 },
    { name: '悪い例：session.call を呼ぶのに、札切れの扱いも許す一覧への理由もない', files: [{ name: 'views/Read.vue', text: 'await cs.session.call(\'GET\', p)' }], want: 1 },
    { name: '良い例：session.call だけでも、許す一覧（B）に理由があればよい', files: [{ name: 'views/Read.vue', text: 'await cs.session.call(\'GET\', p)' }], allowB: { 'views/Read.vue': '静かな失敗の表示だけ' }, want: 0 },
    { name: '悪い例：許す一覧（B）に古い行（SessionExpiredError を書くようになった）', files: [{ name: 'views/Read.vue', text: 'session.call SessionExpiredError judgeReply(t, n)' }], allowB: { 'views/Read.vue': '理由' }, want: 1 },
    { name: '悪い例：許す一覧（B）の理由が空・ファイルがない（2 件）', files: [{ name: 'views/Read.vue', text: 'session.call(' }], allowB: { 'views/Read.vue': '', 'gone.vue': '理由' }, want: 2 },
  ]
  it.each(CASES)('$name → 違反 $want 件', ({ files, allowA, allowB, want }) => {
    expect(auditSessionExpiredSites(files, allowA ?? {}, allowB ?? {})).toHaveLength(want)
  })
  it('表は 12 行ちょうどで、違反 0 の行と 1 件以上の行の両方を使う', () => {
    expect(CASES).toHaveLength(12)
    expect(CASES.some((c) => c.want === 0) && CASES.some((c) => c.want > 0)).toBe(true)
  })
})
