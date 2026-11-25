// 「📌 作りたい」「⭐ 定番にする」と、マイ記録（`/me`）の「自分の定番」「作りたい」の画面の文言を決める純粋な関数・定数
// （第 3 段階 3-3 の ②-1。tipText.ts・cookText.ts と同じ作り）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節（表「一言の文言」と「マイ記録の『自分の定番』『作りたい』」）。
// 出す場所（components/MineToggle.vue・mineToggle.ts・views/MineView.vue・components/MineTabPanel.vue・AppHeader.vue）は、
// ここの関数・定数が返す文だけを使い、文言を画面の中に書かない。設計書の文字との 1 文字ずつの突き合わせは src/mineText.test.ts。
// 名前と型の一覧（実装が守る契約）は src/testing/mineScenes.ts の先頭のコメント。

/** 作りたい＝want・定番＝staple（偽のサーバー src/testing/fakeApi.ts の MineKind と同じ形。サーバーの道 /api/recipes/{id}/want・/staple の末尾と同じ） */
export type MineKind = 'want' | 'staple'

// ---------------------------------------------------------------- 詳細の 2 つのボタン（付ける・外す）
/** ボタンの名前（付いていても名前は変えない。状態は aria-pressed で出す） */
export const MINE_WANT = '📌 作りたい'
export const MINE_STAPLE = '⭐ 定番にする'
export const mineButtonName = (kind: MineKind): string => (kind === 'want' ? MINE_WANT : MINE_STAPLE)

/** 404（付ける・外す・戻す）：レシピが消えていた */
export const MINE_RECIPE_GONE = 'このレシピは削除されました'

/** 結果が分からないとき（通信切れ・時間切れ・読めない返事・code なしの 4xx）の一言。「できませんでした」と言い切らない（押し直しで二重にならないが、言い切ると誤解させる）。putting＝付ける側 */
export function mineUnsure(kind: MineKind, putting: boolean): string {
  if (kind === 'want') return putting ? '作りたいに入れられたか分かりません（もう一度押せます）' : '作りたいから外せたか分かりません（もう一度押せます）'
  return putting ? '定番にできたか分かりません（もう一度押せます）' : '定番から外せたか分かりません（もう一度押せます）'
}

/**
 * 送っている間に別の画面へ移ったあと、移った先に出す一言（表の「離れた先」）。題はそのまま入れる（加工しない）。
 * 'gone'（404）は種類によらず同じ文。429 は文言を持たず、サーバーの detail をそのまま出す（呼ぶ側）
 */
export function mineLeftMessage(reason: 'unsure' | 'gone', kind: MineKind, title: string): string {
  if (reason === 'gone') return `「${title}」は削除されたため、作りたい・定番を変えられませんでした`
  return `「${title}」の${kind === 'want' ? '作りたい' : '定番'}は、できたか確かめられませんでした`
}

// ---------------------------------------------------------------- マイ記録（/me）
/** URL の ?tab= の値。定番＝staples・作りたい＝wants（②-2 で「リベンジ待ち」「物語」を足す） */
export type MineTab = 'staples' | 'wants'
/** タブの並び（左から） */
export const MINE_TABS: readonly MineTab[] = ['staples', 'wants']
/** 既定のタブ（②-2 で 4 タブにするとき「リベンジ待ち」に替える） */
export const MINE_DEFAULT_TAB: MineTab = 'staples'
/** ?tab= の値を読む。ちょうど staples・wants だけ通し、空・配列（tab が 2 回）・大文字・前後の空白・知らない値・文字でないものは既定にする */
export function mineTabOf(raw: unknown): MineTab {
  return raw === 'staples' || raw === 'wants' ? raw : MINE_DEFAULT_TAB
}
export const tabOfKind = (kind: MineKind): MineTab => (kind === 'want' ? 'wants' : 'staples')
export const kindOfTab = (tab: MineTab): MineKind => (tab === 'wants' ? 'want' : 'staple')

export const mineTabName = (tab: MineTab): string => (tab === 'wants' ? '作りたい' : '自分の定番')
/** 0 件 */
export const mineEmpty = (tab: MineTab): string => (tab === 'wants' ? 'まだ作りたいレシピはありません' : 'まだ定番はありません')
/** 最初の読み込み・先頭からの読み直しが失敗した（読めなかったのに「ない」と言わない） */
export const mineLoadFail = (tab: MineTab): string => (tab === 'wants' ? '作りたいを読み込めませんでした' : '定番を読み込めませんでした')
/** 読めないとき・続きの失敗のときのボタン */
export const MINE_RETRY = 'もう一度読む'
export const MINE_MORE = 'もっと見る'
/** 続きの失敗（すでに出した行は残す） */
export const MINE_MORE_FAIL = 'つづきを読み込めませんでした'
/** 一覧の下に、読めているときはいつでも置くボタン（付け直しで先頭へ移ったレシピを取り戻す道） */
export const MINE_RELOAD = '先頭から読み直す'
export const MINE_REMOVE = '外す'
export const MINE_RESTORE = '戻す'
/** 1 行の日付。date は YYYY-MM-DD（端末の日付） */
export const mineAddedOn = (date: string): string => `${date} に入れました`
/** 外したあとの一言（外側の「」ごと文の一部。題はそのまま入れる） */
export const mineRemoved = (kind: MineKind, title: string): string => `「${title}」を${kind === 'want' ? '作りたい' : '定番'}から外しました`
/** 戻すの結果が分からないとき（外したあとの一言の中に出す） */
export const MINE_RESTORE_UNSURE = '戻せたか分かりません（もう一度押せます）'
/** ヘッダーのリンクの名前 */
export const MINE_HEADER_LINK = 'マイ記録'
/** 外したあとの一言を出す長さ（ミリ秒）。設計書の「8 秒」 */
export const MINE_NOTE_MS = 8000
