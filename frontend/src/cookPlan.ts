// 作ってみた（3-1）の預かりを「どうするか」を決める 1 か所（2026-11-20 にユーザーが決定：預かりを書く所を出口ごとに散らさず、1 つにまとめる）。
// 画面（CookSection.vue）は、出来事（入力を直した・離れる・送る直前・返事）と、いまの入力・結果・札・人を渡し、
// ここが返す「計画」（札を捨てる・預かりを外す・預ける・開き直させる）を、そのまま実行するだけにする。ここは画面にも保存先にも触らない（純粋な関数）。
// 決まりの本体は docs/screen-design-stage3.md の 3 節「作ってみたの預かりと送り直し」の状態の組み合わせ表。表の行を変えたら、ここを直す。
// 将来の注意：cookStore.put は、書きかえるときにスロットの記録の札を確かめない（key:'current'・'new' の put は、いまの札で上書きする）。
// 今は、送っている間は isSending が書きかけの預け（stash の current）を止めるので実害はない。送っている間に別の札で書く計画を足すときは、札を確かめる

import type { CookReason, PendingCookSend } from './cookStore'

/** いまの 😅 のフォーム（open＝開いている、writing＝理由か、前後の空白・見えない字を除いたメモがある） */
export type FormNow = { open: boolean; writing: boolean; reasons: CookReason[]; note: string }

/** 記録の出来事 */
export type CookEvent =
  /** 預けているあいだに入力を直した（heldKey＝この画面が預けた・戻した札） */
  | { kind: 'edit'; heldKey: string | null; sendingHere: boolean }
  /** 離れる（部品が外れる）・ページが隠れる（pagehide・タブが隠れた visibilitychange）。inFlightHere＝この画面が送っている記録、inFlightElsewhere＝別の画面が送っている */
  | { kind: 'stash'; inFlightHere: { key: string; result: 'good' | 'fail' } | null; inFlightElsewhere: boolean }
  /** 送る直前（送っている間に再読み込み・タブを閉じても、札と入力が残るように。2026-11-20 にユーザーが決定＝A） */
  | { kind: 'beforeSend'; key: string; result: 'good' | 'fail' }
  /**
   * 返事。outcome：ok＝2xx／uncertain＝結果が分からない／certain＝確かな失敗（400・429 など。札は残す）／gone＝札がもう使えない（404、および 409 の fields.idempotencyKey＝番号札が別の記録で使われた。札を捨てる）／sessionExpired＝札切れ（取り直しもだめ）。
   * onScreen＝まだこの画面にいる（同じ人で）。sameUser＝送った人がまだログインしている。loggedOut＝だれもログインしていない。
   * keepInput＝成功でも 😅 の入力を残す（Q2・送っている間に直した）。
   * sentBefore＝この送信の前から、預かりのこの札が「送った」だった（前の送信の結果が分からない）。札切れのとき、送っている間の書き直し（A1）で
   * 付いた「送った」を、この前の値に戻すのに使う
   */
  | {
      kind: 'reply'
      key: string
      result: 'good' | 'fail'
      outcome: 'ok' | 'uncertain' | 'certain' | 'gone' | 'sessionExpired'
      onScreen: boolean
      sameUser: boolean
      loggedOut: boolean
      keepInput: boolean
      sentBefore: boolean
    }

/**
 * 記録の計画。put.key：event＝出来事の札（送った札）、new＝新しい札（dropKey のあとに作る）、current＝いまの札（なければ作る）、held＝heldKey。
 * put.from：form＝いまの 😅 のフォーム（結果は fail）、good＝😋（入力なし）。sent：その札で送ったか（期限を当てるか）
 */
