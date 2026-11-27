// マイ記録・お気に入りの一覧の「外れた画面の外す・戻すが成功した」合図（2026-11-28、再レビュー 1 回目の時点の見直しで見つけた）。
// 外す・戻すを送っている間に離れて戻ると（A→B→A）、戻った画面の最初の読み込みが、前の画面の外す・戻すより先にサーバーで読まれることがある。
// 前の画面は外れているので、成功を自分の一覧に当てられない。そのままだと戻った画面に、外した行が知らせなしに残る（戻した行が出ない）。
// そこで、外れた画面が成功を受け取ったら、アプリ（CookShare）ごとに「このタブ・この人の一覧が変わった」と数を進め、
// 同じタブ・同じ人の画面（MineTabPanel）は、その数が進んだら先頭から読み直す（読み込み中なら、その読み込みの返事は捨てられる）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「外す・戻す」。確かめは src/mine-remove.test.ts の「A→B→A：前の画面の外す・戻す」。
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
/** 外れた画面の外す・戻すが成功した（その人のそのタブの一覧が、サーバーで変わった） */
export function announceMineChanged(cs: CookShare, tab: string, user: number): void {
  const s = mineChangedSignals(cs)
  const k = mineChangedKey(tab, user)
  s[k] = (s[k] ?? 0) + 1
}
