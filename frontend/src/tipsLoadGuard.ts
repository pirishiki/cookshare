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

/**
 * いまの値：画面にいるか・一覧の世代（先頭から読み直すたび・欄を置きかえるたびに進む）・成功の通し番号・いまの人・明示のログアウトの通し番号
 * （session.state.logoutSeq。ログアウトを押すたびに進む。札切れでは進まない）
 */
export type LoadNow = { alive: boolean; listGen: number; successSeq: number; user: number | null; logoutSeq: number }
/** 要求を出した時点の控え */
export type LoadTicket = { kind: LoadKind; listGen: number; successSeq: number; user: number | null; logoutSeq: number }

/** 要求を出すときの札（その時点の世代・成功の通し番号・人を控える。画面にいるかは、返事のときの今の値だけを見る） */
export function takeLoadTicket(kind: LoadKind, now: LoadNow): LoadTicket {
  return { kind, listGen: now.listGen, successSeq: now.successSeq, user: now.user, logoutSeq: now.logoutSeq }
}

/**
 * 返事が届いたとき、その返事を使ってよいかを決める。見る順番・札切れの扱い・種類ごとに見ないものの本体は、
 * docs/screen-design-stage3.md の 2.1 節「読み直しの返事と、なるほど・消すの成功の順番」の「返事の確かめの順番」（ここに書き写さない）。
 * opts.expired は、札切れでログアウトの状態になった（いまの人が null）ときだけ真にする（取り直しの間に別の人がログインしたときは、人が変わった）。
 * さらに、**要求を出したときの明示のログアウトの通し番号が、いまと同じときだけ**札切れとして扱う（ログアウトを押したあと〔通し番号が進んだ〕に届いた
 * 401 は、人が変わった扱い。ヘッダーのログアウトは通信の前に人を空にするので、窓に届く 401 を本物の札切れと見分けるため）
 */
export function judgeReply(t: LoadTicket, now: LoadNow, opts: { expired?: boolean } = {}): Verdict {
  const readsList = t.kind === 'head' || t.kind === 'more'
  const expired = !!opts.expired && t.logoutSeq === now.logoutSeq
  if (!expired && now.user !== t.user) return 'userChanged'
  if (!now.alive) return 'left'
  if (readsList && now.listGen !== t.listGen) return 'superseded'
  if (readsList && !expired && now.successSeq !== t.successSeq) return 'redo'
  return 'use'
}

/** 要求を出してから、ログアウトを押したか（明示のログアウトの通し番号が進んだか）。札切れ・ログインでは進まない */
export function loggedOutSince(ticketLogoutSeq: number, nowLogoutSeq: number): boolean {
  return ticketLogoutSeq !== nowLogoutSeq
}

/**
 * ログアウトの窓の中か：要求を出してからログアウトを押し、まだだれもログインし直していない（いまログインしている人がいない）。
 * ログアウトのあとに、別の人・同じ人がログインし直しているときは窓の外（その人に「送られませんでした」を伝える今までの決まりを残す）。
 * 渡すのは session.state（user・logoutSeq を持つ）
 */
export function inLogoutWindow(ticketLogoutSeq: number, now: { user: unknown; logoutSeq: number }): boolean {
  return loggedOutSince(ticketLogoutSeq, now.logoutSeq) && now.user === null
}

/** 札切れ（SessionExpiredError）の行き先。login＝ログイン画面へ（本物の札切れ）・ignore＝何もしない（人が変わった・ログアウトを押した）・unsure＝送れたか分からない扱い */
export type ExpiryVerdict = 'login' | 'ignore' | 'unsure'
/**
 * 返事が SessionExpiredError だったとき、どう扱うか。要求を出した時点の値（t）といまの値（now）だけで決める純粋な関数
 * （読み込み・外す・戻す・付ける・外す〔詳細〕・なるほど・消す・記録・削除・保存…の、SessionExpiredError を受ける所は全部これを通す）：
 * 1. 明示のログアウトの通し番号が進んでいる → ignore（ログアウトを押したあと。窓の中でも、済んだあとでも、同じ人がまた入ったあとでも）
 * 2. いま人がいない（取り直しもだめ。本物の札切れ）→ login
 * 3. いまの人が、要求を出した人とちがう（取り直しの間に別の人がログインした）→ ignore（前の人の操作を、いまの人の画面に混ぜない）
 * 4. 同じ人がまだログイン中（別のタブが取り直した・同じ人がログインし直した）→ unsure（送れたか分からない。「結果が分からない」と同じ扱い）
 */
export function judgeExpiry(t: { user: number | null; logoutSeq: number }, now: { user: number | null; logoutSeq: number }): ExpiryVerdict {
  if (loggedOutSince(t.logoutSeq, now.logoutSeq)) return 'ignore'
  if (now.user === null) return 'login'
  if (now.user !== t.user) return 'ignore'
  return 'unsure'
}