export type CookPlan = {
  dropKey: boolean
  dropPending: boolean
  /** 預かりの送った札の記録を「送った」にする（入力は書きかえない。人が変わったあとの結果が分からない返事＝B1） */
  markSent: boolean
  /** exact：sent をそのとおりに書く（確かな失敗＝サーバーは札を記録していないと分かったときだけ。ふつうは「送った」を「送っていない」に戻さない） */
  put: null | { key: 'event' | 'new' | 'current' | 'held'; from: 'form' | 'good'; sent: boolean; exact?: boolean }
  /** 預けた札を、この画面の heldKey にする（入力を直したら預かりも直す） */
  holdKey: boolean
  /** 同じレシピを開いている画面に、開き直させる（離れたあとの預け） */
  reopen: boolean
}

const NONE: CookPlan = { dropKey: false, dropPending: false, markSent: false, put: null, holdKey: false, reopen: false }
const plan = (p: Partial<CookPlan>): CookPlan => ({ ...NONE, ...p })

export function planCook(ev: CookEvent, form: FormNow): CookPlan {
  switch (ev.kind) {
    case 'edit':
      // 預けている入力を直した：預かりも直す（送っている間は、返事の後始末に任せる）
      return ev.heldKey && form.open && !ev.sendingHere ? plan({ put: { key: 'held', from: 'form', sent: false } }) : NONE
    case 'stash':
      if (!form.writing) return NONE
      // この画面が送っている：送る直前に預けた、送った札の預かりを、いまの入力で書き直す（送っている間の再読み込み・タブを閉じる＝A）。
      // 返事が来れば、返事の後始末がこの預かりを外す・書き直す
      // 書き直すときは「送った」（届いたかもしれない前提。期限を当てる。2026-11-20 にユーザーが決定＝A1）。送る直前の最初の預かりだけが「送っていない」
      if (ev.inFlightHere) return plan({ put: { key: 'event', from: 'form', sent: true }, holdKey: true })
      // 別の画面が送っている：その画面の返事の後始末に任せる
      if (ev.inFlightElsewhere) return NONE
      return plan({ put: { key: 'current', from: 'form', sent: false }, holdKey: true })
    case 'beforeSend':
      // 😅 で送る・😋 でも 😅 のフォームに書きかけがある：フォームを、送った札の「送っていない書きかけ」として預ける。😋 だけなら札だけ
      return plan({ put: { key: 'event', from: ev.result === 'fail' || form.writing ? 'form' : 'good', sent: false }, holdKey: ev.result === 'fail' })
    case 'reply':
      return planReply(ev, form)
  }
}

