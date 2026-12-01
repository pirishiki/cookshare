// 第 3 段階 3-1・作ってみたの預かり：planCook・planTip（src/cookPlan.ts）の「出来事 × 結果 × 状況 × 人 × 対象 × 前の sent」の全組み合わせ。
// 2026-11-21 にユーザーが決定（レビューが 5 回続いたのは、最初に全部のマスを作らなかったため。機械の検査にする＝CLAUDE.md の 4 節の 7）。
// - 軸の直積を自動で全部並べ、各マスを、下の表（行＝当てはまるマスの条件 → 期待）のちょうど 1 行に当てる。
//   どの行にも当たらないマス・2 行に当たるマス・どのマスにも当たらない行があれば落ちる（既定値で通さない）。
// - ありえない組み合わせは「ありえない」の行に理由つきで書く（黙って除かない）。ありえない行が先に当たったマスは、ほかの行に当てない。
// - 表の各行は、設計書（docs/screen-design-stage3.md の 3 節の状態の組み合わせ表）の「行 × 列」の名前を持つ。
//   設計書のマス（― 以外）は、この表の行か、planCook・planTip の外で決めるもの（OUTSIDE。理由つき）のどちらかにちょうど 1 回入る。
// - 一言（画面の文言）は planCook・planTip が決めない（CookSection.vue が返事の種類で出す）ので、この表では確かめない（OUTSIDE の理由と同じ）。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { planCook, planTip, type CookEvent, type CookPlan, type FormNow, type TipEvent, type TipNow, type TipPlan } from './cookPlan'

type Axes = Record<string, readonly string[]>
type Cell = Record<string, string>
// x：設計書のマスに当たらない「計画だけの確かめ」の行（理由つき。d の代わりに書く。設計書のマスは OUTSIDE にある）
type Row = { d?: readonly [string, string]; x?: string; m: Record<string, readonly string[]>; e?: string; impossible?: string }

// ---------------------------------------------------------------- 設計書の行・列の名前（表の第 1 列と見出しのまま）
const D2XX = '2xx'
const DQ1 = '200 で中身が同じ（Q1）'
const DF2 = '200 で中身がちがう（F2・Q2）'
const DUN = '結果が分からない'
const DCE = '400・429（確か）'
const DGOOD = '😋 を送っている間に、😅 のフォームに書きかけがあった'
const D404 = '404'
const DEXP = '札切れ（取り直しもだめ）'
const DA = '（送る直前・送っている間）A：送っている間に再読み込み・タブを閉じる（pagehide）・離れる'
const DREOPEN = '（送っている最中）開き直す・A→B→A で戻る'
const DLEAVE = '（まだ送っていない）書きかけのまま離れる'
const DRESEND = '（送ったあと）書きかけの預かりを送り直す・6 日を過ぎる'
const DEDIT = '（預けているあいだ）入力を直す'
const DMOVED = '（新しい記録の成功）前の記録のコツ欄に、送っていない文があった'
const CH = 'この画面にいる（同じ人）'
const CL = '離れた（同じ人）'
const CX = '人が変わった（別の人・ログアウト）'

/** 設計書のマスのうち、planCook・planTip の外で決めるもの（理由つき） */
const OUTSIDE: Record<string, string> = {
  [`${DQ1} × ${CH}`]: 'planCook には 2xx と同じ入力（ちがうのは一言だけ。一言は CookSection.vue）',
  [`${DQ1} × ${CL}`]: '同上',
  [`${DQ1} × ${CX}`]: '同上',
  [`${DA} × ${CX}`]: '別の人のログインで前の人の預かりを捨てるのは、ログインが通ったときの受付の settleLogin（cookStore の discardIfOtherUser）',
  [`${DLEAVE} × ${CX}`]: '離れるときの持ち主（ログアウトしただけなら書いた人・別の人なら触らない）は CookSection.vue の stashUnsent が選ぶ',
  [`${DREOPEN} × ${CL}`]: '送っている最中の預かりを戻さないのは CookShare の restore（CookSection.vue）。計画（planCook）が決めるのではない（見直しレビュー G2）',
  [`${DRESEND} × ${CH}`]: '「送った」の引き継ぎと期限は cookStore の put・expired（cooks-pending.test.ts などの画面のテスト）',
  [`（開き直す）いまの記録でない記録のコツの預かりがあった × ${CH}`]: '読むときの片づけは CookSection.vue の restore（cooks-review7.test.ts の SC72〜SC74・cooks-review8.test.ts の SC75・SC78・SC79）',
}

// ---------------------------------------------------------------- 軸
const WR = ['reasons', 'memo'] as const // 😅 の書きかけがある（理由だけ・メモだけ）
const NW = ['closed', 'empty'] as const // 😅 の書きかけがない（フォームが閉じている・開いているが空）
// ※LS と NB は、計画に渡す入力が同じになる組（relogin は same と、none は false と、planCook には同じ入力）。表のマスの数の約半分は、この重なり。
//   ちがいは一言の文言（「切りかわった」か「ログインし直した」か）と預かりの sent の値の出どころで、計画は決めない。
//   一言は画面のテスト（SC57・SC70 など）が、sent の値は上の cooks-exec-matrix.test.ts と cookStore のテストが見る（見直しレビュー G3）
const LS = ['same', 'relogin'] as const // 同じ人（ログインしたまま・ログインし直した）
const NB = ['none', 'false'] as const // 前の送信の結果が分からない札ではない（送る前の sent がない・false）

const formOf = (f: string): FormNow =>
  f === 'closed'
    ? { open: false, writing: false, reasons: [], note: '' }
    : f === 'empty'
      ? { open: true, writing: false, reasons: [], note: '' }
      : f === 'reasons'
        ? { open: true, writing: true, reasons: ['taste'], note: '' }
        : { open: true, writing: true, reasons: [], note: 'メモ' }

