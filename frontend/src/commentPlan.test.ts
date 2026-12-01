// 3-4 の画面の手順 10：コメントの書きかけの預かりの計画（planComment）の全マスの表。表 4。
// 決まりの本体は docs/screen-design-social.md の 2 節「書きかけの預かりの全マスの表」と、そのあとの「決まり」。
// 作り（cooks-matrix.test.ts と同じ）：軸の直積を作り、設計書の表の軸と突き合わせ、各マスを行の表のちょうど 1 行に当てる。
// 確かめる行には、期待する計画をそのまま書き、planComment の返す計画とちょうど同じかを見る（行ごとに手で書く＝決まりを 2 回書く形にしない
// ために、行は決まりの箇条と同じ並びにした）。ありえない行は理由つきで、実行しない。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { planComment, type CommentPlan, type CommentEventKind, type CommentNow } from './commentPlan'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'

const AXES = {
  出来事: ['type', 'leave', 'pagehide', 'hidden', 'beforeSend', 'ok', 'bad', 'limit', 'gone', 'expired', 'uncertain', 'loginSame', 'loginOther', 'open'],
  送信: ['idle', 'sending'],
  預かりの状態: ['none', 'unsent', 'sent', 'broken', 'other'],
  欄: ['empty', 'same', 'more'],
  人: ['same', 'loggedOut', 'other'],
} as const
const HEADS: Record<keyof typeof AXES, readonly string[]> = {
  出来事: ['打つ', '画面の中で離れる', 'ページが隠れる', '見えなくなる', '送る直前', '201', '400', '429', '404', '401', '結果が分からない', 'ログイン（同じ人）', 'ログイン（別の人）', '開き直す'],
  送信: ['送っていない', '送っている'],
  預かりの状態: ['なし', 'sent: false', 'sent: true', '壊れた', '別の人のもの'],
  欄: ['空', '送った文と同じ', '打ち足した'],
  人: ['同じ人', 'ログアウトしただけ', '別の人'],
}

const STASH = ['leave', 'pagehide', 'hidden']
const LOCAL = ['type', ...STASH, 'beforeSend']
const REPLY = ['ok', 'bad', 'limit', 'gone', 'expired', 'uncertain']
const MOUNT = ['loginSame', 'loginOther', 'open']
const KEPT = ['unsent', 'sent']
const NOT_SAME = ['loggedOut', 'other']

const NONE: CommentPlan = { drop: false, dropKey: false, put: null, restore: false, notice: null }
const plan = (p: Partial<CommentPlan>): CommentPlan => ({ ...NONE, ...p })

