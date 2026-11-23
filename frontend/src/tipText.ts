// みんなのコツ・なるほど・コツを消す・届いたこと・リベンジの印（第 3 段階 3-2）の画面の文言。cookText.ts と同じ作りの純粋な関数・定数。
// 名前の一覧の本体は src/testing/tipsScenes.ts の先頭のコメント（テストはそこを見る）。決まりの本体は docs/screen-design-stage3.md の
// 2.1 節と 6 節の SC82〜SC93。設計書に文言があるものは、その文言のまま（src/tipText.test.ts が 1 文字ずつ突き合わせる）。
// 画面（TipsSection.vue・DetailView.vue・ListView.vue・FamilyView.vue）は、ここが返す文だけを使い、文言を画面の中に書かない。

/** みんなのコツの欄の見出し（2 節の 5） */
export const TIPS_HEADING = 'みんなのコツ'
/** 0 件（SC82） */
export const TIPS_EMPTY = 'まだコツはありません'
/** 最初の読み込みが読めない・通信切れ・時間切れ（SC82） */
export const TIPS_LOAD_FAIL = 'みんなのコツを読み込めませんでした'
/** 読み直しのボタン（最初の読み込み・続きの失敗のどちらも） */
export const TIPS_RETRY = 'もう一度読む'
/** 20 件ずつの読み進め（SC83） */
export const TIPS_MORE = 'もっと見る'
/**
 * 一覧の下に、いつでも置く読み直しのボタン（2026-11-23 にユーザーが A で決定。2.1 節「読み進め」・SC83）。押すと先頭から読み直し、読み進めた分は閉じる
 * （読み進めている間に「なるほど」が付いて目印より上へ動いたコツを取り戻す道）
 */
export const TIPS_RELOAD = '先頭から読み直す'
/** 続きの読み込みの失敗（設計書は「欄の下に一言」とだけ書き、文言はテストが決めた。最初の読み込みの失敗とは別の文） */
export const TIPS_MORE_FAIL = 'つづきを読み込めませんでした'
/** なるほどの 404 で、読み直したらレシピごと消えていた：欄の中身をこの一言に置きかえる（SC86） */
export const TIPS_RECIPE_GONE = 'このレシピは削除されました'
/** なるほどの 404 で、読み直したらそのコツだけ消えていた：その行をこの 1 行に置きかえる（数・ボタンは出さない。SC86） */
export const TIP_ROW_GONE = 'このコツは削除されました'

/**
 * なるほどの 404 のあと、コツの一覧を読み直しても失敗した（コツだけ消えたか、レシピごと消えたかを判定できない）。
 * 設計書の 2.1 節「失敗の扱い」の文言のまま（「読み直しも失敗したら「確かめられませんでした」」）。欄の中の失敗の帯に出す
 */
export const THANKS_CHECK_FAIL = '確かめられませんでした'

/** 「なるほど」の押しボタンの名前（数を入れる）。自分のコツの数の文字も同じ形 */
export const thanksButtonName = (n: number) => `なるほど ${n}`
/** 付ける・外すの結果が分からない（と確かな失敗。設計書は分けない）：押す前の状態と数に戻して出す一言（SC85） */
export const thanksUnsure = (putting: boolean) =>
  putting ? 'なるほどを付けられたか分かりません（もう一度押せます）' : 'なるほどを外せたか分かりません（もう一度押せます）'
/**
 * 「なるほど」の数を画面で ±1 する（返事は 204 で数が入っていないため。2.1 節「「なるほど」を押す」）。
 * 付いたとき +1・外れたとき −1。付いていた人が付け直す・外れていた人が外し直すときは変えない。0 より小さくはしない
 */
export function nextThanksCount(count: number, wasThanked: boolean, putting: boolean): number {
  if (putting) return wasThanked ? count : count + 1
  return wasThanked ? Math.max(0, count - 1) : count
}