// ---------------------------------------------------------------- 期待の書き方（短い文字 → 計画の全部の欄）
/** 記録：「なにもしない」か、dropKey・dropPending・markSent・holdKey・reopen・put:札/元/sent[/exact] を空白で並べる */
function cookPlanOf(s: string): CookPlan {
  const p: CookPlan = { dropKey: false, dropPending: false, markSent: false, put: null, holdKey: false, reopen: false }
  if (s === 'なにもしない') return p
  for (const t of s.split(' ')) {
    if (t === 'dropKey' || t === 'dropPending' || t === 'markSent' || t === 'holdKey' || t === 'reopen') p[t] = true
    else if (t.startsWith('put:')) {
      const [key, from, sent, exact] = t.slice(4).split('/')
      p.put = { key: key as 'event', from: from as 'form', sent: sent === 'true', ...(exact === 'exact' ? { exact: true } : {}) }
    } else throw new Error(`期待の字が読めない：${t}`)
  }
  return p
}
/** コツ：「なにもしない」か、drop:番号[文,文]・put:番号/文・holdTip・reopen・gone を空白で並べる */
function tipPlanOf(s: string): TipPlan {
  const p: TipPlan = { drop: null, put: null, holdTip: false, reopen: false, gone: false }
  if (s === 'なにもしない') return p
  for (const t of s.split(' ')) {
    if (t === 'holdTip' || t === 'reopen' || t === 'gone') p[t] = true
    else if (t.startsWith('drop:')) {
      const m = /^drop:(\d+)(?:\[(.*)\])?$/.exec(t)
      if (!m) throw new Error(`期待の字が読めない：${t}`)
      p.drop = m[2] === undefined ? { cookId: Number(m[1]) } : { cookId: Number(m[1]), bodies: m[2].split(',') }
    } else if (t.startsWith('put:')) {
      const [id, body] = t.slice(4).split('/')
      p.put = { cookId: Number(id), body }
    } else throw new Error(`期待の字が読めない：${t}`)
  }
  return p
}
/** planCook の put から、undefined の exact を落とす（比べやすく） */
const tidy = (p: CookPlan): CookPlan => (p.put && p.put.exact === undefined ? { ...p, put: { key: p.put.key, from: p.put.from, sent: p.put.sent } } : p)

// ---------------------------------------------------------------- 直積と当てはめ
function* product(axes: Axes): Generator<Cell> {
  const keys = Object.keys(axes)
  const idx = keys.map(() => 0)
  for (;;) {
    yield Object.fromEntries(keys.map((k, i) => [k, axes[k][idx[i]]]))
    let i = keys.length - 1
    while (i >= 0 && ++idx[i] === axes[keys[i]].length) idx[i--] = 0
    if (i < 0) return
  }
}
const nameOf = (c: Cell) => Object.entries(c).map(([k, v]) => `${k}=${v}`).join(' ')
const hits = (r: Row, c: Cell) => Object.entries(r.m).every(([k, vs]) => vs.includes(c[k]))

type Tally = { cells: number; impossibleCells: number; designCells: Set<string> }
/**
 * 表を全部のマスに当てる。check(cell, 期待) は計画を比べる。返すのはマスの数・ありえない数・使った設計書のマス
 */
function runTable(title: string, axes: Axes, rows: Row[], check: (c: Cell, e: string) => void): Tally {
  // 行の条件の軸の名前・値が、軸にあるか（書きまちがいで、当たらない行を作らない）
  for (const r of rows)
    for (const [k, vs] of Object.entries(r.m)) {
      expect(axes[k], `${title}：行の軸「${k}」がない`).toBeDefined()
      for (const v of vs) expect(axes[k], `${title}：軸「${k}」に値「${v}」がない`).toContain(v)
    }
  const used = new Set<Row>()
  const t: Tally = { cells: 0, impossibleCells: 0, designCells: new Set() }
  for (const c of product(axes)) {
    t.cells++
    const imp = rows.filter((r) => r.impossible && hits(r, c))
    if (imp.length > 0) {
      imp.forEach((r) => used.add(r))
      t.impossibleCells++
      continue
    }
    const hit = rows.filter((r) => !r.impossible && hits(r, c))
    expect(hit.length, `${title}：マス「${nameOf(c)}」に当たる行の数（ちょうど 1）`).toBe(1)
    const r = hit[0]
    used.add(r)
    if (r.d === undefined) {
      // 設計書のマスに当たらない行は、理由（x）が要る（黙って除かない）
      expect(r.x, `${title}：行に設計書の名前も理由（x）もない`).toBeTruthy()
    } else {
      t.designCells.add(`${r.d[0]} × ${r.d[1]}`)
    }
    check(c, r.e!)
  }
  rows.forEach((r, i) => expect(used.has(r), `${title}：${i + 1} 行目（${JSON.stringify(r.m)}）はどのマスにも当たらない`).toBe(true))
  return t
}

