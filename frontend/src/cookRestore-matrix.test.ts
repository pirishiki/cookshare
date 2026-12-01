// 作ってみたの欄を開いたときの戻し（planRestore）の全マスの表（2026-11-30、4-1 の C-F6a）。
// 決まりの本体は docs/screen-design-stage3.md の 3 節「作ってみたの預かりと送り直し」（ここに書き写さない）。
// 状態を持つ：はい（預かり・札・送信中・期限）。軸：
//   人（戻してよい・よくない）× 記録の預かり（なし・😋・😅 で何も書いていない・😅 で書いた。それぞれ期限の中・過ぎた）×
//   フォーム（閉じている・開いている）× 記録を送っている（いない・いる）× コツの預かり（下の TIPS の 7 通り）×
//   いまの記録（分かる・分からない）× 成功の画面（閉じている・いまの記録で開いている・別の記録で開いている）
// 記録を送っている間は、いまの記録が分からない（成功すれば新しい記録になる）：画面は current を null で渡す。このときの「いまの記録が分かる」は
// 起きないが、除かずに流し、送っている間は分からないとして同じ期待を当てる（current を null にして渡す）。
// 期待は、計画の 1 つずつの欄を、設計書の決まりから別々に書く（実装を写さない）。実際に預かりへ当てはめる所は、画面のテスト（cooks-*.test.ts）が確かめる
import { describe, expect, it } from 'vitest'
import { planRestore, type RestoreNow } from './cookPlan'

const CUR = 10 // いまの記録の番号
const OTHER = 20 // 別の記録
type CookKind = 'none' | 'good' | 'failEmpty' | 'failWritten'
type TipsKind = 'none' | 'curFilled' | 'curEmpty' | 'curSending' | 'otherFilled' | 'otherSending' | 'otherEmpty'
type PanelKind = 'closed' | 'onCur' | 'onOther'
const COOKS: CookKind[] = ['none', 'good', 'failEmpty', 'failWritten']
const TIPS: TipsKind[] = ['none', 'curFilled', 'curEmpty', 'curSending', 'otherFilled', 'otherSending', 'otherEmpty']
const PANELS: PanelKind[] = ['closed', 'onCur', 'onOther']

type Cell = { userOk: boolean; cook: CookKind; expired: boolean; formOpen: boolean; cookSending: boolean; tips: TipsKind; currentKnown: boolean; panel: PanelKind }
const cells: Cell[] = []
for (const userOk of [true, false])
  for (const cook of COOKS)
    for (const expired of cook === 'none' ? [false] : [false, true])
      for (const formOpen of [false, true])
        for (const cookSending of [false, true])
          for (const tips of TIPS) for (const currentKnown of [true, false]) for (const panel of PANELS) cells.push({ userOk, cook, expired, formOpen, cookSending, tips, currentKnown, panel })

function input(c: Cell): RestoreNow {
  const tip = (cookId: number, body: string, sending: boolean) => [{ cookId, body, clean: body.trim() !== '', sending }]
  const tips =
    c.tips === 'none' ? [] :
    c.tips === 'curFilled' ? tip(CUR, '火を弱める', false) :
    c.tips === 'curEmpty' ? tip(CUR, '  ', false) :
    c.tips === 'curSending' ? tip(CUR, '火を弱める', true) :
    c.tips === 'otherFilled' ? tip(OTHER, '塩を先に', false) :
    c.tips === 'otherSending' ? tip(OTHER, '塩を先に', true) :
    tip(OTHER, '', false)
  return {
    userOk: c.userOk,
    cook:
      c.cook === 'none'
        ? null
        : {
            key: 'k1',
            result: c.cook === 'good' ? 'good' : 'fail',
            reasons: c.cook === 'failWritten' ? ['heat'] : [],
            note: c.cook === 'failWritten' ? '強火すぎた' : '',
            sent: true,
            expired: c.expired,
          },
    formOpen: c.formOpen,
    cookSending: c.cookSending,
    tips,
    // 記録を送っている間は、画面が null を渡す（上の冒頭）
    current: c.currentKnown && !c.cookSending ? CUR : null,
    panelCookId: c.panel === 'closed' ? null : c.panel === 'onCur' ? CUR : OTHER,
  }
}

describe('planRestore の全マスの表', () => {
  // 人 2 × 記録（なし 1 ＋ 3 種 × 期限 2 ＝ 7）× フォーム 2 × 送信 2 × コツ 7 × いまの記録 2 × 成功の画面 3 ＝ 2 × 7 × 2 × 2 × 7 × 2 × 3 ＝ 2352
  it('マスは 2352（ちょうど。手で数えた）', () => expect(cells).toHaveLength(2352))
  it.each(cells.map((c) => [JSON.stringify(c), c] as const))('%s', (_n, c) => {
    const p = planRestore(input(c))
    if (!c.userOk) {
      // 戻してよくない人：何もしない
      expect(p).toEqual({ cook: null, form: null, holdKey: false, dropTips: [], others: [], openTip: null, restored: false })
      return
    }
    // 記録の預かり：フォームが閉じていて、送っていないときだけ扱う（送っている最中は、その返事の後始末に任せる）
    const handles = c.cook !== 'none' && !c.formOpen && !c.cookSending
    expect(p.cook, '記録の扱い').toEqual(handles ? { kind: c.expired ? 'expire' : 'adopt', key: 'k1' } : null)
    // 😅 だけフォームを開いて戻す（期限切れでも、書いたものは戻す）
    const isFail = c.cook === 'failEmpty' || c.cook === 'failWritten'
    expect(p.form, 'フォーム').toEqual(handles && isFail ? { reasons: c.cook === 'failWritten' ? ['heat'] : [], note: c.cook === 'failWritten' ? '強火すぎた' : '' } : null)
    // 期限切れの札は使わない：入力を直しても預かりに書く札にしない
    expect(p.holdKey, '札を持つ').toBe(handles && isFail && !c.expired)
    // 中身のないコツは、どの記録の分でも外す
    expect(p.dropTips, '中身のないコツを外す').toEqual(c.tips === 'curEmpty' ? [CUR] : c.tips === 'otherEmpty' ? [OTHER] : [])
    // いまの記録が分かるのは、送っていないとき
    const known = c.currentKnown && !c.cookSending
    // ほかの記録のコツ：いまの記録が分かり、送っておらず、成功の画面に開いていないときだけ、一言にして外す
    const otherOut = known && c.tips === 'otherFilled' && c.panel !== 'onOther'
    expect(p.others, 'ほかの記録のコツ').toEqual(otherOut ? [{ cookId: OTHER, body: '塩を先に' }] : [])
    // いまの記録のコツ：成功の画面が閉じていて、送っていないときだけ開き直す
    const openCur = known && c.tips === 'curFilled' && c.panel === 'closed'
    expect(p.openTip, 'いまの記録のコツを開く').toEqual(openCur ? { cookId: CUR, body: '火を弱める' } : null)
    // 「戻しました」：書いた 😅 を戻した・コツを開き直したときだけ（何も書いていない 😅・😋 は札だけ）
    expect(p.restored, '戻しましたの一言').toBe((handles && c.cook === 'failWritten') || openCur)
  })
})
