// 編集の預かりの計画（editPlan.ts）の全マスの表（2026-11-30、4-1 の C-F6c）。決まりの本体は docs/screen-design.md の 2.4 節（U13。ここに書き写さない）。
// 状態を持つ：はい（預かり・送信中・version）。期待は、計画の欄ごとに、設計書の決まりから別々に書く（実装を写さない）。
// 預かりに当てはめる所は、画面の表（edit-hidden-matrix・uncertain*）が確かめる。
// 表 1 返事：分け方 6 × 画面にいる 2 × 預かりがもうある 2 × 送った人が分かる 2 × 隠れて預けたのが唯一の置き場 2 ＝ 96（最後の軸は 2026-12-01、M1）
// 表 2 タブが隠れた：7 つの真偽の全部 ＝ 128／表 3 入力を直した：6 つの真偽 ＝ 64／表 4 開いたときの ①：3 つの真偽 ＝ 8／
// 表 5 開いたときの ②：6 つの真偽 ＝ 64／表 6 開いたら削除されていた：② 7 通り（なし・持ち主 3 × 読める 2）× ① 5 通り（なし・同じ人 2 × 読める 2）＝ 35
import { describe, expect, it } from 'vitest'
import { editFailureOf, planEditDeleted, planEditDraft, planEditForm, planEditHide, planEditLogin, planEditLoginStayed, planEditPending, planEditReply, planEditRepost, type EditDeletedNow, type EditOutcome } from './editPlan'
import { ApiError, NetworkError, SessionExpiredError } from './session'

const B = [true, false]
/** 名前つきの真偽の全部の組み合わせ */
function bools<K extends string>(names: readonly K[]): Record<K, boolean>[] {
  return names.reduce<Record<K, boolean>[]>((acc, n) => acc.flatMap((o) => B.map((v) => ({ ...o, [n]: v }))), [{} as Record<K, boolean>])
}

const OUTCOMES: EditOutcome[] = ['ok', 'uncertain', 'expired', 'forbidden', 'gone', 'refused']
const replyCells = OUTCOMES.flatMap((outcome) => bools(['alive', 'pendingExists', 'owned', 'hiddenOnly'] as const).map((b) => ({ outcome, ...b })))
describe('表 1：保存の返事の計画', () => {
  it('マスは 6 × 16 ＝ 96（ちょうど）', () => expect(replyCells).toHaveLength(96))
  it.each(replyCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planEditReply(c)
    // 送る前の預かりに戻すのは、サーバーに記録されていないと確かなときだけ（成功・結果が分からないは戻さない）
    expect(p.undoHide, '送る前に戻す').toBe(c.outcome !== 'ok' && c.outcome !== 'uncertain')
    // 戻すとき、離れていて隠れて預けたのが唯一の置き場なら、外さずに送っていない書きかけとして残す（M1。403 は戻す先がないので残さない＝下の drop で空にする）
    expect(p.keepUnsent, '送っていない書きかけとして残す').toBe(p.undoHide && !c.alive && c.hiddenOnly && c.outcome !== 'forbidden')
    // 預けるのは結果が分からないときだけ。離れていて預かりがもうあれば、新しく開いた画面の直しを上書きしない
    expect(p.write, '預ける').toBe(c.outcome === 'uncertain' && c.owned && (c.alive || !c.pendingExists))
    // 空にする：保存できた（離れていたら、ほかの画面が中身を変えていないときだけ〔受付が決める〕）・編集できない（いつも）・削除されていた（画面にいるときだけ。離れていたら入力は預かりにしか残らない）
    const drop = c.outcome === 'ok' ? (c.alive ? 'key' : 'ifUnchanged') : c.outcome === 'forbidden' || (c.outcome === 'gone' && c.alive) ? 'key' : 'none'
    expect(p.drop, '空にする').toBe(drop)
    expect(p.login, 'ログイン画面へ').toBe(c.outcome === 'expired' && c.alive)
    expect(p.write && p.drop !== 'none', '預けてすぐ空にしない').toBe(false)
  })
})