// ================================================================ 記録の返事（planCook の reply）
const COOK_REPLY_AXES = {
  O: ['ok', 'uncertain', 'certain', 'gone', 'expired'], // 返事
  W: ['here', 'left'], // 画面にいる／離れた
  P: ['same', 'loggedOut', 'other', 'relogin'], // 同じ人／ログアウトだけ／別の人がログイン／同じ人がログインし直した
  R: ['good', 'fail'], // 😋／😅 で送った
  F: ['closed', 'empty', 'reasons', 'memo'], // 😅 のフォーム（閉じている／空／理由だけ／メモだけ）
  K: ['no', 'yes'], // keepInput（😅 の成功で入力を残す：F2・送っている間に直した）
  B: ['none', 'false', 'true'], // 送る前の預かりのこの札の sent（なし／false／true）
} as const
const COOK_REPLY_ROWS: Row[] = [
  // ---- ありえない
  { m: { W: ['here'], P: ['loggedOut', 'other', 'relogin'] }, impossible: '定義上ない：画面にいる＝送った人がログインしたままの同じ画面（same() が sameUser を含む）。ログインし直すにはログイン画面へ移るので部品が外れる' },
  { m: { R: ['fail'], F: ['closed'] }, impossible: '製品にない道：😅 はフォームの「記録する」からだけ送る。送っている間、フォームは閉じない（確かめ：「を押しただけでは送らず、フォームが開く」・「の 2 回押し：送っている間は aria-disabled・POST は 1 回」）' },
  { m: { K: ['yes'], R: ['good'] }, impossible: '製品にない道：keepInput は 😅 のときだけ（呼ぶ側の send が result === fail で求める）（確かめ：「keepInput は 😅 の成功のときだけ真になる」）' },
  { m: { K: ['yes'], O: ['uncertain', 'certain', 'gone', 'expired'] }, impossible: '製品にない道：keepInput は成功のときだけ（呼ぶ側は、ほかの返事の settle には false を渡す）（確かめ：「keepInput は 😅 の成功のときだけ真になる」）' },
  // ---- 札切れ
  { d: [DEXP, CX], m: { O: ['expired'], P: ['other'] }, e: 'なにもしない' },
  // 😋 のときの 😅 の書きかけ：前の送信の結果が分からない札（B=true）なら、札を捨てず同じ札・「送った」で（指摘 3 の A）
  { d: [DEXP, CH], m: { O: ['expired'], W: ['here'], R: ['good'], F: WR, B: NB }, e: 'dropKey put:new/form/false' },
  { d: [DEXP, CH], m: { O: ['expired'], W: ['here'], R: ['good'], F: WR, B: ['true'] }, e: 'put:event/form/true/exact' },
  { d: [DEXP, CL], m: { O: ['expired'], W: ['left'], P: ['same'], R: ['good'], F: WR, B: NB }, e: 'dropKey put:new/form/false reopen' },
  { d: [DEXP, CL], m: { O: ['expired'], W: ['left'], P: ['same'], R: ['good'], F: WR, B: ['true'] }, e: 'put:event/form/true/exact reopen' },
  { d: [DEXP, CX], m: { O: ['expired'], P: ['loggedOut', 'relogin'], R: ['good'], F: WR, B: NB }, e: 'dropKey put:new/form/false reopen' },
  { d: [DEXP, CX], m: { O: ['expired'], P: ['loggedOut', 'relogin'], R: ['good'], F: WR, B: ['true'] }, e: 'put:event/form/true/exact reopen' },
  { d: [DEXP, CH], m: { O: ['expired'], W: ['here'], R: ['fail'], B: ['none', 'false'] }, e: 'put:event/form/false/exact' },
  { d: [DEXP, CH], m: { O: ['expired'], W: ['here'], R: ['fail'], B: ['true'] }, e: 'put:event/form/true/exact' },
  { d: [DEXP, CL], m: { O: ['expired'], W: ['left'], P: ['same'], R: ['fail'], B: ['none', 'false'] }, e: 'put:event/form/false/exact reopen' },
  { d: [DEXP, CL], m: { O: ['expired'], W: ['left'], P: ['same'], R: ['fail'], B: ['true'] }, e: 'put:event/form/true/exact reopen' },
  { d: [DEXP, CX], m: { O: ['expired'], P: ['loggedOut', 'relogin'], R: ['fail'], B: ['none', 'false'] }, e: 'put:event/form/false/exact reopen' },
  { d: [DEXP, CX], m: { O: ['expired'], P: ['loggedOut', 'relogin'], R: ['fail'], B: ['true'] }, e: 'put:event/form/true/exact reopen' },
  { d: [DEXP, CH], m: { O: ['expired'], W: ['here'], R: ['good'], F: NW, B: ['none', 'false'] }, e: 'put:event/good/false/exact' },
  { d: [DEXP, CH], m: { O: ['expired'], W: ['here'], R: ['good'], F: NW, B: ['true'] }, e: 'put:event/good/true/exact' },
  { d: [DEXP, CL], m: { O: ['expired'], W: ['left'], P: ['same'], R: ['good'], F: NW, B: ['none', 'false'] }, e: 'put:event/good/false/exact reopen' },
  { d: [DEXP, CL], m: { O: ['expired'], W: ['left'], P: ['same'], R: ['good'], F: NW, B: ['true'] }, e: 'put:event/good/true/exact reopen' },
  { d: [DEXP, CX], m: { O: ['expired'], P: ['loggedOut', 'relogin'], R: ['good'], F: NW, B: ['none', 'false'] }, e: 'put:event/good/false/exact reopen' },
  { d: [DEXP, CX], m: { O: ['expired'], P: ['loggedOut', 'relogin'], R: ['good'], F: NW, B: ['true'] }, e: 'put:event/good/true/exact reopen' },
  // ---- 人が変わった（別の人がログイン）
  { d: [D2XX, CX], m: { O: ['ok'], P: ['other'], R: ['fail'], K: ['no'] }, e: 'dropKey dropPending' },
  { d: [DF2, CX], m: { O: ['ok'], P: ['other'], R: ['fail'], K: ['yes'] }, e: 'dropKey dropPending' },
  { d: [D2XX, CX], m: { O: ['ok'], P: ['other'], R: ['good'], F: NW }, e: 'dropKey dropPending' },
  { d: [DGOOD, CX], m: { O: ['ok', 'gone'], P: ['other'], R: ['good'], F: WR }, e: 'dropKey dropPending' },
  { d: [D404, CX], m: { O: ['gone'], P: ['other'], R: ['fail'] }, e: 'dropKey dropPending' },
  { d: [D404, CX], m: { O: ['gone'], P: ['other'], R: ['good'], F: NW }, e: 'dropKey dropPending' },
  { d: [DCE, CX], m: { O: ['certain'], P: ['other'], R: ['fail'] }, e: 'なにもしない' },
  { d: [DCE, CX], m: { O: ['certain'], P: ['other'], R: ['good'], F: NW }, e: 'なにもしない' },
  { d: [DGOOD, CX], m: { O: ['certain'], P: ['other'], R: ['good'], F: WR }, e: 'なにもしない' },
  // ---- 人が変わった（ログアウトしただけ）
  { d: [DGOOD, CX], m: { O: ['ok', 'gone'], P: ['loggedOut'], R: ['good'], F: WR }, e: 'dropKey dropPending put:new/form/false' },
  { d: [D2XX, CX], m: { O: ['ok'], P: ['loggedOut'], R: ['good'], F: NW }, e: 'dropKey dropPending' },
  { d: [DF2, CX], m: { O: ['ok'], P: ['loggedOut'], R: ['fail'], K: ['yes'], F: WR }, e: 'dropKey dropPending put:new/form/false' },
  { d: [DF2, CX], m: { O: ['ok'], P: ['loggedOut'], R: ['fail'], K: ['yes'], F: ['empty'] }, e: 'dropKey dropPending' },
  { d: [D2XX, CX], m: { O: ['ok'], P: ['loggedOut'], R: ['fail'], K: ['no'] }, e: 'dropKey dropPending' },
  { d: [D404, CX], m: { O: ['gone'], P: ['loggedOut'], R: ['good'], F: NW }, e: 'dropKey dropPending' },
  { d: [D404, CX], m: { O: ['gone'], P: ['loggedOut'], R: ['fail'], F: WR }, e: 'dropKey dropPending put:new/form/false' },
  { d: [D404, CX], m: { O: ['gone'], P: ['loggedOut'], R: ['fail'], F: ['empty'] }, e: 'dropKey dropPending' },
  // 確かな失敗：前の送信の結果が分からない札（B=true）は、外さず「送った」のまま（指摘 3 の A と同じ形）
  { d: [DCE, CX], m: { O: ['certain'], P: ['loggedOut'], R: ['fail'], F: WR, B: NB }, e: 'put:event/form/false/exact' },
  { d: [DCE, CX], m: { O: ['certain'], P: ['loggedOut'], R: ['fail'], F: WR, B: ['true'] }, e: 'put:event/form/true/exact' },
  { d: [DCE, CX], m: { O: ['certain'], P: ['loggedOut'], R: ['fail'], F: ['empty'], B: NB }, e: 'dropPending' },
  { d: [DCE, CX], m: { O: ['certain'], P: ['loggedOut'], R: ['fail'], F: ['empty'], B: ['true'] }, e: 'put:event/form/true/exact' },
  { d: [DCE, CX], m: { O: ['certain'], P: ['loggedOut'], R: ['good'], F: NW, B: NB }, e: 'dropPending' },
  { d: [DCE, CX], m: { O: ['certain'], P: ['loggedOut'], R: ['good'], F: NW, B: ['true'] }, e: 'put:event/good/true/exact' },
  { d: [DGOOD, CX], m: { O: ['certain'], P: ['loggedOut'], R: ['good'], F: WR, B: NB }, e: 'put:event/form/false/exact' },
  { d: [DGOOD, CX], m: { O: ['certain'], P: ['loggedOut'], R: ['good'], F: WR, B: ['true'] }, e: 'put:event/form/true/exact' },
  // ---- 人が変わった：結果が分からない（ログアウトだけ・別の人とも）
  { d: [DUN, CX], m: { O: ['uncertain'], P: ['loggedOut', 'other'], R: ['fail'] }, e: 'markSent' },
  { d: [DUN, CX], m: { O: ['uncertain'], P: ['loggedOut', 'other'], R: ['good'], F: NW }, e: 'markSent' },
  { d: [DGOOD, CX], m: { O: ['uncertain'], P: ['loggedOut', 'other'], R: ['good'], F: WR }, e: 'markSent' },
  // ---- 同じ人：成功
  { d: [D2XX, CH], m: { O: ['ok'], W: ['here'], K: ['no'] }, e: 'dropKey dropPending' },
  { d: [DF2, CH], m: { O: ['ok'], W: ['here'], K: ['yes'] }, e: 'dropKey dropPending' },
  { d: [DF2, CL], m: { O: ['ok'], W: ['left'], P: LS, R: ['fail'], K: ['yes'] }, e: 'dropKey dropPending put:new/form/false reopen' },
  { d: [D2XX, CL], m: { O: ['ok'], W: ['left'], P: LS, R: ['fail'], K: ['no'] }, e: 'dropKey dropPending' },
  { d: [DGOOD, CL], m: { O: ['ok'], W: ['left'], P: LS, R: ['good'], F: WR }, e: 'dropKey dropPending put:new/form/false reopen' },
  { d: [D2XX, CL], m: { O: ['ok'], W: ['left'], P: LS, R: ['good'], F: NW }, e: 'dropKey dropPending' },
  // ---- 同じ人：404
  { d: [D404, CH], m: { O: ['gone'], W: ['here'] }, e: 'dropKey dropPending' },
  { d: [D404, CL], m: { O: ['gone'], W: ['left'], P: LS, R: ['fail'], F: WR }, e: 'dropKey dropPending put:new/form/false reopen' },
  { d: [D404, CL], m: { O: ['gone'], W: ['left'], P: LS, R: ['fail'], F: ['empty'] }, e: 'dropKey dropPending' },
  { d: [DGOOD, CL], m: { O: ['gone'], W: ['left'], P: LS, R: ['good'], F: WR }, e: 'dropKey dropPending put:new/form/false reopen' },
  { d: [D404, CL], m: { O: ['gone'], W: ['left'], P: LS, R: ['good'], F: NW }, e: 'dropKey dropPending' },
  // ---- 同じ人：結果が分からない
  { d: [DUN, CH], m: { O: ['uncertain'], W: ['here'], R: ['fail'] }, e: 'put:event/form/true holdKey' },
  { d: [DUN, CH], m: { O: ['uncertain'], W: ['here'], R: ['good'] }, e: 'put:event/good/true holdKey' },
  { d: [DUN, CL], m: { O: ['uncertain'], W: ['left'], P: LS, R: ['fail'] }, e: 'put:event/form/true reopen' },
  { d: [DUN, CL], m: { O: ['uncertain'], W: ['left'], P: LS, R: ['good'], F: NW }, e: 'put:event/good/true reopen' },
  { d: [DGOOD, CL], m: { O: ['uncertain'], W: ['left'], P: LS, R: ['good'], F: WR }, e: 'put:event/form/true reopen' },
  // ---- 同じ人：確かな失敗
  { d: [DCE, CH], m: { O: ['certain'], W: ['here'], F: WR, B: NB }, e: 'put:event/form/false/exact' },
  { d: [DCE, CH], m: { O: ['certain'], W: ['here'], F: WR, B: ['true'] }, e: 'put:event/form/true/exact' },
  { d: [DCE, CH], m: { O: ['certain'], W: ['here'], F: NW, B: NB }, e: 'dropPending' },
  { d: [DCE, CH], m: { O: ['certain'], W: ['here'], R: ['fail'], F: NW, B: ['true'] }, e: 'put:event/form/true/exact' },
  { d: [DCE, CH], m: { O: ['certain'], W: ['here'], R: ['good'], F: NW, B: ['true'] }, e: 'put:event/good/true/exact' },
  { d: [DCE, CL], m: { O: ['certain'], W: ['left'], P: LS, R: ['fail'], F: WR, B: NB }, e: 'put:event/form/false/exact reopen' },
  { d: [DCE, CL], m: { O: ['certain'], W: ['left'], P: LS, R: ['fail'], F: WR, B: ['true'] }, e: 'put:event/form/true/exact reopen' },
  { d: [DCE, CL], m: { O: ['certain'], W: ['left'], P: LS, R: ['fail'], F: ['empty'], B: NB }, e: 'dropPending' },
  { d: [DCE, CL], m: { O: ['certain'], W: ['left'], P: LS, R: ['fail'], F: ['empty'], B: ['true'] }, e: 'put:event/form/true/exact' },
  { d: [DCE, CL], m: { O: ['certain'], W: ['left'], P: LS, R: ['good'], F: NW, B: NB }, e: 'dropPending' },
  { d: [DCE, CL], m: { O: ['certain'], W: ['left'], P: LS, R: ['good'], F: NW, B: ['true'] }, e: 'put:event/good/true/exact' },
  { d: [DGOOD, CL], m: { O: ['certain'], W: ['left'], P: LS, R: ['good'], F: WR, B: NB }, e: 'put:event/form/false/exact reopen' },
  { d: [DGOOD, CL], m: { O: ['certain'], W: ['left'], P: LS, R: ['good'], F: WR, B: ['true'] }, e: 'put:event/form/true/exact reopen' },
]
const OUTCOME = { ok: 'ok', uncertain: 'uncertain', certain: 'certain', gone: 'gone', expired: 'sessionExpired' } as const
function cookReplyEvent(c: Cell): CookEvent {
  return {
    kind: 'reply',
    key: 'k1',
    result: c.R as 'good' | 'fail',
    outcome: OUTCOME[c.O as keyof typeof OUTCOME],
    onScreen: c.W === 'here',
    sameUser: c.P === 'same' || c.P === 'relogin',
    loggedOut: c.P === 'loggedOut',
    keepInput: c.K === 'yes',
    sentBefore: c.B === 'true',
  }
}