/** 自分のコツの「消す」ボタン（確認の質問はしない。SC89） */
export const TIP_DELETE = '消す'
/**
 * 「消す」を送っている間に別のレシピへ移ったあと、分からない・失敗だったときだけ、移った先に出す一言
 * （成功・すでに消えていた 404 は出さない。2026-11-23 にユーザーが A で決定。2.1 節「コツを消す」・SC89）
 */
export const deleteLeftMessage = (title: string) => `「${title}」のコツは、消せたか確かめられませんでした`
/** 消せた（204） */
export const TIP_DELETED = 'コツを消しました（もらった「なるほど」も一緒に消えました）'
/** すでに消えていた（404）：行を外して、同じ状態に落ち着く */
export const TIP_ALREADY_GONE = 'すでに消えていました'
/** 消せたか分からない：行を残す */
export const TIP_DELETE_UNSURE = '消せたか分かりません（もう一度押せます）'

/** 届いたことの 1 行（SC91）。日付は YYYY-MM-DD */
export const receivedLine = (name: string, date: string) => `${name}さんが作ってくれました（${date}）`
/** 届いたことの欄の見出し（失敗の理由のまとめの欄の名前「届いたこと」とかぶらせない。2.1 節「届いたこと」） */
export const RECEIVED_HEADING = '作ってくれた人'
/** 届いたことが読めない・通信切れ：欄の中に静かにこれだけ（ボタン・催促なし） */
export const RECEIVED_LOAD_FAIL = '届いたことを読み込めませんでした'

/** リベンジの印の絵文字と文字（一覧は絵文字を読み上げから外し、文字だけを読ませる。同じ一覧の「🌱 アレンジ版」と同じ作り） */
export const REVENGE_EMOJI = '🔁'
export const REVENGE_LABEL = 'リベンジ版'
/** リベンジの印（青紫。1 節） */
export const KIND_REVENGE_MARK = `${REVENGE_EMOJI} ${REVENGE_LABEL}`
/** アレンジの印（橙。今までの一覧の印と同じ文字） */
export const KIND_ARRANGE_MARK = '🌱 アレンジ版'
/** 家系図の枝のアレンジの印（橙。今までの家系図の文字のまま。2.1 節「リベンジの印」：家系図の "arrange" の枝は今までの「🌱 アレンジ」） */
export const FAMILY_ARRANGE_MARK = '🌱 アレンジ'
export type Kind = 'revenge' | 'arrange'
/**
 * `arrange.kind`・一覧の `kind`・家系図の `nodes[].kind` を読む（api-design-stage3.md の 3 節）。
 * 知っている値（ちょうど "revenge"・"arrange"）だけを返し、null・ない・知らない値・形のちがう値は null（壊れた値で画面を壊さない）
 */
export const kindOf = (v: unknown): Kind | null => (v === 'revenge' ? 'revenge' : v === 'arrange' ? 'arrange' : null)
/** 種類の文字の印（知らない値は null＝今までの出し方のまま） */
export function kindMark(v: unknown): string | null {
  const k = kindOf(v)
  return k === 'revenge' ? KIND_REVENGE_MARK : k === 'arrange' ? KIND_ARRANGE_MARK : null
}

/** 離れた画面の一言の種類：結果が分からない・コツだけ消えていた・レシピごと消えていた */
export type ThanksLeftKind = 'unsure' | 'tipGone' | 'recipeGone'
/**
 * 「なるほど」を送っている間に別のレシピへ移ったあと、成功でなかったときだけ、移った先に出す一言（2.1 節「送っている間に離れた画面」）。
 * 成功（204）では出さない。結果が分からないときの文は設計書の「「{題}」のなるほどは、できたか確かめられませんでした」の形
 * （外すときは「なるほどの取り消し」）。消えていたときの 2 つの文は、設計書に文言がなくテストが決めた
 */
export function thanksLeftMessage(kind: ThanksLeftKind, putting: boolean, title: string): string {
  if (kind === 'unsure') return `「${title}」の${putting ? 'なるほど' : 'なるほどの取り消し'}は、できたか確かめられませんでした`
  if (kind === 'tipGone') return `「${title}」のコツは削除されていました`
  return `「${title}」は削除されていました`
}