const hideCells = bools(['owned', 'ready', 'deleted', 'otherUser', 'sending', 'held', 'asLoaded'] as const)
describe('表 2：タブが隠れた・閉じるときの計画', () => {
  it('マスは 2 の 7 乗 ＝ 128（ちょうど）', () => expect(hideCells).toHaveLength(128))
  it.each(hideCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planEditHide(c)
    // 触らない：預ける人がいない・入力欄が出ていない・削除されたレシピ（戻す先がない）・別の人がログインしている
    if (!c.owned || !c.ready || c.deleted || c.otherUser) return expect(p).toBe('none')
    if (c.sending) return expect(p).toBe('whileSending')
    // 預けていなくて、入力が読んだ内容のまま：中身のない預かりを作らない
    expect(p).toBe(!c.held && c.asLoaded ? 'none' : 'write')
  })
})

const formCells = bools(['held', 'sending', 'ready', 'deleted', 'heldUnsent', 'asLoaded'] as const)
describe('表 3：入力を直したときの計画', () => {
  it('マスは 2 の 6 乗 ＝ 64（ちょうど）', () => expect(formCells).toHaveLength(64))
  it.each(formCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planEditForm(c)
    if (!c.held || c.sending || !c.ready || c.deleted) return expect(p).toBe('none')
    // 送っていない書きかけを、読んだ内容に戻した：空にする（送った中身のある預かりは残して書き直す）
    expect(p).toBe(c.heldUnsent && c.asLoaded ? 'drop' : 'write')
  })
})

const draftCells = bools(['present', 'sameUser', 'readable'] as const)
describe('表 4：開いたときの ①', () => {
  it('マスは 2 の 3 乗 ＝ 8（ちょうど）', () => expect(draftCells).toHaveLength(8))
  it.each(draftCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planEditDraft(c)
    if (!c.present) return expect(p).toEqual({ action: 'none', clear: false })
    // ① はこのレシピの画面で一度だけ使う：どの場合も空にする。別の人の入力は戻さない・読めないときは伝える
    expect(p).toEqual({ action: !c.sameUser ? 'mismatch' : c.readable ? 'restore' : 'unreadable', clear: true })
  })
})

const pendingCells = bools(['present', 'otherOwner', 'readable', 'restoredDraft', 'sameAsLoaded', 'alreadySaved'] as const)
describe('表 5：開いたときの ②', () => {
  it('マスは 2 の 6 乗 ＝ 64（ちょうど）', () => expect(pendingCells).toHaveLength(64))
  it.each(pendingCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planEditPending(c)
    if (!c.present) return expect(p).toBe('none')
    // 別の人のもの：捨てる（別の人の画面に前の人の入力を出さない）。読めない：捨てて伝える
    if (c.otherOwner) return expect(p).toBe('mismatch')
    if (!c.readable) return expect(p).toBe('unreadable')
    // ① の続き：入力は ① のもの（新しいほう）
    if (c.restoredDraft) return expect(p).toBe('continue')
    // 保存済みの内容と同じ：戻すものがない（期限がないので、残すと戻り続ける）
    if (c.sameAsLoaded) return expect(p).toBe('drop')
    expect(p).toBe(c.alreadySaved ? 'restoreAlreadySaved' : 'restore')
  })
})

