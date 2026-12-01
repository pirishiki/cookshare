// ログインを送っている間に離れる・人が変わる：出来事の並びの全マスの表（F41。2026-11-29、4-1 全体の見直しの画面 C-F1）。
// 決まりの本体は docs/screen-design.md の 6 節「ログインを送っている間に画面を離れたとき」（ここに書き写さない）。
// 時点は「出来事の並び」1 つだけが持つ（testing/orderMatrix.ts）。出来事：R＝ログインの返事が届く・L＝登録画面へ離れる・
// B＝ログイン画面へ戻る（A→B→A。古い画面は外れ、新しいログイン画面が開く）・C＝ログインの状態が変わる（別の人 Z がログインする／ログアウトする）。
// 軸：押したときの人（だれもいない・別の人 X がログイン中）× 返事の結果（ログインの道が返す返事の全部：成功・401・400・429・500・通信切れ）×
// 離れ方（離れない・離れる・離れて戻る）× 状態の変わり方（変わらない・別の人がログイン・ログアウト）× 出来事の並び。
// 落ちる理由（今）：LoginView.vue が返事のあと画面がまだあるかを見ず、離れた先でも flash.clear と router.replace をする・
// 待っている間に別の人がログインしても、黙ってその人から切りかえる・離れたあとの失敗を何も知らせない。
import { describe, it, expect, vi } from 'vitest'
import { mountAt, settle, setValue, type Ctx } from './testing/harness'
import { createFakeApi, MSG, type FakeApi, type FakeUser } from './testing/fakeApi'
import { crossProduct } from './testing/matrixRows'
import { at, before, classifyOrders, permutations, type OrderRule } from './testing/orderMatrix'
import { DRAFT_MISMATCH } from './draft'

vi.setConfig({ testTimeout: 30000 })

// 画面の文言（本体は docs/screen-design.md の 6 節。画面の定数と同じ字であることは、このテストが画面に出た字で確かめる）
const LEFT_DONE = 'ログインしました'
const NOT_USED = 'ログインの返事が届く前にログインの状態が変わったため、このログインは使いませんでした。必要なら、もう一度ログインしてください'
const NET = 'サーバーに届きませんでした。通信を確かめて、もう一度お試しください'
const FIELD_EMAIL = 'メールアドレスの形が正しくありません'

const AXES = {
  start: ['none', 'other'],
  result: ['ok', '401', '400', '429', '500', 'net'],
  leave: ['none', 'left', 'back'],
  change: ['none', 'login', 'logout'],
} as const
type Base = { [K in keyof typeof AXES]: (typeof AXES)[K][number] }
type Ev = 'R' | 'L' | 'B' | 'C'
type Cell = Base & { order: Ev[] }

function eventsOf(b: Base): Ev[] {
  const e: Ev[] = ['R']
  if (b.leave !== 'none') e.push('L')
  if (b.leave === 'back') e.push('B')
  if (b.change !== 'none') e.push('C')
  return e
}

/** 返事が届いたとき、押した画面がまだあるか（返事より前に離れていなければ、ある） */
const aliveAtReply = (c: Cell) => c.leave === 'none' || before(c.order, 'R', 'L')
/** 押した人で、返事のあとにだれかがログインしているか（成功の返事を使ったとき） */
function adopted(c: Cell): boolean {
  if (c.result !== 'ok') return false
  if (aliveAtReply(c)) return true
  return !(c.change !== 'none' && before(c.order, 'C', 'R'))
}

const RULES: OrderRule<Cell>[] = [
  {
    name: '戻るのは、離れたあと',
    impossible: '定義上ない：ログイン画面へ戻る（B）は、いちど登録画面へ離れた（L）あとの出来事なので、L より前にはない',
    violates: (c) => c.leave === 'back' && before(c.order, 'B', 'L'),
  },
  {
    name: '送っている間、押したログイン画面では別の人のログインを押せない',
    impossible:
      '押せない：返事を待っている間、押したログイン画面の「ログイン」は 2 回押しで止まり、上の帯にもログインの入力はないので、返事より前の別の人のログイン（C）は、離れた（L）あとだけ（確かめ：「を 2 回押しても、送っている間は押せず、ログインの送信は 1 本だけ」）',
    violates: (c) => c.change === 'login' && before(c.order, 'C', 'R') && !(c.leave !== 'none' && before(c.order, 'L', 'C')),
  },
  {
    name: 'ログアウトは、だれかがログインしているときだけ',
    impossible:
      '押せない：だれもログインしていないとき、上の帯に「ログアウト」はないので、押したときにだれもいないなら、ログアウト（C）は成功の返事を使ったあと（R のあと）だけ（確かめ：「ログインしていないとき、上の帯にログアウトのボタンはない」）',
    violates: (c) => c.change === 'logout' && c.start === 'none' && !(before(c.order, 'R', 'C') && adopted(c)),
  },
]

