// 3-4 の画面の手順 10：コメントの書きかけの置き場（commentStore.ts）と、計画を置き場に当てはめる所（commentExec.ts の applyCommentPlan）。表 4 の「置き場に当てはめる」側。
// commentPlan.test.ts は「何を計画するか」の全マス。ここは「計画を本物の置き場に当てはめた結果」の全マス（cooks-exec-matrix.test.ts と同じ作り）。
// 軸（直積を全部流す）：計画 456 通り（drop 2 × dropKey 2 × put 19〔なし or 札 3 × 文 2 × sent 3〕 × restore 2 × notice 3）
//   × 置き場の状態 5（空・この人のこのレシピ・この人の別のレシピだけ・別の人のもの・壊れた）× 書けるか 2 ＝ 4,560 マス。
// 各マスに「不変条件」を当てる（期待の値を 1 マスずつ手で書く代わりに、どのマスでも守る決まり）。どの不変条件も、1 つ以上のマスで本当に効いていること
// （空振りでないこと）も数えて確かめる。決まりの本体は docs/screen-design-social.md の 2 節「書きかけの預かり」と「決まり」。
import { describe, it, expect } from 'vitest'
import { createCommentStore, PENDING_COMMENT_KEY } from './commentStore'
import { applyCommentPlan } from './commentExec'
import type { CommentPlan } from './commentPlan'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE, PENDING_NOT_STORED } from './draft'

const ME = 7
const OTHER = 8
const RID = 3
const RID2 = 4

/** メモリだけの Storage。breakWrites() のあとの setItem は例外（容量いっぱい） */
function memoryStorage() {
  const m = new Map<string, string>()
  let broken = false
  const storage: Storage = {
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => {
      if (broken) throw new Error('QuotaExceededError')
      m.set(k, String(v))
    },
  }
  return { storage, m, breakWrites: () => void (broken = true) }
}

// ---------------------------------------------------------------- 置き場の読み方（壊れた・版ちがい・別の人）
describe('commentStore：読み方', () => {
  const raw = (v: unknown) => {
    const { storage, m } = memoryStorage()
    m.set(PENDING_COMMENT_KEY, typeof v === 'string' ? v : JSON.stringify(v))
    return createCommentStore(storage, () => 'k-new')
  }
  const good = { v: 1, userId: ME, items: { [RID]: { key: 'k1', body: '書きかけ', sent: false, savedAt: 1 } } }
  it('空：none。書いたものは、その人・そのレシピで読める（対）', () => {
    const { storage } = memoryStorage()
    const s = createCommentStore(storage, () => 'k-new')
    expect(s.read(ME, RID)).toEqual({ state: 'none' })
    expect(s.put(ME, RID, { key: 'k1', body: 'a', sent: true })).toBe(true)
    expect(s.read(ME, RID)).toMatchObject({ state: 'entry', entry: { key: 'k1', body: 'a', sent: true } })
    expect(s.read(ME, RID2), '別のレシピは none').toEqual({ state: 'none' })
  })
  it('この人のこのレシピ：entry。別のレシピの分だけなら none。持ち主がちがえば other', () => {
    expect(raw(good).read(ME, RID)).toMatchObject({ state: 'entry', entry: { key: 'k1', body: '書きかけ', sent: false } })
    expect(raw(good).read(ME, RID2)).toEqual({ state: 'none' })
    expect(raw(good).read(OTHER, RID)).toEqual({ state: 'other' })
    expect(raw({ ...good, items: {} }).read(OTHER, RID), '中身が空なら、持ち主がちがっても none').toEqual({ state: 'none' })
  })
  it.each([
    ['JSON でない', '{こわれた'],
    ['版ちがい', { ...good, v: 2 }],
    ['版がない', { userId: ME, items: good.items }],
    ['userId が文字', { ...good, userId: '7' }],
    ['items が配列', { ...good, items: [] }],
    ['key が数', { ...good, items: { [RID]: { ...good.items[RID], key: 1 } } }],
    ['key が空', { ...good, items: { [RID]: { ...good.items[RID], key: '' } } }],
    ['body がない', { ...good, items: { [RID]: { key: 'k1', sent: false, savedAt: 1 } } }],
    ['sent が文字', { ...good, items: { [RID]: { ...good.items[RID], sent: 'no' } } }],
    ['レシピの番号が数でない', { ...good, items: { abc: good.items[RID] } }],
    ['null', null],
  ])('壊れた（%s）：broken（黙って none にしない）', (_n, v) => {
    expect(raw(v).read(ME, RID)).toEqual({ state: 'broken' })
  })
})

