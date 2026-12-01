// 3-4 の画面：レシピの一覧のカードの ♡ の数（SC117。決まりの本体は docs/screen-design-social.md の 1 節「一覧のカード」）。
// 「♡ {n}」を小さく出す。0・形が外れた値（0 以上の整数でない）は出さない。押せない（カードの中に、♡ のボタンもリンクもない）。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, controls } from './testing/harness'
import { createFakeApi } from './testing/fakeApi'
import { favoriteCountCard } from './socialText'

async function listWith(setup: (api: ReturnType<typeof createFakeApi>, r: ReturnType<ReturnType<typeof createFakeApi>['seedRecipe']>) => void) {
  const api = createFakeApi()
  const owner = api.seedUser()
  const r = api.seedRecipe({ author: owner, title: '肉じゃが' })
  setup(api, r)
  const ctx = await mountAt('/', { api })
  await settle(6)
  const card = [...ctx.container.querySelectorAll('.card')].find((e) => e.textContent?.includes('肉じゃが')) as HTMLElement | undefined
  if (!card) throw new Error('前提：肉じゃがのカードが出ていない')
  return { api, ctx, card }
}

describe('一覧のカードの ♡ の数', () => {
  it('付いている人の数を「♡ {n}」で出す（ほかの人の分もふくむ）', async () => {
    const { card } = await listWith((api, r) => {
      for (let i = 0; i < 3; i++) api.seedMine('favorite', api.seedUser(), r)
    })
    expect(card.textContent).toContain(favoriteCountCard(3))
  })

  it('0 のときは出さない', async () => {
    const { card } = await listWith(() => {})
    expect(card.textContent).not.toContain('♡')
  })

  it.each([[-1], [1.5], ['3'], [null], [true], [[2]]])('形が外れた値（%j）は出さない（画面を壊さない）', async (bad) => {
    const { card } = await listWith((_api, r) => {
      r.listRaw = { favorites: bad }
    })
    expect(card.textContent).not.toContain('♡')
  })

  it('押せない：カードの中に ♡ のボタンもリンクもない（カード全体が詳細へのリンク 1 つのまま）', async () => {
    const { card } = await listWith((api, r) => {
      api.seedMine('favorite', api.seedUser(), r)
    })
    expect(card.textContent).toContain(favoriteCountCard(1))
    expect(card.querySelectorAll('button')).toHaveLength(0)
    expect(card.querySelectorAll('a')).toHaveLength(0)
    expect(controls(card, /♡/)).toHaveLength(0)
  })
})