// ================================================================ 記録のほかの出来事（入力を直す・離れる・送る直前）
const COOK_EDIT_AXES = { H: ['none', 'held'], S: ['no', 'yes'], F: ['closed', 'empty', 'reasons', 'memo'] } as const // H＝heldKey、S＝この画面が送っている
const COOK_EDIT_ROWS: Row[] = [
  { d: [DEDIT, CH], m: { H: ['held'], S: ['no'], F: ['empty', 'reasons', 'memo'] }, e: 'put:held/form/false' },
  { d: [DEDIT, CH], m: { H: ['held'], S: ['no'], F: ['closed'] }, e: 'なにもしない' },
  { d: [DEDIT, CH], m: { H: ['held'], S: ['yes'] }, e: 'なにもしない' },
  { d: [DEDIT, CH], m: { H: ['none'] }, e: 'なにもしない' },
]
const COOK_STASH_AXES = { I: ['none', 'good', 'fail'], E: ['no', 'yes'], F: ['closed', 'empty', 'reasons', 'memo'] } as const // I＝この画面が送っている、E＝送っている（どの画面でも）
const COOK_STASH_ROWS: Row[] = [
  { m: { I: ['good', 'fail'], E: ['no'] }, impossible: '製品にない道：この画面が送っていれば、アプリ全体の送信中の旗（isSending）も立っている（送る所が両方を立てる）（確かめ：「この画面が送っていれば、アプリ全体の送信中の旗（isSending）も立っている」）' },
  { m: { I: ['fail'], F: ['closed'] }, impossible: '製品にない道：😅 はフォームから送る。送っている間、フォームは閉じない（確かめ：「を押しただけでは送らず、フォームが開く」・「の 2 回押し：送っている間は aria-disabled・POST は 1 回」）' },
  // 送っている間（I が good・fail）に離れる・隠れるが、書きかけがない（😋 だけ・フォームが空）：何も書き直さず、送る直前の「送っていない」のまま
  // （2026-11-21 にユーザーが決定＝PR #39 の見直しレビュー 2-1 の A。以前はこのマスを「書きかけのまま離れる」の行に当てていて、設計書の A の行の
  //  マスと食いちがっていた〔見直しレビュー G1〕）
  { d: [DA, CL], m: { I: ['good', 'fail'], F: NW }, e: 'なにもしない' },
  { d: [DLEAVE, CL], m: { I: ['none'], F: NW }, e: 'なにもしない' },
  { d: [DA, CL], m: { I: ['good', 'fail'], F: WR }, e: 'put:event/form/true holdKey' },
  // 別の画面が送っている間に、書きかけで離れる：その画面の返事の後始末に任せる。※設計書の「（送っている最中）開き直す」の列を決めるのは
  // CookSection.vue の restore（送っている最中の預かりは戻さない）で、この計画ではない（見直しレビュー G2。OUTSIDE に移した）。この行は計画だけの確かめ
  { x: '計画だけの確かめ。設計書の「（送っている最中）開き直す」のマスは OUTSIDE（restore が決める）', m: { I: ['none'], E: ['yes'], F: WR }, e: 'なにもしない' },
  { d: [DLEAVE, CL], m: { I: ['none'], E: ['no'], F: WR }, e: 'put:current/form/false holdKey' },
]
const COOK_BEFORE_AXES = { R: ['good', 'fail'], F: ['closed', 'empty', 'reasons', 'memo'] } as const
const COOK_BEFORE_ROWS: Row[] = [
  { m: { R: ['fail'], F: ['closed'] }, impossible: '製品にない道：😅 はフォームから送る（送っている間、フォームは閉じない）（確かめ：「を押しただけでは送らず、フォームが開く」・「の 2 回押し：送っている間は aria-disabled・POST は 1 回」）' },
  { d: [DA, CH], m: { R: ['fail'] }, e: 'put:event/form/false holdKey' },
  { d: [DA, CH], m: { R: ['good'], F: WR }, e: 'put:event/form/false' },
  { d: [DA, CH], m: { R: ['good'], F: NW }, e: 'put:event/good/false' },
]

