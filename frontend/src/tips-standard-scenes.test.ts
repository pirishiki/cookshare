// 標準の場面（src/testing/standardScenes.ts）を、みんなのコツの 3 つの「押す操作」に当てる（第 3 段階 3-2 の PR ③。SC84・SC85・SC89 の標準の場面）。
// 2 回押し・離れて戻る（A→B→A）・別の人・通信切れ・時間切れ・読めない返事・確かな失敗を、操作ごとに手で書き漏らさない仕組み。待たせた要求が
// 本当に止まっているかは、標準の場面の中で gate.pending で確かめる。雛形：standard-scenes-cook.test.ts。
// 3 つの操作：なるほどを付ける（PUT）・なるほどを外す（DELETE）・自分のコツを消す（DELETE /api/cooks/{id}/tip）。
// 確かめる部品は components/TipsSection.vue。
//
// 「確かな失敗（code のある 4xx）」の場面は、「なるほど」の 2 つでは当てはまらない（理由は notApplicable に書いた）：設計書（2.1 節「失敗の扱い」・SC85）は、
// 付ける・外すの失敗を「結果が分からない」と「確かな失敗」で分けず、同じ一言・同じ戻し方にする。コード付きの 4xx で意味があるのは 401・403・404 だけで、
// それぞれ全マスの表（tips-matrix.test.ts）と tips-thanks.test.ts が確かめる。
import { click, isDisabled, mountAt } from './testing/harness'
import { isThanksPut, isThanksDelete, isTipDelete, isTipsGet, MSG } from './testing/fakeApi'
import { alertText, switchUser } from './testing/cooksScenes'
import { tipsWorld, needThanksBtn, needDeleteBtn, thanksBtn, deleteBtn, tipRow, isPressed, thanksCountOf, urlOf, type TipsWorld } from './testing/tipsScenes'
import { describeStandardScenes, type World } from './testing/standardScenes'
import { thanksUnsure, TIP_DELETE_UNSURE, TIP_DELETED } from './tipText'

type W = World & { x: TipsWorld; tipId: number; cookId: number }

const leave = {
  away: async (w: W) => {
    await w.ctx.router.push(urlOf(w.x.r2))
  },
  back: async (w: W) => {
    await w.ctx.router.push(urlOf(w.x.r1))
  },
}

// 人が変わった直後の窓（3 つの操作で共通）：前の人（me）が押した「なるほど」・自分のコツの「消す」が、別の人（作者 O）に変わった直後、
// その人のコツ一覧の読み直し（GET /api/recipes/{id}/tips）の返事が届く前に、画面に見えない・押せない。
// seed＝前の人の痕跡が出る状態を作る（押した状態か、自分のコツの消すボタン）
function switchWindowFor(seed: (x: TipsWorld) => { tipId: number; cook: { id: number } }) {
  return {
    async open(): Promise<W> {
      const x = tipsWorld()
      const t = seed(x)
      const ctx = await mountAt(urlOf(x.r1), { api: x.api, user: x.me })
      return { api: x.api, ctx, x, tipId: t.tipId, cookId: t.cook.id }
    },
    async switchHeld(w: W) {
      const gate = w.api.hold(isTipsGet)
      await switchUser(w.ctx, w.x.owner, urlOf(w.x.r1))
      return async () => {
        gate.releaseAll()
      }
    },
    traces: (w: W) => [
      ...(thanksBtn(w.ctx, w.tipId)?.getAttribute('aria-pressed') === 'true' ? ['前の人が押した「なるほど」'] : []),
      ...(deleteBtn(w.ctx, w.tipId) !== null ? ['前の人のコツの「消す」'] : []),
    ],
    // 対：返事が届けば、別の人の画面に同じコツの行が出る（何も出ない画面で窓の確かめが通っただけ、を防ぐ）
    newUserShows: (w: W) => tipRow(w.ctx, w.tipId) !== null,
  }
}

// ---------------------------------------------------------------- なるほどを付ける
describeStandardScenes<W>({
  name: 'なるほどを付ける（他人のコツ）',
  isRequest: isThanksPut,
  async open() {
    const x = tipsWorld()
    const t = x.api.seedTip({ user: x.other, recipe: x.r1, body: 'コツ', thankedBy: [x.third] })
    const ctx = await mountAt(urlOf(x.r1), { api: x.api, user: x.me })
    return { api: x.api, ctx, x, tipId: t.tipId, cookId: t.cook.id }
  },
  trigger: (w) => click(needThanksBtn(w.ctx, w.tipId)),
  records: (w) => w.api.thankedBy(w.tipId).filter((id) => id === w.x.me.id).length,
  unsure: thanksUnsure(true),
  certain: 'なるほどを付けられませんでした', // 結果が分からないときに、この言い切りを出してはいけない
  armCertain: (api) => api.replyError(isThanksPut, 400, 'invalid', MSG.invalid),
  // 失敗のあとも、押す前の状態（押していない・数 1）で、また押せる
  inputKept: (w) => !isDisabled(needThanksBtn(w.ctx, w.tipId)) && !isPressed(w.ctx, w.tipId) && thanksCountOf(w.ctx, w.tipId) === 1,
  banner: (w) => alertText(w.ctx),
  leave,
  otherUser: {
    // もともと付けていない別の人（作者 O）に変わる
    switchTo: async (w) => switchUser(w.ctx, w.x.owner, urlOf(w.x.r1)),
    expectClean: (w) => {
      if (isPressed(w.ctx, w.tipId)) throw new Error('別の人の画面に、前の人が付けた「なるほど」が出ている')
      if (w.api.thankedBy(w.tipId).includes(w.x.owner.id)) throw new Error('別の人の名前で「なるほど」が付いている')
    },
    // 対：別の人にならなければ、同じ返事で、押した状態になる
    sameUserShows: (w) => isPressed(w.ctx, w.tipId),
  },
  switchWindow: switchWindowFor((x) => x.api.seedTip({ user: x.other, recipe: x.r1, body: 'コツ', thankedBy: [x.third, x.me] })),
  notApplicable: {
    certain: '付ける・外すの失敗は、結果が分からないものと、確かな失敗（code のある 4xx）で分けない（設計書 2.1 節の「失敗の扱い」・SC85）。意味のある 401・403・404 は全マスの表（tips-matrix.test.ts）が確かめる',
  },
})

