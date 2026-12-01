// ログイン画面へ移るときの預かり（1 件だけ）を、別の画面の預かりで上書きするとき（screen-design-arrange.md 8.2 節の決めたこと 21）。
// 前の預かりを一覧の預かりへ先に移す。移せないとき・読めないときは、黙らずに一言を出す（推奨 C・D）
import { describe, it, expect } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createCookShare } from './createCookShare'
import { COOKSHARE } from './context'
import type { CookShare } from './context'
import { MemoryStorage } from './testing/harness'
import { createFakeApi } from './testing/fakeApi'
import { PENDING_DROPPED, PENDING_NOT_STORED, DRAFT_UNREADABLE, DRAFT_MISMATCH } from './draft'
import { readDraftForm } from './recipeForm'
import type { Stash } from './stash'

const FORM = (title: string) => ({ title, description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'] })

/** 印 → 中の受付（createCookShare の onStash で受け取る。stash.ts は書き手を引く口を書き出さない＝2026-12-02、再レビュー 6 回目） */
const inner = new WeakMap<object, Stash>()
const stashInternals = (front: object): Stash => inner.get(front)!
function make(storage: Storage = new MemoryStorage()) {
  let n = 0
  let stash: Stash | null = null
  const { app } = createCookShare({
    fetch: createFakeApi().fetch,
    localStorage: new MemoryStorage(),
    sessionStorage: storage,
    history: createMemoryHistory(),
    randomId: () => `gen-${++n}`,
    now: () => 1_000,
    onStash: (s) => {
      stash = s
    },
  })
  const cs = (app as any)._context.provides[COOKSHARE as any] as CookShare
  inner.set(cs.stash, stash!)
  const said = () => cs.flash.state.items.map((i) => i.text)
  return { cs, said }
}

describe('決めたこと 21：別の画面の預かりで上書きするとき', () => {
  it('同じ画面（同じ人・同じ番号札・同じ URL）の書き直し：移さない（一覧は空のまま）', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('一回目') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('二回目') })
    expect(stashInternals(cs.stash).writer().post.find('k1')).toBeNull()
  })

  it('投稿の預かり（アレンジの親の欄つき）→ 投稿の預かりの一覧へ。印と親の欄も一緒に移す', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('アレンジ'), arrangeOf: 7, parentRecipeId: 7, parentVersion: 3, parentCopy: { ingredients: [], steps: [] }, parentTitle: '親' })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    const p = stashInternals(cs.stash).writer().post.find('k1') as any
    expect(p.form.title).toBe('アレンジ')
    expect(p.arrangeOf).toBe(7)
    expect(p.parentVersion).toBe(3)
  })

  it('リベンジ版の投稿の預かり（revengeOf つき）→ 投稿の預かりの一覧へ。revengeOf も親の欄と同じ組として一緒に移す（置きかえられた預かりが、リベンジ版でなくなって戻らない）', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('リベンジ'), arrangeOf: 7, parentRecipeId: 7, parentVersion: 3, parentCopy: { ingredients: [], steps: [] }, parentTitle: '親', revengeOf: 12 })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    const p = stashInternals(cs.stash).writer().post.find('k1') as any
    expect(p.form.title).toBe('リベンジ')
    expect(p.parentRecipeId).toBe(7)
    expect(p.revengeOf, 'revengeOf が一緒に移る').toBe(12)
  })

  it('自分で外した記録の番号（revengeDropped）つきの預かり → 一覧へ。番号もそのまま移る（変異 B：keepDisplaced の移し替えから漏れない。移した先でも預かりの中身は変えない）', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('外した'), arrangeOf: 7, parentRecipeId: 7, parentVersion: 3, parentCopy: { ingredients: [], steps: [] }, parentTitle: '親', revengeDropped: 12 })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    const p = stashInternals(cs.stash).writer().post.find('k1') as any
    expect(p.form.title).toBe('外した')
    expect(p.revengeDropped, 'revengeDropped が一緒に移る').toBe(12)
    expect('revengeOf' in p, '外した記録は revengeOf ではない').toBe(false)
  })

  it('revengeDropped のない預かりを移したあとの一覧の預かりにも、revengeDropped は付かない（対）', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('アレンジ'), arrangeOf: 7, parentRecipeId: 7, parentVersion: 3, parentCopy: { ingredients: [], steps: [] }, parentTitle: '親' })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect('revengeDropped' in (stashInternals(cs.stash).writer().post.find('k1') as any)).toBe(false)
  })

  it('revengeOf のない投稿の預かりを移したあとの一覧の預かりにも、revengeOf は付かない（対）', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('アレンジ'), arrangeOf: 7, parentRecipeId: 7, parentVersion: 3, parentCopy: { ingredients: [], steps: [] }, parentTitle: '親' })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect('revengeOf' in (stashInternals(cs.stash).writer().post.find('k1') as any)).toBe(false)
  })

  it('番号札のない投稿の預かり（「新しいレシピとして投稿し直す」の引き継ぎ）→ 新しい番号札で一覧へ', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', form: FORM('引き継ぎ') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect((stashInternals(cs.stash).writer().post.find('gen-1') as any)?.form.title).toBe('引き継ぎ')
  })

  it('編集の預かり → そのレシピの編集の預かりへ移す', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集の直しかけ') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k2', form: FORM('投稿') })
    const e = stashInternals(cs.stash).writer().edit.get(9) as any
    expect(e.form.title).toBe('編集の直しかけ')
    expect(e.version).toBe(2)
  })

  it('そのレシピの編集の預かりがもうある：上書きせず（前の預かりは残る）、「古い書きかけを 1 件、保存できませんでした」を出す', () => {
    const { cs, said } = make()
    stashInternals(cs.stash).writer().edit.save({ userId: 1, recipeId: 9, version: 1, savedAt: 1, form: FORM('先の預かり') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('ログインの預かり') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k2', form: FORM('投稿') })
    expect((stashInternals(cs.stash).writer().edit.get(9) as any).form.title).toBe('先の預かり')
    expect(said()).toContain(PENDING_DROPPED)
  })

  it('投稿の預かりの一覧が上限（5 件）：移すと最も古いものが落ちるので、「古い書きかけを 1 件、保存できませんでした」を出す', () => {
    const { cs, said } = make()
    for (let i = 1; i <= 5; i++) stashInternals(cs.stash).writer().post.upsert({ userId: 1, idempotencyKey: `p${i}`, savedAt: i, form: FORM(`一覧${i}`) })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('移すもの') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect((stashInternals(cs.stash).writer().post.find('k1') as any)?.form.title).toBe('移すもの')
    expect(stashInternals(cs.stash).writer().post.find('p1')).toBeNull()
    expect(said()).toContain(PENDING_DROPPED)
  })

  it('前の預かりの入力が読めない：移せないことを黙らず、「読み取れなかったので、戻せませんでした」を出す', () => {
    const { cs, said } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: { こわれている: true } })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect(said()).toContain(DRAFT_UNREADABLE)
  })

  // 必須 1：一言は、このあとすぐのログイン画面への移動（goLogin）のあとにも残る（移った先で読める）
  it.each<[string, (cs: CookShare) => void, string]>([
    [
      '前の預かりが読めない',
      (cs) => stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: { こわれている: true } }),
      DRAFT_UNREADABLE,
    ],
    [
      '編集の預かりがもうある（移せない）',
      (cs) => {
        stashInternals(cs.stash).writer().edit.save({ userId: 1, recipeId: 9, version: 1, savedAt: 1, form: FORM('先の預かり') })
        stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('ログインの預かり') })
      },
      PENDING_DROPPED,
    ],
  ])('%s：上書きしてからログイン画面へ移っても、一言が残る', async (_n, before, text) => {
    const { cs, said } = make()
    before(cs)
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k9', form: FORM('別の画面') })
    expect(said()).toContain(text)
    await cs.goLogin()
    expect(cs.router.currentRoute.value.path).toBe('/login')
    expect(said()).toContain(text)
  })

  it('書けない（入力を預かれませんでした）：ログイン画面へ移っても、一言が残る', async () => {
    const storage = new MemoryStorage()
    const { cs, said } = make(storage)
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('移すもの') })
    const real = storage.setItem.bind(storage)
    storage.setItem = (k: string, v: string) => {
      if (k === 'cookshare.pendingPost') throw new Error('いっぱい')
      real(k, v)
    }
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    await cs.goLogin()
    expect(said()).toContain(PENDING_NOT_STORED)
  })

  // 3 回目の再レビューの必須 2：知らせの上限（3 件）で、入力を失った知らせが定型の注意に負けて捨てられない
  it('赤の知らせが 2 件出ている画面で札が切れる：「古い書きかけを 1 件、保存できませんでした」が、ログイン画面の「もう一度ログインしてください」と並んで残る', async () => {
    const { cs, said } = make()
    cs.flash.show('赤の知らせ 1', 'error')
    cs.flash.show('赤の知らせ 2', 'error')
    stashInternals(cs.stash).writer().edit.save({ userId: 1, recipeId: 9, version: 1, savedAt: 1, form: FORM('先の預かり') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('ログインの預かり') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k9', form: FORM('別の画面') })
    await cs.goLogin()
    expect(said()).toContain(PENDING_DROPPED)
    expect(said()).toContain('もう一度ログインしてください')
  })

  it('入力を失った・預かれなかった知らせ（4 種類）は、ほかの知らせがいくつ出ても、上限で捨てない', () => {
    const { cs, said } = make()
    for (const t of [PENDING_DROPPED, DRAFT_UNREADABLE, PENDING_NOT_STORED, DRAFT_MISMATCH]) cs.flash.show(t, 'notice')
    for (let i = 0; i < 5; i++) cs.flash.show(`ほかの知らせ ${i}`, i % 2 ? 'error' : 'notice', { navigating: true })
    for (const t of [PENDING_DROPPED, DRAFT_UNREADABLE, PENDING_NOT_STORED, DRAFT_MISMATCH]) expect(said()).toContain(t)
  })

  // 好み 4：投稿し直しの道は、移った先の 1 回だけ残す（ログインの道は 2 回）
  it('残す回数を渡せる：navs 1 なら、移った先には出て、もう 1 回移ると消える', async () => {
    const { cs, said } = make()
    stashInternals(cs.stash).writer().edit.save({ userId: 1, recipeId: 9, version: 1, savedAt: 1, form: FORM('先の預かり') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('ログインの預かり') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', form: FORM('投稿し直し') }, { navs: 1 })
    await cs.router.replace('/register')
    expect(said()).toContain(PENDING_DROPPED)
    await cs.router.replace('/')
    expect(said()).not.toContain(PENDING_DROPPED)
  })

  // 推奨 3
  it('別の人の預かりを移す：持ち主（userId）のまま移すので、いまの人の預かりとしては戻らない', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 2, kind: 'new', idempotencyKey: 'k1', form: FORM('前の人の入力') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k2', form: FORM('いまの人の入力') })
    expect((stashInternals(cs.stash).writer().post.find('k1') as any).userId).toBe(2)
    expect(stashInternals(cs.stash).writer().post.newestFor(1, readDraftForm)).toBeNull()
    expect((stashInternals(cs.stash).writer().post.newestFor(2, readDraftForm) as any).form.title).toBe('前の人の入力')
  })

  it('同じ番号札でも別の画面（URL の親がちがう）なら移す。印（arrangeOf）は前の預かりのまま', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('アレンジの入力'), arrangeOf: 7 })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('ふつうの投稿') })
    expect((stashInternals(cs.stash).writer().post.find('k1') as any).arrangeOf).toBe(7)
    expect((stashInternals(cs.stash).writer().post.find('k1') as any).form.title).toBe('アレンジの入力')
  })

  it('同じ番号札の預かりがもう一覧にある：預けた時刻（期限の始まり）を引き継ぐ（新しい時刻にして期限を延ばさない）', () => {
    const { cs } = make()
    stashInternals(cs.stash).writer().post.upsert({ userId: 1, idempotencyKey: 'k1', savedAt: 5, form: FORM('前に預けた') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('ログインの預かり') })
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    const p = stashInternals(cs.stash).writer().post.find('k1') as any
    expect(p.savedAt).toBe(5)
    expect(p.form.title).toBe('ログインの預かり')
  })

  it('移す先（sessionStorage）に書けない：画面を閉じると消えることを伝える（「入力を預かれませんでした…」）', () => {
    const storage = new MemoryStorage()
    const { cs, said } = make(storage)
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('移すもの') })
    const real = storage.setItem.bind(storage)
    storage.setItem = (k: string, v: string) => {
      if (k === 'cookshare.pendingPost') throw new Error('いっぱい')
      real(k, v)
    }
    stashInternals(cs.stash).writer().draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect(said()).toContain(PENDING_NOT_STORED)
  })
})
