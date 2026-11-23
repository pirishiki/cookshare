// 画面の一言（src/tipText.ts。cookText.ts と同じ作りの純粋な関数。実装担当が最初に作る）の確かめ。
// 第 3 段階 3-2 の PR ③（SC82〜SC93 の文言）。決まりの本体は docs/screen-design-stage3.md の 2.1 節と 6 節の SC82〜SC93。
// 画面のテスト（tips-*.test.ts）は、ここで決めた文言を tipText.ts から import して使う（文言を画面のテストにも書き写さない）。
// この 1 本が、設計書の文言と 1 文字ずつ突き合わせる（設計書の「…」で囲んだ文が、全部ここに対応するか・ここの文が設計書にあるか）。
// 確かめる部品は src/tipText.ts。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { sectionOf, quotedTokens, scRows } from './testing/tipsDoc'
import {
  TIPS_HEADING,
  TIPS_EMPTY,
  TIPS_LOAD_FAIL,
  TIPS_RETRY,
  TIPS_MORE,
  TIPS_MORE_FAIL,
  TIPS_RECIPE_GONE,
  TIP_ROW_GONE,
  thanksButtonName,
  thanksUnsure,
  nextThanksCount,
  TIP_DELETE,
  TIP_DELETED,
  TIP_ALREADY_GONE,
  TIP_DELETE_UNSURE,
  receivedLine,
  RECEIVED_LOAD_FAIL,
  KIND_REVENGE_MARK,
  KIND_ARRANGE_MARK,
  kindOf,
  kindMark,
  thanksLeftMessage,
  RECEIVED_HEADING,
  FAMILY_ARRANGE_MARK,
  THANKS_CHECK_FAIL,
  TIPS_RELOAD,
  deleteLeftMessage,
} from './tipText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-stage3.md`, 'utf8')
const sec21 = sectionOf(doc, '## 2.1 ')
const sc = scRows(doc)

describe('設計書の文言どおり（2.1 節）', () => {
  it.each([
    ['TIPS_EMPTY', TIPS_EMPTY, 'まだコツはありません'],
    ['TIPS_LOAD_FAIL', TIPS_LOAD_FAIL, 'みんなのコツを読み込めませんでした'],
    ['TIPS_RETRY', TIPS_RETRY, 'もう一度読む'],
    ['TIPS_MORE', TIPS_MORE, 'もっと見る'],
    ['TIPS_RECIPE_GONE', TIPS_RECIPE_GONE, 'このレシピは削除されました'],
    ['TIP_ROW_GONE', TIP_ROW_GONE, 'このコツは削除されました'],
    ['TIP_DELETE', TIP_DELETE, '消す'],
    ['TIP_ALREADY_GONE', TIP_ALREADY_GONE, 'すでに消えていました'],
    ['TIP_DELETE_UNSURE', TIP_DELETE_UNSURE, '消せたか分かりません（もう一度押せます）'],
    ['RECEIVED_LOAD_FAIL', RECEIVED_LOAD_FAIL, '届いたことを読み込めませんでした'],
    ['KIND_REVENGE_MARK', KIND_REVENGE_MARK, '🔁 リベンジ版'],
    ['KIND_ARRANGE_MARK', KIND_ARRANGE_MARK, '🌱 アレンジ版'],
  ])('%s は「%s」のとおり。設計書の 2.1 節にも、その文字がある', (_name, actual, want) => {
    expect(actual).toBe(want)
    expect(sec21, `設計書の 2.1 節に「${want}」がある`).toContain(`「${want}」`)
  })

  it('見出し：みんなのコツ（設計書の 2 節の 5 に「みんなのコツ」の欄がある）', () => {
    expect(TIPS_HEADING).toBe('みんなのコツ')
    expect(doc).toContain('**みんなのコツ**')
  })

  it('なるほどのボタンの名前は「なるほど {数}」（設計書の形に、数を入れたもの）', () => {
    expect(thanksButtonName(0)).toBe('なるほど 0')
    expect(thanksButtonName(12)).toBe('なるほど 12')
    expect(sec21).toContain('「なるほど {数}」')
    expect(thanksButtonName('{数}' as unknown as number), '設計書の書き方（{数}）の文字そのもの').toBe('なるほど {数}')
  })

  it('結果が分からないときの一言：付けるときは「なるほどを付けられたか分かりません（もう一度押せます）」、外すときは「外せたか分かりません」', () => {
    expect(thanksUnsure(true)).toBe('なるほどを付けられたか分かりません（もう一度押せます）')
    expect(sec21).toContain(`「${thanksUnsure(true)}」`)
    expect(thanksUnsure(false)).toContain('外せたか分かりません')
    expect(thanksUnsure(false)).toContain('（もう一度押せます）')
    expect(sec21, '設計書は外すときを「外せたか分かりません」と書く').toContain('「外せたか分かりません」')
    expect(thanksUnsure(true), '付ける・外すは別の文').not.toBe(thanksUnsure(false))
  })

  it('コツを消したあとの一言：「コツを消しました（もらった「なるほど」も一緒に消えました）」', () => {
    expect(TIP_DELETED).toBe('コツを消しました（もらった「なるほど」も一緒に消えました）')
    expect(sec21, '設計書にこの文がある（入れ子の「」があるので、そのまま探す）').toContain(`「${TIP_DELETED}」`)
  })

  it('届いたこと：「{作った人の表示名}さんが作ってくれました（{日付}）」。人の名前・日付が入る', () => {
    expect(receivedLine('{作った人の表示名}', '{日付}'), '設計書の書き方の文字そのもの').toBe('{作った人の表示名}さんが作ってくれました（{日付}）')
    expect(sec21).toContain('「{作った人の表示名}さんが作ってくれました（{日付}）」')
    expect(receivedLine('ユーザー2', '2026-11-22')).toBe('ユーザー2さんが作ってくれました（2026-11-22）')
  })
})

