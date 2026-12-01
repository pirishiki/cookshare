// 預かりの受付（stash.ts）の書き手の守りの全マスの表（2026-12-01、4-1 の C-F6 の再レビュー 1 回目の必須・ユーザー決定 A「置き場で守る」）。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」。状態を持つ：はい。
// 軸：置き場 4（draft・投稿・編集・作ってみた）× 操作 2（書く・外す）× 書き手 A 2（画面にいる・離れた）×
//   A が最後に書いたあとに、別の書き手 B がしたこと 7（何もしない・読んだだけ・別の中身を書いた・同じ中身をそのまま書いた・別の中身に変えてから
//   元に戻した〔ABA〕・外した・外してから同じ中身を書いた）＝ 112 マス。除く行はない。表 2〜9 は下（読んでいない枠・受付の外の変化・読んだだけの A・前からある中身・同じ受付の中の外の変化・離れた画面 2 つ・作ってみたの複数の部分・移し先）。
// 出来事の並びは 1 つ（A が書く →〔A が離れる〕→ B がする → A が書く・外す）。
// 期待（設計書から別に書く）：画面にいる A はいつも書ける。離れた A は、A が最後に読んだ・書いたあと、ほかの書き手が枠の中身を一度も変えていないときだけ書ける
// （何もしない・読んだだけ・同じ中身をそのまま書いただけは書ける。別の中身・ABA・外したは書かない＝新しい画面の直し・後始末を、古い画面が上書きしない。
// 2026-12-01、C-F6 の再レビュー 4 回目の推奨 3・ユーザー決定 A：中身が変わった回数〔世代〕で比べる。中身が同じに戻った並びも、ほかの書き手が変えた。
// 再レビュー 5 回目の推奨 4・ユーザー決定：中身が変わらない書きこみは世代を進めない＝編集の画面が開いたときに同じ中身を書き戻すだけで、古い画面の成功の後始末が止まった）。
// 表 2（下）：A が枠を一度も読んでも書いてもいない並び（A は「空」を知っていたとみなす）。
// 画面の通しの表は src/left-hidden-matrix.test.ts の表 2
import { describe, expect, it } from 'vitest'
import { createStash, type StashWriter } from './stash'
import type { Flash } from './flash'
import type { RecipeForm } from './validate'
import { PENDING_DROPPED } from './draft'

/** メモリだけの Storage（書けない場合は使わない） */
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
// 画面の入力の形（recipeForm.ts の readDraftForm が読める形。欄の名前を変えると、keepDisplaced が「読めない」で移さず、移す側のテストが偽の合格になる）
const FORM = (title: string): RecipeForm => ({ title, description: '', ingredients: [{ name: '卵', amount: '2 個' }], steps: ['焼く'], minutes: '', servings: '' }) as unknown as RecipeForm

type Area = 'draft' | 'post' | 'edit' | 'cook'
type Other = 'none' | 'read' | 'wroteOther' | 'wroteSame' | 'aba' | 'removed' | 'removeThenSame'
type Op = 'write' | 'remove'
const OTHERS: Other[] = ['none', 'read', 'wroteOther', 'wroteSame', 'aba', 'removed', 'removeThenSame']
const AREAS: Area[] = ['draft', 'post', 'edit', 'cook']
const cells = AREAS.flatMap((area) => (['write', 'remove'] as const).flatMap((op) => [false, true].flatMap((left) => OTHERS.map((other) => ({ area, op: op as Op, left, other })))))

/** 置き場ごとの、書く・外す・読む・いまの題（枠の中身を見分ける） */
function ops(area: Area) {
  const U = 1
  const R = 7
  const K = 'k1'
  return {
    write: (w: StashWriter, title: string) => {
      if (area === 'draft') w.draft.save({ userId: U, kind: 'edit', recipeId: R, version: 1, form: FORM(title) })
      else if (area === 'post') w.post.upsert({ userId: U, idempotencyKey: K, savedAt: 1, form: FORM(title) })
      else if (area === 'edit') w.edit.save({ userId: U, recipeId: R, version: 1, savedAt: 1, form: FORM(title) })
      else w.cook.put(U, R, { cook: { key: K, result: 'fail', reasons: [], note: title, sent: true } }, 1)
    },
    remove: (w: StashWriter) => {
      if (area === 'draft') w.draft.clear()
      else if (area === 'post') w.post.remove(K)
      else if (area === 'edit') w.edit.remove(R)
      else w.cook.dropPendingCook(U, R, K, 1)
    },
    read: (w: StashWriter) => {
      if (area === 'draft') w.draft.peek()
      else if (area === 'post') w.post.find(K)
      else if (area === 'edit') w.edit.get(R)
      else w.cook.get(U, R)
    },
    /** 枠のいまの題（ないなら null） */
    title: (w: StashWriter): string | null => {
      if (area === 'draft') return ((w.draft.peek()?.form as RecipeForm | undefined)?.title as string | undefined) ?? null
      if (area === 'post') return ((w.post.find(K)?.form as RecipeForm | undefined)?.title as string | undefined) ?? null
      if (area === 'edit') return ((w.edit.get(R) as { form?: RecipeForm } | null)?.form?.title as string | undefined) ?? null
      return w.cook.get(U, R)?.cook?.note ?? null
    },
  }
}

