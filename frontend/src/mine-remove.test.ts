// 第 3 段階 3-3 の ②-1（画面）：マイ記録（`/me`）の「外す」「戻す」。SC101（外す→戻すの一言 8 秒・外した行が続く・戻す・2 回押し・別のタブで先に外されていた）・
// SC102（外す・戻すの失敗：分からない／404／429／401／外したレシピが戻す前に消された）・SC103（人が変わる・離れる・タブを替える・読み直している間の外す）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「マイ記録の『自分の定番』『作りたい』（`/me`）」の「外す」「戻す」「外すの失敗」「人が変わった・離れた」。
// 全マスの表は src/mine-remove-matrix.test.ts（外す・戻す）・src/mine-list-matrix.test.ts（一覧。外す・戻すの成功との順番）、標準の場面は src/mine-page-standard-scenes.test.ts。
// ここは、場面を 1 つずつ手で書いたもの。8 秒の一言は偽の時計（vi.advanceTimersByTimeAsync）で、境目（7.9 秒は残る・8 秒で消える）を縛る。待つのは時間でなく合図（gate）で。
// 名前と探し方の一覧（実装担当が守る）は src/testing/mineScenes.ts の「`/me` 側」の節。実装の画面がまだ無い間は、全部落ちる（落ちるテストを先に）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click, isDisabled, squash } from './testing/harness'
import { MINE_KINDS, MINE_LIMIT, MINE_LIMIT_DETAIL, MSG, type MineKind } from './testing/fakeApi'
import { UNCERTAIN_KINDS } from './testing/cooksScenes'
import {
  mineWorld, seedMineList, newestFirst, openMe, mePath, tabOfKind, tabBtn, meRows, meNotes, needRemoveBtn, rowText, noteText, needRestoreBtn, restoreBtn, meNote, needMore, needReload,
  retryBtns, isChangeOf, isHeadRead, pressRemoveHeld, removeRow, pressRestoreHeld, serverHead, switchUserTo, everyMeTrace, strayMeMessages, meTraceCount, panelHas, urlOf, alertText, csOf,
  mePanel, moreBtn, needNote, shownLeftMessages, leftMessageFor, NOTE_MS, TITLE_R2, UNSURE_WORD, type MineTab,
} from './testing/mineScenes'
import { MINE_RECIPE_GONE, MINE_RESTORE_UNSURE, mineEmpty, mineLoadFail, mineRemoved, mineUnsure } from './mineText'
import { freshChanges } from './changeLedger'

/** 結果が分からないときに、言い切ってはいけない言葉 */
const SAYS_FAILED = 'できませんでした'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

/** 見ている人 me の kind の一覧を n 件入れて、そのタブで `/me` を開く */
async function openWith(kind: MineKind, n = 3, o: { fakeTimers?: boolean } = {}) {
  if (o.fakeTimers) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const w = mineWorld()
  const rs = seedMineList(w, kind, n)
  const tab: MineTab = tabOfKind(kind)
  const ctx = await openMe(w, tab)
  return { w, rs, ctx, kind, tab, newest: newestFirst(rs) }
}
type Opened = Awaited<ReturnType<typeof openWith>>
const titleOf = (o: Opened, id: number) => o.rs.find((r) => r.id === id)!.title
const noteHas = (o: Opened, id: number) => meNote(o.ctx, o.tab, id) !== null
/** 偽の時計を進めて、描画を待つ */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms)
  await settle(4)
}

