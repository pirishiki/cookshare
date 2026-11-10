// 登録・ログイン画面の場面：F1〜F6・F13・F14・F23（画面設計書 1・6 節、場面の一覧 4 節）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, setValue, isDisabled, messageBelow, type Ctx } from './testing/harness'
import { createFakeApi, MSG } from './testing/fakeApi'

const NEW_USER = {
  email: 'taro@example.com',
  password: 'password1',
  username: 'taro_1',
  displayName: 'たろう',
}
async function fillRegister(ctx: Ctx, v = NEW_USER) {
  setValue(ctx.field('メールアドレス'), v.email)
  setValue(ctx.field('ユーザー名'), v.username)
  setValue(ctx.field('表示名'), v.displayName)
  setValue(ctx.field('パスワード'), v.password)
  await settle(1)
}
const eyeOf = (ctx: Ctx) => ctx.get('パスワードを表示する')
const stripPressed = (el: Element) => el.outerHTML.replace(/\s*aria-pressed="[^"]*"/, '')

describe.each(['/register', '/login'])('パスワードの目のボタン（%s）', (url) => {
  it(`F1: ${url} のパスワード欄は初め隠れていて、目のボタンで見える／隠れるが切りかわり、マークも変わる`, async () => {
    const ctx = await mountAt(url)
    expect(ctx.field('パスワード').type).toBe('password')
    const before = stripPressed(eyeOf(ctx))

    await ctx.press(eyeOf(ctx))
    expect(ctx.field('パスワード').type).toBe('text')
    // 斜線つきの目に変わる（見た目の変化として、ボタンの中身かクラスが変わる）
    expect(stripPressed(eyeOf(ctx))).not.toBe(before)

    await ctx.press(eyeOf(ctx))
    expect(ctx.field('パスワード').type).toBe('password')
    expect(stripPressed(eyeOf(ctx))).toBe(before)
  })

  it(`F3: ${url} の目のボタンは「パスワードを表示する」と読み上げられ、aria-pressed が切りかわる（送信ボタンではない）`, async () => {
    const ctx = await mountAt(url)
    const eye = eyeOf(ctx)
    expect(eye.tagName).toBe('BUTTON')
    expect((eye as HTMLButtonElement).type).toBe('button')
    expect(eye.getAttribute('aria-pressed')).toBe('false')
    await ctx.press(eye)
    expect(eyeOf(ctx).getAttribute('aria-pressed')).toBe('true')
    await ctx.press(eyeOf(ctx))
    expect(eyeOf(ctx).getAttribute('aria-pressed')).toBe('false')
    // 目のボタンを押しただけでは、何も送られない
    expect(ctx.api.calls).toHaveLength(0)
  })
})

describe('F2: 送るとき、パスワードの欄は隠した形に戻る', () => {
  it('F2: ログイン。見えるようにしてから「ログイン」を送ると、送っている間に欄は password 型に戻り、aria-pressed も false', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login', { api })
    setValue(ctx.field('メールアドレス'), u.email)
    setValue(ctx.field('パスワード'), u.password)
    await ctx.press(eyeOf(ctx))
    expect(ctx.field('パスワード').type).toBe('text')

    const gate = api.hold('POST /api/auth/login')
    await ctx.submit()
    expect(gate.pending).toBe(1)
    expect(ctx.field('パスワード').type).toBe('password')
    expect(eyeOf(ctx).getAttribute('aria-pressed')).toBe('false')
    gate.release()
    await settle(6)
  })

  it('F2: 登録。見えるようにしてから「登録する」を送ると、送っている間に欄は password 型に戻る', async () => {
    const ctx = await mountAt('/register')
    await fillRegister(ctx)
    await ctx.press(eyeOf(ctx))
    expect(ctx.field('パスワード').type).toBe('text')
    const gate = ctx.api.hold('POST /api/auth/register')
    await ctx.press('登録する')
    expect(gate.pending).toBe(1)
    expect(ctx.field('パスワード').type).toBe('password')
    gate.release()
    await settle(6)
  })
})