describe('受付の書き手の守り', () => {
  it('マスは 4 × 2 × 2 × 7 ＝ 112（ちょうど）', () => expect(cells).toHaveLength(112))
  it.each(cells.map((c) => [`${c.area}・${c.op}・${c.left ? '離れた' : '画面にいる'}・ほかの書き手 ${c.other}`, c] as const))('%s', (_n, c) => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    const o = ops(c.area)
    o.write(a, 'A の中身')
    if (c.left) a.leave()
    if (c.other === 'read') o.read(b)
    else if (c.other === 'wroteOther') o.write(b, 'B の直し')
    else if (c.other === 'wroteSame') o.write(b, 'A の中身')
    else if (c.other === 'aba') {
      o.write(b, 'B の直し')
      o.write(b, 'A の中身')
    }
    else if (c.other === 'removed') o.remove(b)
    else if (c.other === 'removeThenSame') {
      // 外してから同じ中身を書く（X→空→X。中身は 2 回変わる＝2026-12-02、再レビュー 6 回目の m12）
      o.remove(b)
      o.write(b, 'A の中身')
    }
    const before = o.title(b)
    if (c.op === 'write') o.write(a, 'A の後始末')
    else o.remove(a)
    // 画面にいればいつも書ける。離れていれば、A が最後に書いたあと、ほかの書き手が枠を書いていないときだけ（同じ中身の書き戻しも「書いた」）
    const allowed = !c.left || c.other === 'none' || c.other === 'read' || c.other === 'wroteSame'
    const after = o.title(b)
    if (!allowed) expect(after, '新しい画面の直し・後始末を上書きしない').toBe(before)
    else expect(after, 'A の後始末が効く').toBe(c.op === 'write' ? 'A の後始末' : null)
  })
  it('離れたあとに続けて書く・外す：自分が書いた中身なので続けて効く（書いた中身を覚える）', () => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const o = ops('post')
    o.write(a, '1')
    a.leave()
    o.write(a, '2')
    expect(o.title(a)).toBe('2')
    o.remove(a)
    expect(o.title(a)).toBe(null)
  })
  it('離れたあとに読んでも、読んだ中身を自分のものにしない（新しい画面の直しを上書きできるようにしない）', () => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    const o = ops('edit')
    o.write(a, 'A')
    a.leave()
    o.write(b, 'B')
    o.read(a)
    o.write(a, 'A2')
    expect(o.title(b)).toBe('B')
  })
  it('投稿の預かりの上限（5 件）を超えて古い書きかけを押し出したら、受付が一言を出す（呼ぶ側ごとに書かない。再レビュー 2 回目の F6-a）', () => {
    const shown: string[] = []
    const f = { show: (t: string) => void shown.push(t), hide: () => undefined } as unknown as Flash
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => f, userId: () => 1 })
    const a = stash.writer()
    for (let i = 1; i <= 5; i++) a.post.upsert({ userId: 1, idempotencyKey: `k${i}`, savedAt: i, form: FORM(`${i}`) })
    expect(shown, '対：5 件までは押し出さない').toEqual([])
    const r = a.post.upsert({ userId: 1, idempotencyKey: 'k6', savedAt: 6, form: FORM('6') })
    expect(r.dropped).toBe(1)
    expect(shown).toEqual([PENDING_DROPPED])
  })
  it('離れた画面の draft.save が前の draft を投稿の枠へ移すとき（keepDisplaced）、新しい画面が直したその枠を上書きしない（再レビュー 2 回目の F6-c）', () => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    a.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('A の投稿の書きかけ') })
    a.leave()
    b.post.upsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('B の直し') })
    // A の draft はまだ A が書いたまま（守りは通る）。別の画面の draft で上書きすると、前の draft を k1 の枠へ移そうとする
    a.draft.save({ userId: 1, kind: 'edit', recipeId: 7, version: 1, form: FORM('A の編集') })
    expect((b.post.find('k1')?.form as RecipeForm | undefined)?.title).toBe('B の直し')
  })
  it('離れた画面の draft.save が前の draft を編集の枠へ移すとき、新しい画面が保存して外したその枠に、古い書きかけを戻さない（再レビュー 3 回目の推奨 3）', () => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    a.draft.save({ userId: 1, kind: 'edit', recipeId: 7, version: 1, form: FORM('A の古い編集') })
    // A は編集の枠に自分の預かりを書いていた（送っている間に隠れた、など）
    a.edit.save({ userId: 1, recipeId: 7, version: 1, savedAt: 1, form: FORM('A の古い編集') })
    a.leave()
    // 新しい画面 B がその預かりを戻して直し、保存に成功して外した（枠は空。A の知っている中身とちがう）
    b.edit.save({ userId: 1, recipeId: 7, version: 1, savedAt: 1, form: FORM('B の直し') })
    b.edit.remove(7)
    // A の draft はまだ A が書いたまま。別の画面の draft で上書きすると、前の draft（編集 7）を編集の枠へ移そうとする
    a.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k9', form: FORM('A の投稿') })
    expect(b.edit.get(7), '保存済みの編集に、古い書きかけを戻さない').toBeNull()
  })
  // 2026-12-01、C-F6 の再レビュー 4 回目の推奨 3（R-3）：A が編集・投稿の枠を一度も読んでいない（「空」を知っていたとみなす）並び。
  // 新しい画面 B が書いてから保存して外すと、枠は空に戻るが、B が書いたので、A の移し（keepDisplaced）は古い書きかけを戻さない
  it.each(['edit', 'post'] as const)('R-3：A が %s の枠を読まないまま離れ、B が書いて外したあと、A の draft.save は古い書きかけを戻さない', (area) => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    if (area === 'edit') a.draft.save({ userId: 1, kind: 'edit', recipeId: 7, version: 1, form: FORM('A の古い編集') })
    else a.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('A の古い投稿') })
    a.leave()
    if (area === 'edit') {
      b.edit.save({ userId: 1, recipeId: 7, version: 1, savedAt: 1, form: FORM('B の直し') })
      b.edit.remove(7)
    } else {
      b.post.upsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('B の直し') })
      b.post.remove('k1')
    }
    a.draft.save({ userId: 1, kind: area === 'edit' ? 'new' : 'edit', ...(area === 'edit' ? { idempotencyKey: 'k9' } : { recipeId: 8, version: 1 }), form: FORM('A の次') } as never)
    if (area === 'edit') expect(b.edit.get(7), '保存済みの編集に、古い書きかけを戻さない').toBeNull()
    else expect(b.post.find('k1'), '送り終えた投稿に、古い書きかけを戻さない').toBeNull()
  })
  // 2026-12-01、C-F6 の再レビュー 4 回目の小さい S-1：守りで移せなかった古い書きかけは、そのあとの draft の上書きで消える。黙って消さず、一言を出す
  it.each(['edit', 'post'] as const)('S-1：離れた画面が %s の枠へ移せなかったとき（新しい画面が直していた）、「保存できませんでした」を出す', (area) => {
    const shown: string[] = []
    const f = { show: (t: string) => void shown.push(t), hide: () => undefined } as unknown as Flash
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => f, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    if (area === 'edit') a.draft.save({ userId: 1, kind: 'edit', recipeId: 7, version: 1, form: FORM('A の古い編集') })
    else a.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('A の古い投稿') })
    a.leave()
    if (area === 'edit') b.edit.save({ userId: 1, recipeId: 7, version: 1, savedAt: 1, form: FORM('B の直し') })
    else b.post.upsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('B の直し') })
    expect(shown, '対：移す前は何も出さない').toEqual([])
    a.draft.save({ userId: 1, kind: area === 'edit' ? 'new' : 'edit', ...(area === 'edit' ? { idempotencyKey: 'k9' } : { recipeId: 8, version: 1 }), form: FORM('A の次') } as never)
    expect(shown).toEqual([PENDING_DROPPED])
  })
  // S-2：移したあと「書いた」を覚える（wrotePost・wroteEdit）。覚えないと、離れた画面がそのあと自分の移した預かりを後始末できない
  it.each(['edit', 'post'] as const)('S-2：離れた画面が %s の枠へ移したあと、自分の移した預かりを続けて外せる（移したことを覚える）', (area) => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    if (area === 'edit') a.draft.save({ userId: 1, kind: 'edit', recipeId: 7, version: 1, form: FORM('A の古い編集') })
    else a.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('A の古い投稿') })
    a.leave()
    a.draft.save({ userId: 1, kind: area === 'edit' ? 'new' : 'edit', ...(area === 'edit' ? { idempotencyKey: 'k9' } : { recipeId: 8, version: 1 }), form: FORM('A の次') } as never)
    if (area === 'edit') {
      expect(a.edit.get(7), '対：移せた').not.toBeNull()
      a.edit.remove(7)
      expect(a.edit.get(7)).toBeNull()
    } else {
      expect(a.post.find('k1'), '対：移せた').not.toBeNull()
      a.post.remove('k1')
      expect(a.post.find('k1')).toBeNull()
    }
  })
  // 表 3（2026-12-01、再レビュー 5 回目の推奨 3＝型「偽の合格」：守りの「中身も比べる」半分を外しても、表 1・表 2 は全部通った。
  // B の書きこみが全部この受付を通り、世代も一緒に進むため）：受付を通らずに中身だけが変わる × A が知っていた形 2（書いた・読んだ）×
  // 操作 2 × 置き場 4 ＝ 16 マス。除く行はない。受付を通らない変わり方は、同じ置き場（sessionStorage）を持つ別の受付から書いて作る
  // （この受付の世代は進まない＝上限の押し出し・期限切れの片づけと同じ形）。期待：離れた A は何もしない
  const outsideCells = AREAS.flatMap((area) => (['write', 'remove'] as const).flatMap((op) => (['wrote', 'read'] as const).map((knew) => ({ area, op, knew }))))
  it('表 3 のマスは 4 × 2 × 2 ＝ 16（ちょうど）', () => expect(outsideCells).toHaveLength(16))
  it.each(outsideCells.map((c) => [`表 3：${c.area}・${c.op}・A は ${c.knew}・受付を通らずに中身が変わった`, c] as const))('%s', (_n, c) => {
    const storage = memoryStorage()
    const stash = createStash({ sessionStorage: storage, randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const o = ops(c.area)
    if (c.knew === 'wrote') o.write(a, 'A の中身')
    else {
      // 別の受付が書いた中身を、A が画面にいる間に読んで知る
      o.write(createStash({ sessionStorage: storage, randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 }).writer(), 'A が読んだ中身')
      o.read(a)
    }
    a.leave()
    const outside = createStash({ sessionStorage: storage, randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 }).writer()
    o.write(outside, '受付の外の変化')
    const before = o.title(outside)
    expect(before, '前提：中身は変わった').toBe('受付の外の変化')
    if (c.op === 'write') o.write(a, 'A の後始末')
    else o.remove(a)
    expect(o.title(outside), '受付を通らない変化も、離れた A は上書きしない').toBe(before)
  })
  // 表 2：A が枠を一度も読んでも書いてもいない × 離れた × ほかの書き手 B がしたこと 4 × 操作 2（書く・外す）× 置き場 4 ＝ 32 マス。除く行はない
  const NEVER_OTHERS = ['none', 'read', 'wroteOther', 'wroteThenRemoved'] as const
  const neverCells = AREAS.flatMap((area) => (['write', 'remove'] as const).flatMap((op) => NEVER_OTHERS.map((other) => ({ area, op, other }))))
  it('表 2 のマスは 4 × 2 × 4 ＝ 32（ちょうど）', () => expect(neverCells).toHaveLength(32))
  it.each(neverCells.map((c) => [`表 2：${c.area}・${c.op}・A は触れていない・離れた・B ${c.other}`, c] as const))('%s', (_n, c) => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    const o = ops(c.area)
    a.leave()
    if (c.other === 'read') o.read(b)
    else if (c.other === 'wroteOther') o.write(b, 'B の直し')
    else if (c.other === 'wroteThenRemoved') {
      o.write(b, 'B の直し')
      o.remove(b)
    }
    const before = o.title(b)
    if (c.op === 'write') o.write(a, 'A の後始末')
    else o.remove(a)
    // 空の枠を誰も書いていなければ、A は書ける（空に書いても誰の入力も消さない）。B が一度でも書いたら、空に戻っていても書かない
    const allowed = c.other === 'none' || c.other === 'read'
    const after = o.title(b)
    if (!allowed) expect(after, '新しい画面の直し・後始末を上書きしない').toBe(before)
    else expect(after, 'A の後始末が効く').toBe(c.op === 'write' ? 'A の後始末' : null)
  })
  it('対：画面にいる書き手の draft.save は、前の draft を編集の枠へ移す', () => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    a.draft.save({ userId: 1, kind: 'edit', recipeId: 7, version: 1, form: FORM('A の古い編集') })
    a.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k9', form: FORM('A の投稿') })
    expect(((a.edit.get(7) as { form?: RecipeForm } | null)?.form?.title as string | undefined) ?? null).toBe('A の古い編集')
  })
  it('対：画面にいる書き手の draft.save は、前の draft を投稿の枠へ移す', () => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    a.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('A の投稿の書きかけ') })
    a.draft.save({ userId: 1, kind: 'edit', recipeId: 7, version: 1, form: FORM('A の編集') })
    expect((a.post.find('k1')?.form as RecipeForm | undefined)?.title).toBe('A の投稿の書きかけ')
  })
  it('送っている間の旗（メモリの印）は守りの外：離れた画面でも必ず下ろせる', () => {
    const stash = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => flash, userId: () => 1 })
    const a = stash.writer()
    const b = stash.writer()
    a.cook.setSending(1, 7, true)
    a.leave()
    b.cook.put(1, 7, { cook: { key: 'x', result: 'good', reasons: [], note: '', sent: true } }, 1)
    a.cook.setSending(1, 7, false)
    expect(b.cook.isSending(1, 7)).toBe(false)
  })
})

