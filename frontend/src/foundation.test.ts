// 土台の PR のレビューで見つかった不具合を、落ちるテストにしたもの（review-findings/cookshare.md の 11-10 土台の分）。
// 設計書の場面番号がまだないものは、レビューの指摘番号（#1 など）で呼ぶ。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mountAt, settle, setValue, MemoryStorage } from './testing/harness'
import { createFakeApi, MSG } from './testing/fakeApi'
import { REFRESH_KEY } from './session'
import { checkDisplayName, checkEmail, checkPassword, checkRegister, checkUsername } from './validate'

afterEach(() => {
  vi.useRealTimers()
})

async function loginAs(api: ReturnType<typeof createFakeApi>, u: { email: string; password: string }) {
  const res = await api.fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: u.email, password: u.password }),
  })
  return (await res.json()) as { accessToken: string; refreshToken: string }
}

describe('#1: 待っている間に別の人がログインしたとき、その人の札で取り直さない', () => {
  it('みどりの確認（GET /me）が 401 で返ってくる前に、ログアウト → たろうがログイン。取り直しは呼ばれず、たろうはログインしたまま', async () => {
    const api = createFakeApi()
    const midori = api.seedUser()
    const taro = api.seedUser({ displayName: 'たろう' })
    const ctx = await mountAt('/', { api, user: midori })
    const gate = api.hold('GET /api/auth/me')
    void ctx.press('＋ 投稿') // 確認が止まったまま
    await settle(2)
    expect(gate.pending).toBe(1)
    await ctx.router.push('/login')
    await settle()
    // 同じ画面で、みどりがログアウトして、たろうがログイン
    await ctx.openMenu().catch(() => {}) // ログイン画面ではメニューが閉じていてもよい
    api.revokeAllSessions()
    await ctx.logIn(taro)
    const taroRefresh = api.issued.refresh[api.issued.refresh.length - 1]
    api.clearCalls()
    gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
    await settle(6)
    expect(api.callsTo('POST /api/auth/refresh')).toHaveLength(0)
    expect(ctx.localStorage.holds(taroRefresh)).toBe(true)
    expect(ctx.find('＋ 投稿')).not.toBeNull() // たろうはログインしたまま
    // みどりの古い確認のせいで、たろうに「もう一度ログインしてください」が出ない
    expect(ctx.has('もう一度ログインしてください')).toBe(false)
  })

  it('別のタブの別の人の札が localStorage に残っているとき、ログインし直しても、その札をサーバーで失効させない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const taro = api.seedUser({ displayName: 'たろう' })
    const ctx = await mountAt('/', { api, user: me })
    const other = await loginAs(api, taro) // 別のタブで、たろうがログイン
    ctx.localStorage.setItem(REFRESH_KEY, other.refreshToken)
    api.expireAccessTokens()
    await ctx.press('＋ 投稿') // 別の人の札だと分かって、ログイン画面へ
    expect(ctx.pathname()).toBe('/login')
    api.clearCalls()
    await ctx.logIn(me)
    expect(api.callsTo('POST /api/auth/logout')).toHaveLength(0)
  })
})

describe('#2: 失敗した画面移動で、お知らせの一言が消えない', () => {
  it('ログアウトできなかった知らせが出ているとき、いまの画面と同じ場所への移動（重複）をしても消えない', async () => {
    const api = createFakeApi()
    const ctx = await mountAt('/', { api, user: true })
    api.networkDown('POST /api/auth/logout')
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
    expect(ctx.has('サーバーに伝えられませんでした')).toBe(true)
    await ctx.press('CookShare') // いまいる「/」へ。重複した移動は失敗として数えられる
    await settle(2)
    expect(ctx.has('サーバーに伝えられませんでした')).toBe(true)
  })
})

describe('#3 #4: 札を確かめて投稿画面へ移るとき', () => {
  it('#3: 確かめている間にログアウトしたら、ログアウトのまま投稿画面が開かない（ログイン画面へ）', async () => {
    const api = createFakeApi()
    const ctx = await mountAt('/', { api, user: true })
    const gate = api.hold('GET /api/auth/me')
    void ctx.press('＋ 投稿')
    await settle(2)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(4)
    gate.release()
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.find('＋ 投稿')).toBeNull()
  })

  it('#4: ログイン中に札が使えなくなっていて、「＋ 投稿」でログイン画面に移ったとき「もう一度ログインしてください」が出る', async () => {
    const ctx = await mountAt('/', { user: true })
    ctx.api.revokeAllSessions()
    await ctx.press('＋ 投稿')
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has('もう一度ログインしてください')).toBe(true)
  })

  it('#4: 最初からログインしていない人には、その一言を出さない', async () => {
    const ctx = await mountAt('/recipes/new')
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.has('もう一度ログインしてください')).toBe(false)
  })
})