type World = { api: FakeApi; ctx: Ctx; me: FakeUser; x: FakeUser | null; z: FakeUser }

/** 押す前の画面：ログイン画面に me のメール・パスワードを入れておく（押したときの人が X なら、X でログイン済み） */
async function open(c: Cell): Promise<World> {
  const api = createFakeApi()
  const me = api.seedUser({ email: 'me@example.com', username: 'me_1', displayName: 'わたし' })
  const z = api.seedUser({ email: 'z@example.com', username: 'z_1', displayName: 'ぜっと' })
  const x = c.start === 'other' ? api.seedUser({ email: 'x@example.com', username: 'x_1', displayName: 'えっくす' }) : null
  const ctx = await mountAt('/login', x ? { api, user: x } : { api })
  expect(ctx.pathname()).toBe('/login')
  setValue(ctx.field('メールアドレス'), me.email)
  setValue(ctx.field('パスワード'), me.password)
  await settle(1)
  return { api, ctx, me, x, z }
}

/** 返事を返す（結果の軸の値ごと） */
function reply(gate: ReturnType<FakeApi['hold']>, r: Base['result']) {
  if (r === 'ok') gate.release()
  else if (r === '401') gate.respond(401, { code: 'bad_credentials', detail: MSG.badCredentials })
  else if (r === '400') gate.respond(400, { code: 'invalid', detail: MSG.invalid, fields: { email: FIELD_EMAIL } })
  else if (r === '429') gate.respond(429, { code: 'too_many', detail: MSG.tooMany })
  else if (r === '500') gate.respond(500, { code: 'server_error', detail: MSG.server })
  else gate.fail()
}

/** 失敗のとき、帯（まだこの画面）か一言（離れた先）に出る文 */
const failText = (r: Base['result']) =>
  r === '401' ? MSG.badCredentials : r === '400' ? FIELD_EMAIL : r === '429' ? MSG.tooMany : r === '500' ? MSG.server : NET

const name = (c: Cell) => `${c.start}・${c.result}・${c.leave}・${c.change}・${c.order.join('')}`

const bases = crossProduct(AXES) as Base[]
const cands: Cell[] = bases.flatMap((b) => permutations(eventsOf(b)).map((order) => ({ ...b, order })))
const { kept, byRule, problems } = classifyOrders(cands, RULES)

describe('F41：ログインを送っている間の出来事の並びの全マスの表（数え方）', () => {
  it('どの順番の決まりも効いていて、理由の形が正しい。マスの数がちょうど（候補・除く・流す）', () => {
    expect(bases).toHaveLength(2 * 6 * 3 * 3)
    expect(problems).toEqual([])
    expect(kept.length + new Set([...byRule.values()].flat()).size, '流す＋除く＝候補').toBe(cands.length)
    expect({ cands: cands.length, kept: kept.length, byRule: Object.fromEntries([...byRule].map(([k, v]) => [k, v.length])) }).toEqual(COUNTS)
  })
})
// 候補は、基本のマス 108 ごとの並べかえの合計（押したときの人 × 結果の 12 通りごとに、離れない 1+2+2・離れる 2+6+6・戻る 6+24+24 の 73 並び＝876）。
// 決まりごとの数（手で数えた値と同じ）：戻るのは離れたあと＝戻るの 27 並びの半分 27 × 12＝324／別の人のログイン＝C が R と L の両方より前（1+2+8）× 12＝132／
// ログアウト＝だれもいないとき 6 結果で、成功は 1+3+12・失敗は 2+6+24 × 5＝176。1 つの並びが複数の決まりに反してもよいので、合計は除く数（506）より多い
const COUNTS = {
  cands: 876,
  kept: 370,
  byRule: {
    '戻るのは、離れたあと': 324,
    '送っている間、押したログイン画面では別の人のログインを押せない': 132,
    'ログアウトは、だれかがログインしているときだけ': 176,
  } as Record<string, number>,
}

describe('F41：上の帯のログアウト（表の「押せない」の確かめ）', () => {
  it('ログインしていないとき、上の帯にログアウトのボタンはない（ログインすると出る＝対）', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login', { api })
    expect(ctx.find('アカウントのメニュー')).toBeNull()
    expect(ctx.find('ログアウト')).toBeNull()
    await ctx.logIn(u)
    await ctx.openMenu()
    expect(ctx.find('ログアウト')).not.toBeNull()
  })
})