// 2026-12-02、再レビュー 6 回目の「表にないマス」（m1・m2・m3・m5・m6・m7）。決まりの本体は screen-design.md の 2.4 節。状態を持つ：はい
describe('受付の書き手の守り（足した表 4〜10）', () => {
  const make = (storage: Storage = memoryStorage(), who: () => number | null = () => 1) =>
    createStash({ sessionStorage: storage, randomId: () => 'r', now: () => 1, flash: () => flash, userId: who })
  type B = 'none' | 'wroteOther' | 'wroteSame' | 'aba' | 'removed' | 'removeThenSame'
  const doB = (o: ReturnType<typeof ops>, b: StashWriter, ev: B, same: string) => {
    if (ev === 'wroteOther') o.write(b, 'B の直し')
    else if (ev === 'wroteSame') o.write(b, same)
    else if (ev === 'aba') {
      o.write(b, 'B の直し')
      o.write(b, same)
    } else if (ev === 'removed') o.remove(b)
    else if (ev === 'removeThenSame') {
      o.remove(b)
      o.write(b, same)
    }
  }
  const expectAfter = (o: ReturnType<typeof ops>, b: StashWriter, op: Op, allowed: boolean, before: string | null) => {
    if (allowed) expect(o.title(b), 'A の後始末が効く').toBe(op === 'write' ? 'A の後始末' : null)
    else expect(o.title(b), '新しい画面の直し・後始末を上書きしない').toBe(before)
  }

  // 表 4（m1）：A は画面にいる間に読んだだけ（書いていない）× B 6 × 操作 2 × 置き場 4 ＝ 48。期待：中身を変えていない（なし・同じ中身をそのまま）だけ効く
  const B6: B[] = ['none', 'wroteOther', 'wroteSame', 'aba', 'removed', 'removeThenSame']
  const t4 = AREAS.flatMap((area) => (['write', 'remove'] as const).flatMap((op) => B6.map((ev) => ({ area, op, ev }))))
  it('表 4 のマスは 4 × 2 × 6 ＝ 48（ちょうど）', () => expect(t4).toHaveLength(48))
  it.each(t4.map((c) => [`表 4：${c.area}・${c.op}・A は読んだだけ・B ${c.ev}`, c] as const))('%s', (_n, c) => {
    const s = make()
    const b = s.writer()
    const a = s.writer()
    const o = ops(c.area)
    o.write(b, 'B0 の中身')
    o.read(a)
    a.leave()
    doB(o, b, c.ev, 'B0 の中身')
    const before = o.title(b)
    if (c.op === 'write') o.write(a, 'A の後始末')
    else o.remove(a)
    expectAfter(o, b, c.op, c.ev === 'none' || c.ev === 'wroteSame', before)
  })

  // 表 5（m2）：枠に前から中身がある（前のページ読み込みの預かり。A は触れていない＝「空」を知っていた）× B 4 × 操作 2 × 置き場 4 ＝ 32。
  // 期待：A は何もしない（知らない中身を上書き・外ししない。B が外して空にしても、B が中身を変えたので止まる）
  const B4: B[] = ['none', 'wroteSame', 'wroteOther', 'removed']
  const t5 = AREAS.flatMap((area) => (['write', 'remove'] as const).flatMap((op) => B4.map((ev) => ({ area, op, ev }))))
  it('表 5 のマスは 4 × 2 × 4 ＝ 32（ちょうど）', () => expect(t5).toHaveLength(32))
  it.each(t5.map((c) => [`表 5：${c.area}・${c.op}・前から中身がある・A は触れていない・B ${c.ev}`, c] as const))('%s', (_n, c) => {
    const storage = memoryStorage()
    const o = ops(c.area)
    o.write(make(storage).writer(), '前の読み込みの中身')
    const s = make(storage)
    const a = s.writer()
    const b = s.writer()
    a.leave()
    doB(o, b, c.ev, '前の読み込みの中身')
    const before = o.title(b)
    if (c.op === 'write') o.write(a, 'A の後始末')
    else o.remove(a)
    expectAfter(o, b, c.op, false, before)
  })

  // 表 6（m3）：受付を通らずに中身が変わったあと、同じ受付の別の書き手 B が書く（この受付の lastFp は古いまま）× A の知っていた形 2 × B 3 × 操作 2 × 置き場 4 ＝ 48。
  // 期待：どれも止まる（何もしない＝中身が A の知っているものでない。別の中身＝B の直し。A と同じ中身＝X→〔外〕Y→〔B〕X で、表 1 の ABA と同じ並び。
  // 2026-12-02、再レビュー 7 回目の直し：前は「A と同じ中身なら効く」としていたが、受付が古い中身を覚えたままだったことを写した期待で、
  // B が書く前にたまたま枠を読む置き場〔draft〕だけ止まっていた。受付が口を呼ぶ前にも見直すようにし、ABA の決まりに揃えた）
  const B3 = ['none', 'sameAsA', 'other'] as const
  const t6 = AREAS.flatMap((area) => (['write', 'remove'] as const).flatMap((op) => (['wrote', 'read'] as const).flatMap((knew) => B3.map((ev) => ({ area, op, knew, ev })))))
  it('表 6 のマスは 4 × 2 × 2 × 3 ＝ 48（ちょうど）', () => expect(t6).toHaveLength(48))
  it.each(t6.map((c) => [`表 6：${c.area}・${c.op}・A は ${c.knew}・外の変化のあと B ${c.ev}`, c] as const))('%s', (_n, c) => {
    const storage = memoryStorage()
    const s = make(storage)
    const a = s.writer()
    const b = s.writer()
    const o = ops(c.area)
    if (c.knew === 'wrote') o.write(a, 'A の中身')
    else {
      o.write(b, 'A の中身')
      o.read(a)
    }
    a.leave()
    o.write(make(storage).writer(), '受付の外の変化')
    if (c.ev === 'sameAsA') o.write(b, 'A の中身')
    else if (c.ev === 'other') o.write(b, 'B の直し')
    const before = o.title(b)
    if (c.op === 'write') o.write(a, 'A の後始末')
    else o.remove(a)
    expectAfter(o, b, c.op, false, before)
  })

  // 表 7（m5）：離れた画面が 2 つ（A1 が書いた中身を A2 が読んでいた）。A1 が先に後始末をしたあと、A2 が後始末する × A1 の操作 2 × A2 の操作 2 × 置き場 4 ＝ 16。
  // 期待：A2 は何もしない（A1 が中身を変えた＝ほかの画面が変えた。A1 の外すを A2 の書く後始末が戻さない）
  const t7 = AREAS.flatMap((area) => (['write', 'remove'] as const).flatMap((op1) => (['write', 'remove'] as const).map((op2) => ({ area, op1, op2 }))))
  it('表 7 のマスは 4 × 2 × 2 ＝ 16（ちょうど）', () => expect(t7).toHaveLength(16))
  it.each(t7.map((c) => [`表 7：${c.area}・A1 ${c.op1}・A2 ${c.op2}`, c] as const))('%s', (_n, c) => {
    const s = make()
    const a1 = s.writer()
    const a2 = s.writer()
    const o = ops(c.area)
    o.write(a1, 'A の中身')
    o.read(a2)
    a1.leave()
    a2.leave()
    if (c.op1 === 'write') o.write(a1, 'A1 の後始末')
    else o.remove(a1)
    const before = o.title(s.writer())
    expect(before, '前提：A1 の後始末は効いた').toBe(c.op1 === 'write' ? 'A1 の後始末' : null)
    if (c.op2 === 'write') o.write(a2, 'A2 の後始末')
    else o.remove(a2)
    expect(o.title(s.writer()), 'A2 は A1 の後始末を上書きしない').toBe(before)
  })

  // 表 8（m6）：作ってみたの複数の部分を一度に書く（記録とコツ）。B が片方だけ変えた × 変えた部分 3（なし・記録・コツ）＝ 3。
  // 期待：1 つでもちがえば何も書かない（なしのときだけ両方書く）
  it.each(['none', 'cook', 'tip'] as const)('表 8：記録とコツを一度に書く・B が変えた部分 %s', (changed) => {
    const s = make()
    const a = s.writer()
    const b = s.writer()
    const cook = (note: string) => ({ key: 'k', result: 'fail' as const, reasons: [], note, sent: true })
    a.cook.put(1, 7, { cook: cook('A の記録'), tip: { cookId: 5, body: 'A のコツ' } }, 1)
    a.leave()
    if (changed === 'cook') b.cook.put(1, 7, { cook: cook('B の記録') }, 1)
    if (changed === 'tip') b.cook.put(1, 7, { tip: { cookId: 5, body: 'B のコツ' } }, 1)
    a.cook.put(1, 7, { cook: cook('A の後始末'), tip: { cookId: 5, body: 'A の後始末のコツ' } }, 1)
    const e = b.cook.get(1, 7)
    if (changed === 'none') {
      expect(e?.cook?.note).toBe('A の後始末')
      expect(e?.tips?.[5]).toBe('A の後始末のコツ')
    } else {
      expect(e?.cook?.note, '記録は書きかえない').toBe(changed === 'cook' ? 'B の記録' : 'A の記録')
      expect(e?.tips?.[5], 'コツも書きかえない').toBe(changed === 'tip' ? 'B のコツ' : 'A のコツ')
    }
  })

  // 表 10（2026-12-02、再レビュー 7 回目の必須 1・★1・★2・★4）：受付の中の、書き手の書く・外す口を通らない変化（ログインの片づけ＝別の人の預かりを捨てる・
  // 投稿の上限の押し出し）のあと、同じ中身が書き直される。前は、捨てても世代が進まず、書き直しも lastFp と同じ中身なので世代が進まず、
  // 離れた古い画面の外す・書くが新しい入力を消した。ユーザー決定「出口 1 か所で進める」：置き場のどの口が呼ばれても、受付が覚えている枠の中身が変わったら世代を進める。
  // 置き場 5（作ってみたは記録とコツを分ける）× A の知っていた形 2（書いた・読んだ）× 操作 2 ＝ 20 マス＋押し出し（投稿だけ）× 2 × 2 ＝ 4 マス。
  // 期待：A は何もしない。1 回止められたあと、もう一度しても止まり続ける（★4）
  type Area10 = Area | 'tip'
  const ops10 = (area: Area10) => {
    if (area !== 'tip') return ops(area)
    return {
      write: (w: StashWriter, title: string) => void w.cook.put(1, 7, { tip: { cookId: 5, body: title } }, 1),
      remove: (w: StashWriter) => void w.cook.dropPendingTip(1, 7, 5, 1),
      read: (w: StashWriter) => void w.cook.get(1, 7),
      title: (w: StashWriter) => w.cook.get(1, 7)?.tips?.[5] ?? null,
    }
  }
  const t10 = (['draft', 'post', 'edit', 'cook', 'tip'] as const).flatMap((area) =>
    (['wrote', 'read'] as const).flatMap((knew) => (['write', 'remove'] as const).map((op) => ({ area, knew, op }))),
  )
  it('表 10 の片づけのマスは 5 × 2 × 2 ＝ 20（ちょうど）', () => expect(t10).toHaveLength(20))
  it.each(t10.map((c) => [`表 10：${c.area}・A は ${c.knew}・ログインの片づけで空→同じ中身の書き直し・A ${c.op}`, c] as const))('%s', (_n, c) => {
    const storage = memoryStorage()
    // いまの人。片づけの前に 2（別の人）がログインし、片づけのあと 1 がログインし直して同じ中身を書く
    let who = 1
    const s = make(storage, () => who)
    // 前提・結果は、同じ保存先を読む別の受付で見る（この受付の書き手で読むと、受付が中身を覚え直し、穴が隠れる）
    const look = () => o.title(make(storage).writer())
    const a = s.writer()
    const b = s.writer()
    const o = ops10(c.area)
    if (c.knew === 'wrote') o.write(a, 'X')
    else {
      o.write(b, 'X')
      o.read(a)
    }
    a.leave()
    who = 2
    expect(s.settleLogin().otherUser, '前提：片づけが捨てた').toBe(true)
    expect(look(), '前提：空になった').toBe(null)
    who = 1
    o.write(b, 'X')
    for (let i = 0; i < 2; i++) {
      if (c.op === 'write') o.write(a, 'A の後始末')
      else o.remove(a)
      expect(look(), `${i + 1} 回目：新しい入力を上書き・外ししない`).toBe('X')
    }
  })
  it.each((['wrote', 'read'] as const).flatMap((knew) => (['write', 'remove'] as const).map((op) => [`表 10：投稿・A は ${knew}・上限の押し出しで空→同じ中身の書き直し・A ${op}`, knew, op] as const)))(
    '%s',
    (_n, knew, op) => {
      const storage = memoryStorage()
      const s = make(storage)
      const look = () => o.title(make(storage).writer())
      const a = s.writer()
      const b = s.writer()
      const o = ops('post') // 枠は k1
      if (knew === 'wrote') o.write(a, 'X')
      else {
        o.write(b, 'X')
        o.read(a)
      }
      a.leave()
      // k1 が最も古い。5 件を足すと k1 が押し出される
      for (let i = 2; i <= 6; i++) b.post.upsert({ userId: 1, idempotencyKey: `k${i}`, savedAt: 1 + i, form: FORM(`${i}`) })
      expect(look(), '前提：押し出された').toBe(null)
      // A と同じ中身（savedAt も同じ。ちがうと中身がちがって、前から世代が進み、穴を確かめられない）
      b.post.upsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('X') })
      expect(look(), '前提：同じ中身で書き直した').toBe('X')
      const fp = JSON.stringify(make(storage).writer().post.find('k1'))
      for (let i = 0; i < 2; i++) {
        if (op === 'write') o.write(a, 'A の後始末')
        else o.remove(a)
        expect(JSON.stringify(make(storage).writer().post.find('k1')), `${i + 1} 回目：新しい入力を上書き・外ししない`).toBe(fp)
      }
    },
  )

  // 表 11（2026-12-02、再レビュー 8 回目の小さい 3・印 1）：だれも読んでも書いてもいない空の枠を、画面にいる B が外すだけ（中身は変わらない）
  // × 対象 5 × 離れた A（その枠に触れていない）の操作 2 ＝ 10 マス。期待：A の操作は効く（中身が変わっていないので、世代も進めない。
  // 前は、受付が覚えていない枠は「変わった」と数えて世代を進め、A の書きが止まった）
  const t11 = (['draft', 'post', 'edit', 'cook', 'tip'] as const).flatMap((area) => (['write', 'remove'] as const).map((op) => ({ area, op })))
  it('表 11 のマスは 5 × 2 ＝ 10（ちょうど）', () => expect(t11).toHaveLength(10))
  it.each(t11.map((c) => [`表 11：${c.area}・空の枠を B が外すだけ・離れた A（触れていない）${c.op}`, c] as const))('%s', (_n, c) => {
    const storage = memoryStorage()
    const s = make(storage)
    const o = ops10(c.area)
    const look = () => o.title(make(storage).writer())
    const a = s.writer()
    const b = s.writer()
    a.leave()
    o.remove(b)
    if (c.op === 'write') {
      o.write(a, 'A の後始末')
      expect(look(), '中身は変わっていないので、A の書きは効く').toBe('A の後始末')
    } else {
      // 外すは、もともと空なので見た目は変わらない。続けて書いて、止まっていないこと（世代が進んでいないこと）を見る
      o.remove(a)
      o.write(a, 'A の後始末')
      expect(look(), 'A の外す・書くは効く').toBe('A の後始末')
    }
  })

  // 2026-12-02、再レビュー 8 回目の推奨 2：置き場の口を全部包んだので、メモリだけの口（送信中の旗・札・確かになった番号・使い終えた印）も
  // 呼ぶたびに覚えている枠を全部読み直していた。メモリだけの口は見直さない（一覧に載せ忘れても、遅くなるだけで守りは外れない）
  it('メモリだけの口は、呼んでも storage を読まない', () => {
    const base = memoryStorage()
    let reads = 0
    const counting: Storage = { ...base, getItem: (k: string) => (reads++, base.getItem(k)) } as Storage
    Object.defineProperty(counting, 'length', { get: () => base.length })
    const s = make(counting)
    const w = s.writer()
    // 覚えている枠を作る（このあとの見直しが、読む対象を持つように）
    w.post.upsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM('A') })
    w.cook.put(1, 7, { cook: { key: 'c', result: 'fail', reasons: [], note: 'n', sent: true } }, 1)
    reads = 0
    w.cook.isSending(1, 7)
    w.cook.setSending(1, 7, true)
    w.cook.setSending(1, 7, false)
    w.cook.isTipSending(5)
    w.cook.setTipSending(5, true)
    w.cook.setTipSending(5, false)
    w.cook.keyFor(1, 7)
    w.cook.noteMade(1, 7, 5)
    w.cook.lastMade(1, 7)
    w.post.usedAs('k1')
    expect(reads, 'メモリだけの口で storage を読まない').toBe(0)
    // 対：storage の口は読む（数える仕組みが効いている）
    w.post.find('k1')
    expect(reads).toBeGreaterThan(0)
  })

  // 2026-12-02、再レビュー 8 回目の小さい 5（印 2）：同じ人のログインの片づけ（何も捨てない）は、離れた A の後始末を止めない
  it.each(['draft', 'post', 'edit', 'cook', 'tip'] as const)('同じ人のログインの片づけ（何も捨てない）のあと、離れた A の外すは効く：%s', (area) => {
    const storage = memoryStorage()
    const s = make(storage)
    const o = ops10(area)
    const a = s.writer()
    o.write(a, 'X')
    a.leave()
    expect(s.settleLogin().otherUser, '前提：同じ人なので捨てない').toBe(false)
    o.remove(a)
    expect(o.title(make(storage).writer())).toBe(null)
  })

  // 表 9（m7）：離れた画面の draft.save が前の draft を移す先（投稿の枠・編集の枠）を、A が前に書いていた × B がしたこと 3（同じ中身をそのまま・ABA・外した）＝ 6。
  // 期待：同じ中身をそのまま書いただけなら移す（中身が A の知っているまま）。ABA・外したは移さず「保存できませんでした」を出す
  it.each((['post', 'edit'] as const).flatMap((to) => (['wroteSame', 'aba', 'removed'] as const).map((ev) => [`表 9：移す先 ${to}・B ${ev}`, to, ev] as const)))(
    '%s',
    (_n, to, ev) => {
      const shown: string[] = []
      const f = { show: (t: string) => void shown.push(t), hide: () => undefined } as unknown as Flash
      const s = createStash({ sessionStorage: memoryStorage(), randomId: () => 'r', now: () => 1, flash: () => f, userId: () => 1 })
      const a = s.writer()
      const b = s.writer()
      const slotWrite = (w: StashWriter, title: string) =>
        to === 'post' ? w.post.upsert({ userId: 1, idempotencyKey: 'k1', savedAt: 1, form: FORM(title) }) : w.edit.save({ userId: 1, recipeId: 7, version: 1, savedAt: 1, form: FORM(title) })
      const slotTitle = (w: StashWriter) =>
        to === 'post'
          ? ((w.post.find('k1')?.form as RecipeForm | undefined)?.title ?? null)
          : (((w.edit.get(7) as { form?: RecipeForm } | null)?.form?.title as string | undefined) ?? null)
      // A は枠に書き、移す元の draft も持つ（同じ枠の預かり）
      slotWrite(a, 'A の中身')
      if (to === 'post') a.draft.save({ userId: 1, kind: 'new', idempotencyKey: 'k1', form: FORM('A の draft') })
      else a.draft.save({ userId: 1, kind: 'edit', recipeId: 7, version: 1, form: FORM('A の draft') })
      a.leave()
      if (ev === 'wroteSame') slotWrite(b, 'A の中身')
      else if (ev === 'aba') {
        slotWrite(b, 'B の直し')
        slotWrite(b, 'A の中身')
      } else if (to === 'post') b.post.remove('k1')
      else b.edit.remove(7)
      const before = slotTitle(b)
      shown.length = 0
      // 別の画面の draft で上書きすると、前の draft を枠へ移そうとする（編集の枠は、空のときだけ移す決まり）
      a.draft.save({ userId: 1, kind: to === 'post' ? 'edit' : 'new', ...(to === 'post' ? { recipeId: 8, version: 1 } : { idempotencyKey: 'k9' }), form: FORM('A の次') } as never)
      if (ev === 'wroteSame') {
        if (to === 'post') expect(slotTitle(b), '中身が A の知っているままなので、移す').toBe('A の draft')
        // 編集の枠は、ほかの預かりがあれば上書きしない（前からの決まり）＝移さず一言
        else expect([slotTitle(b), shown]).toEqual(['A の中身', [PENDING_DROPPED]])
      } else {
        expect(slotTitle(b), 'B が中身を変えたので、移さない').toBe(before)
        expect(shown, '移せなかった一言').toEqual([PENDING_DROPPED])
      }
    },
  )
})
