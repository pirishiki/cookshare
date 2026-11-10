// お知らせの帯（画面設計書 2.2 節）：注意＝黄・失敗＝赤・完了＝緑。
// 画面を移るときに「次の画面の上に出したい一言」を持つ（例：ログイン画面の「もう一度ログインしてください」）。
import { reactive } from 'vue'
import type { Router } from 'vue-router'

export type FlashKind = 'notice' | 'error' | 'done'

export function createFlash(router: Router) {
  const state = reactive({ text: '', kind: 'notice' as FlashKind })
  // あと何回の画面移動まで出し続けるか。0 なら、次の移動で消える
  let remaining = 0

  /**
   * 一言を出す。
   * navigating: true … このあとすぐ画面を移る（移った先の画面に出す）。navs は、その先でさらに移っても出し続ける回数
   * navigating: false … いまの画面にそのまま出す（次に画面を移ったら消える）
   */
  function show(text: string, kind: FlashKind = 'notice', opts: { navigating?: boolean; navs?: number } = {}) {
    state.text = text
    state.kind = kind
    remaining = opts.navigating ? (opts.navs ?? 1) : 0
  }
  function clear() {
    state.text = ''
    remaining = 0
  }
  router.afterEach((_to, _from, failure) => {
    // 失敗した移動（同じ場所への重複・取り消し・中止）は、画面が変わっていないので数えない
    if (failure) return
    if (!state.text) return
    if (remaining > 0) remaining--
    else clear()
  })
  return { state, show, clear }
}
export type Flash = ReturnType<typeof createFlash>
