// 入力の印（フォーカス）が行き場を失わないための小さな道具（画面設計書 2.3 節）。
// 押したボタンが消えたり、押せなくなったりすると、ブラウザは印をページの先頭（body）へ戻してしまう。
// キーボードや読み上げで使っている人は、どこにいたのか分からなくなるので、近くの決めた場所へ移す。

/** 印がどこにもない（body にある）か */
export function focusLost(): boolean {
  const a = document.activeElement
  return !a || a === document.body || !a.isConnected
}

/** 印がどこにもないときだけ、el に移す（ほかの場所にいるなら、勝手に動かさない） */
export function focusIfLost(el: HTMLElement | null | undefined): void {
  if (el && focusLost()) el.focus()
}

/**
 * 送り始めるとき：入力欄で Enter を押して送ると、送っている間は入力欄が押せなくなり（fieldset の disabled）、印が先頭へ飛ぶ。
 * そうなる前に、印を送信ボタン（「送っています…」）へ移す。ボタン自体は aria-disabled なので、印は残る
 */
export function moveFocusToSubmit(form: HTMLElement | null | undefined, submit: HTMLElement | null | undefined): void {
  if (!form || !submit) return
  const a = document.activeElement
  if (a && a !== submit && form.contains(a)) submit.focus()
}

/** 印が root の中にあるか（その枠を閉じる前に、印を戻す必要があるかを決めるため） */
export function focusInside(root: HTMLElement | null | undefined): boolean {
  const a = document.activeElement
  return !!root && !!a && root.contains(a)
}