const PENDINGS: EditDeletedNow['pending'][] = [null, ...(['same', 'other', 'unknown'] as const).flatMap((owner) => B.map((readable) => ({ owner, readable })))]
const DRAFTS: EditDeletedNow['draft'][] = [null, ...B.flatMap((sameUser) => B.map((readable) => ({ sameUser, readable })))]
const deletedCells = PENDINGS.flatMap((pending) => DRAFTS.map((draft) => ({ pending, draft })))
describe('表 6：開いたら削除されていた', () => {
  it('マスは 7 × 5 ＝ 35（ちょうど）', () => expect(deletedCells).toHaveLength(35))
  it.each(deletedCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planEditDeleted(c)
    // ② は 404 なので、あれば必ず空にする。① は、あれば必ず空にする
    expect(p.dropPending, '② を空にする').toBe(c.pending !== null)
    expect(p.clearDraft, '① を空にする').toBe(c.draft !== null)
    // ① があれば ① を先に見る（新しいほう）。同じ人で読めれば戻す
    const pendingOk = c.pending !== null && c.pending.owner === 'same' && c.pending.readable
    if (c.draft) {
      // ① が使えなければ、自分の読める ② で戻す（② は空にするので、戻さないと入力が消える。R3）
      expect(p.show).toBe(c.draft.sameUser && c.draft.readable ? 'draft' : pendingOk ? 'pending' : 'none')
      expect(p.notice).toBe(!c.draft.sameUser ? 'mismatch' : !c.draft.readable ? 'unreadable' : 'none')
      return
    }
    if (!c.pending) return expect(p).toEqual({ dropPending: false, clearDraft: false, show: 'none', notice: 'none' })
    // ② だけ：持ち主が同じで読めれば戻す。別の人は「戻しませんでした」、持ち主が読めない・形が読めないは「戻せませんでした」（黙って捨てない）
    const ok = c.pending.owner === 'same' && c.pending.readable
    expect(p.show).toBe(ok ? 'pending' : 'none')
    expect(p.notice).toBe(ok ? 'none' : c.pending.owner === 'other' ? 'mismatch' : 'unreadable')
  })
})

// 表 7（保存の失敗の返事の分け方 editFailureOf。R1）：通信切れ・札切れ・code のある 400・403・404・409・429・500 ＝ 8 マス
const editFails: [string, unknown, string][] = [
  ['通信切れ', new NetworkError(), 'uncertain'],
  ['札切れ', new SessionExpiredError(), 'expired'],
  ['400', new ApiError(400, 'x', 'x', {}, {}), 'refused'],
  ['403', new ApiError(403, 'x', 'x', {}, {}), 'forbidden'],
  ['404', new ApiError(404, 'x', 'x', {}, {}), 'gone'],
  ['409', new ApiError(409, 'x', 'x', {}, {}), 'refused'],
  ['429', new ApiError(429, 'x', 'x', {}, {}), 'refused'],
  ['500', new ApiError(500, 'x', 'x', {}, {}), 'uncertain'],
]
describe('表 7：保存の失敗の返事の分け方', () => {
  it('マスは 8（ちょうど）', () => expect(editFails).toHaveLength(8))
  it.each(editFails)('%s', (_n, e, want) => expect(editFailureOf(e)).toBe(want))
})

// 表 8〜10（R2）：札切れのログイン画面へ（2）・移れなかった（4）・投稿し直すの後始末（投稿し直している 2 × 移れなかった 2 × 外れたときの行き先 4 ＝ 16）
describe('表 8〜10：ログイン画面へ・投稿し直す', () => {
  it.each(B.map((owned) => ({ owned })))('札切れ %o', (c) => expect(planEditLogin(c)).toEqual({ save: c.owned }))
  it.each(B.flatMap((byLogout) => B.map((stayed) => ({ byLogout, stayed }))))('移れなかった %o', (c) => {
    // ログアウトを押したあとの窓は動かさない（① は残す）。移れずにこの画面に残ったら、預けた ① を外す（入力は画面にある）
    expect(planEditLoginStayed(c)).toBe(!c.byLogout && c.stayed)
  })
  const repostCells = B.flatMap((reposting) => B.flatMap((navFailed) => ([null, 'new', 'login', 'other'] as const).map((leftTo) => ({ reposting, navFailed, leftTo }))))
  it('投稿し直すのマスは 16（ちょうど）', () => expect(repostCells).toHaveLength(16))
  it.each(repostCells)('投稿し直す %o', (c) => {
    // 投稿し直していない：① に触らない。外れたとき：投稿画面・ログイン画面なら残す（そこで受け取る）、ほかへ移ったら捨てる。
    // まだ外れていない：投稿画面へ移れなかったときだけ捨てる（入力は画面にある）
    const want = !c.reposting ? false : c.leftTo !== null ? c.leftTo === 'other' : c.navFailed
    expect(planEditRepost(c)).toBe(want)
  })
})