// ---------------------------------------------------------------- 計画を当てはめる全マス
const BOOL = [false, true] as const
const PUTS: CommentPlan['put'][] = [
  null,
  ...(['pending', 'sending', 'new'] as const).flatMap((key) =>
    (['field', 'fieldOrSent'] as const).flatMap((body) => ([false, true, 'before'] as const).map((sent) => ({ key, body, sent }))),
  ),
]
const PLANS: CommentPlan[] = BOOL.flatMap((drop) =>
  BOOL.flatMap((dropKey) => PUTS.flatMap((put) => BOOL.flatMap((restore) => ([null, 'unreadable', 'mismatch'] as const).map((notice) => ({ drop, dropKey, put, restore, notice }))))),
)
const STATES = ['empty', 'mine', 'mineOtherRecipe', 'other', 'broken'] as const
const WRITABLE = [true, false] as const

/** 置き場の状態を作る。mine＝この人のこのレシピ（札 k1・sent: true）と別のレシピ（札 k2） */
function setup(state: (typeof STATES)[number]) {
  const ms = memoryStorage()
  const items: Record<number, unknown> = {}
  if (state === 'mine') items[RID] = { key: 'k1', body: '預けた文', sent: true, savedAt: 1 }
  if (state === 'mine' || state === 'mineOtherRecipe') items[RID2] = { key: 'k2', body: '別のレシピ', sent: false, savedAt: 1 }
  if (state === 'other') items[RID] = { key: 'kx', body: '別の人の文', sent: false, savedAt: 1 }
  if (state === 'broken') ms.m.set(PENDING_COMMENT_KEY, '{こわれた')
  else if (state !== 'empty') ms.m.set(PENDING_COMMENT_KEY, JSON.stringify({ v: 1, userId: state === 'other' ? OTHER : ME, items }))
  let n = 0
  const store = createCommentStore(ms.storage, () => `new${++n}`)
  return { ...ms, store }
}

/**
 * 画面の値（いまの札・送った札・送る前の sent・欄の文・送った文）。いまの札は、置き場の札（k1）と別の名前にする
 * （同じだと、欄に戻すときに札も戻したかが見分けられない。変異「戻すとき札を戻さない」がすり抜けた）
 */
const CTX = { userId: ME, recipeId: RID, key: 'kc', sendingKey: 'ks', sentBefore: false, field: '欄の文', sentBody: '送った文' }

const fired = new Map<string, number>()
const hit = (name: string) => fired.set(name, (fired.get(name) ?? 0) + 1)