describe('#6: localStorage に書けなかったとき', () => {
  it('このタブの間は、メモリの札で取り直せて、15 分後（札切れ）でもログアウトにならない', async () => {
    const ls = new MemoryStorage()
    ls.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    const ctx = await mountAt('/', { user: true, localStorage: ls })
    ctx.api.expireAccessTokens()
    await ctx.press('＋ 投稿')
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.api.callsTo('POST /api/auth/refresh')).toHaveLength(1)
  })
})

describe('#9: 返事が来ないまま待ち続けない', () => {
  it('30 秒たっても返事がなければ、通信切れとして扱い、理由を出して、もう一度押せる', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ctx = await mountAt('/login')
    const u = ctx.api.seedUser()
    // 返事を返さず、中止の合図（signal）で失敗する fetch
    ctx.api.fetch = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })) as any
    await ctx.reload('/login')
    setValue(ctx.field('メールアドレス'), u.email)
    setValue(ctx.field('パスワード'), u.password)
    await settle(1)
    await ctx.submit()
    expect(ctx.has('送っています…')).toBe(true)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(4)
    expect(ctx.has('サーバーに届きませんでした')).toBe(true)
    expect(ctx.has('送っています…')).toBe(false)
  })
})

describe('#9 の続き: 返事の本文を読んでいる途中の時間切れも、通信切れ', () => {
  it('ヘッダーは届いたが本文が止まったまま 30 秒たったら、成功にせず、理由を出す', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const ctx = await mountAt('/login')
    const u = ctx.api.seedUser()
    ctx.api.fetch = ((_url: string, init: RequestInit) =>
      Promise.resolve({
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      })) as any
    await ctx.reload('/login')
    setValue(ctx.field('メールアドレス'), u.email)
    setValue(ctx.field('パスワード'), u.password)
    await settle(1)
    await ctx.submit()
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(4)
    expect(ctx.has('サーバーに届きませんでした')).toBe(true)
    expect(ctx.pathname()).toBe('/login')
  })
})

describe('#10: 開いたときの確認が通信切れ・500', () => {
  it.each([
    ['通信切れ', (api: any) => api.networkDown('POST /api/auth/refresh')],
    ['500', (api: any) => api.replyError('POST /api/auth/refresh', 500, 'server_error', MSG.server)],
  ])('%s のときは、札を捨てず、確かめられなかったと画面に出す', async (_n, setup) => {
    const ctx = await mountAt('/', { user: true })
    const rt = ctx.api.issued.refresh[0]
    setup(ctx.api)
    await ctx.reload('/')
    await settle(4)
    expect(ctx.localStorage.holds(rt)).toBe(true)
    expect(ctx.has('ログインの状態を確かめられませんでした')).toBe(true)
  })

  it('7 日たっていて取り直しが 401 のときは、この一言を出さない（ふつうのログアウトの状態）', async () => {
    const ctx = await mountAt('/', { user: true })
    ctx.api.expireRefreshTokens()
    await ctx.reload('/')
    await settle(4)
    expect(ctx.has('ログインの状態を確かめられませんでした')).toBe(false)
  })
})

describe('#12: 別のタブでログインし直されたとき', () => {
  it('同じ人なら、その札を引き継いでログインを続ける（ログアウトにしない）', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const ctx = await mountAt('/', { api, user: me })
    const other = await loginAs(api, me) // 別のタブで同じ人がログイン
    ctx.localStorage.setItem(REFRESH_KEY, other.refreshToken)
    api.expireAccessTokens()
    await ctx.press('＋ 投稿')
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.localStorage.holds(other.refreshToken)).toBe(true)
  })

  it('別の人なら、引き継がずログイン画面へ。別のタブの札は消さない', async () => {
    const api = createFakeApi()
    const me = api.seedUser()
    const taro = api.seedUser({ displayName: 'たろう' })
    const ctx = await mountAt('/', { api, user: me })
    const other = await loginAs(api, taro)
    ctx.localStorage.setItem(REFRESH_KEY, other.refreshToken)
    api.expireAccessTokens()
    await ctx.press('＋ 投稿')
    await settle(4)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.localStorage.holds(other.refreshToken)).toBe(true)
  })
})