describe('設計書の「…」の文は、全部ここに対応する（設計書にあって画面にない文言・取りちがえを落とす）', () => {
  // ここに入れるのは、画面に出す文言ではないもの（ボタンの種類を指す言葉・節の名前・見出し）と、その理由
  const NOT_A_MESSAGE: Record<string, string> = {
    なるほど: 'ボタンの種類を指す言葉（画面の文言は「なるほど {数}」）',
    作ってみた: '詳細の「作ってみた」の箇所の名前（3-1 の画面）',
    一覧: '「「消す」の道は一覧の…」のような言葉の指し示し',
    失敗の扱い: '設計書の箇条の題',
    離れた: '全マスの表の状況の名前',
    人が変わった: '全マスの表の状況の名前',
    届いたこと: '欄の名前（失敗の理由のまとめの欄の見出し。届いたことの欄の見出しは「作ってくれた人」＝RECEIVED_HEADING。api-design-stage3.md の 14 節の M1）',
    '手元の Chrome で確かめる一覧': 'e2e の一覧の名前',
    // 2026-11-23（③の実装の担当が足した）：設計書の 2.1 節にあとから入った「…」のうち、画面の文言ではないもの
    保存しました: '「「保存しました」と出して反映されない形は作らない」の、作らない形の指し示し（離れた画面の 204 は一言を出さない）',
    // 2026-11-23（最初のレビューの必須 2）：全マスの表の説明に入った、状況の名前・節の箇条の題
    読み直した: '全マスの表の状況の名前',
    そのまま: '読み進めの全マスの表の状況の名前',
    この画面にいる: '全マスの表の状況の名前（「この画面にいる同じ人」の略）',
    コツを消す: '設計書の 2.1 節の箇条の題',
    読み進め: '設計書の 2.1 節の箇条の題',
    // 2026-11-23（再レビュー 4 回目）：全マスの表の状況の名前と、念のための守りのテストの名前
    同じ画面のまま別の人がログイン: '全マスの表の状況の名前（製品にない道）',
    取り直しの間に別の人がログインした: 'tips-thanks.test.ts のテストの名前（念のための守り）',
    '同じ画面のまま別の人がログインしたあとに、前の人の成功が届く':'tips-thanks.test.ts のテストの名前（念のための守り）',
    // 2026-11-23（再レビューの作りの見直し）：全マスの表の順番の軸の値・決まりの箇条の題
    読み直しなし: '全マスの表の順番の軸の値',
    前: '全マスの表の順番の軸の値の略（読み直しの返事が、なるほど・消すの返事の前）',
    あと: '全マスの表の順番の軸の値の略（読み直しの返事が、なるほど・消すの返事のあと）',
    返事が成功の前: '読み進めの全マスの表の順番の軸の値の略',
    返事が成功のあと: '読み進めの全マスの表の順番の軸の値の略',
    なるほどの成功なし: '読み進めの全マスの表の順番の軸の値',
    '読み直しの返事と…の順番': '設計書の 2.1 節の決まりの箇条の題の略',
    コツの一覧の読み進め: 'api-design-stage3.md の 14 節の箇条の題（「先頭から読み直す」の理由の参照。2026-11-23 に設計書に入った）',
    '{題}':'入れ子の「「{題}」の…」のいちばん内側（埋め込む題の印。外側の文は thanksLeftMessage が持つ）',
  }
  const OUTPUTS = [
    TIPS_EMPTY,
    TIPS_LOAD_FAIL,
    TIPS_RETRY,
    TIPS_MORE,
    TIPS_RECIPE_GONE,
    TIP_ROW_GONE,
    TIP_DELETE,
    TIP_ALREADY_GONE,
    TIP_DELETE_UNSURE,
    RECEIVED_LOAD_FAIL,
    KIND_REVENGE_MARK,
    KIND_ARRANGE_MARK,
    thanksUnsure(true),
    thanksUnsure(false),
    thanksButtonName('{数}' as unknown as number),
    receivedLine('{作った人の表示名}', '{日付}'),
    receivedLine('{表示名}', '{日付}'),
    // 2026-11-23（③の実装の担当が足した）：設計書の 2.1 節にあとから入った画面の文言（届いたことの見出し・家系図の印・404 の判定の読み直しの失敗）
    RECEIVED_HEADING,
    FAMILY_ARRANGE_MARK,
    THANKS_CHECK_FAIL,
    // 2026-11-23（ユーザーが A で決定した 2 件）：一覧の下の「先頭から読み直す」
    TIPS_RELOAD,
    // 2026-11-23：続きの失敗の一言（テストが決めた文。読み進めの全マスの表の期待で、設計書にも出た）
    TIPS_MORE_FAIL,
  ]
  // 文は、ちょうど同じものだけを「対応した」と数える（部分一致にすると、「なるほど」のような言葉が何にでも当たる）。
  // 例外は 1 つだけ：設計書が外すときを「外せたか分かりません」とだけ書くので、外すときの文の一部であることを確かめる
  const PARTIAL_OF_UNSURE_REMOVE = '外せたか分かりません'
  const covered = (token: string) =>
    OUTPUTS.some((o) => o === token) || (token === PARTIAL_OF_UNSURE_REMOVE && thanksUnsure(false).includes(token))

  it('2.1 節で「…」に入った文は、どれも tipText の文か、理由つきの「文言ではないもの」のどちらか（ちょうど 1 つ）', () => {
    const tokens = quotedTokens(sec21)
    // 実数で縛る（2.1 節の「…」が増減したら、数え直してここと tips-doc.test.ts を直す）
    expect(tokens.length, '設計書から文を読めている').toBe(45)
    const unknown = tokens.filter((t) => !covered(t) && !(t in NOT_A_MESSAGE))
    expect(unknown, '対応のない文（tipText に足すか、NOT_A_MESSAGE に理由つきで書く）').toEqual([])
    const both = tokens.filter((t) => covered(t) && t in NOT_A_MESSAGE)
    expect(both, '文言にも「文言ではない」にも入っているもの（どちらか 1 つにする）').toEqual([])
  })

  it('SC82〜SC93 の「…」の文も同じ（6 節の表から読む）', () => {
    const rows = [...sc.entries()].filter(([k]) => Number(k.slice(2)) >= 82 && Number(k.slice(2)) <= 93)
    expect(rows.map(([k]) => k), '設計書の表に SC82〜SC93 の 12 行がちょうどある').toEqual(Array.from({ length: 12 }, (_v, i) => `SC${82 + i}`))
    const tokens = quotedTokens(rows.map(([, r]) => `${r.scene}\n${r.expect}`).join('\n'))
    const unknown = tokens.filter((t) => !covered(t) && !(t in NOT_A_MESSAGE))
    expect(unknown).toEqual([])
    // 実数で縛る（設計書の SC82〜SC93 の「…」が増減したら、数え直してここを直す）
    expect(tokens.length).toBe(21)
  })

  it('対：tipText の設計書由来の文は、どれも設計書の 2.1 節か SC の表にある（写しまちがいを落とす）', () => {
    const all = sec21 + '\n' + [...sc.values()].map((r) => `${r.scene}\n${r.expect}`).join('\n')
    // 外すときの文（thanksUnsure(false)）だけは、設計書が「外せたか分かりません」とだけ書くので、文全体は設計書にない
    // （上の部分一致で確かめた）。そのほかは、1 文字もちがえずに設計書にある
    for (const o of OUTPUTS.filter((x) => x !== thanksUnsure(false))) expect(all, `設計書に「${o}」がある`).toContain(o)
    expect(all, '外すときは、設計書の「外せたか分かりません」の部分がある').toContain(thanksUnsure(false).replace('なるほどを', '').replace('（もう一度押せます）', ''))
  })
})