// ================================================================ コツ（planTip）。送った記録は 1、送った文は T
const tipOf = (t: string): TipNow =>
  t === 'same'
    ? { cookId: 1, good: true, text: 'T2', blank: false, sentBody: 'T', gone: false, sending: true } // 同じ記録・送っている間に直した文
    : t === 'sent'
      ? { cookId: 1, good: true, text: 'T', blank: false, sentBody: 'T', gone: false, sending: true } // 同じ記録・送った文のまま
      : t === 'blank'
        ? { cookId: 1, good: true, text: '', blank: true, sentBody: 'T', gone: false, sending: true } // 同じ記録・欄が空
        : { cookId: 2, good: true, text: 'X', blank: false, sentBody: null, gone: false, sending: false } // 別の記録の成功の画面
const TIP_REPLY_AXES = { O: COOK_REPLY_AXES.O, W: COOK_REPLY_AXES.W, P: COOK_REPLY_AXES.P, T: ['same', 'sent', 'blank', 'other'] } as const
const TIP_REPLY_ROWS: Row[] = [
  { m: { W: ['here'], P: ['loggedOut', 'other', 'relogin'] }, impossible: '定義上ない：画面にいる＝送った人がログインしたままの同じ画面（記録と同じ）' },
  { m: { W: ['here'], T: ['other'] }, impossible: '定義上ない：画面にいる＝いまの欄が送った記録の欄（sendTip の same() が panel.cookId を見る）' },
  // ---- 札切れ
  { d: [DEXP, CX], m: { O: ['expired'], P: ['other'] }, e: 'なにもしない' },
  { d: [DEXP, CH], m: { O: ['expired'], W: ['here'], T: ['same'] }, e: 'put:1/T2' },
  { d: [DEXP, CH], m: { O: ['expired'], W: ['here'], T: ['sent', 'blank'] }, e: 'put:1/T' },
  { d: [DEXP, CL], m: { O: ['expired'], W: ['left'], P: ['same'], T: ['same'] }, e: 'put:1/T2 reopen' },
  { d: [DEXP, CL], m: { O: ['expired'], W: ['left'], P: ['same'], T: ['sent', 'blank', 'other'] }, e: 'put:1/T reopen' },
  { d: [DEXP, CX], m: { O: ['expired'], P: ['loggedOut', 'relogin'], T: ['same'] }, e: 'put:1/T2 reopen' },
  { d: [DEXP, CX], m: { O: ['expired'], P: ['loggedOut', 'relogin'], T: ['sent', 'blank', 'other'] }, e: 'put:1/T reopen' },
  // ---- 404：人に関係なく、その記録のコツを外す
  { d: [D404, CH], m: { O: ['gone'], W: ['here'] }, e: 'drop:1 gone' },
  { d: [D404, CL], m: { O: ['gone'], W: ['left'], P: LS }, e: 'drop:1 gone' },
  { d: [D404, CX], m: { O: ['gone'], P: ['loggedOut', 'other'] }, e: 'drop:1 gone' },
  // ---- 人が変わった
  { d: [D2XX, CX], m: { O: ['ok'], P: ['loggedOut', 'other'] }, e: 'drop:1[T]' },
  { d: [DUN, CX], m: { O: ['uncertain'], P: ['loggedOut', 'other'] }, e: 'なにもしない' },
  { d: [DCE, CX], m: { O: ['certain'], P: ['loggedOut', 'other'] }, e: 'なにもしない' },
  // ---- 同じ人：成功
  { d: [D2XX, CH], m: { O: ['ok'], W: ['here'], T: ['same'] }, e: 'drop:1[T,T2]' },
  { d: [D2XX, CH], m: { O: ['ok'], W: ['here'], T: ['sent'] }, e: 'drop:1[T,T]' },
  { d: [D2XX, CH], m: { O: ['ok'], W: ['here'], T: ['blank'] }, e: 'drop:1[T,]' },
  { d: [D2XX, CL], m: { O: ['ok'], W: ['left'], P: LS, T: ['same'] }, e: 'drop:1[T,T2] put:1/T2 reopen' },
  { d: [D2XX, CL], m: { O: ['ok'], W: ['left'], P: LS, T: ['sent'] }, e: 'drop:1[T,T]' },
  { d: [D2XX, CL], m: { O: ['ok'], W: ['left'], P: LS, T: ['blank'] }, e: 'drop:1[T,]' },
  { d: [D2XX, CL], m: { O: ['ok'], W: ['left'], P: LS, T: ['other'] }, e: 'drop:1[T]' },
  // ---- 同じ人：結果が分からない・確かな失敗
  { d: [DUN, CH], m: { O: ['uncertain'], W: ['here'], T: ['same'] }, e: 'put:1/T2 holdTip' },
  { d: [DUN, CH], m: { O: ['uncertain'], W: ['here'], T: ['sent', 'blank'] }, e: 'put:1/T holdTip' },
  { d: [DUN, CL], m: { O: ['uncertain'], W: ['left'], P: LS, T: ['same'] }, e: 'put:1/T2 reopen' },
  { d: [DUN, CL], m: { O: ['uncertain'], W: ['left'], P: LS, T: ['sent', 'blank', 'other'] }, e: 'put:1/T reopen' },
  { d: [DCE, CH], m: { O: ['certain'], W: ['here'] }, e: 'なにもしない' },
  { d: [DCE, CL], m: { O: ['certain'], W: ['left'], P: LS, T: ['same'] }, e: 'put:1/T2 reopen' },
  { d: [DCE, CL], m: { O: ['certain'], W: ['left'], P: LS, T: ['sent', 'blank', 'other'] }, e: 'put:1/T reopen' },
]
function tipReplyEvent(c: Cell): TipEvent {
  return {
    kind: 'reply',
    cookId: 1,
    outcome: OUTCOME[c.O as keyof typeof OUTCOME],
    onScreen: c.W === 'here',
    sameUser: c.P === 'same' || c.P === 'relogin',
    loggedOut: c.P === 'loggedOut',
    sentBody: 'T',
  }
}
// コツのほかの出来事。欄の記録は 1、前に送り終えた文は T
const TIP_EDIT_AXES = { H: ['none', 'this', 'other'], S: ['no', 'yes'], T: ['same', 'sent', 'blank'] } as const // H＝heldTip
const TIP_EDIT_ROWS: Row[] = [
  { d: [DEDIT, CH], m: { H: ['none', 'other'] }, e: 'なにもしない' },
  { d: [DEDIT, CH], m: { H: ['this'], S: ['yes'] }, e: 'なにもしない' },
  { d: [DEDIT, CH], m: { H: ['this'], S: ['no'], T: ['blank', 'sent'] }, e: 'drop:1' },
  { d: [DEDIT, CH], m: { H: ['this'], S: ['no'], T: ['same'] }, e: 'put:1/T2' },
]
const TIP_STASH_AXES = { V: ['none', 'good', 'fail'], G: ['no', 'yes'], T: ['same', 'sent', 'blank'] } as const // V＝成功の画面（なし・😋・😅）、G＝その記録が 404
const TIP_STASH_ROWS: Row[] = [
  { m: { V: ['none', 'fail'], T: ['same', 'sent'] }, impossible: '定義上ない：😋 の成功の画面がなければコツ欄がない（欄の文は空のまま）' },
  { m: { V: ['none', 'fail'], G: ['yes'] }, impossible: '定義上ない：404 の印は、😋 の成功の画面の記録で見る（goneTip と panel.cookId）。成功の画面がなければ印もない' },
  { d: [DLEAVE, CL], m: { V: ['none', 'fail'] }, e: 'なにもしない' },
  { d: [DLEAVE, CL], m: { V: ['good'], G: ['yes'] }, e: 'なにもしない' },
  { d: [DLEAVE, CL], m: { V: ['good'], G: ['no'], T: ['blank', 'sent'] }, e: 'なにもしない' },
  { d: [DLEAVE, CL], m: { V: ['good'], G: ['no'], T: ['same'] }, e: 'put:1/T2 holdTip' },
]
const TIP_BEFORE_AXES = { T: ['same', 'sent', 'blank'] } as const
const TIP_BEFORE_ROWS: Row[] = [
  { m: { T: ['blank'] }, impossible: '定義上ない：空のコツは送らない（sendTip の checkCookText が送る前に止める。送ったあとの出来事にならない）' },
  { d: [DA, CH], m: { T: ['same'] }, e: 'put:1/T2 holdTip' },
  { d: [DA, CH], m: { T: ['sent'] }, e: 'put:1/T holdTip' },
]
const TIP_MOVED_AXES = { T: ['same'] } as const
const TIP_MOVED_ROWS: Row[] = [{ d: [DMOVED, CH], m: { T: ['same'] }, e: 'drop:1' }]