function planReply(ev: Extract<CookEvent, { kind: 'reply' }>, form: FormNow): CookPlan {
  const goodWithForm = ev.result === 'good' && form.writing
  if (ev.outcome === 'sessionExpired') {
    // 別の人がログインしている：預かりに触らない（同じ人がログインし直していたら、だれもいないときと同じに預ける）
    if (!ev.loggedOut && !ev.sameUser) return NONE
    // 😋 は記録されていない（401）。😅 の書きかけがあれば、それを新しい札で預ける。離れていたら、開いている画面に開き直させる。
    // ただし、前の送信の結果が分からない札（sentBefore）なら、その 😋 は記録されているかもしれないので、札を捨てず、
    // 😅 の書きかけを同じ札・「送った」で預ける（送り直して 😋 が返れば F2 の「中身がちがう」の一言で入力を残す。2026-11-21 にユーザーが決定＝指摘 3 の A）
    if (goodWithForm && ev.sentBefore) return plan({ put: { key: 'event', from: 'form', sent: true, exact: true }, reopen: !ev.onScreen })
    if (goodWithForm) return plan({ dropKey: true, put: { key: 'new', from: 'form', sent: false }, reopen: !ev.onScreen })
    // 札切れ（401）＝この送信はサーバーに届いても記録されていない：「送っていない」で預ける（2026-11-21 にユーザーが決定＝β の A）。
    // 前の送信の結果が分からなかった札（sentBefore）だけは「送った」のまま（期限を当てる）。
    // 送っている間に離れた・ページが隠れた書き直し（A1）で「送った」になっていても、この送信の分は届いていないので、送る前の値に戻す（exact）
    return plan({ put: { key: 'event', from: ev.result === 'fail' ? 'form' : 'good', sent: ev.sentBefore, exact: true }, reopen: !ev.onScreen })
  }
  // 人が変わった（ログアウトした・別の人がログインした）：送った人の預かりだけを、札が同じときだけ片づける（2026-11-20 にユーザーが決定＝B1）。
  // 成功・404＝外す（送る直前の「送っていない」を残さない）／結果が分からない＝「送った」に書き直す（入力はそのまま）／
  // 確かな失敗＝だれもいなければ、同じ人のときと同じ（certainPlan。前の送信の結果が分からない札は外さず「送った」のまま）。別の人がログインしていればそのまま。
  // いまログインしている別の人の預かり（別のスロット）には触らない
  if (!ev.sameUser) {
    if (ev.outcome === 'ok' || ev.outcome === 'gone') {
      // だれもいない（ログアウトしただけ）で、まだ記録されていない 😅 の入力がある（😋 のときの 😅 の書きかけ・Q2・送っている間に直した）：
      // 外したあと、新しい札の「送っていない」書きかけとして預け直す（黙って消さない。同じ人がログインすれば戻る）。
      // 別の人がログインしているときは、前の人のメモを預かりに書かない
      const unrecorded = goodWithForm || (ev.result === 'fail' && (ev.keepInput || ev.outcome === 'gone') && form.writing)
      if (ev.loggedOut && unrecorded) return plan({ dropKey: true, dropPending: true, put: { key: 'new', from: 'form', sent: false } })
      return plan({ dropKey: true, dropPending: true })
    }
    if (ev.outcome === 'uncertain') return plan({ markSent: true })
    // 確かな失敗：だれもいない（ログアウトしたまま）で書きかけがあれば、「送っていない」に戻す（サーバーに札はない。送っている間の書き直しで
    // 「送った」になっていても戻す＝exact。2026-11-21 にユーザーが決定＝A）。書きかけがなければ、送る直前の預かりを外す（同じ人の確かな失敗と同じ。
    // Opus のレビュー指摘 4）。別の人がログインしているときは、前の人のメモを書かない（前の人の預かりはログインのときに捨ててある）
    // 前の送信の結果が分からない札（sentBefore）は、外さず「送った」のまま（下の certainPlan。同じ人のときと同じ）
    if (ev.outcome === 'certain' && ev.loggedOut) return certainPlan(ev, form, false)
    return NONE
  }
  switch (ev.outcome) {
    case 'ok':
      // 成功が確かになった：札・預かりを捨てる。離れていて残すべき入力（Q2・直した・😋 のときの 😅）は、新しい札の書きかけとして預ける
      if (!ev.onScreen && ((ev.result === 'fail' && ev.keepInput) || goodWithForm))
        return plan({ dropKey: true, dropPending: true, put: { key: 'new', from: 'form', sent: false }, reopen: true })
      return plan({ dropKey: true, dropPending: true })
    case 'gone':
      // 札はもう使えない（404・409 の番号札の重なり。R7）。離れていて書いたものがあれば、新しい札の書きかけとして預け、開いている画面に開き直させる
      // （😅 でも開き直させる。送っている間に開いた画面は、送っている最中の預かりを戻さないので、開き直さないと戻らない。全組み合わせの表で見つけた）
      if (!ev.onScreen && form.writing)
        return plan({ dropKey: true, dropPending: true, put: { key: 'new', from: 'form', sent: false }, reopen: true })
      return plan({ dropKey: true, dropPending: true })
    case 'uncertain':
      // 札を残し、送った札で預ける（開き直しても同じ札で送れる）。😋 のときに 😅 の書きかけがあり、離れていたら、書きかけを同じ札で
      if (!ev.onScreen && goodWithForm) return plan({ put: { key: 'event', from: 'form', sent: true }, reopen: true })
      return plan({ put: { key: 'event', from: ev.result === 'fail' ? 'form' : 'good', sent: true }, holdKey: ev.onScreen, reopen: !ev.onScreen })
    case 'certain':
      return certainPlan(ev, form, !ev.onScreen)
  }
}