// 表の外（状態の変わり方を 2 つ重ねる）：人は押したときと同じ（だれもいない）に戻っているが、その間にログインとログアウトがあった。
// 表の「状態の変わり方」は 1 つだけなので、人の比べだけでは見分けられないこの形を、ログアウトの通し番号の比べが止めることをここで確かめる
describe('F41：表の外：離れて別の人がログインし、ログアウトしてから成功が届く', () => {
  it('だれもいない状態に戻っていても、このログインは使わない（札はサーバーでも使えなくし、一言だけ）', async () => {
    const c: Cell = { start: 'none', result: 'ok', leave: 'left', change: 'login', order: ['L', 'C', 'R'] }
    const w = await open(c)
    const { api, ctx } = w
    const gate = api.hold('POST /api/auth/login')
    await ctx.submit()
    await ctx.router.push('/register')
    await settle()
    await ctx.router.push('/login')
    await settle()
    await ctx.logIn(w.z)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(6)
    expect(ctx.find('アカウントのメニュー'), 'だれもいない状態に戻った').toBeNull()
    const issuedBefore = api.issued.refresh.length
    gate.release()
    await settle(8)
    const token = api.issued.refresh[issuedBefore]
    expect(token).toBeDefined()
    expect(ctx.find('アカウントのメニュー'), 'ログインしない').toBeNull()
    expect(ctx.has(NOT_USED)).toBe(true)
    expect(api.callsTo('POST /api/auth/logout').some((r) => (r.body as { refreshToken?: string } | undefined)?.refreshToken === token)).toBe(true)
  })
})

// 2026-12-02、再レビュー 8 回目の小さい 5（印 5）：離れた先で成功が届いたとき（LoginView が片づけの結果を直接出す道）も、
// 別の人の預かりを捨てたなら「戻しませんでした」を出す（「ログインしました」と並ぶ）
describe('F41：表の外：離れて成功が届き、別の人の預かりを捨てた', () => {
  it('離れた先に「ログインしました」と「別のアカウントのものなので、戻しませんでした」の両方が出る', async () => {
    const c: Cell = { start: 'none', result: 'ok', leave: 'left', change: 'none', order: ['L', 'R'] }
    const w = await open(c)
    const { api, ctx, z } = w
    ctx.stash().writer().post.upsert({ userId: z.id, idempotencyKey: 'kz', savedAt: Date.now(), form: { title: 'Z の書きかけ' } } as never)
    const gate = api.hold('POST /api/auth/login')
    await ctx.submit()
    await ctx.router.push('/register')
    await settle()
    gate.release()
    await settle(8)
    expect(ctx.pathname(), '離れた先の画面を移さない').toBe('/register')
    expect(ctx.has(LEFT_DONE)).toBe(true)
    expect(ctx.has(DRAFT_MISMATCH), '別の人の預かりを捨てたことも伝える').toBe(true)
    expect(ctx.stash().writer().post.find('kz'), 'Z の預かりは捨てた').toBeNull()
  })
})

// 4-1 の画面の小さい C-F11（2026-12-02）：2xx なのに返事を読めなかったときは「届きませんでした」と言わず、その理由を出す
// （保存の画面の describeFailure と同じ言い分け。通信切れ・時間切れは今までどおり「届きませんでした」）
describe('ログインの返事が読めない（2xx なのに読めない）', () => {
  it('帯に「サーバーの返事を読めませんでした」を出し、「届きませんでした」とは言わない', async () => {
    const c: Cell = { start: 'none', result: 'net', leave: 'none', change: 'none', order: ['R'] }
    const { api, ctx } = await open(c)
    const gate = api.hold('POST /api/auth/login')
    await ctx.submit()
    gate.respondRaw(200, '<html><body>途中の機械の画面</body></html>', 'text/html; charset=utf-8')
    await settle(8)
    expect(ctx.pathname(), 'ログイン画面のまま').toBe('/login')
    expect(ctx.has('サーバーの返事を読めませんでした。もう一度お試しください')).toBe(true)
    expect(ctx.has(NET), '届かなかったとは言わない').toBe(false)
  })
  it('対：通信切れは今までどおり「サーバーに届きませんでした」', async () => {
    const c: Cell = { start: 'none', result: 'net', leave: 'none', change: 'none', order: ['R'] }
    const { api, ctx } = await open(c)
    const gate = api.hold('POST /api/auth/login')
    await ctx.submit()
    gate.fail()
    await settle(8)
    expect(ctx.has(NET)).toBe(true)
  })
})

