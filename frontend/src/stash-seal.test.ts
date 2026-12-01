// 画面に鍵（書き手）を渡さない形の確かめ（2026-12-01、4-1 の C-F6 の再レビュー 4 回目・ユーザー決定「鍵を渡さない形にする」）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」。
// 1. 画面がもらう物（useStash の結果＝screen()）には、書く・外す口が実物ごとない（型をごまかしても呼べない）
// 2. 書けるのは、受付が封をした依頼書（stashOps.ts の op の結果）を run に渡したときだけ。封のない物は、形が同じでも受け付けない
// 3. アプリの文脈（CookShare）の stash には、画面の口を作る screen しかない（writer を持たない）
import { describe, expect, it } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createStash } from './stash'
import * as stashModule from './stash'
import type { Stash } from './stash'
import { op } from './stashOps'
import type { Flash } from './flash'
import type { RecipeForm } from './validate'
import { createCookShare } from './createCookShare'
import { createSession } from './session'
import { COOKSHARE } from './context'
import type { CookShare } from './context'
import { MemoryStorage } from './testing/harness'
import { createFakeApi } from './testing/fakeApi'

function memoryStorage(): Storage {
  const m = new Map<string, string>()
  return {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  }
}
const flash = { show: () => undefined, hide: () => undefined } as unknown as Flash
const FORM = (title: string): RecipeForm => ({ title, description: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'], minutes: '', servings: '' }) as unknown as RecipeForm
const make = () => createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })

/** 書き手の書く・外す口（stash.ts の writer と同じ名前）。画面の口には 1 つもない */
const WRITE_KEYS: Record<string, string[]> = {
  draft: ['save', 'clear', 'discardOthers'],
  post: ['upsert', 'remove', 'discardOthers'],
  edit: ['save', 'remove', 'discardOthers'],
  cook: ['put', 'dropPendingCook', 'markPendingSent', 'dropPendingTip', 'discardOthers'],
}

describe('画面の口（screen）には、書く・外す口が実物ごとない', () => {
  it.each(Object.entries(WRITE_KEYS).flatMap(([area, keys]) => keys.map((k) => [`${area}.${k}`, area, k] as const)))('%s がない', (_n, area, k) => {
    const sc = make().screen() as unknown as Record<string, Record<string, unknown>>
    expect(sc[area], '置き場の読む口はある').toBeTypeOf('object')
    expect(k in sc[area]).toBe(false)
  })
  it('対：書き手（受付の中・テスト）には、書く・外す口がある（上の「ない」が、名前の取りちがえで通っていない）', () => {
    const w = make().writer() as unknown as Record<string, Record<string, unknown>>
    for (const [area, keys] of Object.entries(WRITE_KEYS)) for (const k of keys) expect(typeof w[area][k], `${area}.${k}`).toBe('function')
  })
  it('画面の口に writer・置き場そのものがない（キーの全部が、読む口・run・leave）', () => {
    const sc = make().screen()
    expect(Object.keys(sc).sort()).toEqual(['cook', 'draft', 'edit', 'leave', 'post', 'run'])
  })
})

describe('書けるのは、封をした依頼書を run に渡したときだけ', () => {
  it('封をした依頼書は書く。結果（書けたか・押し出した件数）も返る', () => {
    const s = make()
    const sc = s.screen()
    const r = sc.run(op.postUpsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('一') }))
    expect(r).toEqual({ dropped: 0, stored: true })
    expect((sc.post.find('k1')?.form as RecipeForm | undefined)?.title).toBe('一')
    sc.run(op.postRemove('k1'))
    expect(sc.post.find('k1')).toBeNull()
    expect(sc.run(op.draftSave({ userId: 1, kind: 'new', idempotencyKey: 'k2', form: FORM('二') }))).toBe(true)
  })
  it('封のない物は、形が依頼書と同じでも受け付けない（例外で止まり、何も書かない）', () => {
    const s = make()
    const sc = s.screen()
    const real = op.postUpsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('一') })
    // 本物の依頼書の中身を写した偽物（同じキー・同じ関数）
    const fake = { ...(real as object) }
    expect(() => sc.run(fake as never)).toThrow()
    expect(() => sc.run({ apply: (w: { post: { remove: (k: string) => void } }) => w.post.remove('k1') } as never)).toThrow()
    expect(sc.post.find('k1'), '偽物は何も書かない').toBeNull()
  })
  it('離れた画面の run も、受付の守り（世代）を通る（依頼書は守りの外の道にならない）', () => {
    const s = make()
    const a = s.screen()
    const b = s.screen()
    a.run(op.postUpsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('A') }))
    a.leave()
    b.run(op.postUpsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('B の直し') }))
    a.run(op.postRemove('k1'))
    expect((b.post.find('k1')?.form as RecipeForm | undefined)?.title).toBe('B の直し')
  })
})

