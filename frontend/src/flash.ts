// お知らせの帯（画面設計書 2.2 節）：注意＝黄・失敗＝赤・完了＝緑。
// 画面を移るときに「次の画面の上に出したい一言」を持つ（例：ログイン画面の「もう一度ログインしてください」）。
// 知らせは複数持てる（別の画面から出した知らせが、移動先に出したい知らせを上書きして消さないため）。
import { reactive } from 'vue'
import type { Router } from 'vue-router'

export type FlashKind = 'notice' | 'error' | 'done'
export type FlashItem = { text: string; kind: FlashKind }

/** 同時に持つ知らせの上限。これを超えたら、古いものから捨てる */
const MAX_ITEMS = 3

export function createFlash(router: Router) {
  const state = reactive({ items: [] as FlashItem[] })
  // 知らせごとの「あと何回の画面移動まで出し続けるか」。0 なら、次の移動で消える
  const remaining = new Map<string, number>()
  const keyOf = (i: FlashItem) => i.text

  /**
   * 一言を出す。
   * navigating: true … このあとすぐ画面を移る（移った先の画面に出す）。navs は、その先でさらに移っても出し続ける回数
   * navigating: false … いまの画面にそのまま出す（次に画面を移ったら消える）
   * 同じ文がすでにあれば、1 つにまとめる（あとから出したほうの種類・回数にする）
   */
  function show(text: string, kind: FlashKind = 'notice', opts: { navigating?: boolean; navs?: number } = {}) {
    state.items = state.items.filter((i) => i.text !== text)
    state.items.push({ text, kind })
    remaining.set(text, opts.navigating ? (opts.navs ?? 1) : 0)
    while (state.items.length > MAX_ITEMS) {
      const dropped = state.items.shift()!
      remaining.delete(keyOf(dropped))
    }
  }
  function clear() {
    state.items = []
    remaining.clear()
  }
  router.afterEach((_to, _from, failure) => {
    // 失敗した移動（同じ場所への重複・取り消し・中止）は、画面が変わっていないので数えない
    if (failure) return
    state.items = state.items.filter((i) => {
      const left = remaining.get(keyOf(i)) ?? 0
      if (left > 0) {
        remaining.set(keyOf(i), left - 1)
        return true
      }
      remaining.delete(keyOf(i))
      return false
    })
  })
  return { state, show, clear }
}
export type Flash = ReturnType<typeof createFlash>
