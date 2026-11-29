// みんなのコツの台帳の合図（決まりの本体は docs/change-ledger.md の 3 節 putTip・deleteTip・toggleThanks、6 節の TipsSection）。
// 場面：コツを送る（作ってみたの成功の画面）・なるほど・コツを消す を送っている間に別のレシピへ移って戻る（A→B→A）。
// 戻ったみんなのコツの GET は、サーバーが変更より先に読む（返事だけ遅れて届く。testing/ledgerScenes.ts の lateReply）。
// 軸：道 3 × 届く順 2（loading＝コツの GET の返事が変更の返事のあと／ready＝前）× 結果 4（成功・返事だけ消えた・通信切れ・400）＝24 マス。除くマスはない。
// 対：同じ画面のまま成功したとき、なるほど・消すは読み直さない（その画面が結果を自分で出す）。コツを送るは 1 回だけ読み直す（今までの SC90 と同じ）
import { describe, expect, it } from 'vitest'
import { mountAt, settle } from './testing/harness'
import { isTipDelete, isTipPut, isTipsGet, isThanksAny } from './testing/fakeApi'
import { CK, urlOf } from './testing/cooksScenes'
import { expectRowMatchesServer, needDeleteBtn, needThanksBtn, sectionText, tipRow, tipsReads, tipsWorld } from './testing/tipsScenes'
import { WRITE_OUTCOMES, controlledWrite, lateReply, savedBy, signalsBy, type WriteOutcome } from './testing/ledgerScenes'

type Road = 'putTip' | 'thanks' | 'deleteTip'
type Order = 'loading' | 'ready'
const cells: { road: Road; order: Order; outcome: WriteOutcome }[] = []
for (const road of ['putTip', 'thanks', 'deleteTip'] as const)
  for (const order of ['loading', 'ready'] as const) for (const outcome of WRITE_OUTCOMES) cells.push({ road, order, outcome })

const NEW_TIP = '弱火でじっくり'

async function setup(road: Road) {
  const w = tipsWorld()
  const others = w.api.seedTip({ user: w.other, recipe: w.r1, body: 'ほかの人のコツ' })
  const mine = w.api.seedTip({ user: w.me, recipe: w.r1, body: '自分のコツ' })
  const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  await settle(6)
  const match = road === 'putTip' ? isTipPut : road === 'thanks' ? isThanksAny : isTipDelete
  if (road === 'putTip') {
    await ctx.press(CK.GOOD)
    await ctx.type(CK.TIP_LABEL, NEW_TIP)
  }
  const write = controlledWrite(w.api, match)
  if (road === 'putTip') await ctx.press(CK.TIP_SEND)
  else if (road === 'thanks') needThanksBtn(ctx, others.tipId).click()
  else needDeleteBtn(ctx, mine.tipId).click()
  await settle(4)
  return { ...w, ctx, write, others, mine }
}

describe('みんなのコツ：送っている間に離れて戻る', () => {
  it('マスは 3 × 2 × 4 ＝ 24（ちょうど）', () => expect(cells).toHaveLength(24))
  it.each(cells.map((c) => [`${c.road}・${c.order}・${c.outcome}`, c] as const))('%s', async (_n, c) => {
    const s = await setup(c.road)
    if (c.road === 'deleteTip') {
      // 消す確認があれば、確かめの「消す」も押す（2 つめのボタンが出る作りのとき）
      const confirm = s.ctx.container.querySelector<HTMLElement>(`[data-testid="tip-delete-confirm-${s.mine.tipId}"]`)
      confirm?.click()
      await settle(4)
    }
    expect(s.write.arrived, '前提：変更が止まっている').toBe(true)
    await s.ctx.router.push(urlOf(s.r2))
    await settle(6)
    const get = lateReply(s.api, isTipsGet)
    await s.ctx.router.push(urlOf(s.r1))
    await settle(6)
    expect(get.arrived, '前提：戻ったコツの GET はサーバーに読まれ、返事が止まっている').toBe(true)
    const readsBefore = tipsReads(s.api, s.r1).length
    if (c.order === 'loading') {
      s.write.finish(c.outcome)
      await settle(6)
      get.deliver()
    } else {
      get.deliver()
      await settle(6)
      s.write.finish(c.outcome)
    }
    await settle(12)
    expect(tipsReads(s.api, s.r1).length - readsBefore, '合図が出たときだけ 1 回読み直す').toBe(signalsBy(c.outcome) ? 1 : 0)
    expect(s.ctx.has('読み込めませんでした'), '帯は出ない').toBe(false)
    const saved = savedBy(c.outcome)
    if (c.road === 'thanks') expectRowMatchesServer(s.ctx, s.api, s.others.tipId, s.me)
    else if (c.road === 'deleteTip') expect(tipRow(s.ctx, s.mine.tipId) === null, '消えた行は出ない・消えていない行は出る').toBe(saved)
    else expect(sectionText(s.ctx).includes(NEW_TIP), '送ったコツが出る（保存されたときだけ）').toBe(saved)
  })
})

describe('対：同じ画面のまま成功した', () => {
  it.each([
    ['thanks', 0],
    ['deleteTip', 0],
    ['putTip', 1],
  ] as const)('%s：みんなのコツの読み直しは %i 回', async (road, n) => {
    const s = await setup(road)
    if (road === 'deleteTip') {
      s.ctx.container.querySelector<HTMLElement>(`[data-testid="tip-delete-confirm-${s.mine.tipId}"]`)?.click()
      await settle(4)
    }
    const before = tipsReads(s.api, s.r1).length
    s.write.finish('ok')
    await settle(12)
    expect(tipsReads(s.api, s.r1).length - before).toBe(n)
    if (road === 'thanks') expectRowMatchesServer(s.ctx, s.api, s.others.tipId, s.me)
    if (road === 'deleteTip') expect(tipRow(s.ctx, s.mine.tipId)).toBeNull()
    if (road === 'putTip') expect(sectionText(s.ctx)).toContain(NEW_TIP)
  })
})