// ====================================================================== SC101：外す → 戻すの一言（8 秒）・外した行が続く・戻す・2 回押し・別のタブで先に外されていた
describe.each(MINE_KINDS)('SC101 外す（%s）', (kind) => {
  it('押している間は行が残り、「外す」は押せない（aria-disabled）。2 回押しは 1 回目だけ送る。204 で行を外し、「「題」を…から外しました」と「戻す」の一言が出る。ほかの行・もう一方の種類は変わらない', async () => {
    const o = await openWith(kind, 3)
    const other: MineKind = kind === 'want' ? 'staple' : 'want'
    o.w.api.seedMine(other, o.w.me, o.rs[2]) // もう一方の種類にも同じレシピがある
    const target = o.newest[0]
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    expect(gate.requests[0].method).toBe('DELETE')
    expect(gate.requests[0].path, '種類ごとの道').toBe(`/api/recipes/${target}/${kind}`)
    expect(meRows(o.ctx, o.tab), '送っている間は行が残る（204 まで外さない）').toEqual(o.newest)
    expect(isDisabled(needRemoveBtn(o.ctx, o.tab, target)), '送っている間は押せない').toBe(true)
    expect(needRemoveBtn(o.ctx, o.tab, target).hasAttribute('disabled'), 'disabled 属性にはしない（印がページの先頭へ飛ぶ）').toBe(false)
    expect(meNotes(o.ctx, o.tab), 'まだ一言は出ない').toEqual([])
    click(needRemoveBtn(o.ctx, o.tab, target))
    click(needRemoveBtn(o.ctx, o.tab, target))
    await settle(4)
    expect(gate.pending, '2 回・3 回押しても要求は 1 つ').toBe(1)
    expect(o.w.api.mineCalls(kind)).toHaveLength(1)
    gate.releaseAll()
    await settle(8)
    expect(meRows(o.ctx, o.tab), '行を外す。ほかの行は変わらない').toEqual(o.newest.slice(1))
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[2]), 'サーバーで外れた').toBe(false)
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(mineRemoved(kind, titleOf(o, target))))
    expect(needRestoreBtn(o.ctx, o.tab, target).tagName).toBe('BUTTON')
    expect(meNotes(o.ctx, o.tab)).toEqual([target])
    expect(o.w.api.mineHas(other, o.w.me, o.rs[2]), 'もう一方の種類は外れない').toBe(true)
    expect(o.w.api.mineCalls(other), 'もう一方の種類の要求は送らない').toHaveLength(0)
    expect(alertText(o.ctx)).toBe('')
    expect(strayMeMessages(o.ctx), '失敗の言葉は出ない').toEqual([])
  })

  it('一言に入る題はユーザーが書いた文：改行を残し（pre-wrap）、長い英数字は折り返す（overflow-wrap）。HTML のような題は字として出す（チェックリスト C7）', async () => {
    const w = mineWorld()
    const long = `一行目\n${'a'.repeat(200)}<b>太字</b>`
    const r = w.api.seedRecipe({ author: w.owner, title: long })
    w.api.seedMine(kind, w.me, r)
    const ctx = await openMe(w, tabOfKind(kind))
    await removeRow(ctx, kind, r.id)
    const note = needNote(ctx, tabOfKind(kind), r.id)
    // 題の文字を持つ要素のうち、いちばん内側のものが、共通の部品（UserText）と同じ指定を持つ
    const holders = [note, ...Array.from(note.querySelectorAll<HTMLElement>('*'))].filter((e) => (e.textContent ?? '').includes(long))
    const innermost = holders[holders.length - 1]
    expect(innermost, '題を含む要素がある').toBeDefined()
    expect(getComputedStyle(innermost).whiteSpace).toBe('pre-wrap')
    expect(getComputedStyle(innermost).overflowWrap).toBe('anywhere')
    expect(note.querySelector('b'), 'HTML として解釈しない').toBeNull()
    expect(note.textContent).toContain(mineRemoved(kind, long))
  })

  it('対：外し終えたあとは、ほかの行の「外す」を押せば送る（押せないままではない）', async () => {
    const o = await openWith(kind, 3)
    await removeRow(o.ctx, kind, o.newest[0])
    await removeRow(o.ctx, kind, o.newest[1])
    expect(meRows(o.ctx, o.tab)).toEqual([o.newest[2]])
    expect(o.w.api.mineCalls(kind)).toHaveLength(2)
  })

  it('1 件だけの一覧を外すと、行がなくなって「まだ…はありません」になり、「戻す」の一言は出る', async () => {
    const o = await openWith(kind, 1)
    await removeRow(o.ctx, kind, o.newest[0])
    expect(meRows(o.ctx, o.tab)).toEqual([])
    expect(panelHas(o.ctx, mineEmpty(o.tab)), '行がなくなったので、0 件の一言').toBe(true)
    expect(noteHas(o, o.newest[0])).toBe(true)
  })

  it('一言は 8 秒で消える：7.9 秒・7.999 秒は残り、8 秒ちょうどで消える。消えても、外した行は戻らない（対：消える前は「戻す」がある）', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    expect(NOTE_MS).toBe(8000)
    await removeRow(o.ctx, kind, target)
    expect(restoreBtn(o.ctx, o.tab, target), '前提：外した直後は「戻す」がある').not.toBeNull()
    await advance(7_900)
    expect(noteHas(o, target), '7.9 秒：残る').toBe(true)
    expect(restoreBtn(o.ctx, o.tab, target)).not.toBeNull()
    await advance(99)
    expect(noteHas(o, target), '7.999 秒：残る').toBe(true)
    await advance(1)
    expect(noteHas(o, target), '8 秒：消える').toBe(false)
    expect(restoreBtn(o.ctx, o.tab, target)).toBeNull()
    expect(meRows(o.ctx, o.tab), '外した行は戻らない').toEqual(o.newest.slice(1))
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1]), 'サーバーも外れたまま').toBe(false)
  })

  it('外した行が続けば、一言もレシピごとに別々に出る。先に外した行の「戻す」を、あとの一言で消さない。時計もレシピごと（先の一言は先に消える）', async () => {
    const o = await openWith(kind, 4, { fakeTimers: true })
    const [a, b] = [o.newest[0], o.newest[1]]
    await removeRow(o.ctx, kind, a) // t = 0
    await advance(3_000)
    await removeRow(o.ctx, kind, b) // t = 3 秒
    expect(meNotes(o.ctx, o.tab).sort(), '一言は 2 つ並ぶ').toEqual([a, b].sort())
    expect(noteText(o.ctx, o.tab, a)).toContain(squash(mineRemoved(kind, titleOf(o, a))))
    expect(noteText(o.ctx, o.tab, b)).toContain(squash(mineRemoved(kind, titleOf(o, b))))
    expect(restoreBtn(o.ctx, o.tab, a), '先に外した行の「戻す」が、あとの一言で消えない').not.toBeNull()
    expect(restoreBtn(o.ctx, o.tab, b)).not.toBeNull()
    await advance(4_900) // t = 7.9 秒
    expect(meNotes(o.ctx, o.tab)).toHaveLength(2)
    await advance(100) // t = 8 秒：a の分が消える
    expect(noteHas(o, a), 'a は 8 秒で消える').toBe(false)
    expect(noteHas(o, b), 'b は残る（b の時計は 3 秒から）').toBe(true)
    await advance(2_900) // t = 10.9 秒
    expect(noteHas(o, b)).toBe(true)
    await advance(100) // t = 11 秒：b の分が消える
    expect(noteHas(o, b)).toBe(false)
  })

  it('外した行が続いたとき、先に外した行の「戻す」を押すと、先に外した行だけが戻る（あとの一言は残る）', async () => {
    const o = await openWith(kind, 4)
    const [a, b] = [o.newest[0], o.newest[1]]
    await removeRow(o.ctx, kind, a)
    await removeRow(o.ctx, kind, b)
    click(needRestoreBtn(o.ctx, o.tab, a))
    await settle(10)
    expect(noteHas(o, a), '戻した行の一言は消える').toBe(false)
    expect(noteHas(o, b), 'あとの一言は残る').toBe(true)
    expect(o.w.api.mineHas(kind, o.w.me, o.rs.find((r) => r.id === a)!)).toBe(true)
    expect(o.w.api.mineHas(kind, o.w.me, o.rs.find((r) => r.id === b)!)).toBe(false)
    expect(meRows(o.ctx, o.tab), '先頭から読み直した並び（戻した a が先頭・外した b は出ない）').toEqual(serverHead(o.w.api, kind, o.w.me))
    expect(meRows(o.ctx, o.tab)[0]).toBe(a)
    expect(meRows(o.ctx, o.tab)).not.toContain(b)
  })

  it('外す → 戻す → また外す：2 回目の一言は、2 回目の外した時から 8 秒（1 回目の時計が残って、早く消えない）', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target) // t = 0（1 回目の一言）
    await advance(1_000)
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(10) // t = 1 秒：戻す（一言は消え、先頭から読み直す）
    expect(noteHas(o, target)).toBe(false)
    expect(meRows(o.ctx, o.tab)[0], '戻した行が先頭').toBe(target)
    await removeRow(o.ctx, kind, target) // t = 1 秒（2 回目の一言。9 秒で消える）
    expect(noteHas(o, target)).toBe(true)
    await advance(7_900) // t = 8.9 秒：1 回目の時計（8 秒）が残っていれば、ここで消えている
    expect(noteHas(o, target), '1 回目の時計で消えない').toBe(true)
    await advance(100) // t = 9 秒
    expect(noteHas(o, target)).toBe(false)
  })

  it('別のタブで先に外されていても、外すは 204 で同じ状態に落ち着く（エラーを出さない）：行が外れて、「戻す」の一言が出る', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    o.w.api.removeMineBehindTheScenes(kind, o.w.me, o.rs.find((r) => r.id === target)!)
    await removeRow(o.ctx, kind, target)
    expect(meRows(o.ctx, o.tab)).toEqual(o.newest.slice(1))
    expect(noteHas(o, target)).toBe(true)
    expect(alertText(o.ctx)).toBe('')
    expect(strayMeMessages(o.ctx), 'エラーの言葉を出さない').toEqual([])
    expect(o.w.api.mineCalls(kind)).toHaveLength(1)
  })
})

