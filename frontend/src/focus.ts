// 入力の印（フォーカス）が行き場を失わないための小さな道具（画面設計書 2.3 節）。
// 押したボタンが消えたり、押せなくなったりすると、ブラウザは印をページの先頭（body）へ戻してしまう。
// キーボードや読み上げで使っている人は、どこにいたのか分からなくなるので、近くの決めた場所へ移す。
//
// ただし、読み込みを待っている間に、利用者が別の場所をクリックしたなら、終わったときに印を奪わない
// （「いま body にあるか」だけで決めると、クリックで外した印を取り返して、画面も飛ぶ）。
// そのため、押した時点の様子を「控え」（FocusTicket）に取っておき、次の 3 つがそろうときだけ移す：
//   ①押した時点で、印がそのボタン（または枠の中）にあった
//   ②そのあと、画面のどこもクリック・タップしていない
//   ③いま、印がどこにもない（body にある・消えた要素にある）
// 移すときは preventScroll を付ける（画面がスクロールして飛ばないように）。

// 画面のどこかを押した回数。控えを取ったときと比べて、そのあと別の場所を押したかを見分ける
let pointerSeq = 0
if (typeof document !== 'undefined') {
  const bump = () => {
    pointerSeq++
  }
  // 捕まえる段階（capture）で数える：どの要素の上で押しても数えもらさない
  document.addEventListener('pointerdown', bump, true)
  document.addEventListener('mousedown', bump, true)
}

export type FocusTicket = { had: boolean; seq: number }

/** 印がどこにもない（body にある・消えた要素にある）か */
export function focusLost(): boolean {
  const a = document.activeElement
  return !a || a === document.body || !a.isConnected
}

/** 画面を動かさずに印を置く */
export function focusQuietly(el: HTMLElement | null | undefined): void {
  el?.focus({ preventScroll: true })
}

/**
 * 押した時点の控えを取る。scope を渡したときは、印がその中にあったかを見る。
 * 渡さないときは、印がどこか（body 以外）にあったかを見る（押したボタン自体に印がある）
 */
export function takeFocusTicket(scope?: Element | null): FocusTicket {
  const a = document.activeElement
  const had = !!a && a !== document.body && a.isConnected && (!scope || scope.contains(a))
  return { had, seq: pointerSeq }
}

/** 控えを取ったときから、印を移してよい状態が続いているときだけ、target へ移す（上の ①〜③） */
export function focusAfter(ticket: FocusTicket, target: HTMLElement | null | undefined): void {
  if (!target || !ticket.had) return // ① 押した時点で印がそこになかった
  if (ticket.seq !== pointerSeq) return // ② そのあと別の場所を押した
  if (!focusLost()) return // ③ 印はもう別の場所にある（Tab で動かした、など）
  focusQuietly(target)
}

/**
 * 送り始めるとき：入力欄で Enter を押して送ると、送っている間は入力欄が押せなくなり（fieldset の disabled）、印が先頭へ飛ぶ。
 * そうなる前に、印を送信ボタン（「送っています…」）へ移す。ボタン自体は aria-disabled なので、印は残る
 */
export function moveFocusToSubmit(form: HTMLElement | null | undefined, submit: HTMLElement | null | undefined): void {
  if (!form || !submit) return
  const a = document.activeElement
  if (a && a !== submit && form.contains(a)) focusQuietly(submit)
}
