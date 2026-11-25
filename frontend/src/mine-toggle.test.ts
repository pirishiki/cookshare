// 第 3 段階 3-3 の ②-1（画面）：「📌 作りたい」「⭐ 定番にする」の付ける・外す（SC94〜SC97）。決まりの本体は docs/screen-design-stage3.md の 2.2 節「付ける・外す」。
// 全マスの表は src/mine-toggle-matrix.test.ts（SC96 の全マスはそこ）、標準の場面（2 回押し・離れて戻る・別の人・通信切れ・時間切れ）は src/mine-toggle-standard-scenes.test.ts。
// ここは、場面を 1 つずつ手で書いたもの：最初の状態・押す・外す・2 回押し・失敗 4 種・離れた・人が変わった・失敗（fail）の画面と記録前には ⭐ が出ない。
// 実装の画面（作りたい＝DetailView の上の段・定番＝成功の画面）がまだ無い間は、全部落ちる（落ちるテストを先に）。
// 名前と探し方の一覧（実装担当が守る）は src/testing/mineScenes.ts の先頭のコメント。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { mountAt, settle, click, isDisabled, squash } from './testing/harness'
import { MINE_LIMIT, MINE_LIMIT_DETAIL, isMineChange } from './testing/fakeApi'
import { scRows } from './testing/tipsDoc'
import { CK, UNCERTAIN_KINDS, panel } from './testing/cooksScenes'
import {
  mineWorld, openMine, needMineBtn, mineBtn, isMinePressed, stapleBtn, mineButtons, shownMineMessages, mineRequests, alertText, switchUser, urlOf, kindName,
  BAD_VALUES, UNSURE_WORD, TITLE_R1, MINE_KINDS, type MineKind, type OpenedMine,
} from './testing/mineScenes'
import { MINE_RECIPE_GONE, mineUnsure, mineLeftMessage } from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')

/** 押して、要求を止めたまま返す（本当に止まっているかを確かめる） */
async function pressHeld(w: OpenedMine) {
  const gate = w.api.hold(isMineChange(w.kind))
  click(needMineBtn(w.ctx, w.kind))
  await settle(4)
  expect(gate.pending, '要求が本当に止まっている').toBe(1)
  return gate
}

describe('設計書の SC94〜SC97 の行（場面の表）と、この場面の対応', () => {
  it('SC94〜SC97 が表にちょうど 4 行あり、決まりの本体（2.2 節）・全マスのテストを指している。指すファイルが実在する', () => {
    const sc = scRows(doc)
    for (const n of [94, 95, 96, 97]) expect(sc.has(`SC${n}`), `SC${n}`).toBe(true)
    expect(sc.get('SC94')!.expect).toContain('2.2 節')
    expect(sc.get('SC96')!.expect).toContain('mine-toggle-matrix.test.ts')
    for (const f of ['mine-toggle-matrix.test.ts', 'mine-toggle.test.ts', 'mine-toggle-standard-scenes.test.ts', 'mineText.test.ts']) {
      expect(readFileSync(`${__dirname}/${f}`, 'utf8').length, `${f} が実在し、空でない`).toBeGreaterThan(0)
    }
  })
})

