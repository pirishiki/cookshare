// 「📌 作りたい」「⭐ 定番にする」と、マイ記録（`/me`）の「リベンジ待ち」「自分の定番」「作りたい」「物語」の画面の文言を決める純粋な関数・定数
// （第 3 段階 3-3 の ②-1・②-2。tipText.ts・cookText.ts と同じ作り）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節（表「一言の文言」と「マイ記録の『自分の定番』『作りたい』」）と 2.3 節（リベンジ待ち・物語・もう気にしない）。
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
/** 付いているときの、ボタンの見える文字（印は 1 つだけ。読み上げの名前は上の名前のまま＝aria-label。2.2 節「押したときの見た目」） */
export const MINE_WANT_ON = '✓ 作りたい'
export const MINE_STAPLE_ON = '✓ 定番'
export const minePressedText = (kind: MineKind): string => (kind === 'want' ? MINE_WANT_ON : MINE_STAPLE_ON)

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
export function mineLeftMessage(reason: 'unsure' | 'gone', kind: MineKind | 'revenge', title: string): string {
  // リベンジ待ち（もう気にしない・戻す。②-2 の G3）。分からない側の文は設計書 2.3 節のとおり。404 側は設計書に文がなく、テストが決めた（mineText-revenge.test.ts）
  if (kind === 'revenge') {
    return reason === 'gone' ? `「${title}」の記録は見つからなかったため、リベンジ待ちを変えられませんでした` : `「${title}」を外せたか確かめられませんでした`
  }
  if (reason === 'gone') return `「${title}」は削除されたため、作りたい・定番を変えられませんでした`
  return `「${title}」の${kind === 'want' ? '作りたい' : '定番'}は、できたか確かめられませんでした`
}

// ---------------------------------------------------------------- マイ記録（/me）
/** URL の ?tab= の値。リベンジ待ち＝revenge・定番＝staples・作りたい＝wants・物語＝stories（②-2 で 4 つ） */
export type MineTab = 'revenge' | 'staples' | 'wants' | 'stories'
/** 作りたい・定番のタブ（付ける・外すの種類 MineKind と 1 対 1 のタブ） */
export type MineKindTab = 'staples' | 'wants'
/** タブの並び（左から） */
export const MINE_TABS: readonly MineTab[] = ['revenge', 'staples', 'wants', 'stories']
/** 既定のタブ（②-2 で 4 タブにしたとき、②-1 の「自分の定番」から「リベンジ待ち」に替えた。設計書 2.3 節「タブ」） */
export const MINE_DEFAULT_TAB: MineTab = 'revenge'
/** ?tab= の値を読む。ちょうど 4 つの値だけ通し、空・配列（tab が 2 回）・大文字・前後の空白・知らない値・文字でないものは既定にする */
export function mineTabOf(raw: unknown): MineTab {
  return raw === 'revenge' || raw === 'staples' || raw === 'wants' || raw === 'stories' ? raw : MINE_DEFAULT_TAB
}
export const tabOfKind = (kind: MineKind): MineKindTab => (kind === 'want' ? 'wants' : 'staples')
/** 作りたい・定番のタブから種類を引く（本番の画面は使わず、テストが使う）。リベンジ待ち・物語には種類がないので、引数の型を作りたい・定番のタブだけにした（ほかのタブを渡すと型の検査で止まる） */
export const kindOfTab = (tab: MineKindTab): MineKind => (tab === 'wants' ? 'want' : 'staple')

const TAB_NAMES: Record<MineTab, string> = { revenge: 'リベンジ待ち', staples: '自分の定番', wants: '作りたい', stories: '物語' }
const TAB_EMPTY: Record<MineTab, string> = {
  revenge: 'リベンジ待ちはありません',
  staples: 'まだ定番はありません',
  wants: 'まだ作りたいレシピはありません',
  stories: 'まだ物語はありません（リベンジ版で成功すると、ここに残ります）',
}
const TAB_LOAD_FAIL: Record<MineTab, string> = {
  revenge: 'リベンジ待ちを読み込めませんでした',
  staples: '定番を読み込めませんでした',
  wants: '作りたいを読み込めませんでした',
  stories: '物語を読み込めませんでした',
}
export const mineTabName = (tab: MineTab): string => TAB_NAMES[tab]
/** 0 件 */
export const mineEmpty = (tab: MineTab): string => TAB_EMPTY[tab]
/** 最初の読み込み・先頭からの読み直しが失敗した（読めなかったのに「ない」と言わない） */
export const mineLoadFail = (tab: MineTab): string => TAB_LOAD_FAIL[tab]
/** 読めないとき・続きの失敗のときのボタン */
export const MINE_RETRY = 'もう一度読む'
export const MINE_MORE = 'もっと見る'
/** 続きの失敗（すでに出した行は残す） */
export const MINE_MORE_FAIL = 'つづきを読み込めませんでした'
/** 行が 0 件で続きが残っているとき、続きを自動で読んでいる間の表示（空の文も「もっと見る」も出さない） */
export const MINE_LOADING = '読み込んでいます…'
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

// ---------------------------------------------------------------- ②-2：リベンジ待ち・物語・もう気にしない・戻す（設計書 2.3 節。名前の一覧の本体は src/testing/mineScenes.ts の「②-2」の節）
/** 題が消えたレシピの行の題（リンクにしない。写しの題は出さない＝G1） */
export const MINE_DELETED_RECIPE = '削除されたレシピ'
/** リベンジ待ちの 1 行の日付（date は YYYY-MM-DD・端末の日付。cook.createdAt） */
export const mineRevengeDate = (date: string): string => `${date} の記録`
/** 前回のメモ（note があるときだけ呼ぶ。加工しない） */
export const mineRevengeNote = (note: string): string => `前回のメモ：${note}`
/** 行のリンクの名前（canRevenge が真のとき <a>・偽のとき aria-disabled の <button>） */
export const MINE_REVENGE = '🔁 リベンジ版を作る'
/** canRevenge が偽の行の、押せない理由の一言 */
export const MINE_REVENGE_DISABLED_WHY = '元のレシピが削除されたため、リベンジ版は作れません'
/** 行のボタンの名前 */
export const MINE_DISMISS = 'もう気にしない'
/** 外したあとの一言（題が消えているときは呼ぶ側が MINE_DELETED_RECIPE を渡す） */
export const mineDismissed = (title: string): string => `「${title}」のリベンジ待ちから外しました`
/** 外すの結果が分からないとき（行の中。MINE_RESTORE_UNSURE と対） */
export const MINE_DISMISS_UNSURE = '外せたか分かりません（もう一度押せます）'
/** 404（外す・戻す）：その記録が削除された・他人の記録・good の記録 */
export const MINE_RECORD_GONE = 'この記録は見つかりませんでした'
/** 物語の行：失敗の日付と理由の名前（理由が 0 件なら（）を付けない）・成功の日付 */
export const mineStoryFail = (date: string, reasonNames: readonly string[]): string => `失敗 ${date}${reasonNames.length > 0 ? `（${reasonNames.join('・')}）` : ''}`
export const mineStorySuccess = (date: string): string => `成功 ${date}`
/** 物語の行のリンク（/recipes/{diffRecipeId}/diff）・リベンジ版が消えていたときの一言 */
export const MINE_STORY_DIFF = '差分を見る'
export const MINE_STORY_DIFF_GONE = 'リベンジ版は削除されました'