type PlanRow = Row & { want?: CommentPlan }
const ROWS: PlanRow[] = [
  // ------------------------------------------------ 返事
  { name: 'ありえない：返事×送っていない', m: { 出来事: REPLY, 送信: ['idle'] }, impossible: '定義上ない：返事は、その画面が送っている間にだけ届く（送信の軸は、その画面が送っているか）' },
  {
    name: 'ありえない：返事×同じ人・ログアウト×預かりなし・壊れた・別の人',
    m: { 出来事: REPLY, 送信: ['sending'], 人: ['same', 'loggedOut'], 預かりの状態: ['none', 'broken', 'other'] },
    impossible: '製品にない道：送る直前に必ず預ける（書けなかったときはメモリに残る）。壊れた・別の人のものは、開いたとき・ログインのときにだけ見つかり、捨てる（置き場はタブごと。ログアウトしただけでは置き場に触らない）（確かめ：「閉じて開き直す：欄と札が戻る」・「壊れた置き場：開くと捨てて」・「別の人の置き場：開くと捨てて」・「画面を開いたままログアウト：欄の文を預けてから」）',
  },
  { name: '201／200×打ち足していない', m: { 出来事: ['ok'], 送信: ['sending'], 人: ['same', 'loggedOut'], 預かりの状態: KEPT, 欄: ['empty', 'same'] }, want: plan({ drop: true, dropKey: true }) },
  {
    name: '201／200×打ち足した（新しい札の sent: false で預ける＝S10）',
    m: { 出来事: ['ok'], 送信: ['sending'], 人: ['same', 'loggedOut'], 預かりの状態: KEPT, 欄: ['more'] },
    want: plan({ dropKey: true, put: { key: 'new', body: 'field', sent: false } }),
  },
  {
    name: '400・429・401（取り直せない）：送った札で、送る前の sent に戻す',
    m: { 出来事: ['bad', 'limit', 'expired'], 送信: ['sending'], 人: ['same', 'loggedOut'], 預かりの状態: KEPT },
    want: plan({ put: { key: 'sending', body: 'fieldOrSent', sent: 'before' } }),
  },
  {
    name: '404／409：札を捨て、新しい札の sent: false',
    m: { 出来事: ['gone'], 送信: ['sending'], 人: ['same', 'loggedOut'], 預かりの状態: KEPT },
    want: plan({ dropKey: true, put: { key: 'new', body: 'fieldOrSent', sent: false } }),
  },
  {
    name: '結果が分からない：送った札・sent: true',
    m: { 出来事: ['uncertain'], 送信: ['sending'], 人: ['same', 'loggedOut'], 預かりの状態: KEPT },
    want: plan({ put: { key: 'sending', body: 'fieldOrSent', sent: true } }),
  },
  { name: '返事×人が別の人：何もしない', m: { 出来事: REPLY, 送信: ['sending'], 人: ['other'], 預かりの状態: ['none', 'other'] }, want: NONE },
  {
    name: 'ありえない：返事×別の人×預かり sent・壊れた',
    m: { 出来事: REPLY, 送信: ['sending'], 人: ['other'], 預かりの状態: ['unsent', 'sent', 'broken'] },
    impossible: '製品にない道：別の人がログインしたときに、前の人の預かりを捨ててある。そのあとにあるのは、いまの人の預かり（書く人から見て「別の人のもの」）か、なし（確かめ：「ログアウトのあと別の人がログイン：前の人の文を戻さず、置き場を捨てて」）',
  },
  // ------------------------------------------------ 開き直す・ログイン
  { name: 'ありえない：開き直す・ログイン×送っている', m: { 出来事: MOUNT, 送信: ['sending'] }, impossible: '定義上ない：開いた画面は、まだ送っていない（送っているのは前の画面。引き継ぎ＝S31 は開いたあとの出来事）' },
  { name: 'ありえない：開き直す・ログイン×欄が空以外', m: { 出来事: MOUNT, 送信: ['idle'], 欄: ['same', 'more'] }, impossible: '定義上ない：開いた直後・ログインした直後の欄は空（欄は、この出来事の計画で預かりから戻す）' },
  {
    name: 'ありえない：ログイン×人が同じ人以外',
    m: { 出来事: ['loginSame', 'loginOther'], 送信: ['idle'], 欄: ['empty'], 人: NOT_SAME },
    impossible: '定義上ない：人の軸は、いまログインしている人と書く人を比べる。ログインの出来事では、ログインした人が書く人（mountEvent は person: same で呼ぶ）',
  },
  { name: 'ありえない：開き直す×人が別の人', m: { 出来事: ['open'], 送信: ['idle'], 欄: ['empty'], 人: ['other'] }, impossible: '定義上ない：開いた人が書く人（開いたときの人の軸は、同じ人かログインなし）' },
  { name: '開き直す・ログイン（同じ人）×預かりなし', m: { 出来事: ['loginSame', 'open'], 送信: ['idle'], 欄: ['empty'], 人: ['same'], 預かりの状態: ['none'] }, want: NONE },
  { name: '開き直す・ログイン（同じ人）×預かりあり：欄に戻す', m: { 出来事: ['loginSame', 'open'], 送信: ['idle'], 欄: ['empty'], 人: ['same'], 預かりの状態: KEPT }, want: plan({ restore: true }) },
  {
    name: '開き直す・ログインの 2 つ×壊れた：捨てて、読み取れない一言',
    m: { 出来事: MOUNT, 送信: ['idle'], 欄: ['empty'], 人: ['same'], 預かりの状態: ['broken'] },
    want: plan({ drop: true, notice: 'unreadable' }),
  },
  {
    name: '開き直す・ログイン（別の人）×別の人のもの：捨てて、別の人の一言',
    m: { 出来事: ['open', 'loginOther'], 送信: ['idle'], 欄: ['empty'], 人: ['same'], 預かりの状態: ['other'] },
    want: plan({ drop: true, notice: 'mismatch' }),
  },
  {
    name: 'ありえない：ログイン（同じ人）×別の人のもの',
    m: { 出来事: ['loginSame'], 送信: ['idle'], 欄: ['empty'], 人: ['same'], 預かりの状態: ['other'] },
    impossible: '製品にない道：ログインのたびに、持ち主のちがう預かりを捨てる（同じ人のログインの前に、置き場は同じ人のものか空）（確かめ：「ログアウトのあと別の人がログイン：前の人の文を戻さず、置き場を捨てて」・「ログアウト → 同じ画面のまま別の人がログイン：前の人の文を戻さず」）',
  },
  { name: 'ログイン（別の人）×預かりなし', m: { 出来事: ['loginOther'], 送信: ['idle'], 欄: ['empty'], 人: ['same'], 預かりの状態: ['none'] }, want: NONE },
  {
    name: 'ありえない：ログイン（別の人）×預かり sent',
    m: { 出来事: ['loginOther'], 送信: ['idle'], 欄: ['empty'], 人: ['same'], 預かりの状態: KEPT },
    impossible: '定義上ない：置き場の持ち主は前の人なので、ログインした人から見ると「別の人のもの」になる',
  },
  { name: 'ログインなしで開いた：何も戻さず何も捨てない', m: { 出来事: ['open'], 送信: ['idle'], 欄: ['empty'], 人: ['loggedOut'] }, want: NONE },
  // ------------------------------------------------ 打つ・離れる・隠れる・送る直前
  {
    name: 'ありえない：打つ・離れる・隠れる・送る直前×人が同じ人以外',
    m: { 出来事: LOCAL, 人: NOT_SAME },
    impossible:
      '製品にない道：画面（CommentsSection.vue の run を呼ぶ所）は、打つ・離れる・隠れる・送る直前を、いつも person: same で呼ぶ。ログアウトのあとは呼ばない（ログアウトのときに欄を預けてから消す。人が変わったら欄を空にして新しい人の預かりを読む）（確かめ：「画面を開いたままログアウト：欄の文を預けてから欄を空にし」・「ログアウトのあと別の人がログイン：前の人の文を戻さず」）',
  },
  {
    name: 'ありえない：打つ・離れる・隠れる・送る直前×壊れた・別の人のもの',
    m: { 出来事: LOCAL, 人: ['same'], 預かりの状態: ['broken', 'other'] },
    impossible: '製品にない道：開いたとき・ログインのときに捨ててある（置き場はタブごとで、ほかのタブからは書かれない）（確かめ：「壊れた置き場：開くと捨てて」・「別の人の置き場：開くと捨てて」）',
  },
  { name: 'ありえない：送る直前×送っている', m: { 出来事: ['beforeSend'], 送信: ['sending'], 人: ['same'], 預かりの状態: ['none', ...KEPT] }, impossible: '押せない：送っている間は「コメントする」を押せない（確かめ：「送っている間にもう一度押しても、要求は 1 本だけ」）' },
  {
    name: 'ありえない：打つ・離れる・隠れる×送っている×預かりなし',
    m: { 出来事: ['type', ...STASH], 送信: ['sending'], 人: ['same'], 預かりの状態: ['none'] },
    impossible: '製品にない道：送る直前に必ず預ける（書けなかったときはメモリに残る）（確かめ：「閉じて開き直す：欄と札が戻る」・「置き場に書けない（sessionStorage が満杯）」）',
  },
  { name: '打つ×送っている：何もしない', m: { 出来事: ['type'], 送信: ['sending'], 人: ['same'], 預かりの状態: KEPT }, want: NONE },
  {
    name: '離れる・隠れる×送っている：送った札・sent: true で書き直す',
    m: { 出来事: STASH, 送信: ['sending'], 人: ['same'], 預かりの状態: KEPT },
    want: plan({ put: { key: 'sending', body: 'fieldOrSent', sent: true } }),
  },
  {
    name: 'ありえない：送っていない×預かりなし×欄が送った文と同じ',
    m: { 出来事: LOCAL, 送信: ['idle'], 人: ['same'], 預かりの状態: ['none'], 欄: ['same'] },
    impossible: '定義上ない：「送った文と同じ」は、送っていないときは預かりの文と比べる。預かりがなければ比べる文がない',
  },
  { name: 'ありえない：送る直前×欄が空', m: { 出来事: ['beforeSend'], 送信: ['idle'], 人: ['same'], 預かりの状態: ['none', ...KEPT], 欄: ['empty'] }, impossible: '定義上ない：「送る直前」は送る前の検査を通ったあとの出来事。欄が空なら検査で止まり、送る直前にならない' },
  { name: '打つ×預かりなし：何もしない', m: { 出来事: ['type'], 送信: ['idle'], 人: ['same'], 預かりの状態: ['none'], 欄: ['empty', 'more'] }, want: NONE },
  { name: '離れる・隠れる×預かりなし×欄が空：何もしない', m: { 出来事: STASH, 送信: ['idle'], 人: ['same'], 預かりの状態: ['none'], 欄: ['empty'] }, want: NONE },
  {
    name: '離れる・隠れる×預かりなし×文がある：新しい札の sent: false',
    m: { 出来事: STASH, 送信: ['idle'], 人: ['same'], 預かりの状態: ['none'], 欄: ['more'] },
    want: plan({ put: { key: 'new', body: 'field', sent: false } }),
  },
  { name: '打つ・離れる・隠れる×sent: false×欄が空：外す', m: { 出来事: ['type', ...STASH], 送信: ['idle'], 人: ['same'], 預かりの状態: ['unsent'], 欄: ['empty'] }, want: plan({ drop: true }) },
  {
    name: '打つ・離れる・隠れる×sent: true×欄が空：札を残して文だけ空',
    m: { 出来事: ['type', ...STASH], 送信: ['idle'], 人: ['same'], 預かりの状態: ['sent'], 欄: ['empty'] },
    want: plan({ put: { key: 'pending', body: 'field', sent: true } }),
  },
  { name: '打つ・離れる・隠れる×預かりあり×欄が預かりと同じ：何もしない', m: { 出来事: ['type', ...STASH], 送信: ['idle'], 人: ['same'], 預かりの状態: KEPT, 欄: ['same'] }, want: NONE },
  {
    name: '打つ・離れる・隠れる×sent: false×打ち足した：いまの文で書き直す',
    m: { 出来事: ['type', ...STASH], 送信: ['idle'], 人: ['same'], 預かりの状態: ['unsent'], 欄: ['more'] },
    want: plan({ put: { key: 'pending', body: 'field', sent: false } }),
  },
  {
    name: '打つ・離れる・隠れる×sent: true×打ち足した：いまの文で書き直す（sent はそのまま）',
    m: { 出来事: ['type', ...STASH], 送信: ['idle'], 人: ['same'], 預かりの状態: ['sent'], 欄: ['more'] },
    want: plan({ put: { key: 'pending', body: 'field', sent: true } }),
  },
  {
    name: '送る直前×預かりなし：新しい札の sent: false',
    m: { 出来事: ['beforeSend'], 送信: ['idle'], 人: ['same'], 預かりの状態: ['none'], 欄: ['more'] },
    want: plan({ put: { key: 'new', body: 'field', sent: false } }),
  },
  {
    name: '送る直前×sent: false：預かりの札で sent: false',
    m: { 出来事: ['beforeSend'], 送信: ['idle'], 人: ['same'], 預かりの状態: ['unsent'], 欄: ['same', 'more'] },
    want: plan({ put: { key: 'pending', body: 'field', sent: false } }),
  },
  {
    name: '送る直前×sent: true：預かりの札で sent: true（前の送信の結果が分からない札を捨てない）',
    m: { 出来事: ['beforeSend'], 送信: ['idle'], 人: ['same'], 預かりの状態: ['sent'], 欄: ['same', 'more'] },
    want: plan({ put: { key: 'pending', body: 'field', sent: true } }),
  },
]