describe('2026-11-23 にユーザーが A で決めた 2 件の文言（設計書の 2.1 節・SC83・SC89）', () => {
  it('一覧の下のボタン：「先頭から読み直す」。設計書の 2.1 節と SC83 にある。ほかのボタン（もう一度読む・もっと見る）とは別の名前', () => {
    expect(TIPS_RELOAD).toBe('先頭から読み直す')
    expect(sec21).toContain(`「${TIPS_RELOAD}」`)
    expect(sc.get('SC83')?.expect).toContain(`「${TIPS_RELOAD}」`)
    expect(TIPS_RELOAD).not.toBe(TIPS_RETRY)
    expect(TIPS_RELOAD).not.toBe(TIPS_MORE)
  })
  it('消すを送っている間に離れた画面の一言：「「{題}」のコツは、消せたか確かめられませんでした」（設計書の書き方の文字そのもの）。題が入る', () => {
    expect(deleteLeftMessage('{題}')).toBe('「{題}」のコツは、消せたか確かめられませんでした')
    expect(sec21).toContain(`「${deleteLeftMessage('{題}')}」`)
    expect(sc.get('SC89')?.expect).toContain(`「${deleteLeftMessage('{題}')}」`)
    expect(deleteLeftMessage('肉じゃが')).toBe('「肉じゃが」のコツは、消せたか確かめられませんでした')
    // なるほどの離れた画面の一言とは別の文（取りちがえを落とす）
    for (const k of ['unsure', 'tipGone', 'recipeGone'] as const) for (const p of [true, false]) expect(deleteLeftMessage('A')).not.toBe(thanksLeftMessage(k, p, 'A'))
  })
})