/**
 * 確かな失敗（400・429）：この送信は記録されていない（サーバーは番号札の記録を 400・429 より先に確かめ、済んでいれば 200 で返す。backend/cooks.go の createCook）。
 * - 書いたものがあれば、送る直前の預かりを、いまの入力で残す（閉じても戻る。離れていれば開き直させる＝reopen）
 * - 書いたものがなければ、送る直前の預かりを外す（A）
 * - sent は送る前の値に戻す（exact。送っている間に「送った」で書き直していても、この送信は届いていない）。
 *   前の送信の結果が分からない札（sentBefore）は「送った」のまま残し、書いたものがなくても外さない：前の送信がまだ届いていない
 *   （通信の途中）なら、あとで記録されることがあり、札を捨てると次の押下が別の記録になる（2026-11-21 にユーザーが決定＝指摘 3 の A と同じ形）
 */
function certainPlan(ev: Extract<CookEvent, { kind: 'reply' }>, form: FormNow, reopen: boolean): CookPlan {
  if (form.writing) return plan({ put: { key: 'event', from: 'form', sent: ev.sentBefore, exact: true }, reopen })
  if (ev.sentBefore) return plan({ put: { key: 'event', from: ev.result === 'fail' ? 'form' : 'good', sent: true, exact: true } })
  return plan({ dropPending: true })
}

// ---------------------------------------------------------------- コツ

/** いまのコツ欄（cookId＝成功の画面の記録。good＝😋 の記録の画面か。sending＝その記録のコツを送っている。sentBody＝送り終えた文） */
export type TipNow = { cookId: number | null; good: boolean; text: string; blank: boolean; sentBody: string | null; gone: boolean; sending: boolean }

export type TipEvent =
  | { kind: 'edit'; heldTip: number | null; sending: boolean }
  | { kind: 'stash' }
  | { kind: 'beforeSend'; cookId: number }
  /** 新しい記録の成功で、前の記録のコツ欄に送っていない文があった（新しい記録へは移さず外す） */
  | { kind: 'movedAside'; cookId: number }
  | {
      kind: 'reply'
      cookId: number
      outcome: 'ok' | 'uncertain' | 'certain' | 'gone' | 'sessionExpired'
      onScreen: boolean
      sameUser: boolean
      loggedOut: boolean
      sentBody: string
    }

/** コツの計画。drop：その記録のコツの預かりを外す（bodies があれば、文がそのどれかのときだけ）。put：その記録のコツとして、いまの文（なければ送った文）を預ける */
export type TipPlan = {
  drop: null | { cookId: number; bodies?: string[] }
  put: null | { cookId: number; body: string }
  holdTip: boolean
  reopen: boolean
  /** この記録のコツは、もう預けない（404） */
  gone: boolean
}
const TIP_NONE: TipPlan = { drop: null, put: null, holdTip: false, reopen: false, gone: false }