describe('F41：ログインを送っている間の出来事の並び（画面に当てはめる）', () => {
  it.each(kept.map((c) => [name(c), c] as const))('%s', async (_n, c) => {
    const w = await open(c)
    const { api, ctx } = w
    const gate = api.hold('POST /api/auth/login')
    await ctx.submit()
    expect(gate.pending).toBe(1)
    // いまの画面の入力欄に最後に打った文（離れた先・戻った先の入力が、古い返事で消えないかを見る）
    let typed: string | null = null
    for (const e of c.order) {
      if (e === 'L') {
        await ctx.router.push('/register')
        await settle()
        typed = 'reg@example.com'
        setValue(ctx.field('メールアドレス'), typed)
        await settle(1)
      } else if (e === 'B') {
        await ctx.router.push('/login')
        await settle()
        typed = 'again@example.com'
        setValue(ctx.field('メールアドレス'), typed)
        await settle(1)
      } else if (e === 'C' && c.change === 'login') {
        if (ctx.pathname() !== '/login') {
          await ctx.router.push('/login')
          await settle()
        }
        await ctx.logIn(w.z)
        expect(ctx.pathname(), '別の人のログインは、その画面で済む').toBe('/')
        typed = null
      } else if (e === 'C') {
        await ctx.openMenu()
        await ctx.press('ログアウト')
        await settle(6)
      } else {
        await checkReply(c, w, gate, typed)
      }
    }
  })
})

/** 返事を届けて、そのときの画面・人・一言・サーバーの札を確かめる */
async function checkReply(c: Cell, w: World, gate: ReturnType<FakeApi['hold']>, typed: string | null) {
  const { api, ctx, me } = w
  const pathBefore = ctx.pathname()
  const userBefore = ctx.find('アカウントのメニュー') !== null
  const issuedBefore = api.issued.refresh.length
  const logoutsBefore = api.callsTo('POST /api/auth/logout').length
  reply(gate, c.result)
  await settle(8)
  const alive = aliveAtReply(c)
  if (c.result === 'ok') {
    const token = api.issued.refresh[issuedBefore]
    expect(token, '成功の返事で札が出ている').toBeDefined()
    const revoked = api
      .callsTo('POST /api/auth/logout')
      .slice(logoutsBefore)
      .some((r) => (r.body as { refreshToken?: string } | undefined)?.refreshToken === token)
    if (alive) {
      // まだこの画面：今までどおり、開こうとしていた画面（ここでは一覧）へ移り、押した人になる
      expect(ctx.pathname()).toBe('/')
      expect(await whoIsIn(ctx), 'ログインした人').toBe(me.displayName)
      expect(ctx.has(NOT_USED)).toBe(false)
      expect(revoked, '受け取った札は使う').toBe(false)
    } else if (adopted(c)) {
      // 離れていて、押したときから状態が変わっていない：ログインは使うが、離れた先は移さず、一言だけ
      expect(ctx.pathname(), '離れた先の画面を移さない').toBe(pathBefore)
      expect(await whoIsIn(ctx), 'ログインした人').toBe(me.displayName)
      expect(ctx.has(LEFT_DONE)).toBe(true)
      expect(revoked, '受け取った札は使う').toBe(false)
      if (typed !== null) expect(ctx.field('メールアドレス').value, '離れた先の入力を消さない').toBe(typed)
    } else {
      // 離れていて、その間に別の人がログイン・ログアウトした：切りかえず、札はサーバーでも使えなくし、一言だけ
      expect(ctx.pathname(), '離れた先の画面を移さない').toBe(pathBefore)
      expect(await whoIsIn(ctx), 'いまの人のまま').toBe(c.change === 'login' ? w.z.displayName : null)
      expect(ctx.has(NOT_USED)).toBe(true)
      expect(revoked, '受け取った札はサーバーでも使えなくする').toBe(true)
      if (typed !== null) expect(ctx.field('メールアドレス').value, '離れた先の入力を消さない').toBe(typed)
    }
    return
  }
  const text = failText(c.result)
  if (alive) {
    // まだこの画面：今までどおり、帯か欄の下に理由。メールは残し、パスワードは消す
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has(text)).toBe(true)
    expect(ctx.field('メールアドレス').value).toBe(me.email)
    expect(ctx.field('パスワード').value).toBe('')
  } else {
    // 離れていた：離れた先を移さず、いまの画面の上に一言（黙って終わらせない）
    expect(ctx.pathname(), '離れた先の画面を移さない').toBe(pathBefore)
    expect(ctx.has(text), `一言「${text}」`).toBe(true)
    if (typed !== null) expect(ctx.field('メールアドレス').value, '離れた先の入力を消さない').toBe(typed)
  }
  // 失敗では、ログインの状態を変えない
  expect(ctx.find('アカウントのメニュー') !== null, 'ログインの状態は変わらない').toBe(userBefore)
}

/** いまログインしている人の表示名（パソコン幅の「名前 ▾」のメニューの名前）。だれもいなければ null */
async function whoIsIn(ctx: Ctx): Promise<string | null> {
  const menu = ctx.find('アカウントのメニュー')
  if (!menu) return null
  return (menu.textContent ?? '').replace('▾', '').trim()
}
