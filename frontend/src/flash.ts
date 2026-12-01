// お知らせの帯（画面設計書 2.2 節）：注意＝黄・失敗＝赤・完了＝緑。
// 画面を移るときに「次の画面の上に出したい一言」を持つ（例：ログイン画面の「もう一度ログインしてください」）。
// 知らせは複数持てる（別の画面から出した知らせが、移動先に出したい知らせを上書きして消さないため）。
import { reactive } from 'vue'
import type { Router } from 'vue-router'
import { DRAFT_MISMATCH, DRAFT_UNREADABLE, PENDING_DROPPED, PENDING_NOT_STORED } from './draft'

// arrange：アレンジに関わる知らせ（橙。「書いている間に、元のレシピが削除されていました…」。screen-design-arrange.md 1 節の色の決まり）
export type FlashKind = 'notice' | 'error' | 'done' | 'arrange'
export type FlashItem = { text: string; kind: FlashKind }
/**
 * あとで hide で外すかもしれない知らせの「出し手」の名前の一覧（チェックリスト C6）。新しい出し手は、ここに足す。
 * 6 個を超えたら、文言で数える作りを、出来事の ID で持つ作りに変える（flash.test.ts が数を確かめる）。
 * - repost：編集画面の「新しいレシピとして投稿し直す」で、入力を預かれなかった一言
 * - arrange-login：アレンジ画面の札切れで、入力を預かれなかった一言
 * - arrange-deleted：書いている間に親が削除されていた橙の一言
 * - cook-login：作ってみた（3-1）の札切れで、入力（理由・メモ・コツ）を預かれなかった一言
 */
export const FLASH_OWNERS = ['repost', 'arrange-login', 'arrange-deleted', 'cook-login'] as const
export type FlashOwner = (typeof FLASH_OWNERS)[number]
/** 出し手の数の上限（C6） */
export const MAX_FLASH_OWNERS = 6

/**
 * 同時に持つ知らせの上限（下の「入力を失った・預かれなかった知らせ」・keep・赤〔失敗〕は数えない）。これを超えたら、残す必要が低いものから捨てる
 * （いまの画面だけの注意・完了 → 移動先に出す注意・完了。同じ順位の中では古いものから）。
 * 3 件にしている理由：スマホ（360px）で、知らせだけで画面が埋まって入力欄が見えなくならないように
 */
const MAX_ITEMS = 3
/**
 * 入力を失った・預かれなかったことを伝える知らせ。上限で捨てない（捨てると、入力が黙って消えたことになる）。
 * 文言で数えるので同じものは 1 件にまとまり、多くても 4 件（ほかの知らせの上限 3 件と合わせて、最大 7 件）。
 * show の keep で出す知らせ（作ってみたの「記録 N に書いていたコツ」。開き直し 1 回につき 1 つにまとめる）も、同じに捨てない。
 * いまの画面だけの知らせなので、次の画面の移動で消える
 */
const LOSS_TEXTS: ReadonlySet<string> = new Set([PENDING_DROPPED, DRAFT_UNREADABLE, PENDING_NOT_STORED, DRAFT_MISMATCH])

