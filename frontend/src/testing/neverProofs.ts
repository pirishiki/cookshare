// 全マスの表の「返らない」の行の主張を確かめる（2026-11-27 にユーザーが決定。3-4 で「ありえない」の除きすぎが 2 回続いたため）。
//   - 条件なしで、本物の一覧（backend/testdata/road_statuses.json）にある道：一覧と突き合わせる（本物が返す状態を「返らない」と言っていれば落ちる）
//   - 条件つき（never.when）か、一覧にない道：偽のサーバーで、その条件の要求を実際に送って、返った状態を確かめる（proofs に、行の名前ごとに書く）
// 部品（checkNever・proofMismatch）は純粋な関数で、悪い例の表は src/matrix-impossible.test.ts。
// 「返らない」の行がある表のファイルは、これを必ず呼ぶ（呼ばないと src/matrix-impossible.test.ts の一括の検査が落ちる）。
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkNever, checkNeverReal, proofMismatch, type RoadStatuses, type RoadStatusesWhen, type Row } from './matrixRows'

export function loadRoadStatuses(): RoadStatuses {
  return JSON.parse(readFileSync(`${__dirname}/../../../backend/testdata/road_statuses.json`, 'utf8')) as RoadStatuses
}
/** 条件つきの一覧（backend/testdata/road_statuses_when.json）。偽のサーバーで流す条件つきの主張を、本物の規則の表と結びつける（checkNeverReal） */
export function loadRoadStatusesWhen(): RoadStatusesWhen {
  return JSON.parse(readFileSync(`${__dirname}/../../../backend/testdata/road_statuses_when.json`, 'utf8')) as RoadStatusesWhen
}

type FakeFetch = { fetch: typeof fetch }
let keySeq = 0

/** 偽のサーバーにログインして、アクセストークンを受け取る（画面を通さずに、確かめの要求を送るため） */
export async function fakeLogin(api: FakeFetch, user: { email: string; password: string }): Promise<string> {
  const res = await api.fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: user.email, password: user.password }) })
  if (res.status !== 200) throw new Error(`確かめのログインが ${res.status}`)
  return ((await res.json()) as { accessToken: string }).accessToken
}

/** 偽のサーバーに要求を 1 つ送って、状態の番号を返す。key：true なら新しい番号札を付ける（文字ならその札） */
export async function send(api: FakeFetch, method: string, path: string, opts: { token?: string; body?: unknown; key?: true | string } = {}): Promise<number> {
  const headers: Record<string, string> = {}
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.key) headers['Idempotency-Key'] = opts.key === true ? `never-proof-${++keySeq}` : opts.key
  const res = await api.fetch(path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
  return res.status
}

/** 要求を 1 つ送り、状態の番号と「状態:欄」（返事の fields の名前ごと）を返す。欄つきの主張（never.field）の確かめに使う */
export async function sendFields(api: FakeFetch, method: string, path: string, opts: { token?: string; body?: unknown; key?: true | string } = {}): Promise<(number | string)[]> {
  const headers: Record<string, string> = {}
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.key) headers['Idempotency-Key'] = opts.key === true ? `never-proof-${++keySeq}` : opts.key
  const res = await api.fetch(path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
  const text = await res.text()
  let fields: string[] = []
  try {
    const j = JSON.parse(text) as { fields?: Record<string, unknown> }
    if (j && typeof j.fields === 'object' && j.fields) fields = Object.keys(j.fields)
  } catch {
    // JSON でない返事（204 など）は欄なし
  }
  return [res.status, ...fields.map((f) => `${res.status}:${f}`)]
}

/** 確かめ：偽のサーバーで条件どおりの要求を送り、返った状態の一覧を返す（1 回でも何回でもよい）。欄つきの主張は「状態:欄」も入れる（sendFields） */
export type NeverProof = () => Promise<readonly (number | string)[]>

/**
 * 本物のサーバーの Go のテストで確かめる（偽のサーバーがその判定を持たないとき。例：createRecipe は revengeOf を確かめない）。
 * 指す先の Go のテストは CI の go test で流れる。ここでは、その名前の関数があり、本体に欄の名前があることを確かめる
 */
export type GoTestProof = { goTest: string | readonly string[] }

/**
 * Go のテストのソース（全部をつないだ文字）に、その名前のテストがあり、本体（次の func まで）に欄の名前・道のメソッドがあるか。純粋な関数。
 * method を渡すと、本体に DELETE などの文字があるかも見る（ほかの道のテストを指していないか。部品で送るテストは、道の名前の文字を本体に置く）
 */