describe.each(MINE_KINDS)('SC101 戻す（%s）', (kind) => {
  it('押している間は一言が残り、「戻す」は押せない（aria-disabled）。2 回押しは 1 回目だけ送る。204 で一言が消え、一覧を先頭から読み直す（目印なしの GET）。戻した行が先頭に出る', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[1] // 先頭ではない行を外して戻す：戻すと先頭へ移る
    await removeRow(o.ctx, kind, target)
    expect(meRows(o.ctx, o.tab)).toEqual([o.newest[0], o.newest[2]])
    o.w.api.clearCalls()
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    expect(gate.requests[0].method).toBe('PUT')
    expect(gate.requests[0].path).toBe(`/api/recipes/${target}/${kind}`)
    expect(noteHas(o, target), '送っている間は一言が残る').toBe(true)
    expect(isDisabled(needRestoreBtn(o.ctx, o.tab, target)), '送っている間は押せない').toBe(true)
    expect(needRestoreBtn(o.ctx, o.tab, target).hasAttribute('disabled')).toBe(false)
    click(needRestoreBtn(o.ctx, o.tab, target))
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(4)
    expect(gate.pending, '2 回押しても要求は 1 つ').toBe(1)
    expect(o.w.api.mineGets(kind), '返事の前は、一覧を読み直さない').toHaveLength(0)
    gate.releaseAll()
    await settle(10)
    expect(noteHas(o, target), '204 で一言が消える').toBe(false)
    expect(o.w.api.mineHas(kind, o.w.me, o.rs.find((r) => r.id === target)!)).toBe(true)
    const reads = o.w.api.mineGets(kind)
    expect(reads, '先頭から読み直す（1 回）').toHaveLength(1)
    expect(reads[0].query.before, '目印なし').toBeUndefined()
    expect(meRows(o.ctx, o.tab), 'サーバーの並びのまま：付け直した行が先頭').toEqual([target, o.newest[0], o.newest[2]])
    expect(meRows(o.ctx, o.tab)).toEqual(serverHead(o.w.api, kind, o.w.me))
    expect(alertText(o.ctx)).toBe('')
  })

  it('読み進めて 40 件出していても、戻すのあとは先頭から読み直すので 20 件に閉じる（付け直した行が先頭）', async () => {
    const o = await openWith(kind, 45)
    click(needMore(o.ctx))
    await settle(8)
    expect(meRows(o.ctx, o.tab)).toHaveLength(40)
    const target = o.newest[5]
    await removeRow(o.ctx, kind, target)
    expect(meRows(o.ctx, o.tab)).toHaveLength(39)
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(10)
    expect(meRows(o.ctx, o.tab), '先頭から読み直して 20 件に閉じる').toEqual(serverHead(o.w.api, kind, o.w.me, 20))
    expect(meRows(o.ctx, o.tab)[0]).toBe(target)
  })

  it('対：8 秒たったあとは「戻す」がない（一言ごと消えている）。押す相手がないので、要求は増えない', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    await advance(8_000)
    expect(restoreBtn(o.ctx, o.tab, target)).toBeNull()
    expect(o.w.api.mineCalls(kind), '外すの 1 回だけ').toHaveLength(1)
  })
})

// ====================================================================== SC102：外す・戻すの失敗
describe.each(MINE_KINDS)('SC102 外すの失敗（%s）', (kind) => {
  it.each(UNCERTAIN_KINDS)('結果が分からない（$name）：行は残り、行の中に「…外せたか分かりません（もう一度押せます）」。「できませんでした」と言わない。押せる。押し直せば外れる（一言は出る）', async ({ saved, arm }) => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    arm(o.w.api, isChangeOf(kind, 'DELETE', target))
    await removeRow(o.ctx, kind, target)
    expect(meRows(o.ctx, o.tab), '行は残る（外れたか分からない）').toEqual(o.newest)
    expect(rowText(o.ctx, o.tab, target)).toContain(squash(mineUnsure(kind, false)))
    expect(rowText(o.ctx, o.tab, target)).not.toContain(SAYS_FAILED)
    expect(isDisabled(needRemoveBtn(o.ctx, o.tab, target)), 'そのまま押せる').toBe(false)
    expect(meNotes(o.ctx, o.tab), '外せていないので、戻すの一言は出さない').toEqual([])
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1]), '返事だけ消えたときは、サーバーでは外れている').toBe(!saved)
    // ほかの行には出ない
    expect(rowText(o.ctx, o.tab, o.newest[1])).not.toContain(squash(mineUnsure(kind, false)))
    // 押し直す：何回送っても同じ結果。外れて、一言が出て、行の失敗の一言は消える
    await removeRow(o.ctx, kind, target)
    expect(meRows(o.ctx, o.tab)).toEqual(o.newest.slice(1))
    expect(noteHas(o, target)).toBe(true)
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1])).toBe(false)
    expect(strayMeMessages(o.ctx)).toEqual([])
  })

  it('404（レシピが消えた。開いたままの古い画面から）：行を外し、「このレシピは削除されました」の一言（「戻す」は出さない）。送り直さない', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    o.w.api.removeBehindTheScenes(target)
    await removeRow(o.ctx, kind, target)
    expect(meRows(o.ctx, o.tab)).toEqual(o.newest.slice(1))
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RECIPE_GONE))
    expect(restoreBtn(o.ctx, o.tab, target), '消えたレシピは戻せない').toBeNull()
    expect(noteText(o.ctx, o.tab, target), '「外しました」とは言わない').not.toContain(squash(mineRemoved(kind, titleOf(o, target))))
    expect(noteText(o.ctx, o.tab, target)).not.toContain(UNSURE_WORD)
    expect(o.w.api.mineCalls(kind), '送り直さない').toHaveLength(1)
  })

  it('401（札が切れた・取り直せる）：札を取り直して 1 回だけやり直し、外れる。要求は 2 回', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    o.w.api.expireAccessTokens()
    o.w.api.clearCalls()
    await removeRow(o.ctx, kind, target)
    expect(o.w.api.mineCalls(kind), '最初の要求とやり直しの 2 回').toHaveLength(2)
    expect(meRows(o.ctx, o.tab)).toEqual(o.newest.slice(1))
    expect(noteHas(o, target)).toBe(true)
    expect(strayMeMessages(o.ctx)).toEqual([])
  })

  it('401（取り直せない）：ログイン画面へ（戻る先は同じ /me?tab=…）。ログイン後に自動では外さない（要求は 1 回のまま・サーバーは外れていない）', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    o.w.api.revokeAllSessions()
    o.w.api.clearCalls()
    await removeRow(o.ctx, kind, target)
    expect(o.ctx.pathname()).toBe('/login')
    expect(o.ctx.query().redirect).toBe(mePath(o.tab))
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1])).toBe(true)
    await o.ctx.logIn(o.w.me)
    await settle(8)
    expect(o.ctx.path()).toBe(mePath(o.tab))
    expect(meRows(o.ctx, o.tab), 'ログイン後も、行は残っている').toEqual(o.newest)
    expect(o.w.api.mineCalls(kind), 'ログイン後に自動では外さない').toHaveLength(1)
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1])).toBe(true)
  })
})