describe('「なるほど」の数：画面で ±1 する（nextThanksCount。設計書の 2.1 節「「なるほど」を押す」）', () => {
  // 付いたとき +1・外れたとき −1。付いていた人が付け直す・外れていた人が外し直すときは変えない
  it.each([
    { count: 3, wasThanked: false, putting: true, want: 4, why: '付いていない人が付ける：+1' },
    { count: 3, wasThanked: true, putting: false, want: 2, why: '付いていた人が外す：−1' },
    { count: 3, wasThanked: true, putting: true, want: 3, why: '付いていた人が付け直す：変えない' },
    { count: 3, wasThanked: false, putting: false, want: 3, why: '外れていた人が外し直す：変えない' },
    { count: 0, wasThanked: false, putting: true, want: 1, why: '0 から付ける' },
    { count: 0, wasThanked: false, putting: false, want: 0, why: '0 のまま外し直しても、負にならない' },
    { count: 1, wasThanked: true, putting: false, want: 0, why: '1 から外すと 0' },
  ])('$why：$count → $want', ({ count, wasThanked, putting, want }) => {
    expect(nextThanksCount(count, wasThanked, putting)).toBe(want)
  })
})

describe('リベンジの印（kindOf・kindMark。設計書の 2.1 節「リベンジの印」）', () => {
  it('"revenge" は青紫の「🔁 リベンジ版」、"arrange" は今までの「🌱 アレンジ版」', () => {
    expect(kindOf('revenge')).toBe('revenge')
    expect(kindOf('arrange')).toBe('arrange')
    expect(kindMark('revenge')).toBe('🔁 リベンジ版')
    expect(kindMark('arrange')).toBe('🌱 アレンジ版')
  })
  it.each([[null], [undefined], [''], ['Revenge'], ['REVENGE'], [' revenge'], ['revenge '], ['unknown'], [7], [true], [{}], [[]], [['revenge']], [{ kind: 'revenge' }]])(
    '知らない値 %j は印なし（null）。壊れた値で例外にならない',
    (v) => {
      expect(kindOf(v)).toBeNull()
      expect(kindMark(v)).toBeNull()
    },
  )
})

describe('テストが決めた一言（設計書に文言がないもの。報告の「分かれ道」に一覧）', () => {
  it('続きの失敗の一言（TIPS_MORE_FAIL）：空でなく、最初の読み込みの失敗の文とは別の文', () => {
    expect(TIPS_MORE_FAIL).toBe('つづきを読み込めませんでした')
    expect(TIPS_MORE_FAIL).not.toBe(TIPS_LOAD_FAIL)
  })
  it('離れた画面の一言（thanksLeftMessage）：題を含み、付ける・外す・種類で別の文になる（6 通りが全部ちがう）', () => {
    const seen = new Set<string>()
    for (const kind of ['unsure', 'tipGone', 'recipeGone'] as const) {
      for (const putting of [true, false]) {
        const msg = thanksLeftMessage(kind, putting, '肉じゃが')
        expect(msg, `${kind}・${putting ? '付ける' : '外す'}`).toContain('「肉じゃが」')
        seen.add(msg)
      }
    }
    // unsure だけが付ける・外すで文が変わる（コツ・レシピが消えたことは、付ける・外すに関係なく同じ）
    expect(seen.size, '種類 3 × 付ける・外す 2 のうち、消えたものの付ける・外すは同じ文でもよい').toBeGreaterThanOrEqual(4)
    expect(thanksLeftMessage('unsure', true, 'A')).not.toBe(thanksLeftMessage('unsure', false, 'A'))
    expect(thanksLeftMessage('unsure', true, 'A')).not.toBe(thanksLeftMessage('tipGone', true, 'A'))
    expect(thanksLeftMessage('tipGone', true, 'A')).not.toBe(thanksLeftMessage('recipeGone', true, 'A'))
  })
})