describe('applyCommentPlan：計画 × 置き場の状態 × 書けるか の全マスに不変条件を当てる', () => {
  it('456 × 5 × 2 ＝ 4,560 マス', () => {
    expect(PLANS).toHaveLength(456)
    expect(PLANS.length * STATES.length * WRITABLE.length).toBe(4560)
  })
  it('全マス', () => {
    for (const p of PLANS)
      for (const st of STATES)
        for (const writable of WRITABLE)
          for (const blankField of BOOL) {
            const label = `${JSON.stringify(p)}×${st}×${writable ? '書ける' : '書けない'}×欄${blankField ? '空' : 'あり'}`
            const s = setup(st)
            if (!writable) s.breakWrites()
            const before = s.store.read(ME, RID)
            const ctx = { ...CTX, field: blankField ? '' : CTX.field }
            const r = applyCommentPlan(s.store, p, ctx)
            const after = s.store.read(ME, RID)

            // I1：預ける計画なら、この人・このレシピで、決めた札・文・sent が読める（書けなくても、この画面のメモリで読める）
            if (p.put) {
              hit('I1')
              const key = p.put.key === 'pending' ? CTX.key : p.put.key === 'sending' ? CTX.sendingKey : r.key
              const body = p.put.body === 'fieldOrSent' && blankField ? CTX.sentBody : ctx.field
              const sent = p.put.sent === 'before' ? CTX.sentBefore : p.put.sent
              expect(after, label).toMatchObject({ state: 'entry', entry: { key, body, sent } })
            }
            // I2：画面の札。預けるときは、預けた札と同じ（new は前の札とちがう新しい札。札を捨てる計画と重なっても、預けた札が勝つ＝預かりと画面の札が食いちがわない）。
            // 捨てて預けないなら null。どちらもなければ前の札のまま
            if (p.put?.key === 'new') {
              hit('I2new')
              expect(r.key, label).toMatch(/^new\d+$/)
            } else if (p.put) {
              hit('I2put')
              expect(r.key, label).toBe(p.put.key === 'pending' ? CTX.key : CTX.sendingKey)
            } else if (p.dropKey) {
              hit('I2drop')
              expect(r.key, label).toBeNull()
            } else if (!p.restore) {
              hit('I2keep')
              expect(r.key, label).toBe(CTX.key)
            }
            // I3：外す計画で預けないなら、この人・このレシピは none（壊れた・別の人のものは置き場ごと捨てる）
            if (p.drop && !p.put) {
              hit('I3')
              expect(after, label).toEqual({ state: 'none' })
            }
            // I4：外す・預けるのどちらでもなければ、置き場の中身はそのまま（読み方の結果が変わらない）
            if (!p.drop && !p.put) {
              hit('I4')
              expect(after, label).toEqual(before)
            }
            // I5：別のレシピの預かり（この人のもの）は、置き場ごと捨てるとき以外は残る
            if (st === 'mine' || st === 'mineOtherRecipe') {
              hit('I5')
              expect(s.store.read(ME, RID2), label).toMatchObject({ state: 'entry', entry: { key: 'k2', body: '別のレシピ' } })
            }
            // I6：預けるのに書けなかったときだけ「入力を預かれませんでした」。書けたら出さない（対）
            if (p.put) {
              hit(writable ? 'I6ok' : 'I6ng')
              expect(r.notices.includes(PENDING_NOT_STORED), label).toBe(!writable)
            } else expect(r.notices.includes(PENDING_NOT_STORED), label).toBe(false)
            // I7：一言の計画は、そのまま一言になる（読み取れない・別の人）。計画にない一言は出さない
            if (p.notice === 'unreadable') hit('I7u')
            if (p.notice === 'mismatch') hit('I7m')
            expect(r.notices.includes(DRAFT_UNREADABLE), label).toBe(p.notice === 'unreadable')
            expect(r.notices.includes(DRAFT_MISMATCH), label).toBe(p.notice === 'mismatch')
            // I8：欄に戻す計画は、読む前の預かり（この人のもの）の文と札を返す。預かりがなければ戻さない
            if (p.restore) {
              if (before.state === 'entry') {
                hit('I8')
                expect(r.restored, label).toEqual({ key: before.entry.key, body: before.entry.body })
                if (!p.put && !p.dropKey) expect(r.key, label).toBe(before.entry.key)
              } else expect(r.restored, label).toBeNull()
            } else expect(r.restored, label).toBeNull()
          }
  })
  it('どの不変条件も、1 つ以上のマスで効いた（空振りでない）', () => {
    for (const name of ['I1', 'I2new', 'I2drop', 'I2put', 'I2keep', 'I3', 'I4', 'I5', 'I6ok', 'I6ng', 'I7u', 'I7m', 'I8']) expect(fired.get(name) ?? 0, name).toBeGreaterThan(0)
  })
})

describe('applyCommentPlan：札がないまま預かりの札・送った札で預けるとき', () => {
  it.each(['pending', 'sending'] as const)('put.key が %s で、その札が null：新しい札で預ける（札のない預かりを作らない）', (k) => {
    const s = setup('empty')
    const r = applyCommentPlan(s.store, { drop: false, dropKey: false, put: { key: k, body: 'field', sent: false }, restore: false, notice: null }, { ...CTX, key: null, sendingKey: null })
    expect(r.key).toMatch(/^new\d+$/)
    expect(s.store.read(ME, RID)).toMatchObject({ state: 'entry', entry: { key: r.key, body: CTX.field } })
  })
})

describe('commentStore：別の人の置き場に、この人の分を書いたとき', () => {
  it('置き場の持ち主はこの人になり、前の人の分は残らない（1 人分だけを持つ）', () => {
    const s = setup('other')
    s.store.put(ME, RID2, { key: 'k9', body: 'この人の文', sent: false })
    expect(s.store.read(ME, RID2)).toMatchObject({ state: 'entry' })
    expect(s.store.read(OTHER, RID), '前の人のものとして読めない').toEqual({ state: 'other' })
    expect(s.store.read(ME, RID), '前の人の文が、この人のものとして出てこない').toEqual({ state: 'none' })
  })
})