describe.each(MINE_KINDS)('SC102 戻すの失敗（%s）', (kind) => {
  /** 先頭の行を外して、一言を出した状態にする */
  async function withNote() {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    expect(noteHas(o, target), '前提：外したあとの一言が出ている').toBe(true)
    o.w.api.clearCalls()
    return { o, target }
  }

  it.each(UNCERTAIN_KINDS)('結果が分からない（$name）：一言は残り、「戻せたか分かりません（もう一度押せます）」が一言の中に出る。「戻す」は押せる。押し直せば戻る', async ({ saved, arm }) => {
    const { o, target } = await withNote()
    arm(o.w.api, isChangeOf(kind, 'PUT', target))
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(10)
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
    expect(noteText(o.ctx, o.tab, target)).not.toContain(SAYS_FAILED)
    expect(isDisabled(needRestoreBtn(o.ctx, o.tab, target)), 'そのまま押せる').toBe(false)
    expect(meRows(o.ctx, o.tab), '戻せたか分からないので、一覧には戻さない').toEqual(o.newest.slice(1))
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1]), '返事だけ消えたときは、サーバーには戻っている').toBe(saved)
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(10)
    expect(noteHas(o, target), '成功したら一言は消える').toBe(false)
    expect(meRows(o.ctx, o.tab)[0], '先頭から読み直して、戻した行が先頭').toBe(target)
    expect(o.w.api.mineCount(kind, o.w.me), '二重にならない').toBe(3)
  })

  it('429（上限）：「戻す」で断られたら、サーバーの detail をそのまま一言の中に出す（「分かりません」を付けない）。行は戻らない。サーバーは変わらない', async () => {
    const w = mineWorld()
    const rs = seedMineList(w, kind, MINE_LIMIT) // ちょうど上限（200）
    const tab = tabOfKind(kind)
    const ctx = await openMe(w, tab)
    const target = newestFirst(rs)[0]
    await removeRow(ctx, kind, target)
    expect(noteText(ctx, tab, target), '前提：外したあとの一言').toContain(squash(mineRemoved(kind, rs[rs.length - 1].title)))
    w.api.seedMine(kind, w.me, w.api.seedRecipe({ author: w.owner, title: '別のタブで入れた 1 件' })) // 外した分の空きが、別のタブで埋まった
    expect(w.api.mineCount(kind, w.me), '前提：また上限ちょうど').toBe(MINE_LIMIT)
    click(needRestoreBtn(ctx, tab, target))
    await settle(10)
    expect(noteText(ctx, tab, target), 'detail をそのまま').toContain(squash(MINE_LIMIT_DETAIL[kind]))
    expect(noteText(ctx, tab, target)).not.toContain(UNSURE_WORD)
    expect(noteText(ctx, tab, target)).not.toContain(squash(MINE_RESTORE_UNSURE))
    expect(w.api.mineHas(kind, w.me, rs[rs.length - 1]), '断られたので戻らない').toBe(false)
    expect(meRows(ctx, tab)).not.toContain(target)
  })

  it('404（外したレシピが、戻す前に消された）：一言を「このレシピは削除されました」に置きかえ、「戻す」は消す', async () => {
    const { o, target } = await withNote()
    o.w.api.removeBehindTheScenes(target)
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(10)
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RECIPE_GONE))
    expect(restoreBtn(o.ctx, o.tab, target), '「戻す」は消す').toBeNull()
    expect(noteText(o.ctx, o.tab, target), '外しました の文は置きかえる').not.toContain(squash(mineRemoved(kind, titleOf(o, target))))
    expect(o.w.api.mineCalls(kind), '送り直さない').toHaveLength(1)
  })

  it('401（札が切れた・取り直せる）：札を取り直して 1 回だけやり直し、戻る。要求は 2 回', async () => {
    const { o, target } = await withNote()
    o.w.api.expireAccessTokens()
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(12)
    expect(o.w.api.mineCalls(kind), '最初の要求とやり直しの 2 回').toHaveLength(2)
    expect(noteHas(o, target)).toBe(false)
    expect(meRows(o.ctx, o.tab)[0]).toBe(target)
  })

  it('401（取り直せない）：ログイン画面へ（戻る先は同じ /me?tab=…）。ログイン後に自動では戻さない（要求は 1 回のまま・サーバーは戻っていない）', async () => {
    const { o, target } = await withNote()
    o.w.api.revokeAllSessions()
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(10)
    expect(o.ctx.pathname()).toBe('/login')
    expect(o.ctx.query().redirect).toBe(mePath(o.tab))
    await o.ctx.logIn(o.w.me)
    await settle(8)
    expect(o.ctx.path()).toBe(mePath(o.tab))
    expect(o.w.api.mineCalls(kind), 'ログイン後に自動では戻さない').toHaveLength(1)
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1])).toBe(false)
    expect(meRows(o.ctx, o.tab), '外したままの一覧').toEqual(o.newest.slice(1))
  })

  it('戻すが 204 のあと、先頭からの読み直しが失敗したら：欄は「…を読み込めませんでした」と「もう一度読む」。戻したことは失われない（サーバーは戻っている）。押せば読み直せる', async () => {
    const { o, target } = await withNote()
    o.w.api.networkDown(isHeadRead(kind))
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(12)
    expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1])).toBe(true)
    expect(o.ctx.has(mineLoadFail(o.tab))).toBe(true)
    expect(retryBtns(o.ctx)).toHaveLength(1)
    expect(noteHas(o, target), '戻した（204）ので、一言は消える').toBe(false)
    click(retryBtns(o.ctx)[0])
    await settle(10)
    expect(meRows(o.ctx, o.tab)[0]).toBe(target)
  })
})

// ====================================================================== 8 秒の一言と、時間切れ・送っている間
describe.each(MINE_KINDS)('SC102 戻すの結果が分からない・時間切れのあとは、8 秒を数え直す（%s）', (kind) => {
  it('結果が分からない：失敗の返事が届いた時から 8 秒（7.9 秒は残る・8 秒で一言ごと消える）', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target) // t = 0
    await advance(5_000) // 外した一言の残りは 3 秒
    o.w.api.networkDown(isChangeOf(kind, 'PUT', target))
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(10) // t = 5 秒：戻すが失敗。ここから 8 秒を数え直す（13 秒まで）
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
    await advance(3_001) // t = 8.001 秒：もとの時計なら消えている
    expect(noteHas(o, target), 'もとの 8 秒では消えない（数え直し）').toBe(true)
    await advance(4_899) // t = 12.9 秒
    expect(noteHas(o, target), '数え直した 7.9 秒：残る').toBe(true)
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
    await advance(100) // t = 13 秒：数え直した 8 秒
    expect(noteHas(o, target), '数え直した 8 秒：消える').toBe(false)
  })
})