describe('アプリの文脈（CookShare）の stash は中身のない印で、stash.ts は守りの外の口を書き出さない', () => {
  const boot = () => {
    let inner: Stash | null = null
    const { app } = createCookShare({
      fetch: createFakeApi().fetch,
      localStorage: new MemoryStorage(),
      sessionStorage: new MemoryStorage(),
      history: createMemoryHistory(),
      randomId: () => 'r',
      now: () => 1_000,
      onStash: (s) => {
        inner = s
      },
    })
    const cs = (app as any)._context.provides[COOKSHARE as any] as CookShare
    return { cs, inner: inner as Stash | null }
  }
  it('中身のない凍った印（screen も writer もない）。テストの書き手は createCookShare の onStash で受け取る', () => {
    const { cs, inner } = boot()
    // 2026-12-01、再レビュー 5 回目の推奨 2：前は screen を持ち、部品の中で cs.stash.screen() と書くと、離れる印のない画面の口が作れた
    expect(Object.getOwnPropertyNames(cs.stash)).toEqual([])
    expect(Object.isFrozen(cs.stash)).toBe(true)
    expect(typeof inner?.writer, '対：onStash で受け取った中の受付には書き手がある').toBe('function')
  })
  // 2026-12-02、再レビュー 6 回目の必須（検査の網のすり抜けの 11 回目）・ユーザー決定「危ない口を書き出さない」：
  // 前は stashInternals（書き手を引く）と outsideScreen（離れる印のない画面の口）を書き出していて、import.meta.glob など
  // どの書き方でも stash.ts を読み込めば手に入った。書き出しの全部を、守りの外の口がないものに限る（足したら、ここで理由を書く）
  it('stash.ts の書き出し（値）は、決めたものだけ', () => {
    expect(Object.keys(stashModule).sort()).toEqual(['createStash', 'frontOf', 'useScreenStash'])
  })
  it('useScreenStash は、部品の setup の外では例外（離れる印のない画面の口を作らない）', () => {
    const { cs } = boot()
    expect(() => stashModule.useScreenStash(cs.stash)).toThrow()
  })
  // 2026-12-02、再レビュー 7 回目の推奨 1・ユーザー決定「ログインの処理の中に移す」：前は settleOnLogin を書き出していて、
  // どの画面からでも好きな番号で呼べ、いまの人の預かりが「別の人のもの」として黙って消えた
  it('ログインの片づけは、ログインが通ったときにだけ受付の中で起きる。画面は結果を受け取るだけ（受け取ると空に戻る）', async () => {
    const api = createFakeApi()
    const a = api.seedUser()
    const b = api.seedUser()
    const storage = new MemoryStorage()
    let inner: Stash | null = null
    const { app } = createCookShare({
      fetch: api.fetch,
      localStorage: new MemoryStorage(),
      sessionStorage: storage,
      history: createMemoryHistory(),
      randomId: () => 'r',
      now: () => 1_000,
      onStash: (s) => {
        inner = s
      },
    })
    const cs = (app as any)._context.provides[COOKSHARE as any] as CookShare
    const w = (inner as unknown as Stash).writer()
    w.post.upsert({ userId: a.id, idempotencyKey: 'k1', savedAt: 1_000, form: FORM('A の書きかけ') })
    // ログインしていない間は、だれの預かりも捨てない（結果も空）
    expect(cs.takeLoginSettle()).toEqual({ otherUser: false, broken: false })
    await cs.session.login(a.email, a.password)
    expect(cs.takeLoginSettle(), '同じ人のログイン：捨てない').toEqual({ otherUser: false, broken: false })
    expect(w.post.find('k1')).not.toBeNull()
    await cs.session.login(b.email, b.password)
    expect(w.post.find('k1'), '別の人のログイン：前の人の預かりを捨てる').toBeNull()
    expect(cs.takeLoginSettle()).toEqual({ otherUser: true, broken: false })
    expect(cs.takeLoginSettle(), '受け取ると空に戻る（2 回目の一言にしない）').toEqual({ otherUser: false, broken: false })
  })
  // 2026-12-02、再レビュー 8 回目の推奨 1：片づけを session の受け口へ移したので、受け口が例外を投げると、人は決まったのに login が失敗で返り、
  // 画面が「ログインできませんでした」と出した。受け口の失敗はログインの成功を変えない（session が受け止める）
  it('ログインの受け口（onLogin）が例外を投げても、ログインは成功で返り、人も決まる', async () => {
    const api = createFakeApi()
    const a = api.seedUser()
    const session = createSession({
      fetch: api.fetch,
      localStorage: new MemoryStorage(),
      onLogin: () => {
        throw new Error('片づけの失敗')
      },
    })
    await expect(session.login(a.email, a.password)).resolves.toMatchObject({ id: a.id })
    expect(session.state.user?.id).toBe(a.id)
    await expect(session.loginIf(a.email, a.password, () => true)).resolves.toMatchObject({ id: a.id })
  })
  it('片づけが例外を投げたら、結果は「読み取れなかった」にする（黙って終えない）', async () => {
    const api = createFakeApi()
    const a = api.seedUser()
    let inner: Stash | null = null
    const { app } = createCookShare({
      fetch: api.fetch,
      localStorage: new MemoryStorage(),
      sessionStorage: new MemoryStorage(),
      history: createMemoryHistory(),
      randomId: () => 'r',
      now: () => 1_000,
      onStash: (s) => {
        inner = s
      },
    })
    const cs = (app as any)._context.provides[COOKSHARE as any] as CookShare
    ;(inner as unknown as Stash).settleLogin = () => {
      throw new Error('片づけの失敗')
    }
    await cs.session.login(a.email, a.password)
    expect(cs.session.state.user?.id).toBe(a.id)
    expect(cs.takeLoginSettle()).toEqual({ otherUser: false, broken: true })
  })
  // 再レビュー 8 回目の小さい 5（印 3・印 4）
  it('受け取らないまま 2 回ログインしても、どちらの結果も落とさず、1 回で受け取ると空に戻る', async () => {
    const api = createFakeApi()
    const a = api.seedUser()
    const b = api.seedUser()
    let inner: Stash | null = null
    const { app } = createCookShare({
      fetch: api.fetch,
      localStorage: new MemoryStorage(),
      sessionStorage: new MemoryStorage(),
      history: createMemoryHistory(),
      randomId: () => 'r',
      now: () => 1_000,
      onStash: (s) => {
        inner = s
      },
    })
    const cs = (app as any)._context.provides[COOKSHARE as any] as CookShare
    const w = (inner as unknown as Stash).writer()
    w.post.upsert({ userId: a.id, idempotencyKey: 'k1', savedAt: 1_000, form: FORM('A の書きかけ') })
    await cs.session.login(b.email, b.password)
    await cs.session.login(a.email, a.password)
    expect(cs.takeLoginSettle(), '1 回目の「別の人のものを捨てた」が 2 回目で消えない').toEqual({ otherUser: true, broken: false })
    expect(cs.takeLoginSettle()).toEqual({ otherUser: false, broken: false })
  })
  it('loginIf が断ったとき（use が偽）は、人も変わらず、片づけも走らない', async () => {
    const api = createFakeApi()
    const a = api.seedUser()
    const b = api.seedUser()
    let inner: Stash | null = null
    const { app } = createCookShare({
      fetch: api.fetch,
      localStorage: new MemoryStorage(),
      sessionStorage: new MemoryStorage(),
      history: createMemoryHistory(),
      randomId: () => 'r',
      now: () => 1_000,
      onStash: (s) => {
        inner = s
      },
    })
    const cs = (app as any)._context.provides[COOKSHARE as any] as CookShare
    const w = (inner as unknown as Stash).writer()
    await cs.session.login(a.email, a.password)
    cs.takeLoginSettle()
    w.post.upsert({ userId: a.id, idempotencyKey: 'k1', savedAt: 1_000, form: FORM('A の書きかけ') })
    expect(await cs.session.loginIf(b.email, b.password, () => false)).toBeNull()
    expect(cs.session.state.user?.id, '人は変わらない').toBe(a.id)
    expect(w.post.find('k1'), 'A の預かりは残る').not.toBeNull()
    expect(cs.takeLoginSettle()).toEqual({ otherUser: false, broken: false })
  })
  it('画面の依頼書に、人の番号を受け取って預かりを捨てるものはない（いまの人は受付が読む）', () => {
    expect(Object.keys(op).filter((k) => /Discard/.test(k))).toEqual(['postDiscardOthers'])
    expect(op.postDiscardOthers.length, '引数を受け取らない').toBe(0)
  })
})
