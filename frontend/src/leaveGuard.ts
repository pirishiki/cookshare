// 書きかけで離れるときの確認（画面設計書 5 節・10 節）。
// - 画面の中の移動（リンク・「やめる」・「← 戻る」・ブラウザの戻る・ヘッダーのロゴ）は、画面の中の枠で
//   「入力が消えます。移りますか？」を出し、「移る」か「このまま書く」を選んでもらう。
// - タブを閉じる・再読み込みは、ブラウザの標準の確認（beforeunload）。
// - ログインの期限切れによる移動・保存が済んだあとの移動は、release() してから移る（確認を出さない）。
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import type { RouteLocationNormalized } from 'vue-router'

/** skip：その移動先なら確認を出さない（「新しいレシピとして投稿し直す」が、入力を引き継いで投稿画面へ移るとき） */
export function useLeaveGuard(isDirty: () => boolean, skip?: (to: RouteLocationNormalized) => boolean) {
  const asking = ref(false)
  // いま出している確認の答えを返す関数（答えるまで、移動は止まったまま）
  let answer: ((ok: boolean) => void) | null = null
  // true のあいだは、確認を出さずに移る（強制的な移動・保存のあと）
  let released = false

  const settle = (ok: boolean) => {
    const a = answer
    answer = null
    asking.value = false
    a?.(ok)
  }

  const guard = (to: RouteLocationNormalized) => {
    if (released || !isDirty() || skip?.(to)) return true
    // 確認を出している間に、別の移動が始まった（「← 戻る」を続けて押した、など）：
    // 前の移動は「移らない」で閉じて、確認は 1 つだけにする（router は前の移動を取り消している）
    if (answer) settle(false)
    asking.value = true
    return new Promise<boolean>((resolve) => {
      answer = resolve
    })
  }
  // 別の画面へ移るときと、同じ画面のまま番号だけ変わるとき（/recipes/1/edit → /recipes/2/edit）の両方で確かめる
  onBeforeRouteLeave(guard)
  onBeforeRouteUpdate(guard)

  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (released || !isDirty()) return
    // ブラウザの標準の確認を出す（文言はブラウザが決める）。古いブラウザのために returnValue も入れる
    e.preventDefault()
    ;(e as any).returnValue = true
  }
  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
  onBeforeUnmount(() => {
    window.removeEventListener('beforeunload', onBeforeUnload)
    // 画面が外れるのに確認が残っていたら、その移動は「移らない」で閉じる（止まったままにしない）
    if (answer) settle(false)
  })

  return {
    /** 確認の枠を出しているか */
    asking,
    /** 「移る」 */
    leave: () => settle(true),
    /** 「このまま書く」 */
    stay: () => settle(false),
    /** このあとの移動では確認を出さない（保存が済んだ・ログインの期限切れで移る） */
    release: () => {
      released = true
    },
    /** release() したのに移れなかったとき、もとに戻す（入力が残っているのに、確認なしで離れられる状態を残さない） */
    hold: () => {
      released = false
    },
  }
}