// 設計書 2.2 節「戻す」の決まり（2026-11-25 にユーザーが A で決定）：戻すを送っている間（時間切れまで最長 30 秒）は、8 秒がたっても一言を消さない（時計を止める）。
// 結果が届いたら、204 は一言を消し、分からない・429・404 は 8 秒を数え直す（429・404 の一言も、数え直した 8 秒で消える）。
describe.each(MINE_KINDS)('SC102 戻すを送っている間は、一言を消さない（設計書の決まり）（%s）', (kind) => {
  it('戻すを送ったまま 20 秒たっても、一言と「戻す」ボタンが残る（押せない状態）。204 が届くと一言が消え、一覧に戻る', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await advance(20_000)
    expect(noteHas(o, target), '送っている間に 8 秒たっても、一言は消えない').toBe(true)
    expect(isDisabled(needRestoreBtn(o.ctx, o.tab, target))).toBe(true)
    gate.releaseAll()
    await settle(12)
    expect(noteHas(o, target)).toBe(false)
    expect(meRows(o.ctx, o.tab)[0]).toBe(target)
  })

  it('時間切れ（30 秒）：一言は残り、「戻せたか分かりません（もう一度押せます）」が出る。そこから 8 秒で消える（7.9 秒は残る）', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    o.w.api.hangUntilTimeout(isChangeOf(kind, 'PUT', target))
    click(needRestoreBtn(o.ctx, o.tab, target))
    await advance(30_001)
    await settle(8)
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(MINE_RESTORE_UNSURE))
    expect(isDisabled(needRestoreBtn(o.ctx, o.tab, target)), 'また押せる').toBe(false)
    await advance(7_900)
    expect(noteHas(o, target), '時間切れから 7.9 秒：残る').toBe(true)
    await advance(100)
    expect(noteHas(o, target), '時間切れから 8 秒：消える').toBe(false)
  })

  it.each(['404', '429'] as const)('%s：送っている間は一言が残り、返事が届いたときから 8 秒で消える（7.9 秒は残る・8 秒で消える）。送っている間の 20 秒は数えない', async (how) => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await advance(20_000) // 送っている間：時計は止まっている
    expect(noteHas(o, target)).toBe(true)
    if (how === '404') gate.respond(404, { code: 'not_found', detail: MSG.notFound })
    else gate.respond(429, { code: 'collection_limit', detail: MINE_LIMIT_DETAIL[kind] })
    await settle(10)
    expect(noteText(o.ctx, o.tab, target), '返事が届いた：一言の中身が変わっている').toContain(squash(how === '404' ? MINE_RECIPE_GONE : MINE_LIMIT_DETAIL[kind]))
    await advance(7_900)
    expect(noteHas(o, target), `${how} の一言：7.9 秒は残る`).toBe(true)
    expect(noteText(o.ctx, o.tab, target)).toContain(squash(how === '404' ? MINE_RECIPE_GONE : MINE_LIMIT_DETAIL[kind]))
    await advance(100)
    expect(noteHas(o, target), `${how} の一言：数え直した 8 秒で消える`).toBe(false)
  })

  it('204：一言は返事が届いて消える（8 秒の時計は残らない）。そのあと 8 秒たっても、何も起きない（戻した行は残る）', async () => {
    const o = await openWith(kind, 3, { fakeTimers: true })
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    await advance(2_000)
    click(needRestoreBtn(o.ctx, o.tab, target))
    await settle(10)
    expect(noteHas(o, target)).toBe(false)
    await advance(9_000)
    expect(noteHas(o, target)).toBe(false)
    expect(meRows(o.ctx, o.tab)[0]).toBe(target)
  })
})

// ====================================================================== 押したボタンが消えたとき、印（フォーカス）が行き場を失わない（チェックリスト C3）
// 設計書 2.2 節は印の行き先を決めていない。ここでは「ページの先頭（body）へ落ちず、このパネルの中のどこかにある」だけを確かめる（行き先は実装に任せる。報告の「設計の分かれ道」F5）。
// 本物のブラウザで消えたボタンの印が先頭へ飛ぶ動きは jsdom でも再現できる（消えた要素にあった印は body になる）。
describe.each(MINE_KINDS)('C3 印の行き先（%s）：押したボタンが消えても、印がパネルの外・ページの先頭に落ちない', (kind) => {
  const stillInPanel = (o: Opened) => {
    const a = document.activeElement
    expect(a, '印がページの先頭（body）に落ちていない').not.toBe(document.body)
    expect(a?.isConnected, '印が消えた要素にない').toBe(true)
    expect(mePanel(o.ctx).contains(a), '印がタブのパネルの中にある').toBe(true)
  }

  it('「外す」を押して行が消えても、送っている間も、印は残る（行が消えたあとは、パネルの中の別の場所へ）', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[1]
    const btn = needRemoveBtn(o.ctx, o.tab, target)
    btn.focus()
    expect(document.activeElement, '前提：印は押すボタンにある').toBe(btn)
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    expect(document.activeElement, '送っている間（aria-disabled。disabled にしない）も、印は同じボタンにある').toBe(btn)
    gate.releaseAll()
    await settle(8)
    expect(meRows(o.ctx, o.tab)).not.toContain(target)
    stillInPanel(o)
  })

  it('最後の 1 件を外して、一覧が空になっても、印は落ちない', async () => {
    const o = await openWith(kind, 1)
    needRemoveBtn(o.ctx, o.tab, o.newest[0]).focus()
    await removeRow(o.ctx, kind, o.newest[0])
    expect(meRows(o.ctx, o.tab)).toEqual([])
    stillInPanel(o)
  })

  it('「戻す」を押して一言が消えても、印は落ちない（先頭から読み直している間も、読み終えたあとも）', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[1]
    await removeRow(o.ctx, kind, target)
    const btn = needRestoreBtn(o.ctx, o.tab, target)
    btn.focus()
    const head = o.w.api.hold(isHeadRead(kind))
    click(btn)
    await settle(8)
    expect(head.pending, '前提：204 のあと、先頭からの読み直しが返事を待っている').toBe(1)
    stillInPanel(o)
    head.releaseAll()
    await settle(8)
    expect(meRows(o.ctx, o.tab)[0]).toBe(target)
    stillInPanel(o)
  })

  it('読めないときの「もう一度読む」を押して、読めて、ボタンが消えても、印は落ちない', async () => {
    const o = await openWith(kind, 3)
    // 先頭から読み直して失敗させ、「もう一度読む」を出す
    const down = o.w.api.networkDown(isHeadRead(kind))
    click(needReload(o.ctx))
    await settle(8)
    down.remove()
    expect(o.ctx.has(mineLoadFail(o.tab)), '前提：読めなかった').toBe(true)
    const retry = retryBtns(o.ctx)[0]
    retry.focus()
    click(retry)
    await settle(8)
    expect(meRows(o.ctx, o.tab)).toEqual(o.newest)
    expect(retryBtns(o.ctx)).toHaveLength(0)
    stillInPanel(o)
  })

  it('最後のページの「もっと見る」を押して、ボタンが消えても、印は落ちない', async () => {
    const o = await openWith(kind, 21)
    const more = needMore(o.ctx)
    more.focus()
    click(more)
    await settle(8)
    expect(meRows(o.ctx, o.tab)).toHaveLength(21)
    expect(moreBtn(o.ctx), '前提：続きがなくなって、ボタンが消えた').toBeNull()
    stillInPanel(o)
  })
})

