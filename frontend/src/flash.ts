// お知らせの帯（画面設計書 2.2 節）：注意＝黄・失敗＝赤・完了＝緑。
// 画面を移るときに「次の画面の上に出したい一言」を持つ（例：ログイン画面の「もう一度ログインしてください」）。
// 知らせは複数持てる（別の画面から出した知らせが、移動先に出したい知らせを上書きして消さないため）。
import { reactive } from 'vue'
import type { Router } from 'vue-router'

// arrange：アレンジに関わる知らせ（橙。「書いている間に、元のレシピが削除されていました…」。screen-design-arrange.md 1 節の色の決まり）
export type FlashKind = 'notice' | 'error' | 'done' | 'arrange'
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
    // 同じ文を出し直すときは、残り回数の大きいほうを残す（移動先に出したい知らせを、いまの画面用の出し直しで短くして消さない）
    const left = Math.max(remaining.get(text) ?? 0, opts.navigating ? (opts.navs ?? 1) : 0)
    state.items = state.items.filter((i) => i.text !== text)
    state.items.push({ text, kind })
    remaining.set(text, left)
    // 上限を超えたら、残す必要が低いものから捨てる：①いまの画面だけの注意・完了（残り 0）→②移動先に出す注意・完了
    // →③最後まで赤（失敗）。同じ順位の中では古いものから。別アカウントの知らせ（残り 2）や失敗を、先に捨てない
    const rank = (i: FlashItem) => (i.kind === 'error' ? 2 : (remaining.get(keyOf(i)) ?? 0) > 0 ? 1 : 0)
    while (state.items.length > MAX_ITEMS) {
      let victim = 0
      for (let k = 1; k < state.items.length; k++) if (rank(state.items[k]) < rank(state.items[victim])) victim = k
      const [dropped] = state.items.splice(victim, 1)
      remaining.delete(keyOf(dropped))
    }
  }
  /** その文の一言だけを外す（移動先に出すつもりだった知らせを、移れなかったときに持ちこさない） */
  function hide(text: string) {
    state.items = state.items.filter((i) => i.text !== text)
    remaining.delete(text)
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
  return { state, show, hide, clear }
}
export type Flash = ReturnType<typeof createFlash>
