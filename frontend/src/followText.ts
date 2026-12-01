// 3-6 の画面（ユーザーの画面・フォロー・人の一覧）の文言を決める純粋な関数・定数（socialText.ts と同じ作り）。
// 決まりの本体は docs/screen-design-social.md の 3 節の表「3-6 の画面の文言」。設計書の文字との 1 文字ずつの突き合わせは src/followText.test.ts。
// 出す場所は、ここの関数・定数が返す文だけを使い、文言を画面の中に書かない。
// 共通の文（読み込み中…・もう一度読む・もっと見る・つづきを読み込めませんでした・先頭から読み直す・数を更新できませんでした・お気に入りしたレシピ）は
// mineText.ts・socialText.ts の定数を使う（ここに書き写さない）。サーバーの文（400 の自分自身・429 の上限）は、返事の detail をそのまま出す。

// ---------------------------------------------------------------- ユーザーの画面のボタンと数
/** ボタンの名前（付いていても名前は変えない＝G8。状態は aria-pressed と見た目の印で出す） */
export const FOLLOW_BUTTON = 'フォロー'
/** 付いているときの、ボタンの中の見た目の印（読み上げない） */
export const FOLLOW_PRESSED_MARK = '✓ フォロー中'
/** 人が変わった直後、読み直しが届くまでのボタンの中の文字（G10） */
export const FOLLOW_CHECKING = '確認中'
/** 数（n は返事の followers・following。0 のときも出す） */
export const followersCount = (n: number): string => `フォロワー ${n} 人`
export const followingCount = (n: number): string => `フォロー中 ${n} 人`
/** 数の形が外れたときのリンクの文字 */
export const FOLLOWERS_LINK = 'フォロワー'
export const FOLLOWING_LINK = 'フォロー中'

// ---------------------------------------------------------------- 失敗・離れた先の一言
/** 結果が分からないとき（putting＝付ける側）。「できませんでした」と言い切らない */
export const followUnsure = (putting: boolean): string =>
  putting ? 'フォローできたか分かりません（もう一度押せます）' : 'フォローを外せたか分かりません（もう一度押せます）'
/** 送っている間に離れたあと、移った先に出す一言。表示名はそのまま入れる（加工しない） */
export const followLeftMessage = (reason: 'unsure' | 'gone', name: string): string =>
  reason === 'gone' ? `${name} さんが見つからないため、フォローを変えられませんでした` : `${name} さんのフォローは、できたか確かめられませんでした`
/** 相手がいない（404）：画面をこの文に替える（F9） */
export const USER_GONE = 'このユーザーは見つかりません'
/** 開いたときの読み込みの失敗 */
export const USER_LOAD_FAIL = 'ユーザーを読み込めませんでした'
/** 札の取り直しが使えず（取り直しの 500・通信切れ）札なしで読んだ：フォローしているかを確かめられなかった（G20。詳細の画面の DETAIL_MINE_UNSURE と同じ考え） */
export const FOLLOW_STATE_UNSURE = 'フォローしているか確かめられませんでした'

// ---------------------------------------------------------------- 人の一覧
export const FOLLOWERS_TITLE = 'フォロワー'
export const FOLLOWING_TITLE = 'フォロー中'
/** 人の一覧からユーザーの画面へ戻るリンク（G12） */
export const BACK_TO_USER = '← ユーザーの画面へ'
export const PEOPLE_EMPTY = 'まだいません'
export const PEOPLE_LOAD_FAIL = '読み込めませんでした'