const label = (c: Cell) => `${c.出来事}×${c.送信}×${c.預かりの状態}×${c.欄}×${c.人}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: [], untimed: ['出来事', '送信', '預かりの状態', '欄', '人'] }) // 時点の入る軸はない：どの軸も「その出来事が起きた瞬間の値」（送信・預かり・欄・人）で、前後の順番を持たない
const rowOf = new Map<string, PlanRow>()
for (const r of ROWS) for (const c of result.byRow.get(r.name) ?? []) rowOf.set(label(c), r)
const real = cells.filter((c) => !rowOf.get(label(c))?.impossible)
const toNow = (c: Cell): CommentNow => ({
  sending: c.送信 === 'sending',
  pending: c.預かりの状態 as CommentNow['pending'],
  field: c.欄 as CommentNow['field'],
  person: c.人 as CommentNow['person'],
})

const doc = readFileSync(`${__dirname}/../../docs/screen-design-social.md`, 'utf8')
const sec2 = sectionOf(doc, '## 2. ')

describe('書きかけの預かりの全マスの表：軸と行', () => {
  it('設計書の「書きかけの預かりの全マスの表」の軸と、ここの軸が 1 つずつ同じ', () => {
    const docAxes = matrixAxesAfter(sec2, '書きかけの預かりの全マスの表')
    expect(Object.keys(docAxes)).toEqual(Object.keys(AXES))
    for (const axis of Object.keys(AXES) as (keyof typeof AXES)[]) {
      expect(docAxes[axis], `軸「${axis}」の値の数`).toHaveLength(AXES[axis].length)
      docAxes[axis].forEach((v, i) => expect(v.startsWith(HEADS[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${HEADS[axis][i]}」で始まる`).toBe(true))
    }
  })
  it('14 × 2 × 5 × 3 × 3 ＝ 1,260 マス。どのマスもちょうど 1 行に当たる。確かめる 186・ありえない 1,074（ちょうど）', () => {
    expect(cells).toHaveLength(1260)
    expect(result.unmatched.map(label)).toEqual([])
    expect(result.multi).toEqual([])
    expect(result.unusedRows).toEqual([])
    expect(real).toHaveLength(186)
    expect(cells.length - real.length).toBe(1074)
    // 確かめる行は、どれも期待の計画を持つ（書き忘れた行を、空の期待で通さない）
    for (const r of ROWS) expect(!!r.impossible !== !!r.want, `行「${r.name}」は、ありえないか期待のどちらか一方だけを持つ`).toBe(true)
  })
})

describe('書きかけの預かりの全マスの表：確かめるマスを 1 つずつ planComment に流す', () => {
  it.each(real.map((c) => [label(c), c] as const))('%s', (_name, c) => {
    const want = rowOf.get(label(c))!.want!
    expect(planComment(c.出来事 as CommentEventKind, toNow(c))).toEqual(want)
  })
})

describe('planComment：ありえないマスに当たったとき', () => {
  it('ありえない組み合わせを渡されても例外を出さず、預かりに触らない計画（NONE）を返す（画面が壊れない・黙って書きかえない）', () => {
    const imp = cells.filter((c) => rowOf.get(label(c))?.impossible)
    expect(imp.length, '前提：ありえないマスがある').toBeGreaterThan(0)
    for (const c of imp) expect(planComment(c.出来事 as CommentEventKind, toNow(c)), label(c)).toEqual(NONE)
  })
})