describe('登録', () => {
  it('F13: 登録の流れ（成功のとき）。登録 → 続けてログイン → 一覧へ。送る本文は設計書の欄どおり', async () => {
    const ctx = await mountAt('/register')
    await fillRegister(ctx)
    await ctx.press('登録する')
    await settle(6)
    const reg = ctx.api.callsTo('POST /api/auth/register')
    const login = ctx.api.callsTo('POST /api/auth/login')
    expect(reg).toHaveLength(1)
    expect(reg[0].body).toEqual({
      email: NEW_USER.email,
      password: NEW_USER.password,
      username: NEW_USER.username,
      displayName: NEW_USER.displayName,
    })
    expect(login).toHaveLength(1)
    expect(login[0].body).toEqual({ email: NEW_USER.email, password: NEW_USER.password })
    expect(ctx.api.calls.indexOf(reg[0])).toBeLessThan(ctx.api.calls.indexOf(login[0]))
    expect(ctx.pathname()).toBe('/')
    // ログインした状態になっている（「＋ 投稿」が出る）
    expect(ctx.find('＋ 投稿')).not.toBeNull()
    expect(ctx.localStorage.holds(ctx.api.issued.refresh[0])).toBe(true)
  })

  it('F5: 「登録する」を 2 回押しても、送っている間は押せず（文言は「送っています…」）、アカウントは 1 つだけ', async () => {
    const ctx = await mountAt('/register')
    await fillRegister(ctx)
    const gate = ctx.api.hold('POST /api/auth/register')
    const btn = ctx.get('登録する')
    await ctx.press(btn)
    expect(gate.pending).toBe(1)
    const sending = ctx.get('送っています…')
    expect(isDisabled(sending)).toBe(true)
    await ctx.press(sending)
    await ctx.press(sending)
    expect(ctx.api.callsTo('POST /api/auth/register')).toHaveLength(1)
    gate.release()
    await settle(6)
    expect(ctx.api.users).toHaveLength(1)
    expect(ctx.api.callsTo('POST /api/auth/register')).toHaveLength(1)
  })

  it('F5: 「ログイン」を 2 回押しても、送っている間は押せず、ログインの送信は 1 本だけ', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login', { api })
    setValue(ctx.field('メールアドレス'), u.email)
    setValue(ctx.field('パスワード'), u.password)
    await settle(1)
    const gate = api.hold('POST /api/auth/login')
    await ctx.submit()
    const sending = ctx.get('送っています…')
    expect(isDisabled(sending)).toBe(true)
    await ctx.press(sending)
    await ctx.press(sending)
    expect(api.callsTo('POST /api/auth/login')).toHaveLength(1)
    gate.release()
    await settle(6)
    expect(api.callsTo('POST /api/auth/login')).toHaveLength(1)
    expect(ctx.pathname()).toBe('/')
  })

  it('F4: 登録に失敗（サーバーが重なりを返した）。欄の下に理由が出て、パスワード以外の入力は消えない', async () => {
    const api = createFakeApi()
    api.seedUser({ email: NEW_USER.email, username: NEW_USER.username })
    const ctx = await mountAt('/register', { api })
    await fillRegister(ctx)
    await ctx.press('登録する')
    await settle(4)
    expect(messageBelow(ctx.container, ctx.field('メールアドレス'), MSG.emailTaken)).toBe(true)
    expect(messageBelow(ctx.container, ctx.field('ユーザー名'), MSG.usernameTaken)).toBe(true)
    expect(ctx.field('メールアドレス').value).toBe(NEW_USER.email)
    expect(ctx.field('ユーザー名').value).toBe(NEW_USER.username)
    expect(ctx.field('表示名').value).toBe(NEW_USER.displayName)
    // 登録に失敗したので、続くログインは呼ばない
    expect(api.callsTo('POST /api/auth/login')).toHaveLength(0)
    expect(ctx.pathname()).toBe('/register')
  })

  it('F4: サーバーが 400 で欄ごとの理由を返したら、それぞれの欄の下にそのまま出る。入力は消えない', async () => {
    const api = createFakeApi()
    api.replyError('POST /api/auth/register', 400, 'invalid', MSG.invalid, {
      username: 'サーバーが返したユーザー名の理由',
      displayName: 'サーバーが返した表示名の理由',
    })
    const ctx = await mountAt('/register', { api })
    await fillRegister(ctx)
    await ctx.press('登録する')
    await settle(4)
    expect(messageBelow(ctx.container, ctx.field('ユーザー名'), 'サーバーが返したユーザー名の理由')).toBe(true)
    expect(messageBelow(ctx.container, ctx.field('表示名'), 'サーバーが返した表示名の理由')).toBe(true)
    expect(ctx.field('メールアドレス').value).toBe(NEW_USER.email)
    expect(ctx.field('ユーザー名').value).toBe(NEW_USER.username)
    expect(ctx.field('表示名').value).toBe(NEW_USER.displayName)
  })

  it('F14: メールが重なったとき、欄の下に理由と「ログインはこちら」。入力（パスワード以外）は消えず、リンクでログイン画面へ', async () => {
    const api = createFakeApi()
    api.seedUser({ email: NEW_USER.email, username: 'someone_else' })
    const ctx = await mountAt('/register', { api })
    await fillRegister(ctx)
    await ctx.press('登録する')
    await settle(4)
    expect(messageBelow(ctx.container, ctx.field('メールアドレス'), MSG.emailTaken)).toBe(true)
    expect(ctx.field('メールアドレス').value).toBe(NEW_USER.email)
    expect(ctx.field('ユーザー名').value).toBe(NEW_USER.username)
    expect(ctx.field('表示名').value).toBe(NEW_USER.displayName)
    const link = ctx.get('ログインはこちら')
    expect(ctx.hrefOf(link)).toBe('/login')
    await ctx.press(link)
    expect(ctx.pathname()).toBe('/login')
  })

  it.each([
    ['通信切れ', (api: any) => api.networkDown('POST /api/auth/login')],
    ['サーバーの 500', (api: any) => api.replyError('POST /api/auth/login', 500, 'server_error', MSG.server)],
    ['429（試しすぎ）', (api: any) => api.replyError('POST /api/auth/login', 429, 'too_many', MSG.tooMany)],
  ])('F13: 登録は成功したが続くログインが失敗（%s）。登録は再送せず、ログイン画面で「登録できました。ログインしてください」', async (_name, setup) => {
    const api = createFakeApi()
    setup(api)
    const ctx = await mountAt('/register', { api })
    await fillRegister(ctx)
    await ctx.press('登録する')
    await settle(6)
    expect(api.callsTo('POST /api/auth/register')).toHaveLength(1)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has('登録できました。ログインしてください')).toBe(true)
    expect(ctx.field('メールアドレス').value).toBe(NEW_USER.email)
    expect(ctx.field('パスワード').value).toBe('')
    expect(api.users).toHaveLength(1)

    // そのままパスワードを入れてログインすれば、登録をもう一度送らずに入れる
    setValue(ctx.field('パスワード'), NEW_USER.password)
    await settle(1)
    await ctx.submit()
    await settle(6)
    expect(api.callsTo('POST /api/auth/register')).toHaveLength(1)
    expect(api.users).toHaveLength(1)
    expect(ctx.pathname()).toBe('/')
  })

  it('F13: ログイン画面にも「登録はこちら」のリンクがあり、登録画面には「登録済みの方はログイン」がある', async () => {
    const ctx = await mountAt('/login')
    expect(ctx.hrefOf(ctx.get('登録はこちら'))).toBe('/register')
    await ctx.router.push('/register')
    await settle()
    expect(ctx.hrefOf(ctx.get('登録済みの方はログイン'))).toBe('/login')
  })
})

