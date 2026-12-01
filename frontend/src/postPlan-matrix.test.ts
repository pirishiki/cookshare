// 投稿の預かりの計画（postPlan.ts）の全マスの表（2026-11-30、4-1 の C-F6b）。決まりの本体は docs/screen-design.md の 2.4 節（ここに書き写さない）。
// 状態を持つ：はい（預かり・番号札・送信中）。
// 表 1（返事）：返事の分け方 6（成功・中身がちがう 200・結果が分からない・札切れ・番号札の 404・それ以外の確かな失敗）×
//   画面にいる 2 × 編集の預かりに引き継げる 2 × 同じ札の投稿の預かりがもうある 2 × 隠れて預けたのが唯一の置き場 2 ＝ 96 マス（最後の軸は 2026-12-01、M1）。
//   「引き継げる」は中身がちがう 200 のときだけ画面が調べる（ほかは false を渡す）が、除かずに流し、ほかの返事では計画に効かないことを確かめる。
// 期待は、計画の欄ごとに、設計書の決まりから別々に書く（実装を写さない）。預かりに当てはめる所は、画面の表（post-hidden-*・uncertain*）が確かめる
import { describe, expect, it } from 'vitest'
import { planPostDraft, planPostEdit, planPostHide, planPostLogin, planPostLoginStayed, planPostParent, planPostPending, planNoteSent, planPostReply, planPostSync, planUndoSending, postFailureOf, whileSendingSince, type PostOutcome, type UndoSendingPlan } from './postPlan'
import { ApiError, NetworkError, SessionExpiredError } from './session'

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
    // 外す：保存できた（引き継いだ）札の預かり。離れていたら、ほかの画面が中身を変えていないときだけ〔受付が決める〕。番号札の 404 は、画面にいるときだけ（離れていたら入力は預かりにしか残っていない）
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

// 表 2（タブが隠れた・閉じる）：預ける人がいる 2 × 入力欄が出ている 2 × 別の人がログイン中 2 × 送っている 2 × もう預けている 2 × 入力が変えていない形 2 ×
//   札を別の画面が使い終えたか 3（まだ・同じ中身・直してある。2026-12-01、S3）＝ 192 マス
const B = [true, false]
const USED = ['no', 'same', 'changed'] as const
const hideCells = B.flatMap((owned) => B.flatMap((ready) => B.flatMap((otherUser) => B.flatMap((sending) => B.flatMap((held) => B.flatMap((unchanged) => USED.map((used) => ({ owned, ready, otherUser, sending, held, unchanged, used }))))))))
describe('表 2：タブが隠れた・閉じるときの計画', () => {
  it('マスは 2 の 6 乗 × 3 ＝ 192（ちょうど）', () => expect(hideCells).toHaveLength(192))
  it.each(hideCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planPostHide(c)
    // 触らない：預ける人がいない・入力欄が出ていない・別の人がログインしている（その人の画面に前の人の入力を預けない）
    if (!c.owned || !c.ready || c.otherUser) return expect(p).toBe('none')
    // 送っている間は、送った札・送った中身で預ける（いまの入力ではない）
    if (c.sending) return expect(p).toBe('whileSending')
    // 札を別の画面が使い終えた：送った中身のままなら書き戻さない（投稿済みを「戻しました」で出さない）。直してあれば送ったものとして書く
    if (c.used === 'same') return expect(p).toBe('none')
    if (c.used === 'changed') return expect(p).toBe('write')
    // 預けていない：入力があるときだけ、送っていない書きかけとして預ける
    if (!c.held) return expect(p).toBe(c.unchanged ? 'none' : 'writeUnsent')
    // 預けている：いまの入力で書き直す（変えていない形に戻していても、隠れる時点の中身を残す）
    expect(p).toBe('write')
  })
})