// ====================================================================== SC94：詳細の「📌 作りたい」
describe('SC94 詳細の「📌 作りたい」：最初の状態・押す・外す・2 回押す', () => {
  it('上の段：本文（材料の見出し）より上・作ってみたの欄より上にある <button>。ページにちょうど 1 つ。⭐ はまだ出ない', async () => {
    const w = await openMine({ kind: 'want', init: 'off' })
    const btn = needMineBtn(w.ctx, 'want') // ちょうど 1 つでなければ、ここで落ちる
    expect(btn.tagName).toBe('BUTTON')
    const h2 = (text: string) => w.ctx.exact(text).find((e) => e.tagName === 'H2')
    const body = h2('材料')
    const cook = h2(CK.SECTION)
    expect(body, '前提：見出し「材料」がある').toBeDefined()
    expect(cook, '前提：見出し「作ってみた」がある').toBeDefined()
    expect(btn.compareDocumentPosition(body!) & Node.DOCUMENT_POSITION_FOLLOWING, '本文より上').toBeTruthy()
    expect(btn.compareDocumentPosition(cook!) & Node.DOCUMENT_POSITION_FOLLOWING, '作ってみたの欄より上').toBeTruthy()
    expect(mineBtn(w.ctx, 'staple'), '記録する前は ⭐ が出ない').toBeNull()
  })

  it.each([
    ['押している（myWant が真）', 'on', true],
    ['押していない（myWant が偽）', 'off', false],
    ['キーなし（札なしで読んだ詳細。ログイン中）', 'nokey', false],
  ] as const)('最初の状態：%s', async (_name, init, pressed) => {
    const w = await openMine({ kind: 'want', init })
    expect(isMinePressed(w.ctx, 'want')).toBe(pressed)
  })

  it.each(BAD_VALUES.map((v) => [JSON.stringify(v), v] as const))('最初の状態：形が外れた値 %s は「押していない」（"false" を置く）', async (_name, bad) => {
    const w = await openMine({ kind: 'want', init: 'bad', bad })
    expect(isMinePressed(w.ctx, 'want')).toBe(false)
  })

  it('ログインなし：ボタンは出る（押していない）。押すとログイン画面へ（戻る先は同じレシピ）。ログインしても自動では付けない', async () => {
    const w = mineWorld()
    const ctx = await mountAt(urlOf(w.r1), { api: w.api })
    expect(isMinePressed(ctx, 'want'), 'ログインなしでもボタンは出る（押していない）').toBe(false)
    click(needMineBtn(ctx, 'want'))
    await settle(8)
    expect(ctx.pathname()).toBe('/login')
    expect(ctx.query().redirect, '戻る先は同じレシピ').toBe(urlOf(w.r1))
    const before = mineRequests(w.api)
    await ctx.logIn(w.me)
    await settle(8)
    expect(ctx.pathname()).toBe(urlOf(w.r1))
    expect(isMinePressed(ctx, 'want'), 'ログイン後に自動では付けない').toBe(false)
    expect(w.api.mineHas('want', w.me, w.r1)).toBe(false)
    expect(mineRequests(w.api), 'ログイン後に要求は増えない').toBe(before)
  })

  it('押す：すぐ切りかわる・送っている間は押せない（aria-disabled。disabled にしない）。204 で確定。もう一度押すと外す（DELETE）・204 で確定。付ける・外すの要求は 1 回ずつ', async () => {
    const w = await openMine({ kind: 'want', init: 'off' })
    const put = await pressHeld(w)
    expect(put.requests[0].method).toBe('PUT')
    expect(put.requests[0].path).toBe(`/api/recipes/${w.r1.id}/want`)
    expect(isMinePressed(w.ctx, 'want'), '押した瞬間に切りかわる').toBe(true)
    expect(isDisabled(needMineBtn(w.ctx, 'want')), '送っている間は押せない').toBe(true)
    expect(needMineBtn(w.ctx, 'want').hasAttribute('disabled'), 'disabled 属性にはしない（印がページの先頭へ飛ぶ）').toBe(false)
    expect(w.api.mineHas('want', w.me, w.r1), '返事の前は、サーバーは変わらない').toBe(false)
    put.releaseAll()
    await settle(8)
    expect(isMinePressed(w.ctx, 'want')).toBe(true)
    expect(isDisabled(needMineBtn(w.ctx, 'want')), '返事のあとは、また押せる').toBe(false)
    expect(w.api.mineHas('want', w.me, w.r1)).toBe(true)
    expect(alertText(w.ctx), '成功で帯は出ない').toBe('')
    // 外す
    const del = await pressHeld(w)
    expect(del.requests[0].method).toBe('DELETE')
    expect(isMinePressed(w.ctx, 'want'), '押した瞬間に切りかわる（外れる）').toBe(false)
    expect(isDisabled(needMineBtn(w.ctx, 'want'))).toBe(true)
    del.releaseAll()
    await settle(8)
    expect(isMinePressed(w.ctx, 'want')).toBe(false)
    expect(w.api.mineHas('want', w.me, w.r1)).toBe(false)
    expect(mineRequests(w.api, 'want'), '付ける 1 回・外す 1 回').toBe(2)
    expect(mineRequests(w.api, 'staple'), '定番の要求は送らない').toBe(0)
  })

  it('押している状態から外す：DELETE を 1 回送り、204 で外れる（myWant が真で開いたとき）', async () => {
    const w = await openMine({ kind: 'want', init: 'on' })
    const gate = await pressHeld(w)
    expect(gate.requests[0].method).toBe('DELETE')
    gate.releaseAll()
    await settle(8)
    expect(isMinePressed(w.ctx, 'want')).toBe(false)
    expect(w.api.mineHas('want', w.me, w.r1)).toBe(false)
    expect(w.api.mineHas('staple', w.me, w.r1), '定番は巻き込まれない').toBe(true)
  })

  it('2 回押し：送っている間に 2 回押しても、要求は 1 回だけ・サーバーは 1 行・帯は出ない。終わったあとにもう一度押せば送る（ある対）', async () => {
    const w = await openMine({ kind: 'want', init: 'off' })
    const gate = await pressHeld(w)
    click(needMineBtn(w.ctx, 'want'))
    click(needMineBtn(w.ctx, 'want'))
    await settle(4)
    expect(gate.pending, '2 回目・3 回目は送らない').toBe(1)
    expect(mineRequests(w.api, 'want')).toBe(1)
    gate.releaseAll()
    await settle(8)
    expect(w.api.mineCount('want', w.me)).toBe(1)
    expect(isMinePressed(w.ctx, 'want')).toBe(true)
    expect(alertText(w.ctx)).toBe('')
    click(needMineBtn(w.ctx, 'want')) // 対：終わったあとは送る（押せないままではない）
    await settle(8)
    expect(mineRequests(w.api, 'want'), '終わったあとの押下は送られる').toBe(2)
    expect(isMinePressed(w.ctx, 'want')).toBe(false)
  })
})