// ================================================================ テスト
// 各 it は、自分の表を計画と比べるだけ（戻り値は使わない）。設計書との突き合わせ（一番下の it）は、前の it が貯めた数に頼らず、
// 下の tallyAll で全部の表を自分で数え直す（`-t` で 1 件だけ動かしても、順番を変えても落ちない。見直しレビュー G5）
const add = (_t: Tally): void => undefined

/** 全部の表（名前・軸・行）。表を足したら、ここにも足す（足し忘れは、下の突き合わせの「設計書のマスがない」で落ちる） */
const ALL_TABLES: Array<[string, Axes, Row[]]> = [
  ['記録の返事', COOK_REPLY_AXES, COOK_REPLY_ROWS],
  ['記録の入力を直す', COOK_EDIT_AXES, COOK_EDIT_ROWS],
  ['記録の離れる', COOK_STASH_AXES, COOK_STASH_ROWS],
  ['記録の送る直前', COOK_BEFORE_AXES, COOK_BEFORE_ROWS],
  ['コツの返事', TIP_REPLY_AXES, TIP_REPLY_ROWS],
  ['コツの入力を直す', TIP_EDIT_AXES, TIP_EDIT_ROWS],
  ['コツの離れる', TIP_STASH_AXES, TIP_STASH_ROWS],
  ['コツの送る直前', TIP_BEFORE_AXES, TIP_BEFORE_ROWS],
  ['コツの外す', TIP_MOVED_AXES, TIP_MOVED_ROWS],
]
/** 全部の表を、計画を比べずに数える（マスの数・ありえない数・使った設計書のマス） */
function tallyAll() {
  const totals = { cells: 0, impossibleCells: 0, design: new Set<string>() }
  for (const [name, axes, rows] of ALL_TABLES) {
    const t = runTable(name, axes, rows, () => undefined)
    totals.cells += t.cells
    totals.impossibleCells += t.impossibleCells
    t.designCells.forEach((d) => totals.design.add(d))
  }
  return totals
}