export function planTip(ev: TipEvent, tip: TipNow): TipPlan {
  const latest = (cookId: number, sent?: string) => ({ cookId, body: !tip.blank ? tip.text : (sent ?? tip.text) })
  // 返事の記録と、いまのコツ欄の記録が同じか。ちがう（送っている間に別の記録の成功の画面に切りかわった）ときは、
  // いまの欄の文（別の記録のコツ）を、この記録の預かりに入れない（レビュー指摘 1）
  const sameRecord = ev.kind === 'reply' && tip.cookId === ev.cookId
  const forRecord = (cookId: number, sent: string) => (sameRecord ? latest(cookId, sent) : { cookId, body: sent })
  switch (ev.kind) {
    case 'edit':
      if (ev.heldTip === null || tip.cookId !== ev.heldTip || ev.sending) return TIP_NONE
      // 欄を空にした・送り終えた文に打ち戻したら外す（中身のない預かり・保存済みの文を「戻しました」で出す預かりを残さない。Opus のレビュー指摘 5）
      return tip.blank || tip.text === tip.sentBody
        ? { ...TIP_NONE, drop: { cookId: ev.heldTip } }
        : { ...TIP_NONE, put: { cookId: ev.heldTip, body: tip.text } }
    case 'stash':
      // 送っている間でも書く（送る直前に預けた文を、いまの文で書き直す＝A。返事の後始末が外す・書き直す）
      if (tip.cookId === null || !tip.good || tip.gone || tip.blank || tip.text === tip.sentBody) return TIP_NONE
      return { ...TIP_NONE, put: { cookId: tip.cookId, body: tip.text }, holdTip: true }
    case 'beforeSend':
      return { ...TIP_NONE, put: { cookId: ev.cookId, body: tip.text }, holdTip: true }
    case 'movedAside':
      return { ...TIP_NONE, drop: { cookId: ev.cookId } }
    case 'reply': {
      // 札切れ：別の人がログインしている＝触らない。だれもいない・同じ人がログインし直した＝この記録の文を預け、離れていたら開き直させる
      // （記録の札切れと同じ形。同じ人なら「もう一度押してください」の押す先を出す。Opus のレビュー指摘 2）
      if (ev.outcome === 'sessionExpired') {
        if (!ev.loggedOut && !ev.sameUser) return TIP_NONE
        return { ...TIP_NONE, put: forRecord(ev.cookId, ev.sentBody), reopen: !ev.onScreen }
      }
      // 404：その記録のコツの預かりを、人が変わっていても外す（送った人のスロットだけ。縛ると 404 の記録のコツが残る。再レビュー指摘 1）
      if (ev.outcome === 'gone') return { ...TIP_NONE, drop: { cookId: ev.cookId }, gone: true }
      // 人が変わった（B1 のコツ版）：成功なら送った文の預かりを外す（同じ人がログインしても保存済みの文が「戻しました」で出ないように）。
      // 結果が分からない・確かな失敗は、そのまま（コツの預かりには「送ったか」がない。置きかえなので送り直しても 2 つにならない）
      if (!ev.sameUser) return ev.outcome === 'ok' ? { ...TIP_NONE, drop: { cookId: ev.cookId, bodies: [ev.sentBody] } } : TIP_NONE
      if (ev.outcome === 'ok') {
        // 送った文（と、同じ記録の欄なら、いまの欄の文）の預かりを外す
        const drop = { cookId: ev.cookId, bodies: sameRecord ? [ev.sentBody, tip.text] : [ev.sentBody] }
        // 送っている間に直して離れた（同じ記録の欄）：直した文を預ける
        if (sameRecord && !ev.onScreen && tip.text !== ev.sentBody && !tip.blank)
          return { ...TIP_NONE, drop, put: { cookId: ev.cookId, body: tip.text }, reopen: true }
        return { ...TIP_NONE, drop }
      }
      // 離れた（別の記録の画面に切りかわったも含む）：この記録の文（同じ記録の欄ならいまの文、ちがえば送った文）を預け、開き直させる。
      // 画面にいて結果が分からない：預ける（開き直しても戻る）。画面にいて確かな失敗：文は欄に残っている（送る直前の預かりのまま）
      if (!ev.onScreen) return { ...TIP_NONE, put: forRecord(ev.cookId, ev.sentBody), reopen: true }
      if (ev.outcome === 'uncertain') return { ...TIP_NONE, put: forRecord(ev.cookId, ev.sentBody), holdTip: true }
      return TIP_NONE
    }
  }
}

// ---------------------------------------------------------------- 開いたときの戻し（2026-11-30、4-1 の C-F6a：前は CookSection.restore が預かりを直接書いていた）

/**
 * 開いたとき（と、別の画面が「開き直させる」を出したとき）に戻す預かりの、いまの状態。
 * userOk：戻してよい人か（ログイン中で、詳細を読んだ人と同じ。札なしで読んだ詳細なら、いまの人）。
 * cook：記録の預かり（expired＝6 日を過ぎた・時計が戻った）。formOpen：😅 のフォームをもう開いている。cookSending：この人 × レシピの記録を送っている。
 * tips：記録ごとのコツの預かり（clean＝前後の空白・見えない字を除いた文が空でないか。sending＝そのコツを送っている）。
 * current：いまの記録の番号（記録を送っている・札なしで読んだ詳細などで分からなければ null）。panelCookId：いま成功の画面に開いている記録（なければ null）
 */