export function createFlash(router: Router) {
  const state = reactive({ items: [] as FlashItem[] })
  // 知らせごとの「あと何回の画面移動まで出し続けるか」。0 なら、次の移動で消える
  const remaining = new Map<string, number>()
  /**
   * 知らせごとの「出したのはだれか」（owner）。同じ文言の知らせは 1 件にまとめるが、別々の出来事が同じ文言を出すことがある
   * （例：前の預かりを移せなかった「入力を預かれませんでした」と、自分の預かりを書けなかった同じ一言）。
   * hide は、自分の分だけを外し、ほかの出来事の分が残っていれば知らせは消さない
   */
  const owners = new Map<string, Set<string>>()
  const keyOf = (i: FlashItem) => i.text
  /** show の keep で出した知らせ（入力を失った知らせと同じに、上限に数えず、捨てる相手にもしない） */
  const kept = new Set<string>()
  const forget = (text: string) => {
    remaining.delete(text)
    owners.delete(text)
    kept.delete(text)
  }

  /**
   * 一言を出す。
   * navigating: true … このあとすぐ画面を移る（移った先の画面に出す）。navs は、その先でさらに移っても出し続ける回数
   * navigating: false … いまの画面にそのまま出す（次に画面を移ったら消える）
   * 同じ文がすでにあれば、1 つにまとめる（あとから出したほうの種類・回数にする）
   * owner … あとで hide で外すかもしれない出し手の名前（外さない知らせは付けなくてよい＝「だれか」として残る）
   * keep … 入力を失った知らせと同じに、上限で捨てない（文が、この知らせにしか残っていないもの。作ってみたの「記録 N に書いていたコツ」）
   */
  function show(text: string, kind: FlashKind = 'notice', opts: { navigating?: boolean; navs?: number; owner?: FlashOwner; keep?: boolean } = {}) {
    // 同じ文を出し直すときは、残り回数の大きいほうを残す（移動先に出したい知らせを、いまの画面用の出し直しで短くして消さない）
    const left = Math.max(remaining.get(text) ?? 0, opts.navigating ? (opts.navs ?? 1) : 0)
    state.items = state.items.filter((i) => i.text !== text)
    state.items.push({ text, kind })
    remaining.set(text, left)
    const who = owners.get(text) ?? new Set<string>()
    who.add(opts.owner ?? '*')
    owners.set(text, who)
    if (opts.keep) kept.add(text)
    // 上限を超えたら、残す必要が低いものから捨てる：①いまの画面だけの注意・完了（残り 0）→②移動先に出す注意・完了。
    // 同じ順位の中では古いものから。別アカウントの知らせ（残り 2）を、先に捨てない。
    // 入力を失った・預かれなかった知らせ（LOSS_TEXTS）・keep・赤（失敗）は、上限に数えず、捨てる相手にもしない
    // （赤は 2026-12-02、4-1 の画面の小さい C-F9：送っている間に離れた先の「保存できなかった・保存できたか分からない」の一言は、
    // その一言にしか結果が残らない。落ちると、操作が黙って使われなかったことになる。前は赤も上限に数え、最後に捨てていた。
    // 赤でない結果の一言〔「前の送信がすでに保存されていました…」〕は、出す所で keep を付ける）
    const rank = (i: FlashItem) => ((remaining.get(keyOf(i)) ?? 0) > 0 ? 1 : 0)
    const uncapped = (i: FlashItem) => i.kind === 'error' || LOSS_TEXTS.has(i.text) || kept.has(i.text)
    const countable = () => state.items.filter((i) => !uncapped(i))
    while (countable().length > MAX_ITEMS) {
      let victim = -1
      for (let k = 0; k < state.items.length; k++) {
        if (uncapped(state.items[k])) continue
        if (victim < 0 || rank(state.items[k]) < rank(state.items[victim])) victim = k
      }
      const [dropped] = state.items.splice(victim, 1)
      forget(keyOf(dropped))
    }
  }
  /**
   * 一言を外す（移動先に出すつもりだった知らせを、移れなかったときに持ちこさない）。
   * その出し手（owner）の分だけを外す。ほかの出来事が同じ文言を出していれば、知らせは残す。
   * owner は必ず渡す（2026-12-02、4-1 の画面の小さい C-F8：出し手なしで外せると、同じ文言を出したほかの出来事の知らせまで消えた。型で止める）
   */
  function hide(text: string, owner: FlashOwner) {
    const who = owners.get(text)
    if (who) {
      who.delete(owner)
      if (who.size > 0) return
    }
    state.items = state.items.filter((i) => i.text !== text)
    forget(text)
  }
  function clear() {
    state.items = []
    remaining.clear()
    owners.clear()
    kept.clear() // 外し忘れると、あとで同じ文の知らせが「上限に数えない」ままになる（forget と同じ形）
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
      forget(keyOf(i))
      return false
    })
  })
  return { state, show, hide, clear }
}
export type Flash = ReturnType<typeof createFlash>