// ---------------------------------------------------------------- なるほどを外す
describeStandardScenes<W>({
  name: 'なるほどを外す（他人のコツ）',
  isRequest: isThanksDelete,
  async open() {
    const x = tipsWorld()
    const t = x.api.seedTip({ user: x.other, recipe: x.r1, body: 'コツ', thankedBy: [x.third, x.me] })
    const ctx = await mountAt(urlOf(x.r1), { api: x.api, user: x.me })
    return { api: x.api, ctx, x, tipId: t.tipId, cookId: t.cook.id }
  },
  trigger: (w) => click(needThanksBtn(w.ctx, w.tipId)),
  // 外す操作の「記録」は、外れた（付いていない）こと。1＝外れた・0＝まだ付いている
  records: (w) => (w.api.thankedBy(w.tipId).includes(w.x.me.id) ? 0 : 1),
  unsure: thanksUnsure(false),
  certain: 'なるほどを外せませんでした',
  armCertain: (api) => api.replyError(isThanksDelete, 400, 'invalid', MSG.invalid),
  inputKept: (w) => !isDisabled(needThanksBtn(w.ctx, w.tipId)) && isPressed(w.ctx, w.tipId) && thanksCountOf(w.ctx, w.tipId) === 2,
  banner: (w) => alertText(w.ctx),
  leave,
  otherUser: {
    switchTo: async (w) => switchUser(w.ctx, w.x.owner, urlOf(w.x.r1)),
    // 別の人は、もともと付けていない。前の人の「外した」で数が減って見えてはいけない（その人が読んだ時点の数 2 のまま）
    expectClean: (w) => {
      if (isPressed(w.ctx, w.tipId)) throw new Error('別の人の画面で、押した状態になっている')
      if (thanksCountOf(w.ctx, w.tipId) !== 2) throw new Error(`別の人の画面の数が ${thanksCountOf(w.ctx, w.tipId)}（前の人の返事が混ざった。期待 2）`)
    },
    // 対：別の人にならなければ、同じ返事で、外れて数が 1 になる
    sameUserShows: (w) => !isPressed(w.ctx, w.tipId) && thanksCountOf(w.ctx, w.tipId) === 1,
  },
  switchWindow: switchWindowFor((x) => x.api.seedTip({ user: x.other, recipe: x.r1, body: 'コツ', thankedBy: [x.third, x.me] })),
  notApplicable: {
    certain: '付ける・外すの失敗は、結果が分からないものと、確かな失敗（code のある 4xx）で分けない（設計書 2.1 節の「失敗の扱い」・SC85）。意味のある 401・404 は全マスの表（tips-matrix.test.ts）が確かめる',
  },
})

// ---------------------------------------------------------------- 自分のコツを消す
describeStandardScenes<W>({
  name: '自分のコツを消す',
  isRequest: isTipDelete,
  async open() {
    const x = tipsWorld()
    const t = x.api.seedTip({ user: x.me, recipe: x.r1, body: '自分のコツ', thankedBy: [x.other] })
    const ctx = await mountAt(urlOf(x.r1), { api: x.api, user: x.me })
    return { api: x.api, ctx, x, tipId: t.tipId, cookId: t.cook.id }
  },
  trigger: (w) => click(needDeleteBtn(w.ctx, w.tipId)),
  records: (w) => (w.api.tipIdOf(w.api.cooks.find((c) => c.id === w.cookId)!) === null ? 1 : 0),
  unsure: TIP_DELETE_UNSURE,
  certain: 'コツを消せませんでした', // 結果が分からないときに、この言い切りを出してはいけない
  armCertain: (api) => api.replyError(isTipDelete, 400, 'invalid', MSG.invalid),
  inputKept: (w) => !isDisabled(needDeleteBtn(w.ctx, w.tipId)),
  banner: (w) => alertText(w.ctx),
  leave,
  otherUser: {
    switchTo: async (w) => switchUser(w.ctx, w.x.owner, urlOf(w.x.r1)),
    // 別の人の画面に、前の人の「コツを消しました」の一言が出ない
    expectClean: (w) => {
      if (w.ctx.has(TIP_DELETED)) throw new Error('別の人の画面に、前の人の「コツを消しました」が出ている')
    },
    // 対：別の人にならなければ、同じ返事で「コツを消しました」が出る
    sameUserShows: (w) => w.ctx.has(TIP_DELETED),
  },
  switchWindow: switchWindowFor((x) => x.api.seedTip({ user: x.me, recipe: x.r1, body: '自分のコツ', thankedBy: [x.other] })),
  notApplicable: {
    certain: 'サーバーが確かな失敗として返すのは 404（すでに消えていた）だけで、画面は「すでに消えていました」と、成功と同じ状態に落ち着く（SC89。tips-delete.test.ts）。code のある別の 4xx を返す道がない',
  },
})
