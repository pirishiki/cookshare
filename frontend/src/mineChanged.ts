// マイ記録・お気に入りの一覧の「返事をいまの画面に入れなかった外す・戻すで、一覧が変わった（かもしれない）」合図
// （2026-11-28、再レビュー 1 回目の時点の見直しで見つけた。出す返事の決まりは下の shouldAnnounce）。
// 外す・戻すを送っている間に離れて戻ると（A→B→A）、戻った画面の最初の読み込みが、前の画面の外す・戻すより先にサーバーで読まれることがある。
// 前の画面は外れているので、成功を自分の一覧に当てられない。そのままだと戻った画面に、外した行が知らせなしに残る（戻した行が出ない）。
// そこで、返事をいまの画面に入れない（離れた・人が変わった）外す・戻すの返事が、一覧が変わった・変わったかもしれないもの（成功・404・結果が分からない。
// shouldAnnounce）なら、アプリ（CookShare）ごとに「このタブ・この人の一覧が変わった」と数を進め、
// 同じタブ・同じ人の画面（MineTabPanel）は、その数が進んだら先頭から読み直す（読み込み中なら、その読み込みの返事は捨てられる）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「外す・戻す」。確かめは src/mineChanged.test.ts（全マス）・src/mine-remove.test.ts の
// 「A→B→A：前の画面の外す・戻す」・src/mine-aba-list.test.ts。
import { reactive } from 'vue'
import type { CookShare } from './context'

type Signals = Record<string, number>
const all = new WeakMap<CookShare, Signals>()

/** アプリごとの合図（reactive。watch で数の変化を見る） */
export function mineChangedSignals(cs: CookShare): Signals {
  let s = all.get(cs)
  if (!s) all.set(cs, (s = reactive({})))
  return s
}
/** 合図の名前（タブと人の組） */
export const mineChangedKey = (tab: string, user: number) => `${tab}:${user}`
/** 外す・戻すの返事の種類（成功・404・結果が分からない・上限・札切れで送れていない） */
export type ActionOutcome = 'ok' | 'gone' | 'unsure' | 'limit' | 'expired'
/**
 * 外す・戻すの返事のあとに合図を出すか（純粋な関数。全マスは src/mineChanged.test.ts）。
 * 返事をいまの画面に入れたとき（shownHere）は、その画面が自分で一覧を直すので出さない。
 * 入れないとき（離れた・人が変わった）は、サーバーの一覧が変わった・変わったかもしれない返事（成功・404・結果が分からない）で出す。
 * 上限（サーバーが断った）・札切れ（送れていない）は、一覧が変わっていないので出さない。
 * 2026-11-28、再レビュー 2 回目：R5＝離れていなくても、人が変わって入れない返事で出す。R7＝結果が分からないでも出す（ユーザー決定 A。戻った画面が読み直すだけ）
 */
export function shouldAnnounce(outcome: ActionOutcome, shownHere: boolean): boolean {
  if (shownHere) return false
  return outcome === 'ok' || outcome === 'gone' || outcome === 'unsure'
}

/** その人のそのタブの一覧が、サーバーで変わった（かもしれない）。呼ぶかは shouldAnnounce が決める（成功・404・結果が分からない） */
export function announceMineChanged(cs: CookShare, tab: string, user: number): void {
  const s = mineChangedSignals(cs)
  const k = mineChangedKey(tab, user)
  s[k] = (s[k] ?? 0) + 1
}