// ====================================================================== SC103：人が変わる・離れる・タブを替える・読み直している間の外す
describe.each(MINE_KINDS)('SC103 離れる・人が変わる・タブを替える・読み直している間（%s）', (kind) => {
  const otherKindOf = (k: MineKind): MineKind => (k === 'want' ? 'staple' : 'want')

  // 設計書 2.2 節「人が変わった・離れた」（2026-11-25 にユーザーが A で決定）：外す・戻すを送っている間に離れたあと、結果が分からない・404・429 のときは、移った先に一言を出す
  // （付ける・外す〔詳細〕と同じ文言・同じ関数 mineLeftMessage。429 は detail）。成功（204）は一言なし。札を取り直せない 401 は、ログイン画面へ動かさず、一言も出さない
  const leftErr = { '404': () => ({ code: 'not_found', detail: MSG.notFound }), '429': () => ({ code: 'collection_limit', detail: MINE_LIMIT_DETAIL[kind] }) }

  it('離れる（外す）：成功（204）は一言なし。分からない・404 は、移った先に一言（mineLeftMessage。「外しました」「分かりません」の言い方は出さない）。行・一言の部品は離れた先にない。ログイン画面へも動かない', async () => {
    for (const how of ['204', 'unsure', '404'] as const) {
      const o = await openWith(kind, 3)
      const target = o.newest[0]
      const title = titleOf(o, target)
      const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
      await o.ctx.router.push(urlOf(o.w.r2))
      await settle(6)
      if (how === '204') gate.release()
      else if (how === 'unsure') gate.fail()
      else gate.respond(404, leftErr['404']())
      await settle(8)
      expect(o.ctx.pathname(), `${how}：離れた先のまま`).toBe(urlOf(o.w.r2))
      expect(o.ctx.has(TITLE_R2), '離れた先の詳細は、そのまま出ている').toBe(true)
      expect(meTraceCount(o.ctx), `${how}：/me の行・一言の部品は 1 つもない`).toBe(0)
      expect(shownLeftMessages(o.ctx, kind, [title]), `${how}：離れた先の一言（成功は出さない）`).toEqual(leftMessageFor(how === '204' ? 'none' : how, kind, title))
      expect(strayMeMessages(o.ctx), `${how}：この画面の中の言い方は出さない`).toEqual([])
      expect(o.ctx.has(mineRemoved(kind, title)), `${how}：「外しました」を出さない`).toBe(false)
      expect(o.w.api.mineCalls(kind), `${how}：送り直さない`).toHaveLength(1)
      expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1]), `${how}：サーバー`).toBe(how === '204' ? false : true)
    }
  })

  it('離れる（戻す）：成功（204）は一言なし。分からない・404・429 は、移った先に一言（429 は detail）。サーバーでは 204 のときだけ戻っている。戻ったあと開き直した /me には、204 なら戻した行が先頭に出る', async () => {
    for (const how of ['204', 'unsure', '404', '429'] as const) {
      const o = await openWith(kind, 3)
      const target = o.newest[0]
      const title = titleOf(o, target)
      await removeRow(o.ctx, kind, target)
      const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
      await o.ctx.router.push(urlOf(o.w.r2))
      await settle(6)
      if (how === '204') gate.releaseAll()
      else if (how === 'unsure') gate.fail()
      else gate.respond(how === '404' ? 404 : 429, leftErr[how]())
      await settle(8)
      expect(o.ctx.pathname(), `${how}：離れた先のまま`).toBe(urlOf(o.w.r2))
      expect(meTraceCount(o.ctx), `${how}：/me の部品は離れた先にない`).toBe(0)
      expect(shownLeftMessages(o.ctx, kind, [title]), `${how}：離れた先の一言`).toEqual(leftMessageFor(how === '204' ? 'none' : how, kind, title))
      expect(strayMeMessages(o.ctx), `${how}：この画面の中の言い方は出さない（429 の detail だけは、離れた先の一言そのもの）`).toEqual(how === '429' ? [MINE_LIMIT_DETAIL[kind]] : [])
      expect(o.w.api.mineHas(kind, o.w.me, o.rs[o.rs.length - 1]), `${how}：サーバー`).toBe(how === '204')
      await o.ctx.router.push(mePath(o.tab))
      await settle(10)
      expect(meRows(o.ctx, o.tab), `${how}：開き直した一覧は、いまのサーバーのとおり`).toEqual(serverHead(o.w.api, kind, o.w.me))
      if (how === '204') expect(meRows(o.ctx, o.tab)[0], '戻した行が先頭').toBe(target)
    }
  })

  it('離れる（札を取り直せない 401）：離れた先で、ログイン画面へ動かさず、一言も出さない（外す・戻すとも）。要求は 1 回・サーバーは変わらない', async () => {
    for (const what of ['remove', 'restore'] as const) {
      const o = await openWith(kind, 3)
      const target = o.newest[0]
      if (what === 'restore') await removeRow(o.ctx, kind, target)
      const gate = what === 'remove' ? await pressRemoveHeld(o.ctx, o.w.api, kind, target) : await pressRestoreHeld(o.ctx, o.w.api, kind, target)
      await o.ctx.router.push(urlOf(o.w.r2))
      await settle(6)
      o.w.api.revokeAllSessions()
      gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
      await settle(10)
      expect(o.ctx.pathname(), `${what}：ログイン画面へ動かさない`).toBe(urlOf(o.w.r2))
      expect(shownLeftMessages(o.ctx, kind, [titleOf(o, target)]), `${what}：離れた先の一言を出さない`).toEqual([])
      expect(meTraceCount(o.ctx)).toBe(0)
      expect(o.w.api.mineCalls(kind), `${what}：送り直さない`).toHaveLength(what === 'remove' ? 1 : 2)
    }
  })

  it('A→B→A：外すを送っている間に離れて戻り、そのあと返事が届いても、戻った画面に外す側の一言・失敗の言葉を混ぜない', async () => {
    for (const how of ['204', 'unsure'] as const) {
      const o = await openWith(kind, 3)
      const target = o.newest[0]
      const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
      await o.ctx.router.push(urlOf(o.w.r2))
      await settle(6)
      await o.ctx.router.push(mePath(o.tab))
      await settle(8)
      if (how === '204') gate.release()
      else gate.fail()
      await settle(8)
      expect(meNotes(o.ctx, o.tab), `${how}：古い画面の返事で、新しい画面に一言（戻す）を出さない`).toEqual([])
      expect(strayMeMessages(o.ctx), `${how}：この画面の中の言い方を混ぜない`).toEqual([])
      expect(o.ctx.has(mineRemoved(kind, titleOf(o, target)))).toBe(false)
      // 古い画面は「離れた」扱い：分からないときだけ、離れた先（いまの画面）に一言（成功は出さない）
      expect(shownLeftMessages(o.ctx, kind, [titleOf(o, target)]), `${how}：離れた先の一言`).toEqual(leftMessageFor(how === '204' ? 'none' : how, kind, titleOf(o, target)))
    }
  })

  it('人が変わる：別の人でログインし直すと、前の人の行・一言（戻す）は出ない。新しい人の一覧だけが出る', async () => {
    const o = await openWith(kind, 3)
    const theirs = seedMineList(o.w, kind, 2, { user: o.w.other, prefix: '他人' })
    await removeRow(o.ctx, kind, o.newest[0])
    expect(meNotes(o.ctx, o.tab)).toEqual([o.newest[0]])
    let head!: ReturnType<typeof o.w.api.hold>
    await switchUserTo(o.ctx, o.w.other, mePath(o.tab), () => {
      head = o.w.api.hold(isHeadRead(kind)) // ログインのあとの、新しい人の一覧の最初の読み込みを止める
    })
    await settle(6)
    expect(head.pending, '前提：新しい人の一覧の読み込みが、返事を待っている').toBe(1)
    expect(everyMeTrace(o.ctx), '返事が届くまで、前の人の行・一言は出ない').toEqual([])
    head.releaseAll()
    await settle(8)
    expect(meRows(o.ctx, o.tab), '新しい人の一覧').toEqual(newestFirst(theirs))
    expect(meNotes(o.ctx, o.tab), '前の人の一言は出ない').toEqual([])
  })

  it('人が変わる（送っている間）：ログアウト→別の人のログインのあとに、前の人の外すの返事（成功も失敗も）が届いても、新しい人の画面に何も混ぜず、新しい人の札で送り直さない', async () => {
    for (const how of ['204', 'unsure'] as const) {
      const o = await openWith(kind, 3)
      // 作者（別の人）も、同じレシピを付けている：前の人の「外す」が新しい人の行を消さないことを見る
      o.w.api.seedMine(kind, o.w.owner, o.rs[o.rs.length - 1])
      const target = o.newest[0]
      const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
      await switchUserTo(o.ctx, o.w.owner, mePath(o.tab))
      await settle(6)
      expect(meRows(o.ctx, o.tab), '前提：新しい人の一覧に、同じレシピがある').toEqual([target])
      if (how === '204') gate.respond(204)
      else gate.fail()
      await settle(8)
      expect(meRows(o.ctx, o.tab), `${how}：新しい人の行は変わらない`).toEqual([target])
      expect(meNotes(o.ctx, o.tab), `${how}：一言を出さない`).toEqual([])
      expect(strayMeMessages(o.ctx), `${how}：失敗の言葉を出さない`).toEqual([])
      expect(o.w.api.mineCalls(kind), `${how}：新しい人の札で送り直さない`).toHaveLength(1)
      expect(o.w.api.mineHas(kind, o.w.owner, o.rs[o.rs.length - 1]), `${how}：新しい人の付けた状態は変わらない`).toBe(true)
    }
  })

  it('タブを替える（外す）：送っている間にもう一方のタブへ替え、返事が届いても、いま見えているタブには何も混ざらない。もとのタブへ戻ると、行が外れて一言が出ている', async () => {
    const o = await openWith(kind, 3)
    const otherKind = otherKindOf(kind)
    const otherTab = tabOfKind(otherKind)
    const others = seedMineList(o.w, otherKind, 2)
    const target = o.newest[0]
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    click(tabBtn(o.ctx, otherTab))
    await settle(8)
    expect(meRows(o.ctx, otherTab)).toEqual(newestFirst(others))
    gate.releaseAll()
    await settle(8)
    expect(everyMeTrace(o.ctx), 'いま見えているタブに、もとのタブの行・一言が混ざらない').toEqual(newestFirst(others).map((id) => `mine-row-${otherTab}-${id}`))
    expect(meNotes(o.ctx, otherTab)).toEqual([])
    click(tabBtn(o.ctx, o.tab))
    await settle(8)
    expect(meRows(o.ctx, o.tab), 'もとのタブでは、行が外れている').toEqual(o.newest.slice(1))
    expect(noteHas(o, target), 'もとのタブには、「戻す」の一言が出ている').toBe(true)
    expect(needRestoreBtn(o.ctx, o.tab, target)).not.toBeNull()
    expect(o.w.api.mineCalls(otherKind), 'もう一方の種類の要求は送らない').toHaveLength(0)
  })

  it('タブを替える（外すが分からない）：もとのタブへ戻ると、行は残り、行の中に「外せたか分かりません」。もう一方のタブには出ない', async () => {
    const o = await openWith(kind, 3)
    const otherKind = otherKindOf(kind)
    const otherTab = tabOfKind(otherKind)
    seedMineList(o.w, otherKind, 2)
    const target = o.newest[0]
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    click(tabBtn(o.ctx, otherTab))
    await settle(8)
    gate.fail()
    await settle(8)
    expect(strayMeMessages(o.ctx), 'いま見えているタブに失敗の言葉を出さない').toEqual([])
    click(tabBtn(o.ctx, o.tab))
    await settle(8)
    expect(meRows(o.ctx, o.tab)).toEqual(o.newest)
    expect(rowText(o.ctx, o.tab, target)).toContain(squash(mineUnsure(kind, false)))
  })

  it('タブを替える（戻す）：送っている間にもう一方のタブへ替えても、もとのタブへ戻ると、一言は消え、先頭から読み直した一覧に戻した行が先頭に出ている', async () => {
    const o = await openWith(kind, 3)
    const otherKind = otherKindOf(kind)
    const otherTab = tabOfKind(otherKind)
    const others = seedMineList(o.w, otherKind, 2)
    const target = o.newest[1]
    await removeRow(o.ctx, kind, target)
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    click(tabBtn(o.ctx, otherTab))
    await settle(8)
    gate.releaseAll()
    await settle(10)
    expect(meRows(o.ctx, otherTab), '見えているタブは変わらない').toEqual(newestFirst(others))
    click(tabBtn(o.ctx, o.tab))
    await settle(10)
    expect(noteHas(o, target)).toBe(false)
    expect(meRows(o.ctx, o.tab)).toEqual(serverHead(o.w.api, kind, o.w.me))
    expect(meRows(o.ctx, o.tab)[0]).toBe(target)
  })

  it('読み直している間の外す：外すを送っている間に「先頭から読み直す」を押すと、読み直したあとの同じ番号の行の「外す」も押せないまま（2 本目を送らない）。返事が届くと、その行が外れて一言が出る', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    click(needReload(o.ctx)) // 読み直しの返事は、外すの返事の前に届く（サーバーはまだ外していないので、読み直した一覧にも行がある）
    await settle(8)
    expect(meRows(o.ctx, o.tab), '読み直した一覧にも、まだ行がある').toContain(target)
    expect(isDisabled(needRemoveBtn(o.ctx, o.tab, target)), '読み直した行の「外す」も、送っている間は押せない').toBe(true)
    click(needRemoveBtn(o.ctx, o.tab, target))
    await settle(4)
    expect(gate.pending, '2 本目を送らない').toBe(1)
    expect(o.w.api.mineCalls(kind)).toHaveLength(1)
    gate.release()
    await settle(8)
    expect(meRows(o.ctx, o.tab), '読み直した一覧から、同じ番号の行が外れる').toEqual(o.newest.slice(1))
    expect(noteHas(o, target)).toBe(true)
    expect(isDisabled(needRemoveBtn(o.ctx, o.tab, o.newest[1])), 'ほかの行は押せる（対）').toBe(false)
  })

  it('読み直している間の外す（失敗）：読み直した行は、外すの失敗のあと、また押せる。行の中に「分かりません」', async () => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    click(needReload(o.ctx))
    await settle(8)
    gate.fail()
    await settle(8)
    expect(meRows(o.ctx, o.tab)).toEqual(o.newest)
    expect(isDisabled(needRemoveBtn(o.ctx, o.tab, target))).toBe(false)
    expect(rowText(o.ctx, o.tab, target)).toContain(squash(mineUnsure(kind, false)))
  })
})