// ====================================================================== SC95：成功（good）の画面の「⭐ 定番にする」
describe('SC95 成功の画面の「⭐ 定番にする」：最初の状態・押す・外す・2 回押す・失敗の画面・記録する前', () => {
  it('記録する前・😅 のフォーム・失敗（fail）の画面には、「⭐ 定番にする」が出ない（「ある」の対は次のテスト）', async () => {
    const w = mineWorld()
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    expect(mineBtn(ctx, 'staple'), '記録する前は出ない').toBeNull()
    click(ctx.get(CK.FAIL))
    await settle(6)
    expect(ctx.has(CK.RECORD), '前提：😅 のフォームが開いている').toBe(true)
    expect(mineBtn(ctx, 'staple'), '😅 のフォームには出ない').toBeNull()
    click(ctx.get(CK.RECORD))
    await settle(8)
    expect(panel(ctx)?.getAttribute('data-result'), '前提：失敗（fail）の画面が開いている').toBe('fail')
    expect(mineBtn(ctx, 'staple'), '失敗（fail）の画面には出ない').toBeNull()
  })

  it('成功（good）の画面にだけ、その中に <button> が 1 つ出る。名前は「⭐ 定番にする」。aria-pressed はいつも置く（対）', async () => {
    const g = await openMine({ kind: 'staple', init: 'off' })
    expect(panel(g.ctx)?.getAttribute('data-result')).toBe('good')
    const btn = stapleBtn(g.ctx)
    expect(btn, '成功の画面には出る').not.toBeNull()
    expect(btn!.tagName).toBe('BUTTON')
    expect(btn!.getAttribute('aria-pressed')).toBe('false')
    expect(mineButtons(g.ctx, 'staple')).toHaveLength(1)
  })

  it.each([
    ['押している（myStaple が真）', 'on', true],
    ['押していない（myStaple が偽）', 'off', false],
    ['キーなし（札なしで読んだ詳細。ログイン中）', 'nokey', false],
  ] as const)('最初の状態：%s', async (_name, init, pressed) => {
    const w = await openMine({ kind: 'staple', init })
    expect(isMinePressed(w.ctx, 'staple')).toBe(pressed)
  })

  it.each(BAD_VALUES.map((v) => [JSON.stringify(v), v] as const))('最初の状態：形が外れた値 %s は「押していない」', async (_name, bad) => {
    const w = await openMine({ kind: 'staple', init: 'bad', bad })
    expect(isMinePressed(w.ctx, 'staple')).toBe(false)
  })

  it('押す・外す：すぐ切りかわる・送っている間は押せない・204 で確定。要求は PUT・DELETE /api/recipes/{id}/staple を 1 回ずつ。作りたいは巻き込まない', async () => {
    const w = await openMine({ kind: 'staple', init: 'off', otherOn: false })
    const put = await pressHeld(w)
    expect(put.requests[0].method).toBe('PUT')
    expect(put.requests[0].path).toBe(`/api/recipes/${w.r1.id}/staple`)
    expect(isMinePressed(w.ctx, 'staple'), '押した瞬間に切りかわる').toBe(true)
    expect(isDisabled(needMineBtn(w.ctx, 'staple'))).toBe(true)
    put.releaseAll()
    await settle(8)
    expect(isMinePressed(w.ctx, 'staple')).toBe(true)
    expect(isDisabled(needMineBtn(w.ctx, 'staple')), '返事のあとは、また押せる').toBe(false)
    expect(w.api.mineHas('staple', w.me, w.r1)).toBe(true)
    expect(w.api.mineHas('want', w.me, w.r1), '作りたいは付かない').toBe(false)
    expect(isMinePressed(w.ctx, 'want'), '上の段の作りたいも押していないまま').toBe(false)
    const del = await pressHeld(w)
    expect(del.requests[0].method).toBe('DELETE')
    expect(isMinePressed(w.ctx, 'staple'), '押した瞬間に切りかわる（外れる）').toBe(false)
    del.releaseAll()
    await settle(8)
    expect(w.api.mineHas('staple', w.me, w.r1)).toBe(false)
    expect(mineRequests(w.api, 'staple')).toBe(2)
    expect(mineRequests(w.api, 'want'), '作りたいの要求は送らない').toBe(0)
  })

  it('2 回押し：送っている間に 2 回押しても、要求は 1 回だけ・サーバーは 1 行・帯は出ない。終わったあとにもう一度押せば送る（ある対）', async () => {
    const w = await openMine({ kind: 'staple', init: 'off' })
    const gate = await pressHeld(w)
    click(needMineBtn(w.ctx, 'staple'))
    click(needMineBtn(w.ctx, 'staple'))
    await settle(4)
    expect(gate.pending).toBe(1)
    gate.releaseAll()
    await settle(8)
    expect(w.api.mineCount('staple', w.me)).toBe(1)
    expect(alertText(w.ctx)).toBe('')
    click(needMineBtn(w.ctx, 'staple'))
    await settle(8)
    expect(mineRequests(w.api, 'staple')).toBe(2)
    expect(isMinePressed(w.ctx, 'staple')).toBe(false)
  })

  it('定番は作りたいとは別に数える：作りたいが上限（200）でも、定番は付けられる（対：同じ種類は 429）', async () => {
    const w = await openMine({ kind: 'staple', init: 'off', otherOn: false })
    for (let i = 0; i < MINE_LIMIT; i++) w.api.seedMine('want', w.me, w.api.seedRecipe({ author: w.owner, title: `作りたい${i}` }))
    expect(w.api.mineCount('want', w.me), '前提：作りたいがちょうど上限').toBe(MINE_LIMIT)
    click(needMineBtn(w.ctx, 'staple'))
    await settle(8)
    expect(isMinePressed(w.ctx, 'staple'), '定番は付く').toBe(true)
    expect(w.api.mineHas('staple', w.me, w.r1)).toBe(true)
    expect(alertText(w.ctx)).toBe('')
  })
})

