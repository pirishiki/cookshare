// 投稿の預かりの計画（postPlan.ts）の全マスの表（2026-11-30、4-1 の C-F6b）。決まりの本体は docs/screen-design.md の 2.4 節（ここに書き写さない）。
// 状態を持つ：はい（預かり・番号札・送信中）。
// 表 1（返事）：返事の分け方 6（成功・中身がちがう 200・結果が分からない・札切れ・番号札の 404・それ以外の確かな失敗）×
//   画面にいる 2 × 編集の預かりに引き継げる 2 × 同じ札の投稿の預かりがもうある 2 × 隠れて預けたのが唯一の置き場 2 ＝ 96 マス（最後の軸は 2026-12-01、M1）。
//   「引き継げる」は中身がちがう 200 のときだけ画面が調べる（ほかは false を渡す）が、除かずに流し、ほかの返事では計画に効かないことを確かめる。
// 期待は、計画の欄ごとに、設計書の決まりから別々に書く（実装を写さない）。預かりに当てはめる所は、画面の表（post-hidden-*・uncertain*）が確かめる
import { describe, expect, it } from 'vitest'
import { planPostDraft, planPostEdit, planPostHide, planPostPending, planPostReply, type PostOutcome } from './postPlan'

const OUTCOMES: PostOutcome[] = ['ok', 'okDiffers', 'uncertain', 'expired', 'gone', 'refused']
const replyCells = OUTCOMES.flatMap((outcome) => [true, false].flatMap((alive) => [true, false].flatMap((canHandOff) => [true, false].flatMap((pendingExists) => [true, false].map((hiddenOnly) => ({ outcome, alive, canHandOff, pendingExists, hiddenOnly }))))))

describe('表 1：返事の計画', () => {
  it('マスは 6 × 2 × 2 × 2 × 2 ＝ 96（ちょうど）', () => expect(replyCells).toHaveLength(96))
  it.each(replyCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planPostReply(c)
    const reached = c.outcome === 'ok' || c.outcome === 'okDiffers' || c.outcome === 'uncertain' // サーバーに届いたかもしれない
    const handOff = c.outcome === 'okDiffers' && c.canHandOff
    // 送っていない書きかけを「送った」にするのは、届いたかもしれないときだけ
    expect(p.noteSent, '送ったものにする').toBe(reached)
    // 送っている間に隠れて書いた預かりを戻すのは、サーバーに記録されていないと確かなときだけ
    expect(p.undoHide, '送る前の預かりに戻す').toBe(!reached)
    // 戻すとき、離れていて隠れて預けたのが唯一の置き場なら、外さずに送っていない書きかけとして残す（離れた画面の入力は、もう預かりにしか残っていない。M1）
    expect(p.keepUnsent, '送っていない書きかけとして残す').toBe(!reached && !c.alive && c.hiddenOnly)
    // 編集の預かりへの引き継ぎは、中身がちがう 200 で、前の編集の直しかけがないときだけ
    expect(p.handOff, '編集の預かりに引き継ぐ').toBe(handOff)
    // 投稿の預かりに書くのは、結果が分からない・中身がちがうのに引き継げないとき。離れていて同じ札の預かりがもうあれば、新しく開いた画面の直しを上書きしない
    const keepInPost = c.outcome === 'uncertain' || (c.outcome === 'okDiffers' && !c.canHandOff)
    expect(p.write, '投稿の預かりに書く').toBe(keepInPost && (c.alive || !c.pendingExists))
    // 外す：保存できた（引き継いだ）札の預かり。離れていたら、中身が送ったままのときだけ。番号札の 404 は、画面にいるときだけ（離れていたら入力は預かりにしか残っていない）
    const usedUp = c.outcome === 'ok' || handOff
    expect(p.drop, '外す').toBe(usedUp ? (c.alive ? 'key' : 'ifUnchanged') : c.outcome === 'gone' && c.alive ? 'key' : 'none')
    // 新しい番号札は、番号札の 404 で画面にいるときだけ
    expect(p.newKey, '新しい札').toBe(c.outcome === 'gone' && c.alive)
    // ログイン画面へ預けて移るのは、札切れで画面にいるときだけ
    expect(p.login, 'ログイン画面へ').toBe(c.outcome === 'expired' && c.alive)
    // 書くと外すは同時にしない（書いた預かりをすぐ外して、入力が黙って消えない）
    expect(p.write && p.drop !== 'none', '書いてすぐ外さない').toBe(false)
  })
})

