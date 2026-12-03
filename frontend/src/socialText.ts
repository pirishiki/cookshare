// 3-4 の画面（♡ お気に入り・お気に入りの一覧・コメント）の文言を決める純粋な関数・定数（mineText.ts・tipText.ts と同じ作り）。
// 決まりの本体は docs/screen-design-social.md の 2 節の表「3-4 の画面の文言」。設計書の文字との 1 文字ずつの突き合わせは src/socialText.test.ts。
// 出す場所は、ここの関数・定数が返す文だけを使い、文言を画面の中に書かない。
// 共通の文言（もっと見る・つづきを読み込めませんでした・もう一度読む・先頭から読み直す・戻す・外す・{date} に入れました・預かりの一言）は
// mineText.ts・draft.ts の定数を使う（ここに書き写さない）。サーバーの文（404・403・400 の理由）は、返事の detail・fields をそのまま出す。
import { MINE_RECIPE_GONE } from './mineText'

// ---------------------------------------------------------------- ♡ お気に入り（詳細の上の段・一覧のカード）
/** ボタンの名前（付いていても名前は変えない。状態は aria-pressed と見た目の印で出す） */
export const FAVORITE_BUTTON = '♡ お気に入り'
/** 付いているときの、ボタンの見える文字（♡ を ♥ に替えるだけ。✓ は重ねない。読み上げの名前は上の名前のまま＝S14） */
export const FAVORITE_BUTTON_ON = '♥ お気に入り'
/** 詳細の数（n は返事の favorites。0 のときも出す） */
export const favoriteCountDetail = (n: number): string => `${n} 人がお気に入り`
/** 一覧のカードの数（0 のときは呼ばない＝出さない） */
export const favoriteCountCard = (n: number): string => `♡ ${n}`
/** 結果が分からないとき（putting＝付ける側）。「できませんでした」と言い切らない */
export const favoriteUnsure = (putting: boolean): string =>
  putting ? 'お気に入りにできたか分かりません（もう一度押せます）' : 'お気に入りから外せたか分かりません（もう一度押せます）'
/** 付ける・外す・数の読み直しの 404（作りたい・定番と同じ文） */
export const FAVORITE_RECIPE_GONE = MINE_RECIPE_GONE
/** 204 のあとの数の読み直しが失敗した（数は前のまま） */
export const FAVORITE_COUNT_FAIL = '数を更新できませんでした'
/** 送っている間に離れたあと、移った先に出す一言。題はそのまま入れる（加工しない）。429 は文言を持たず detail をそのまま出す（呼ぶ側） */
export const favoriteLeftMessage = (reason: 'unsure' | 'gone', title: string): string =>
  reason === 'gone' ? `「${title}」は削除されたため、お気に入りを変えられませんでした` : `「${title}」のお気に入りは、できたか確かめられませんでした`

// ---------------------------------------------------------------- お気に入りの一覧（/me/favorites）
/** マイ記録の上のリンクの名前と、一覧の画面の見出し */
export const FAVORITES_TITLE = 'お気に入りしたレシピ'
export const FAVORITES_EMPTY = 'まだお気に入りはありません'
export const FAVORITES_LOAD_FAIL = 'お気に入りを読み込めませんでした'
/** 外したあとの一言（外側の「」ごと文の一部。題はそのまま入れる） */
export const favoriteRemoved = (title: string): string => `「${title}」をお気に入りから外しました`

// ---------------------------------------------------------------- コメント（詳細の「みんなのコツ」の下）
export const COMMENTS_HEADING = 'コメント'
export const COMMENTS_EMPTY = 'まだコメントはありません'
export const COMMENTS_LOAD_FAIL = 'コメントを読み込めませんでした'
/** 一覧の 404（レシピが消えた）：コメントの欄をこの文に置きかえる */
export const COMMENTS_RECIPE_GONE = MINE_RECIPE_GONE
/** 字数（n はいまの欄の字数。数え方はサーバーと同じ＝前後の空白を取ったあとのコードポイントの数は呼ぶ側） */
export const commentLength = (n: number): string => `${n}/500`
export const COMMENT_SUBMIT = 'コメントする'
/** ログインなしのとき、欄の代わりに置くリンク */
export const COMMENT_LOGIN = 'ログインするとコメントできます'
/** 結果が分からないとき（通信切れ・時間切れ・読めない返事・code のない 4xx）。文は欄に残す */
export const COMMENT_UNSURE = 'コメントできたか分かりません'
/** 結果が分からないあとのボタン（同じ番号札で送り直す） */
export const COMMENT_RESEND = 'もう一度送る'
export const COMMENT_DELETE = '削除'
export const COMMENT_DELETE_CONFIRM = 'このコメントを消しますか'
export const COMMENT_DELETE_YES = '消す'
export const COMMENT_DELETE_NO = 'やめる'
/** 消すの結果が分からないとき（行の中に出す） */
export const COMMENT_DELETE_UNSURE = '消せたか分かりません（もう一度押せます）'
/** 書くのを送っている間に離れたあと、移った先に出す一言（unsure＝結果が分からない・failed＝確かな失敗〔400・429・404・409〕） */
export const commentLeftMessage = (reason: 'unsure' | 'failed', title: string): string =>
  reason === 'unsure'
    ? `「${title}」へのコメントは、できたか確かめられませんでした`
    : `「${title}」へのコメントは送れませんでした（書いた文は、戻ると欄に残っています）`
/**
 * 同じ札の送り直しが 200 で、届いていたコメントの本文が、いま送った文とちがう（前に結果が分からなかったあとに欄を直した。S32）。
 * 欄の文は残して新しい札にする。離れていても同じ一言（戻ると欄に残っている）
 */
export const commentDifferent = (title: string): string => `「${title}」へは、前に送ったコメントが届いていました。いまの文は送っていないので、欄に残しています`
/**
 * 書く道の 404・409 の帯。サーバーの 404 の文（本体は api-design-stage3.md の 6 節の文言の表「書く道の 404」。socialText.test.ts が突き合わせる）。
 * 409（番号札が別のレシピで使われた）の detail はちがう文なので、どちらもこの文を出す（S15・S16）
 */
export const COMMENT_WRITE_GONE = 'このレシピか、前のコメントは削除されています'
/**
 * 消すの 403（他人のコメント。古い画面・別の人でログインし直したときだけ）の、行の中の一言。サーバーの 403 の文
 * （本体は api-design-stage3.md の 6 節の文言の表「他人のコメントを消そうとした（403）」。socialText.test.ts が突き合わせる）
 */
export const COMMENT_DELETE_OTHER = '自分のコメントだけ消せます'
/** 消すのを送っている間に離れたあと、結果が分からないときだけ移った先に出す一言 */
export const commentDeleteLeftMessage = (title: string): string => `「${title}」のコメントは、消せたか確かめられませんでした`