// ====================================================================== SC96：結果が分からない・429・404・401
describe.each(MINE_KINDS)('SC96 付ける・外すの失敗（%s）：結果が分からない・429・404・401（全マスは mine-toggle-matrix.test.ts）', (kind) => {
  const name = kindName(kind)

  it.each(UNCERTAIN_KINDS)(`結果が分からない失敗（$name）：押す前に戻し、${name}の一言（もう一度押せます）。「できませんでした」と言わない。押し直せば付く（1 行だけ）`, async ({ saved, arm }) => {
    const w = await openMine({ kind, init: 'off' })
    arm(w.api, isMineChange(kind))
    click(needMineBtn(w.ctx, kind))
    await settle(8)
    expect(isMinePressed(w.ctx, kind), '押す前に戻す').toBe(false)
    expect(isDisabled(needMineBtn(w.ctx, kind)), 'そのまま押せる').toBe(false)
    expect(alertText(w.ctx)).toContain(mineUnsure(kind, true))
    expect(alertText(w.ctx)).not.toContain('できませんでした')
    expect(w.api.mineHas(kind, w.me, w.r1), '返事だけ消えたときはサーバーに付いている').toBe(saved)
    // 押し直す（番号札は要らない。何回送っても同じ結果）
    click(needMineBtn(w.ctx, kind))
    await settle(8)
    expect(isMinePressed(w.ctx, kind), '押し直しは付く').toBe(true)
    expect(w.api.mineCount(kind, w.me), '二重にならない（1 行）').toBe(1)
    expect(alertText(w.ctx), '成功したら前の一言は消える').toBe('')
  })

  it(`外すの結果が分からない：押す前（押している）に戻し、「${name}…外せたか分かりません（もう一度押せます）」。押し直せば外れる`, async () => {
    const w = await openMine({ kind, init: 'on' })
    w.api.networkDown(isMineChange(kind))
    click(needMineBtn(w.ctx, kind))
    await settle(8)
    expect(isMinePressed(w.ctx, kind), '押す前（押している）に戻す').toBe(true)
    expect(alertText(w.ctx)).toContain(mineUnsure(kind, false))
    expect(w.api.mineHas(kind, w.me, w.r1)).toBe(true)
    click(needMineBtn(w.ctx, kind))
    await settle(8)
    expect(isMinePressed(w.ctx, kind)).toBe(false)
    expect(w.api.mineHas(kind, w.me, w.r1)).toBe(false)
  })

  it('429（本物の偽のサーバーで 200 件まで入れる）：付けるは断られて押す前に戻り、detail をそのまま帯に出す（「分かりません」なし）。外すは押せて、外せばまた付けられる', async () => {
    const w = await openMine({ kind, init: 'off', otherOn: false })
    for (let i = 0; i < MINE_LIMIT; i++) w.api.seedMine(kind, w.me, w.api.seedRecipe({ author: w.owner, title: `レシピ${i}` }))
    expect(w.api.mineCount(kind, w.me), '前提：ちょうど上限').toBe(MINE_LIMIT)
    click(needMineBtn(w.ctx, kind))
    await settle(8)
    expect(isMinePressed(w.ctx, kind), '押す前に戻す').toBe(false)
    expect(isDisabled(needMineBtn(w.ctx, kind)), '押せる').toBe(false)
    expect(alertText(w.ctx), 'alertText は空白を除いた文字なので、detail も空白を除いて比べる').toContain(squash(MINE_LIMIT_DETAIL[kind]))
    expect(alertText(w.ctx)).not.toContain(UNSURE_WORD)
    expect(w.api.mineHas(kind, w.me, w.r1)).toBe(false)
    // 対：外す側は上限で断られない。外したあと、また付けられる
    const other = w.api.recipes.find((r) => r.title === 'レシピ0')!
    w.api.removeMineBehindTheScenes(kind, w.me, other) // 199 件にする
    click(needMineBtn(w.ctx, kind))
    await settle(8)
    expect(isMinePressed(w.ctx, kind), '199 件なら付く').toBe(true)
    expect(w.api.mineCount(kind, w.me)).toBe(MINE_LIMIT)
    click(needMineBtn(w.ctx, kind)) // 上限ちょうどのとき、外すは通る
    await settle(8)
    expect(isMinePressed(w.ctx, kind), '上限ちょうどでも外せる').toBe(false)
    expect(w.api.mineCount(kind, w.me)).toBe(MINE_LIMIT - 1)
  })

  it.each([
    ['付ける', 'off', true],
    ['外す', 'on', false],
  ] as const)(`404（レシピが消えた。開いたままの古い画面）：%s は「付いていない」に落ち着き、「${MINE_RECIPE_GONE}」`, async (_n, init, putting) => {
    const w = await openMine({ kind, init })
    w.api.removeBehindTheScenes(w.r1.id)
    click(needMineBtn(w.ctx, kind))
    await settle(8)
    expect(isMinePressed(w.ctx, kind), '付いていないに落ち着く').toBe(false)
    expect(alertText(w.ctx)).toContain(MINE_RECIPE_GONE)
    expect(alertText(w.ctx)).not.toContain(UNSURE_WORD)
    expect(alertText(w.ctx)).not.toContain(mineUnsure(kind, putting))
    expect(mineRequests(w.api, kind), '送り直さない').toBe(1)
  })

  it('401（札が切れた・取り直せる）：札を取り直して 1 回だけやり直し、付く。要求は 2 回', async () => {
    const w = await openMine({ kind, init: 'off' })
    w.api.expireAccessTokens()
    w.api.clearCalls()
    click(needMineBtn(w.ctx, kind))
    await settle(10)
    expect(isMinePressed(w.ctx, kind)).toBe(true)
    expect(w.api.mineHas(kind, w.me, w.r1)).toBe(true)
    expect(mineRequests(w.api, kind), '最初の要求とやり直しの 2 回').toBe(2)
    expect(alertText(w.ctx)).toBe('')
  })

  it('401（取り直せない）：ログイン画面へ（戻る先は同じレシピ）。ログイン後に自動では付けない', async () => {
    const w = await openMine({ kind, init: 'off' })
    w.api.revokeAllSessions()
    w.api.clearCalls()
    click(needMineBtn(w.ctx, kind))
    await settle(10)
    expect(w.ctx.pathname()).toBe('/login')
    expect(w.ctx.query().redirect).toBe(urlOf(w.r1))
    expect(w.api.mineHas(kind, w.me, w.r1)).toBe(false)
    await w.ctx.logIn(w.me)
    await settle(8)
    expect(w.ctx.pathname()).toBe(urlOf(w.r1))
    expect(w.api.mineHas(kind, w.me, w.r1), 'ログイン後に自動では付けない').toBe(false)
    expect(mineRequests(w.api, kind)).toBe(1)
  })
})