export type RestoreNow = {
  userOk: boolean
  cook: (PendingCookSend & { expired: boolean }) | null
  formOpen: boolean
  cookSending: boolean
  tips: { cookId: number; body: string; clean: boolean; sending: boolean }[]
  current: number | null
  panelCookId: number | null
}
/**
 * 戻しの計画。cook：expire＝期限切れ（記録の預かりを空にして札を捨て、「保存されたか分かりません」の一言）／adopt＝札をこの画面で使う。
 * form：😅 のフォームを開いて戻す理由とメモ（記録が 😅 のときだけ）。holdKey：戻した札を、入力を直したら預かりも直す札にする。
 * dropTips：外すコツ（中身のないもの＝前の版で残ったもの）。others：いまの記録でない記録のコツ（文を添えた一言を出してから外す）。
 * openTip：成功の画面を開き直して戻すいまの記録のコツ。restored：「前に書いていた内容を戻しました」を出す（書いたものを戻したときだけ）
 */
export type RestorePlan = {
  cook: null | { kind: 'expire' | 'adopt'; key: string }
  form: null | { reasons: CookReason[]; note: string }
  holdKey: boolean
  dropTips: number[]
  others: { cookId: number; body: string }[]
  openTip: null | { cookId: number; body: string }
  restored: boolean
}
const RESTORE_NONE: RestorePlan = { cook: null, form: null, holdKey: false, dropTips: [], others: [], openTip: null, restored: false }

export function planRestore(s: RestoreNow): RestorePlan {
  // 詳細を読んだ人とちがう人・ログアウト中には戻さない
  if (!s.userOk) return RESTORE_NONE
  const out: RestorePlan = { ...RESTORE_NONE, dropTips: [], others: [] }
  let wrote = false
  // 送っている最中の預かり（送る直前に預けたもの）は戻さない：その返事の後始末が、外す・書き直す・開き直させる（A）。フォームが開いていれば、いまの入力を優先
  if (s.cook && !s.formOpen && !s.cookSending) {
    const c = s.cook
    out.cook = { kind: c.expired ? 'expire' : 'adopt', key: c.key }
    if (c.result === 'fail') {
      out.form = { reasons: [...c.reasons], note: c.note }
      // 期限切れの札は使わないので、入力を直しても預かりに書く札はない（書いたものはフォームに戻す）
      out.holdKey = !c.expired
      // 「戻しました」は、書いたものがあるときだけ（何も書いていない 😅 は、札だけを戻す）
      wrote = c.note !== '' || c.reasons.length > 0
    }
  }
  // コツ（記録ごと）：中身のないもの（前の版で残ったもの）は、どの記録の分も開かずに外す（中身のない成功の画面と「戻しました」を出さない。再レビュー指摘 5）
  out.dropTips = s.tips.filter((t) => !t.clean).map((t) => t.cookId)
  const filled = s.tips.filter((t) => t.clean)
  // いまの記録が分かったときだけ：いまの記録でない記録のコツは開く道がないので、文を添えた一言を出してから外す（黙って使われないまま残さない＝α の残りの A）。
  // 送っている最中のコツ・画面に開いている記録のコツは外さない。いまの記録が分からないときは、開かず・言わず・外さない
  if (s.current !== null) {
    out.others = filled.filter((t) => t.cookId !== s.current && t.cookId !== s.panelCookId && !t.sending).map((t) => ({ cookId: t.cookId, body: t.body }))
    const mine = filled.find((t) => t.cookId === s.current)
    // 成功の画面を開き直すのは、いまの記録のコツだけ（α の A）。成功の画面がもう開いている・そのコツを送っているときは開かない
    if (mine && s.panelCookId === null && !mine.sending) {
      out.openTip = { cookId: mine.cookId, body: mine.body }
      wrote = true
    }
  }
  out.restored = wrote
  return out
}