describe('planCook の全組み合わせ', () => {
  it('返事（5 × 2 × 4 × 2 × 4 × 2 × 3 マス）', () => {
    add(runTable('記録の返事', COOK_REPLY_AXES, COOK_REPLY_ROWS, (c, e) => expect(tidy(planCook(cookReplyEvent(c), formOf(c.F))), nameOf(c)).toEqual(cookPlanOf(e))))
  })
  it('入力を直す', () => {
    add(
      runTable('記録の入力を直す', COOK_EDIT_AXES, COOK_EDIT_ROWS, (c, e) =>
        expect(tidy(planCook({ kind: 'edit', heldKey: c.H === 'held' ? 'k1' : null, sendingHere: c.S === 'yes' }, formOf(c.F))), nameOf(c)).toEqual(cookPlanOf(e)),
      ),
    )
  })
  it('離れる・ページが隠れる', () => {
    add(
      runTable('記録の離れる', COOK_STASH_AXES, COOK_STASH_ROWS, (c, e) =>
        expect(
          tidy(planCook({ kind: 'stash', inFlightHere: c.I === 'none' ? null : { key: 'k1', result: c.I as 'good' | 'fail' }, inFlightElsewhere: c.E === 'yes' }, formOf(c.F))),
          nameOf(c),
        ).toEqual(cookPlanOf(e)),
      ),
    )
  })
  it('送る直前', () => {
    add(
      runTable('記録の送る直前', COOK_BEFORE_AXES, COOK_BEFORE_ROWS, (c, e) =>
        expect(tidy(planCook({ kind: 'beforeSend', key: 'k1', result: c.R as 'good' | 'fail' }, formOf(c.F))), nameOf(c)).toEqual(cookPlanOf(e)),
      ),
    )
  })
})