// 表 3（預けているあいだに入力を直した）：預けている 2 × 送っている 2 × 送ったことのある札 2 × 変えていない形 2 × 札を使い終えたか 3（S3）＝ 48 マス
const editCells = B.flatMap((held) => B.flatMap((sending) => B.flatMap((heldSent) => B.flatMap((unchanged) => USED.map((used) => ({ held, sending, heldSent, unchanged, used }))))))
describe('表 3：入力を直したときの計画', () => {
  it('マスは 2 の 4 乗 × 3 ＝ 48（ちょうど）', () => expect(editCells).toHaveLength(48))
  it.each(editCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planPostEdit(c)
    // 預けていない・送っている（返事の後始末に任せる）：何もしない
    if (!c.held || c.sending) return expect(p).toBe('none')
    // 札を別の画面が使い終えた：送った中身のままなら書き戻さない・直してあれば書く（S3）
    if (c.used !== 'no') return expect(p).toBe(c.used === 'same' ? 'none' : 'write')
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

// 表 5（開いたときの ②＝結果が分からない失敗のあとの預かり）：ある 2 × 読める 2 × 期限切れ 2 × 親を読み直す 2 ＝ 16 マス。画面は「ある」「読める」を真で渡す（見つけて読めたときだけ呼ぶ）ので、製品で起きるのは 4 マス。残りは、計画が偽のときに何もしないことを確かめる（S1）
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

// 表 6（失敗の返事の分け方 postFailureOf。2026-12-01、C-F6 のレビューの推奨 R1）：
//   失敗（通信切れ・札切れ・code のある 4xx／5xx の 6 つ × fields 6 通り）× 送った中身（何も付けない・親の欄・親の欄と revengeOf・revengeOf だけ）＝ (2 ＋ 6 × 6) × 4 ＝ 152 マス。
//   「revengeOf だけ」は画面が送らない（revengeOf は親の欄と一緒にだけ付ける＝NewView の sentRevenge）が、除かずに流し、revengeOf の断りとして読むことを確かめる
const STATUSES = [400, 403, 404, 409, 429, 500] as const
const FIELDS: Record<string, Record<string, string>> = {
  なし: {},
  revengeOf: { revengeOf: 'その記録は使えません' },
  parentRecipeId: { parentRecipeId: '見つかりません' },
  両方: { revengeOf: 'x', parentRecipeId: 'y' },
  parentVersion: { parentVersion: 'x' },
  title: { title: '長すぎます' },
}
const SENT = [
  { revenge: false, parent: false },
  { revenge: false, parent: true },
  { revenge: true, parent: true },
  { revenge: true, parent: false },
]
type Fail = { kind: 'network' } | { kind: 'expired' } | { kind: 'api'; status: number; fields: string }
const FAILS: Fail[] = [{ kind: 'network' }, { kind: 'expired' }, ...STATUSES.flatMap((status) => Object.keys(FIELDS).map((fields) => ({ kind: 'api' as const, status, fields })))]
const failCells = FAILS.flatMap((fail) => SENT.map((sent) => ({ fail, sent })))
const errorOf = (f: Fail): unknown =>
  f.kind === 'network' ? new NetworkError() : f.kind === 'expired' ? new SessionExpiredError() : new ApiError(f.status, 'x', 'だめです', FIELDS[f.fields], {})
describe('表 6：投稿の失敗の返事の分け方', () => {
  it('マスは (2 ＋ 6 × 6) × 4 ＝ 152（ちょうど）', () => expect(failCells).toHaveLength(152))
  it.each(failCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const r = postFailureOf(errorOf(c.fail), c.sent)
    const api = c.fail.kind === 'api' ? c.fail : null
    const keys = api ? Object.keys(FIELDS[api.fields]) : []
    // revengeOf の断り：revengeOf を送って、400・404 で fields が revengeOf だけ（親の欄の断りと一緒なら、親の側として読む）
    const revengeRefused = !!api && c.sent.revenge && (api.status === 400 || api.status === 404) && keys.includes('revengeOf') && !keys.some((k) => k.startsWith('parent'))
    expect(r.revengeRefused, 'revengeOf の断り').toBe(revengeRefused)
    // 親が見つからない：親の欄を送って、404 で fields に parentRecipeId
    const parentMissing = !!api && c.sent.parent && api.status === 404 && keys.includes('parentRecipeId')
    expect(r.parentMissing, '親が見つからない').toBe(parentMissing)
    // 結果が分からない：通信切れと 5xx（サーバーが断ったと確かでない）。札切れは確か。番号札の 404 は、上の 2 つでない 404 だけ
    const want = c.fail.kind === 'network' || api?.status === 500 ? 'uncertain' : c.fail.kind === 'expired' ? 'expired' : api?.status === 404 && !revengeRefused && !parentMissing ? 'gone' : 'refused'
    expect(r.outcome).toBe(want)
  })
})

// 表 7〜10（2026-12-01、C-F6 のレビューの推奨 R2：画面が自分で決めていた後始末を計画にした）
// 表 7 親を読んだあと：結果 4 × 5 つの真偽 ＝ 128／表 8 親の欄の同期：4／表 9 ログインし直す道：8／表 10 ログイン画面へ移れなかった：4
const PARENT_RESULTS = ['ok', 'notfound', 'failed', 'switched'] as const
const parentCells = PARENT_RESULTS.flatMap((result) =>
  B.flatMap((draftPending) => B.flatMap((expiredKey) => B.flatMap((keepInput) => B.flatMap((owned) => B.map((restoredPending) => ({ result, draftPending, expiredKey, keepInput, owned, restoredPending })))))),
)
describe('表 7：親を読んだあとの後始末', () => {
  it('マスは 4 × 2 の 5 乗 ＝ 128（ちょうど）', () => expect(parentCells).toHaveLength(128))
  it.each(parentCells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planPostParent(c)
    // 読めた：残していた ① は入力欄に移し終えた・期限切れの札の ② は外す（入力は画面にあり、札は新しくした）
    expect(p.clearDraft, '① を空にする').toBe(c.result === 'ok' && c.draftPending)
    expect(p.dropExpired, '期限切れの ② を外す').toBe(c.result === 'ok' && c.expiredKey)
    // 見つからない：預かりの入力を戻していたら、ふつうの投稿の預かりに移す（親の画面は開けない＝黙って使われないままにしない）
    const handOver = c.result === 'notfound' && c.keepInput && c.owned
    expect(p.movePendingToPlain, '② を移す').toBe(handOver && c.restoredPending)
    expect(p.rewriteDraftAsPlain, '① を移す').toBe(handOver && c.draftPending)
  })
})
describe('表 8〜10：親の欄の同期・ログインし直す道', () => {
  it.each(B.flatMap((held) => B.map((sending) => ({ held, sending }))))('同期 %o', (c) => {
    // 預けていて、送っていないときだけ（送っている間は、送った時点の親の欄のまま返事の後始末に任せる）
    expect(planPostSync(c)).toBe(c.held && !c.sending)
  })
  it.each(B.flatMap((otherUser) => B.flatMap((keepForm) => B.map((owned) => ({ otherUser, keepForm, owned })))))('ログインし直す %o', (c) => {
    const p = planPostLogin(c)
    // 別の人がログインしている：その人を追い出さず、預かりにも触らない
    expect(p).toEqual(c.otherUser ? { save: false, go: false } : { save: c.keepForm && c.owned, go: true })
  })
  it.each(B.flatMap((saved) => B.map((draftPending) => ({ saved, draftPending }))))('移れなかった %o', (c) => {
    // このとき預けたものだけ外す。前からの ①（親を読めるまで残しているもの）は消さない
    expect(planPostLoginStayed(c)).toBe(c.saved && !c.draftPending)
  })
})

// 送っている間の後始末（2026-12-01、C-F6 の再レビュー 1 回目の推奨 2：前は画面の中で決めていた）。投稿・編集の両方が使う。
// 離れた画面が新しい画面の直しを書きかえないことは、受付（stash.ts）が守る（src/left-hidden-matrix.test.ts の表 2・src/stash.test.ts）
describe('表：送っている間の後始末', () => {
  const undoCells = B.flatMap((wrote) => B.flatMap((hasPre) => B.flatMap((keepUnsent) => B.map((owned) => ({ wrote, hasPre, keepUnsent, owned })))))
  it('送る前に戻す：マスは 2 × 2 × 2 × 2 ＝ 16（ちょうど）', () => expect(undoCells).toHaveLength(16))
  it.each(undoCells.map((c) => [JSON.stringify(c), c] as const))('送る前に戻す %s', (_n, c) => {
    // 隠れて書いていなければ、戻すものはない。書いていれば、送る前の預かりがあればそれに戻す（前の送信は届いたかもしれない）。
    // なければ、離れた画面の入力の唯一の置き場として残す（M1。持ち主の分かるときだけ）。それ以外は外す（この送信はサーバーに記録されていない）
    const want: UndoSendingPlan = !c.wrote ? 'none' : c.hasPre ? 'restorePre' : c.keepUnsent && c.owned ? 'writeUnsent' : 'remove'
    expect(planUndoSending(c)).toBe(want)
  })
  it.each([
    ['預かりなし', null, 50],
    ['送ったことのある預かり', { savedAt: 10 }, 10],
    ['送っていない書きかけ', { savedAt: 10, sent: false as const }, 50],
  ] as const)('隠れたときの預けた時刻：%s', (_n, pre, want) => {
    // 前に送った札なら、その時刻のまま（期限を延ばさない）。それ以外は送った時刻（それまでサーバーに札はなかった）
    expect(whileSendingSince(pre, 50)).toBe(want)
  })
  it.each([
    ['預かりなし', null, false],
    ['送ったことのある預かり', {}, false],
    ['送っていない書きかけ', { sent: false as const }, true],
  ] as const)('送ったものにする：%s', (_n, cur, want) => {
    expect(planNoteSent(cur)).toBe(want)
  })
})
