// 標準の場面（src/testing/standardScenes.ts）を、「😋 おいしかった」を押す操作に当てる。
import { mountAt, click, isDisabled } from './testing/harness'
import { isCookPost, MSG } from './testing/fakeApi'
import { CK, world, urlOf, switchUser, panel, alertText, domHas, byTestId } from './testing/cooksScenes'
import { describeStandardScenes, type World } from './testing/standardScenes'

type W = World & { me: ReturnType<typeof world>['me']; other: ReturnType<typeof world>['other']; r1: ReturnType<typeof world>['r1']; r2: ReturnType<typeof world>['r2'] }

describeStandardScenes<W>({
  name: '😋 おいしかった',
  isRequest: isCookPost,
  async open() {
    const x = world()
    const ctx = await mountAt(urlOf(x.r1), { api: x.api, user: x.me })
    return { api: x.api, ctx, me: x.me, other: x.other, r1: x.r1, r2: x.r2 }
  },
  trigger: (w) => click(w.ctx.get(CK.GOOD)),
  records: (w) => w.api.cooks.length,
  unsure: CK.UNSURE,
  certain: CK.CERTAIN,
  armCertain: (api) => api.replyError(isCookPost, 400, 'invalid', MSG.invalid),
  // 😋 は入力がないので、「押せる状態に戻っている」を入力の残りとみなす
  inputKept: (w) => !isDisabled(w.ctx.get(CK.GOOD)),
  banner: (w) => alertText(w.ctx),
  leave: {
    away: async (w) => {
      await w.ctx.router.push(urlOf(w.r2))
    },
    back: async (w) => {
      await w.ctx.router.push(urlOf(w.r1))
    },
  },
  otherUser: {
    switchTo: async (w) => switchUser(w.ctx, w.other, urlOf(w.r1)),
    expectClean: (w) => {
      if (panel(w.ctx) !== null) throw new Error('別の人の画面に、前の人の成功の画面が出ている')
      if (w.api.cooks.some((c) => c.userId === w.other.id)) throw new Error('別の人の名前で記録が残っている')
    },
    // 対：同じ人のまま返事が届けば、成功の画面が出る
    sameUserShows: (w) => panel(w.ctx) !== null,
  },
  // 人が変わった直後の窓：前の人の失敗の記録（前回の一言・自分のメモ）が、別の人の読み直しの返事が届く前に見えない
  switchWindow: {
    async open() {
      const x = world()
      x.api.seedCook({ user: x.me, recipe: x.r1, result: 'fail', reasons: ['taste'], note: 'わたしだけのメモ' })
      const ctx = await mountAt(urlOf(x.r1), { api: x.api, user: x.me })
      return { api: x.api, ctx, me: x.me, other: x.other, r1: x.r1, r2: x.r2 }
    },
    async switchHeld(w) {
      // 別の人の詳細の読み込み（GET /api/recipes/{id}）を止めたまま、ログインし直す
      const gate = w.api.hold((r) => r.method === 'GET' && r.path === `/api/recipes/${w.r1.id}`)
      w.api.seedCook({ user: w.other, recipe: w.r1, result: 'fail', reasons: ['heat'], note: 'べつの人のメモ' })
      await switchUser(w.ctx, w.other, urlOf(w.r1))
      return async () => {
        gate.releaseAll()
      }
    },
    traces: (w) => [
      ...(domHas(w.ctx, 'わたしだけのメモ') ? ['前の人のメモ'] : []),
      ...(byTestId(w.ctx, 'cook-last')?.textContent?.includes(CK.REASONS.taste) ? ['前の人の前回の一言'] : []),
    ],
    // 対：新しい人の前回の一言（火加減）が出る
    newUserShows: (w) => byTestId(w.ctx, 'cook-last')?.textContent?.includes(CK.REASONS.heat) === true,
  },
})
