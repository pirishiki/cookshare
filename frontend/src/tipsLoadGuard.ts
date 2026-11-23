// みんなのコツ（components/TipsSection.vue）の「遅れた返事の札の確かめ」を 1 か所に集めた純粋な関数（2026-11-23 にユーザーが B で決定：
// 読み直しの重なり・遅れた返事の指摘が 3 回続いたため、読み込みの種類ごとに別々に書かない）。
// 決まりの本体は docs/screen-design-stage3.md の 2.1 節「読み直しの返事と、なるほど・消すの成功の順番」「読み進め」「人が変わったとき」「送っている間に離れた画面」。
// 画面は、要求を出すときに takeLoadTicket で札を取り、返事が届いたときに judgeReply の理由（Verdict）ごとの動きだけを書く。
// 悪い例・良い例の表は src/tipsLoadGuard.test.ts。

/** 読み込み・送信の種類：先頭から読む（開いたとき・もう一度読む・先頭から読み直す・読み直し直し）・続き・404 の判定の読み直し・なるほどと消すの返事 */
export const LOAD_KINDS = ['head', 'more', 'judge', 'action'] as const
export type LoadKind = (typeof LOAD_KINDS)[number]

/**
 * 判定の理由。画面は理由ごとに動く：
 * - use：使ってよい
 * - userChanged：人が変わった（ログアウト・別の人）。前の人の返事を、いまの画面に混ぜない（一覧は人が変わったので先頭から読み直す）
 * - left：離れた（部品が外れた。A→B→A で戻った画面も別の部品）。いまの画面には混ぜない（なるほど・消すは、移った先に一言だけ）
 * - superseded：一覧を読む返事が、あとから始まった先頭からの読み直し（または欄の置きかえ）に追い越された。捨てる（新しい読み直しが結果を出す）
 * - redo：一覧を読む要求を出したあとに、なるほど・消すの成功が確定した。成功より古い中身かもしれないので捨て、先頭から読み直し直す
 */
export const VERDICTS = ['use', 'userChanged', 'left', 'superseded', 'redo'] as const
export type Verdict = (typeof VERDICTS)[number]

/** いまの値：画面にいるか・一覧の世代（先頭から読み直すたび・欄を置きかえるたびに進む）・成功の通し番号・いまの人 */
export type LoadNow = { alive: boolean; listGen: number; successSeq: number; user: number | null }
/** 要求を出した時点の控え */
export type LoadTicket = { kind: LoadKind; listGen: number; successSeq: number; user: number | null }

/** 要求を出すときの札（その時点の世代・成功の通し番号・人を控える。画面にいるかは、返事のときの今の値だけを見る） */
export function takeLoadTicket(kind: LoadKind, now: LoadNow): LoadTicket {
  return { kind, listGen: now.listGen, successSeq: now.successSeq, user: now.user }
}

/**
 * 返事が届いたとき、その返事を使ってよいかを決める。見る順番・札切れの扱い・種類ごとに見ないものの本体は、
 * docs/screen-design-stage3.md の 2.1 節「読み直しの返事と、なるほど・消すの成功の順番」の「返事の確かめの順番」（ここに書き写さない）。
 * expired は、札切れでログアウトの状態になった（いまの人が null）ときだけ真にする（取り直しの間に別の人がログインしたときは、人が変わった）
 */
export function judgeReply(t: LoadTicket, now: LoadNow, opts: { expired?: boolean } = {}): Verdict {
  const readsList = t.kind === 'head' || t.kind === 'more'
  if (!opts.expired && now.user !== t.user) return 'userChanged'
  if (!now.alive) return 'left'
  if (readsList && now.listGen !== t.listGen) return 'superseded'
  if (readsList && !opts.expired && now.successSeq !== t.successSeq) return 'redo'
  return 'use'
}