describe('#13: 前の札をサーバーでも使えなくする', () => {
  it('開き直しの確認が通信切れで残った札があるとき、ログインし直したら、その札をサーバーに伝えて失効させる', async () => {
    const ctx = await mountAt('/', { user: true })
    const old = ctx.api.issued.refresh[0]
    ctx.api.networkDown('POST /api/auth/refresh')
    await ctx.reload('/')
    await settle(4)
    ctx.api.clearCalls()
    await ctx.router.push('/login')
    await settle()
    await ctx.logIn(ctx.user!)
    await settle(4)
    const logout = ctx.api.callsTo('POST /api/auth/logout')
    expect(logout).toHaveLength(1)
    expect(logout[0].body).toEqual({ refreshToken: old })
  })
})

describe('#14: ログインの失敗（bad_credentials）はパスワード欄の下に出る', () => {
  it('メールかパスワードがちがうとき、文言がパスワード欄の下にある', async () => {
    const api = createFakeApi()
    const u = api.seedUser()
    const ctx = await mountAt('/login', { api })
    setValue(ctx.field('メールアドレス'), u.email)
    setValue(ctx.field('パスワード'), 'wrongpass1')
    await settle(1)
    await ctx.submit()
    await settle(4)
    const pw = ctx.field('パスワード')
    const msg = ctx.container.querySelector('.field-error')
    expect(msg?.textContent).toBe(MSG.badCredentials)
    expect(pw.compareDocumentPosition(msg!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// 入力の確認（validate.ts）：サーバー（backend/validate.go）と文言・規則をそろえる
describe('#7 #8 #11: 入力の確認がサーバーと同じ', () => {
  const LONE = String.fromCharCode(0xd800) // 対になっていないサロゲート（JSON にすると別の字に化ける）
  it('文言はサーバーと同じ', () => {
    expect(checkPassword('abc1')).toBe('パスワードは8文字以上で入力してください')
    expect(checkPassword('abcdefgh')).toBe('パスワードは英字と数字を含めて入力してください')
    expect(checkPassword('a1' + 'b'.repeat(71))).toBe('パスワードは 72 バイト以内にしてください')
    expect(checkUsername('me')).toBe('このユーザー名は使えません')
    expect(checkUsername('SEARCH')).toBe('このユーザー名は使えません')
    expect(checkUsername('a')).toBe('ユーザー名は半角英数字と _ で 2〜30 文字にしてください')
    expect(checkDisplayName('  ').error).toBe('表示名を入れてください')
    expect(checkDisplayName('あ'.repeat(31)).error).toBe('表示名は30文字以内で入力してください')
  })

  it('#8: 対になっていないサロゲートは、表示名・メール・パスワードのどれでも「使えない文字」', () => {
    expect(checkDisplayName('た' + LONE).error).toBe('使えない文字がふくまれています')
    expect(checkEmail('a' + LONE + '@example.com').error).toBeTruthy()
    expect(checkPassword('abcdefg1' + LONE)).toBe('使えない文字がふくまれています')
    // パスワードはサーバーが制御文字を断らないので、タブをふくんでいても画面は断らない
    expect(checkPassword('abcdefg1\t')).toBeUndefined()
    // 対になっている絵文字は使える
    expect(checkDisplayName(String.fromCodePoint(0x1f600)).error).toBeUndefined()
  })

  it('#11: メールのドメインが . で始まる・終わるものと、途中の見えない字（U+2800・書式の字）は断る', () => {
    expect(checkEmail('a@.b.c').error).toBeTruthy()
    expect(checkEmail('a@b.c.').error).toBeTruthy()
    expect(checkEmail('a' + String.fromCodePoint(0x2800) + 'b@example.com').error).toBeTruthy()
    expect(checkEmail('a' + String.fromCodePoint(0x061c) + 'b@example.com').error).toBeTruthy()
    expect(checkEmail('a@example.com').error).toBeUndefined()
  })

  it('#11: 前後の U+0085 は取る。表示名の途中のタブは、サーバーと同じく許す', () => {
    const nel = String.fromCodePoint(0x85)
    expect(checkDisplayName(nel + 'たろう' + nel).value).toBe('たろう')
    expect(checkDisplayName('た\tろう').error).toBeUndefined()
    // 制御文字（タブ以外）は断る
    expect(checkDisplayName('た' + String.fromCodePoint(0x01) + 'ろう').error).toBe('使えない文字がふくまれています')
  })

  it('登録の入力をまとめて確かめて、送る値は前後を取ったもの', () => {
    const r = checkRegister({ email: ' a@example.com ', username: 'ab', displayName: ' たろう ', password: 'abcdefg1' })
    expect(r.errors).toEqual({})
    expect(r.value.email).toBe('a@example.com')
    expect(r.value.displayName).toBe('たろう')
  })
})