describe('planTip の全組み合わせ', () => {
  it('返事（5 × 2 × 4 × 4 マス）', () => {
    add(runTable('コツの返事', TIP_REPLY_AXES, TIP_REPLY_ROWS, (c, e) => expect(planTip(tipReplyEvent(c), tipOf(c.T)), nameOf(c)).toEqual(tipPlanOf(e))))
  })
  it('入力を直す', () => {
    add(
      runTable('コツの入力を直す', TIP_EDIT_AXES, TIP_EDIT_ROWS, (c, e) => {
        const now = { ...tipOf(c.T), sending: c.S === 'yes' }
        const held = c.H === 'this' ? 1 : c.H === 'other' ? 2 : null
        expect(planTip({ kind: 'edit', heldTip: held, sending: c.S === 'yes' }, now), nameOf(c)).toEqual(tipPlanOf(e))
      }),
    )
  })
  it('離れる・ページが隠れる', () => {
    add(
      runTable('コツの離れる', TIP_STASH_AXES, TIP_STASH_ROWS, (c, e) => {
        const base = tipOf(c.T)
        const now: TipNow = c.V === 'none' ? { ...base, cookId: null, good: false } : { ...base, good: c.V === 'good', gone: c.G === 'yes', sending: false }
        expect(planTip({ kind: 'stash' }, now), nameOf(c)).toEqual(tipPlanOf(e))
      }),
    )
  })
  it('送る直前・新しい記録で外す', () => {
    add(runTable('コツの送る直前', TIP_BEFORE_AXES, TIP_BEFORE_ROWS, (c, e) => expect(planTip({ kind: 'beforeSend', cookId: 1 }, tipOf(c.T)), nameOf(c)).toEqual(tipPlanOf(e))))
    add(runTable('コツの外す', TIP_MOVED_AXES, TIP_MOVED_ROWS, (c, e) => expect(planTip({ kind: 'movedAside', cookId: 1 }, tipOf(c.T)), nameOf(c)).toEqual(tipPlanOf(e))))
  })
})

describe('設計書の状態の組み合わせ表と 1 対 1', () => {
  /** 設計書の表のマス（― 以外）を「行 × 列」の名前で読む */
  function designCells(): { all: Set<string>; blank: Set<string> } {
    const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
    const start = doc.indexOf('**状態の組み合わせ表**')
    expect(start, '設計書に状態の組み合わせ表がある').toBeGreaterThan(0)
    const lines = doc.slice(start).split('\n').slice(1)
    const rows: string[][] = []
    let begun = false
    for (const l of lines) {
      const t = l.trim()
      if (t.startsWith('|')) {
        begun = true
        rows.push(t.slice(1, -1).split('|').map((x) => x.trim()))
      } else if (begun && t !== '') break
    }
    const [head, , ...body] = rows
    const all = new Set<string>()
    const blank = new Set<string>()
    for (const r of body)
      for (let i = 1; i < head.length; i++) (r[i].startsWith('―') ? blank : all).add(`${r[0]} × ${head[i]}`)
    return { all, blank }
  }
  it('設計書の ― 以外のマスは、全部、表の行か OUTSIDE のどちらか 1 つにある。表の行は設計書のマスだけを指す', () => {
    const totals = tallyAll()
    const { all, blank } = designCells()
    for (const d of totals.design) {
      expect(blank.has(d), `表の行が設計書の「―」のマスを指している：${d}`).toBe(false)
      expect(all.has(d), `表の行が指す設計書のマスがない：${d}`).toBe(true)
      expect(d in OUTSIDE, `表の行と OUTSIDE の両方にある：${d}`).toBe(false)
    }
    for (const o of Object.keys(OUTSIDE)) expect(all.has(o), `OUTSIDE のマスが設計書にない：${o}`).toBe(true)
    for (const d of all) expect(totals.design.has(d) || d in OUTSIDE, `設計書のマスが、表の行にも OUTSIDE にもない：${d}`).toBe(true)
    // 数（報告用。変えたら設計書・報告の数も直す）
    expect({ cells: totals.cells, impossibleCells: totals.impossibleCells, design: all.size, rowsCover: totals.design.size, outside: Object.keys(OUTSIDE).length, xRows: ALL_TABLES.reduce((n, [, , rows]) => n + rows.filter((r) => r.x).length, 0) }).toEqual({
      cells: 2168,
      impossibleCells: 1436,
      design: 33,
      rowsCover: 25, // 「開き直す」の 1 マスを、行から OUTSIDE に移した（見直しレビュー G2）
      outside: 8,
      xRows: 1, // 設計書のマスに当てない「計画だけの確かめ」の行（理由 x つき）。増やすなら、理由を見る
    })
  })
})