export function goTestProblems(src: string, name: string, field: string | undefined, method?: string, statuses?: readonly number[]): string[] {
  const head = `func ${name}(t *testing.T) {`
  const i = src.indexOf(head)
  if (i < 0) return [`Go のテスト ${name} がない`]
  const rest = src.slice(i + head.length)
  const end = rest.search(/\nfunc /)
  const body = end < 0 ? rest : rest.slice(0, end)
  const p: string[] = []
  if (field && !body.includes(`"${field}"`)) p.push(`Go のテスト ${name} の本体に、欄「${field}」がない`)
  if (method && !body.includes(method)) p.push(`Go のテスト ${name} の本体に、メソッド「${method}」がない`)
  // 主張した状態（返らないはずの 404 など）の数字が本体にあるか（2026-11-28、再レビュー 1 回目の F7：名前とメソッドだけでは、中身が空に近くても通った）。
  // コメントの中の数字は数えない（// のあとを外して見る）
  const code = body.replace(/\/\/[^\n]*/g, '')
  for (const s of statuses ?? []) if (!new RegExp(`(?<![0-9])${s}(?![0-9])`).test(code)) p.push(`Go のテスト ${name} の本体（コメントを除く）に、状態「${s}」がない`)
  return p
}

function backendTestSources(): string {
  const dir = `${__dirname}/../../../backend`
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => !d.isDirectory() && d.name.endsWith('_test.go'))
    .map((d) => readFileSync(`${dir}/${d.name}`, 'utf8').replace(/\r\n/g, '\n'))
    .join('\n')
}

export function describeNeverProofs(title: string, rows: Row[], proofs: Record<string, NeverProof | GoTestProof>): void {
  describe(`「返らない」の主張の確かめ：${title}`, () => {
    const { wrong, needProof } = checkNever(rows, loadRoadStatuses())
    it('一覧で確かめる主張は、本物のサーバーの一覧と食いちがわない', () => {
      expect(wrong).toEqual([])
    })
    it('偽のサーバーで流す確かめが、要る行とちょうど同じ（足りない・余る がない）', () => {
      expect(proofMismatch(needProof, Object.keys(proofs))).toEqual({ missing: [], extra: [] })
    })
    // 偽のサーバーで流す条件つきの行は、本物の側（規則の表の条件・Go のテスト）とも結びつける（2026-11-28 の R2）。
    // Go のテストで確かめる行（GoTestProof）は、もう本物なので見ない
    const fakeRows = needProof.map((n) => rows.find((r) => r.name === n)!).filter((r) => typeof proofs[r.name] === 'function')
    it('偽のサーバーで流す条件つきの行は、本物の規則の表の条件（real）か Go のテスト（realTest）と結びついている', () => {
      expect(checkNeverReal(fakeRows, loadRoadStatusesWhen())).toEqual([])
      const src = backendTestSources()
      const bad = fakeRows.flatMap((r) => {
        const nv = r.never!
        const names = nv.realTest === undefined ? [] : typeof nv.realTest === 'string' ? [nv.realTest] : nv.realTest
        return names.flatMap((n) => goTestProblems(src, n, nv.field, nv.road.split(' ')[0], nv.field ? undefined : nv.status))
      })
      expect(bad).toEqual([])
    })
    for (const name of needProof) {
      const row = rows.find((r) => r.name === name)!
      const proof = proofs[name]
      if (!proof) continue
      const nv = row.never!
      if (typeof proof !== 'function') {
        const names = typeof proof.goTest === 'string' ? [proof.goTest] : proof.goTest
        it(`${name}：${nv.road}${nv.field ? `（fields.${nv.field}）` : ''} は、本物のサーバーの ${names.join('・')} で確かめる`, () => {
          const src = backendTestSources()
          const method = nv.road.split(' ')[0]
          expect(names.flatMap((n) => goTestProblems(src, n, nv.field, method, nv.field ? undefined : nv.status))).toEqual([])
        })
        continue
      }
      it(`${name}：${nv.road}${nv.when ? `（${nv.when}）` : ''} は ${nv.status.join('・')}${nv.field ? `（fields.${nv.field}）` : ''} を返さない`, async () => {
        const got = await proof()
        expect(got.filter((g) => typeof g === 'number').length, '確かめで、要求を 1 回も送っていない').toBeGreaterThan(0)
        for (const s of nv.status) {
          if (nv.field) expect(got, `返らないはずの ${s}（fields.${nv.field}）が返った`).not.toContain(`${s}:${nv.field}`)
          else expect(got, `返らないはずの ${s} が返った`).not.toContain(s)
        }
      })
    }
  })
}