// 表 2（タブが隠れた・閉じる）：預ける人がいる 2 × 入力欄が出ている 2 × 別の人がログイン中 2 × 送っている 2 × もう預けている 2 × 入力が変えていない形 2 ＝ 64 マス
const B = [true, false]
const hideCells = B.flatMap((owned) => B.flatMap((ready) => B.flatMap((otherUser) => B.flatMap((sending) => B.flatMap((held) => B.map((unchanged) => ({ owned, ready, otherUser, sending, held, unchanged })))))))
describe('表 2：タブが隠れた・閉じるときの計画', () => {
  it('マスは 2 の 6 乗 ＝ 64（ちょうど）', () => expect(hideCells).toHaveLength(64))
  it.each(hideCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planPostHide(c)
    // 触らない：預ける人がいない・入力欄が出ていない・別の人がログインしている（その人の画面に前の人の入力を預けない）
    if (!c.owned || !c.ready || c.otherUser) return expect(p).toBe('none')
    // 送っている間は、送った札・送った中身で預ける（いまの入力ではない）
    if (c.sending) return expect(p).toBe('whileSending')
    // 預けていない：入力があるときだけ、送っていない書きかけとして預ける
    if (!c.held) return expect(p).toBe(c.unchanged ? 'none' : 'writeUnsent')
    // 預けている：いまの入力で書き直す（変えていない形に戻していても、隠れる時点の中身を残す）
    expect(p).toBe('write')
  })
})

// 表 3（預けているあいだに入力を直した）：預けている 2 × 送っている 2 × 送ったことのある札 2 × 変えていない形 2 ＝ 16 マス
const editCells = B.flatMap((held) => B.flatMap((sending) => B.flatMap((heldSent) => B.map((unchanged) => ({ held, sending, heldSent, unchanged })))))
describe('表 3：入力を直したときの計画', () => {
  it('マスは 2 の 4 乗 ＝ 16（ちょうど）', () => expect(editCells).toHaveLength(16))
  it.each(editCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planPostEdit(c)
    // 預けていない・送っている（返事の後始末に任せる）：何もしない
    if (!c.held || c.sending) return expect(p).toBe('none')
    // 送っていない書きかけを、変えていない形に戻した：外す（送ったことのある預かりは、札を持つので残して書き直す）
    expect(p).toBe(!c.heldSent && c.unchanged ? 'drop' : 'write')
  })
})

// 表 4（開いたときの ①＝ログイン画面へ移る前の預かり）：ある 2 × ログインして開いた 2 × 同じ人 2 × この画面の預かり 2 × 読める 2 × 親を読み直す 2 ＝ 64 マス
const draftCells = B.flatMap((present) => B.flatMap((owned) => B.flatMap((sameUser) => B.flatMap((mine) => B.flatMap((readable) => B.map((keepForParent) => ({ present, owned, sameUser, mine, readable, keepForParent })))))))
describe('表 4：開いたときの ①', () => {
  it('マスは 2 の 6 乗 ＝ 64（ちょうど）', () => expect(draftCells).toHaveLength(64))
  it.each(draftCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planPostDraft(c)
    if (!c.present || !c.owned) return expect(p).toEqual({ action: 'none', clear: false })
    // 別のアカウントの預かり：戻さずに捨てる（別の人の画面に前の人の入力を出さない）
    if (!c.sameUser) return expect(p).toEqual({ action: 'mismatch', clear: true })
    // 別の画面（ほかの親・ふつうの投稿）の預かり：使わず、消さない（その画面で戻る＝黙って消さない）
    if (!c.mine) return expect(p).toEqual({ action: 'leave', clear: false })
    // 読める：戻す。親を読み直すときは、読めるまで空にしない（親が見つからないと、入力がメモリにしか残らない）
    if (c.readable) return expect(p).toEqual({ action: 'restore', clear: !c.keepForParent })
    // 読めない：戻せなかったと伝えて捨てる（黙って捨てない）
    expect(p).toEqual({ action: 'unreadable', clear: true })
  })
})

// 表 5（開いたときの ②＝結果が分からない失敗のあとの預かり）：ある 2 × 読める 2 × 期限切れ 2 × 親を読み直す 2 ＝ 16 マス
const pendingCells = B.flatMap((found) => B.flatMap((readable) => B.flatMap((expired) => B.map((needParent) => ({ found, readable, expired, needParent })))))
describe('表 5：開いたときの ②', () => {
  it('マスは 2 の 4 乗 ＝ 16（ちょうど）', () => expect(pendingCells).toHaveLength(16))
  it.each(pendingCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planPostPending(c)
    if (!c.found || !c.readable) return expect(p).toBe('none')
    // 期限切れ：札は使わない。預かりは、親を読み直すときは読めるまで残し、そうでなければ外す（入力はどちらも戻す）
    if (c.expired) return expect(p).toBe(c.needParent ? 'expiredKeep' : 'expiredDrop')
    expect(p).toBe('restore')
  })
})