// 外す・戻すを送っている間に離れて戻り（A→B→A）、戻った画面の最初の読み込みが、前の画面の外す・戻すより先にサーバーで読まれた
// （2026-11-28、再レビュー 1 回目の時点の見直しで見つけた。一覧の表で「最初の読み込みの間は外せないので、成功との順番はない」と除いていたが、
// 成功は前の画面の操作で、戻った画面の読み込みの前後に届く）。届いた順によらず、戻った画面はサーバーと同じ（外した行は出ない・戻した行は出る）
describe.each(MINE_KINDS)('A→B→A：前の画面の外す・戻すと、戻った画面の最初の読み込みの順番（%s）', (kind) => {
  it.each(['remove', 'restore'] as const)('%s：戻った画面の読み込みが先に読まれ、そのあと前の画面の成功が届く：戻った画面はサーバーと同じになる', async (op) => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    if (op === 'restore') await removeRow(o.ctx, kind, target) // 外してから「戻す」を送る
    const gate = op === 'remove' ? await pressRemoveHeld(o.ctx, o.w.api, kind, target) : await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await o.ctx.router.push(urlOf(o.w.r2))
    await settle(6)
    const head = o.w.api.hold(isHeadRead(kind))
    await o.ctx.router.push(mePath(o.tab))
    await settle(6)
    expect(head.pending, '前提：戻った画面の最初の読み込みが止まっている').toBe(1)
    head.releaseAll() // サーバーはまだ外す・戻すの前（読み込みの中身は前の状態）
    await settle(8)
    expect(meRows(o.ctx, o.tab).includes(target), '前提：読み込みの中身は、前の状態').toBe(op === 'remove')
    gate.release() // 前の画面の成功が、あとから届く
    await settle(12)
    expect(meRows(o.ctx, o.tab), 'サーバーと同じ並び（外した行は出ない・戻した行は出る）').toEqual(serverHead(o.w.api, kind, o.w.me))
  })

  // 2026-11-28、再レビュー 2 回目の R7（ユーザー決定 A）：結果が分からない返事でも合図を出す（サーバーでは済んでいたかもしれない）
  it.each(['remove', 'restore'] as const)('%s：前の画面の返事が「結果が分からない」（実はサーバーで済んでいた）：戻った画面は読み直してサーバーと同じになる', async (op) => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    const recipe = o.rs.find((r) => r.id === target)!
    if (op === 'restore') await removeRow(o.ctx, kind, target)
    const gate = op === 'remove' ? await pressRemoveHeld(o.ctx, o.w.api, kind, target) : await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await o.ctx.router.push(urlOf(o.w.r2))
    await settle(6)
    const head = o.w.api.hold(isHeadRead(kind))
    await o.ctx.router.push(mePath(o.tab))
    await settle(6)
    expect(head.pending, '前提：戻った画面の最初の読み込みが止まっている').toBe(1)
    head.releaseAll() // サーバーはまだ外す・戻すの前
    await settle(8)
    expect(meRows(o.ctx, o.tab).includes(target), '前提：読み込みの中身は、前の状態').toBe(op === 'remove')
    // サーバーでは済んだが、返事は届かない（通信切れ）
    if (op === 'remove') o.w.api.removeMineBehindTheScenes(kind, o.w.me, recipe)
    else o.w.api.seedMine(kind, o.w.me, recipe)
    gate.fail()
    await settle(12)
    expect(meRows(o.ctx, o.tab), 'サーバーと同じ並び').toEqual(serverHead(o.w.api, kind, o.w.me))
  })

  // 2026-11-28、再レビュー 2 回目の R4：合図が、戻った画面の最初の読み込みの最中に届く（その読み込みの返事は、外す・戻すの前の古い中身）
  it.each(['remove', 'restore'] as const)('%s：前の画面の成功が、戻った画面の最初の読み込みの最中に届き、そのあと古い中身の返事が届く：古い返事は捨て、サーバーと同じになる', async (op) => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    if (op === 'restore') await removeRow(o.ctx, kind, target)
    const gate = op === 'remove' ? await pressRemoveHeld(o.ctx, o.w.api, kind, target) : await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await o.ctx.router.push(urlOf(o.w.r2))
    await settle(6)
    const head = o.w.api.hold(isHeadRead(kind)) // 最初の読み込みだけを止める（合図のあとの読み直しは止めない）
    await o.ctx.router.push(mePath(o.tab))
    await settle(6)
    expect(head.pending, '前提：戻った画面の最初の読み込みが止まっている').toBe(1)
    const old = o.w.api.mineBody(kind, o.w.me) // 外す・戻すの前の中身
    gate.release() // 前の画面の成功（合図）が、読み込みの最中に届く
    await settle(8)
    head.releaseMapped(() => old) // 最初の読み込みの返事は、古い中身
    await settle(12)
    expect(meRows(o.ctx, o.tab), 'サーバーと同じ並び（古い返事で上書きしない）').toEqual(serverHead(o.w.api, kind, o.w.me))
  })

  // 2026-11-28、再レビュー 3 回目の小さい指摘：合図を出す・出さないを、純粋な関数だけでなく画面でも確かめる。
  // 合図は画面に出ないので、アプリの台帳の合図（docs/change-ledger.md）のうち、そのタブの鍵を持ち、どの読み手も当てていない（受ける画面がある）ものを数える。
  // 2026-11-30 に mineChanged.ts の合図を台帳に移した（鍵に人は入れない＝LG3）
  const signalOf = (o: Opened) => freshChanges(csOf(o.ctx).changes, 0).items.filter((i) => i.owner === null && i.keys.includes(`mine:${o.tab}`)).length

  // 離れたあとの「戻す」の 429（上限で断られた）：一覧は変わっていないので合図を出さない＝戻った画面は読み直さない。対：成功なら出す
  it.each([
    ['429（上限で断られた）', 0],
    ['（対）204（成功）', 1],
  ] as const)('restore：離れたあとに前の画面の戻すの返事が %s：合図は %s 回', async (how, want) => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await o.ctx.router.push(urlOf(o.w.r2))
    await settle(6)
    const before = signalOf(o)
    if (how.startsWith('429')) gate.respond(429, { code: 'collection_limit', detail: MINE_LIMIT_DETAIL[kind] })
    else gate.release()
    await settle(8)
    expect(signalOf(o) - before).toBe(want)
  })

  // 人が変わったあと（別の人でログインし直した）に届いた、前の人の外すの 404・結果が分からない：前の人の一覧は変わった（かもしれない）ので、
  // 合図を出す（R5）。鍵に人を入れないので（LG3）、いまの人のそのタブも 1 回余分に読み直すが、中身はいまの人の一覧のまま（ずれない）。
  // 対：429 は外す道では返らないので、戻すで確かめる
  it.each(['404', 'unsure'] as const)('remove：人が変わったあとに前の人の外すの返事が %s：そのタブの合図を 1 回出す', async (how) => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    const gate = await pressRemoveHeld(o.ctx, o.w.api, kind, target)
    await switchUserTo(o.ctx, o.w.owner, mePath(o.tab))
    await settle(6)
    const before = signalOf(o)
    if (how === '404') gate.respond(404, { code: 'not_found', detail: '見つかりませんでした' })
    else gate.fail()
    await settle(8)
    expect(signalOf(o) - before, 'そのタブの合図').toBe(1)
    expect(meRows(o.ctx, o.tab), 'いまの人の画面は、いまの人の一覧のまま').toEqual(serverHead(o.w.api, kind, o.w.owner))
  })
  // 2026-11-28、再レビュー 4 回目の小さい指摘：0 回の確かめだけでは、返事が届かなくても通る。届いたことの前提と、対（成功なら 1 回）を足した
  it.each([
    ['429（上限で断られた）', 0],
    ['（対）204（成功）', 1],
  ] as const)('restore：人が変わったあとに前の人の戻すの返事が %s：前の人の分の合図は %s 回', async (how, want) => {
    const o = await openWith(kind, 3)
    const target = o.newest[0]
    await removeRow(o.ctx, kind, target)
    const gate = await pressRestoreHeld(o.ctx, o.w.api, kind, target)
    await switchUserTo(o.ctx, o.w.owner, mePath(o.tab))
    await settle(6)
    expect(gate.pending, '前提：前の人の戻すの要求が、まだ止まっている').toBe(1)
    const before = signalOf(o)
    // 成功は respond(204) で返す（release は要求をサーバーへ流すが、前の人の札はログアウトで無効なので、成功にならない）
    if (how.startsWith('429')) gate.respond(429, { code: 'collection_limit', detail: MINE_LIMIT_DETAIL[kind] })
    else gate.respond(204)
    await settle(8)
    expect(gate.pending, '前提：返事が届いた').toBe(0)
    expect(signalOf(o) - before).toBe(want)
  })
})
