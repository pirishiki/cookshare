// ログイン画面へ移るときの預かり（1 件だけ）を、別の画面の預かりで上書きするとき（screen-design-arrange.md 8.2 節の決めたこと 21）。
// 前の預かりを一覧の預かりへ先に移す。移せないとき・読めないときは、黙らずに一言を出す（推奨 C・D）
import { describe, it, expect } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createCookShare } from './createCookShare'
import { COOKSHARE } from './context'
import type { CookShare } from './context'
import { MemoryStorage } from './testing/harness'
import { createFakeApi } from './testing/fakeApi'
import { PENDING_DROPPED, PENDING_NOT_STORED, DRAFT_UNREADABLE } from './draft'

const FORM = (title: string) => ({ title, description: '', minutes: '', servings: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'] })

function make(storage: Storage = new MemoryStorage()) {
  let n = 0
  const { app } = createCookShare({
    fetch: createFakeApi().fetch,
    localStorage: new MemoryStorage(),
    sessionStorage: storage,
    history: createMemoryHistory(),
    randomId: () => `gen-${++n}`,
    now: () => 1_000,
  })
  const cs = (app as any)._context.provides[COOKSHARE as any] as CookShare
  const said = () => cs.flash.state.items.map((i) => i.text)
  return { cs, said }
}

describe('決めたこと 21：別の画面の預かりで上書きするとき', () => {
  it('同じ画面（同じ人・同じ番号札・同じ URL）の書き直し：移さない（一覧は空のまま）', () => {
    const { cs } = make()
    cs.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('一回目') })
    cs.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('二回目') })
    expect(cs.pendingPost.find('k1')).toBeNull()
  })

  it('投稿の預かり（アレンジの親の欄つき）→ 投稿の預かりの一覧へ。印と親の欄も一緒に移す', () => {
    const { cs } = make()
    cs.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('アレンジ'), arrangeOf: 7, parentRecipeId: 7, parentVersion: 3, parentCopy: { ingredients: [], steps: [] }, parentTitle: '親' })
    cs.draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    const p = cs.pendingPost.find('k1') as any
    expect(p.form.title).toBe('アレンジ')
    expect(p.arrangeOf).toBe(7)
    expect(p.parentVersion).toBe(3)
  })

  it('番号札のない投稿の預かり（「新しいレシピとして投稿し直す」の引き継ぎ）→ 新しい番号札で一覧へ', () => {
    const { cs } = make()
    cs.draft.save({ userId: 1, kind: 'new', form: FORM('引き継ぎ') })
    cs.draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect((cs.pendingPost.find('gen-1') as any)?.form.title).toBe('引き継ぎ')
  })

  it('編集の預かり → そのレシピの編集の預かりへ移す', () => {
    const { cs } = make()
    cs.draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集の直しかけ') })
    cs.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k2', form: FORM('投稿') })
    const e = cs.pendingEdit.get(9) as any
    expect(e.form.title).toBe('編集の直しかけ')
    expect(e.version).toBe(2)
  })

  it('そのレシピの編集の預かりがもうある：上書きせず（前の預かりは残る）、「古い書きかけを 1 件、保存できませんでした」を出す', () => {
    const { cs, said } = make()
    cs.pendingEdit.save({ userId: 1, recipeId: 9, version: 1, savedAt: 1, form: FORM('先の預かり') })
    cs.draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('ログインの預かり') })
    cs.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k2', form: FORM('投稿') })
    expect((cs.pendingEdit.get(9) as any).form.title).toBe('先の預かり')
    expect(said()).toContain(PENDING_DROPPED)
  })

  it('投稿の預かりの一覧が上限（5 件）：移すと最も古いものが落ちるので、「古い書きかけを 1 件、保存できませんでした」を出す', () => {
    const { cs, said } = make()
    for (let i = 1; i <= 5; i++) cs.pendingPost.upsert({ userId: 1, idempotencyKey: `p${i}`, savedAt: i, form: FORM(`一覧${i}`) })
    cs.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('移すもの') })
    cs.draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect((cs.pendingPost.find('k1') as any)?.form.title).toBe('移すもの')
    expect(cs.pendingPost.find('p1')).toBeNull()
    expect(said()).toContain(PENDING_DROPPED)
  })

  it('前の預かりの入力が読めない：移せないことを黙らず、「読み取れなかったので、戻せませんでした」を出す', () => {
    const { cs, said } = make()
    cs.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: { こわれている: true } })
    cs.draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect(said()).toContain(DRAFT_UNREADABLE)
  })

  it('移す先（sessionStorage）に書けない：画面を閉じると消えることを伝える（「入力を預かれませんでした…」）', () => {
    const storage = new MemoryStorage()
    const { cs, said } = make(storage)
    cs.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('移すもの') })
    const real = storage.setItem.bind(storage)
    storage.setItem = (k: string, v: string) => {
      if (k === 'cookshare.pendingPost') throw new Error('いっぱい')
      real(k, v)
    }
    cs.draft.save({ userId: 1, kind: 'edit', recipeId: 9, version: 2, form: FORM('編集') })
    expect(said()).toContain(PENDING_NOT_STORED)
  })
})