describe('ログイン', () => {
  it('F5: ログインの失敗（401 bad_credentials）は札の取り直しに回さず、そのまま欄の下に出す', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login', { api })
    setValue(ctx.field('メールアドレス'), u.email)
    setValue(ctx.field('パスワード'), 'wrongpass1')
    await settle(1)
    await ctx.submit()
    await settle(4)
    expect(ctx.has(MSG.badCredentials)).toBe(true)
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(0)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.field('メールアドレス').value).toBe(u.email)
  })

  it('F5: 429（試しすぎ）の文言はそのまま出す', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    api.replyError('POST /api/auth/login', 429, 'too_many', MSG.tooMany)
    const ctx = await mountAt('/login', { api })
    await ctx.logIn(u)
    expect(ctx.has(MSG.tooMany)).toBe(true)
    expect(ctx.pathname()).toBe('/login')
  })

  it('F5: ログイン成功でリフレッシュトークンが localStorage に入り、アクセストークンは入らない', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login', { api })
    await ctx.logIn(u)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.localStorage.holds(api.issued.refresh[0])).toBe(true)
    expect(ctx.localStorage.holds(api.issued.access[0])).toBe(false)
    expect(ctx.sessionStorage.holds(api.issued.access[0])).toBe(false)
  })
})

describe('F6: ログインなしで見られる／投稿だけログインが要る', () => {
  it('F6: ログインしていなくても、一覧と詳細は開ける（ログイン画面に移らず、取り直しも呼ばない）', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const r = api.seedRecipe({ author: u, title: '肉じゃが' })
    const ctx = await mountAt('/', { api })
    expect(ctx.pathname()).toBe('/')
    expect(ctx.count('肉じゃが')).toBe(1)
    await ctx.router.push(`/recipes/${r.id}`)
    await settle()
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('肉じゃが')).toBe(true)
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(0)
  })

  it('F6: ログインしていない人が投稿画面を開くと、ログイン画面に移り、ログインしたら投稿画面に戻る', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/recipes/new', { api })
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect).toBe('/recipes/new')
    await ctx.logIn(u)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.field('タイトル')).toBeTruthy()
  })

  it('F6: 編集画面の URL も同じ。ログインしたら編集画面に戻る', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const r = api.seedRecipe({ author: u })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api })
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(u)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
  })

  it('F6: ログインなしのヘッダーには「ログイン」があり「＋ 投稿」はない。登録はメニュー（☰）か帯から開ける', async () => {
    const ctx = await mountAt('/', { viewport: 'mobile' })
    expect(ctx.find('ログイン')).not.toBeNull()
    expect(ctx.find('＋ 投稿')).toBeNull()
    if (!ctx.find('登録')) await ctx.openMenu()
    await ctx.press('登録')
    expect(ctx.pathname()).toBe('/register')
  })

  it('F6: ログイン中のヘッダーには「＋ 投稿」があり、押すと投稿画面。「ログイン」はない', async () => {
    const ctx = await mountAt('/', { user: true, viewport: 'mobile' })
    expect(ctx.find('＋ 投稿')).not.toBeNull()
    expect(ctx.find('ログイン')).toBeNull()
    await ctx.press('＋ 投稿')
    expect(ctx.pathname()).toBe('/recipes/new')
  })

  it('F6: ログイン中でも札が使えなくなっていて取り直しもだめなら、「＋ 投稿」でログイン画面に移り、ログイン後に投稿画面へ戻る', async () => {
    const ctx = await mountAt('/', { user: true })
    ctx.api.revokeAllSessions()
    await ctx.press('＋ 投稿')
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(ctx.user!)
    expect(ctx.pathname()).toBe('/recipes/new')
  })
})

