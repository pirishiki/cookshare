// 標準の場面（src/testing/standardScenes.ts）を、「レシピの編集の保存」に当てる。
import { mountAt, click, setValue } from './testing/harness'
import { createFakeApi, MSG, type FakeRequest, type FakeUser } from './testing/fakeApi'
import { alertText, switchUser } from './testing/cooksScenes'
import { describeStandardScenes, type World } from './testing/standardScenes'

const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
type W = World & { id: number; other?: FakeUser } // other＝人が変わった直後の窓の場面でだけ入れる、別の人

describeStandardScenes<W>({
  name: 'レシピの編集の保存',
  isRequest: isPut,
  async open() {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({ author: me, title: '肉じゃが' })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    setValue(ctx.field('タイトル'), '肉じゃが（直した）')
    return { api, ctx, id: r.id }
  },
  trigger: (w) => click(w.ctx.get('保存する')),
  // 版は 1 から始まり、保存が通るたびに 1 上がる。保存の数＝版−1
  records: (w) => w.api.recipes.find((r) => r.id === w.id)!.version - 1,
  unsure: '保存できたか分かりません',
  certain: '保存できませんでした',
  armCertain: (api) => api.replyError(isPut, 400, 'invalid', MSG.invalid, { title: MSG.titleLong }),
  inputKept: (w) => w.ctx.field('タイトル').value === '肉じゃが（直した）',
  banner: (w) => alertText(w.ctx),
  // 人が変わった直後の窓：前の人が読み込んだレシピの中身（タイトル）が、別の人の読み直しの返事が届く前に、どの入力欄にも見えない。
  // 直しかけの入力は使わない（直しかけがあると、離れる確認が出て、移動が確認の答えで止まるため）
  switchWindow: {
    async open() {
      const api = createFakeApi()
      const me = api.seedUser()
      const other = api.seedUser()
      const r = api.seedRecipe({ author: me, title: '前の人のレシピ' })
      const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
      return { api, ctx, id: r.id, other }
    },
    async switchHeld(w) {
      const gate = w.api.hold((r) => r.method === 'GET' && r.path === `/api/recipes/${w.id}`)
      await switchUser(w.ctx, w.other!, `/recipes/${w.id}/edit`)
      return async () => {
        gate.releaseAll()
      }
    },
    traces: (w) =>
      Array.from(w.ctx.container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')).some((e) => e.value.includes('前の人のレシピ'))
        ? ['前の人のレシピの中身']
        : [],
    // 対：読み直しが届いたら、画面が何かを出している（空でない）。別の人は作者でないので、編集の形か断りの表示のどちらか
    newUserShows: (w) => (w.ctx.container.textContent ?? '').trim().length > 0,
  },
  notApplicable: {
    leaveAndBack: '後回し：編集の保存の最中に離れる場面は、この PR では当てない（要件定義書 5.2 に記録）',
    otherUser: '後回し：編集の保存の最中に別の人になる場面は、この PR では当てない（要件定義書 5.2 に記録）',
  },
})