// ====================================================================== SC97：送っている間に別のレシピへ移る・別の人になる
describe('SC97 送っている間に別のレシピへ移る・別の人になる（全マスは mine-toggle-matrix.test.ts）', () => {
  it.each(MINE_KINDS)('離れた（%s）：成功（204）は一言なし。移った先は何も変わらず、サーバーには付いている', async (kind) => {
    const w = await openMine({ kind, init: 'off' })
    const gate = await pressHeld(w)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    gate.releaseAll()
    await settle(8)
    expect(shownMineMessages(w.ctx), '成功は一言を出さない（「保存しました」と出て反映されない形を作らない）').toEqual([])
    expect(alertText(w.ctx)).toBe('')
    expect(w.api.mineHas(kind, w.me, w.r1), '反映は消えない').toBe(true)
    expect(isMinePressed(w.ctx, 'want'), '移った先の作りたいは押していない').toBe(false)
  })

  it.each(MINE_KINDS)('離れた（%s）：結果が分からない・429・404 のときだけ、移った先に一言（表のとおり）。いまの画面の言い方は出さない', async (kind) => {
    for (const how of ['unsure', '429', '404'] as const) {
      const w = await openMine({ kind, init: 'off' })
      const gate = await pressHeld(w)
      await w.ctx.router.push(urlOf(w.r2))
      await settle(6)
      if (how === 'unsure') gate.fail()
      else if (how === '429') gate.respond(429, { code: 'collection_limit', detail: MINE_LIMIT_DETAIL[kind] })
      else gate.respond(404, { code: 'not_found', detail: 'x' })
      await settle(8)
      const want = how === 'unsure' ? mineLeftMessage('unsure', kind, TITLE_R1) : how === '429' ? MINE_LIMIT_DETAIL[kind] : mineLeftMessage('gone', kind, TITLE_R1)
      expect(shownMineMessages(w.ctx), `${how}：移った先に一言だけ`).toEqual([want])
      expect(w.ctx.has(mineUnsure(kind, true)), 'いまの画面の言い方は出さない').toBe(false)
      expect(w.api.mineHas(kind, w.me, w.r1), 'サーバーは変わらない').toBe(false)
    }
  })

  it.each(MINE_KINDS)('人が変わった（%s）：成功の返事も失敗の返事も、新しい人の画面に何も混ぜず・一言も出さず、新しい人の札で送り直さない', async (kind: MineKind) => {
    for (const how of ['204', 'unsure'] as const) {
      const w = await openMine({ kind, init: 'off' })
      const gate = await pressHeld(w)
      await switchUser(w.ctx, w.owner, urlOf(w.r1))
      await settle(6)
      if (how === 'unsure') gate.fail()
      else gate.respond(204)
      await settle(8)
      expect(shownMineMessages(w.ctx), `${how}：一言を出さない`).toEqual([])
      expect(alertText(w.ctx)).toBe('')
      expect(mineRequests(w.api, kind), '新しい人の札で送り直さない').toBe(1)
      expect(w.api.mineHas(kind, w.owner, w.r1), '新しい人の名前で付かない').toBe(false)
      if (kind === 'staple') expect(mineBtn(w.ctx, 'staple'), '新しい人の画面に、前の人の成功の画面の ⭐ が残らない').toBeNull()
      else expect(isMinePressed(w.ctx, 'want'), '新しい人は付けていない').toBe(false)
    }
  })
})
