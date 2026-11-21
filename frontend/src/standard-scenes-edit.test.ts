// 標準の場面（src/testing/standardScenes.ts）を、「レシピの編集の保存」に当てる。
import { mountAt, click, setValue } from './testing/harness'
import { createFakeApi, MSG, type FakeRequest } from './testing/fakeApi'
import { alertText } from './testing/cooksScenes'
import { describeStandardScenes, type World } from './testing/standardScenes'

const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
type W = World & { id: number }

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
  notApplicable: {
    leaveAndBack: '後回し：編集の保存の最中に離れる場面は、この PR では当てない（要件定義書 5.2 に記録）',
    otherUser: '後回し：編集の保存の最中に別の人になる場面は、この PR では当てない（要件定義書 5.2 に記録）',
  },
})