describe('F23: ログイン後の戻り先の安全', () => {
  const ctrl = (code: number) => String.fromCharCode(code)
  const bad: [string, string][] = [
    ['//で始まる', '//evil.com'],
    ['//のあとにパス', '//evil.com/recipes/new'],
    ['http のよそのサイト', 'http://evil.com'],
    ['https のよそのサイト', 'https://evil.com/'],
    ['javascript:', 'javascript:alert(1)'],
    ['/ で始まらない', 'recipes/new'],
    ['/\\ で始まる', '/\\evil.com'],
    ['/ のあとに \\', '/recipes\\..\\evil'],
    ['/login', '/login'],
    ['/login にクエリ', '/login?redirect=/recipes/new'],
    ['/register', '/register'],
    ['制御文字（改行）をふくむ', '/recipes/new' + ctrl(0x0a)],
    ['制御文字（タブ）で // を隠す', '/' + ctrl(0x09) + '/evil.com'],
    ['制御文字（NUL）をふくむ', '/recipes' + ctrl(0x00) + '/new'],
    ['空', ''],
  ]
  it.each(bad)('F23: 戻り先が「%s」なら、ログイン後は一覧へ（よそへ飛ばない）', async (_n, redirect) => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login?redirect=' + encodeURIComponent(redirect), { api })
    await ctx.logIn(u)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.path()).not.toContain('evil')
    expect(ctx.path()).not.toContain('javascript')
  })

  it.each([
    ['投稿画面', '/recipes/new'],
    ['詳細', '/recipes/1'],
  ])('F23: 戻り先がこのアプリの中の道（%s）なら、ログイン後にそこへ戻る', async (_n, redirect) => {
    const api = createFakeApi()
    const u = api.seedUser()
    api.seedRecipe({ author: u })
    const ctx = await mountAt('/login?redirect=' + encodeURIComponent(redirect), { api })
    await ctx.logIn(u)
    expect(ctx.pathname()).toBe(redirect)
  })

  it('F23: 戻り先は「使う直前に」確かめる。ログイン画面を開いたあとに値が書きかえられても、よそへは飛ばない', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login?redirect=' + encodeURIComponent('/recipes/new'), { api })
    await ctx.router.replace({ path: '/login', query: { redirect: '//evil.com' } })
    await settle()
    await ctx.logIn(u)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.path()).not.toContain('evil')
  })

  it('F23: 戻り先に /login がある場合に、ログインを繰り返さない（ぐるぐる回らない）', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login?redirect=' + encodeURIComponent('/login'), { api })
    await ctx.logIn(u)
    expect(ctx.pathname()).toBe('/')
    // 一覧に着いたあとの動きが落ち着いている（取り直し・ログインの呼び出しが増え続けない）
    const before = api.calls.length
    await settle(8)
    expect(api.calls.length).toBe(before)
  })
})
