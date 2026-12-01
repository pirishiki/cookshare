// 編集：タブが隠れる・閉じるときの書きかけの預かりの全マスの表（U18〜U20。2026-11-29、4-1 全体の見直しの画面 C-F2c）。
// 決まりの本体は docs/screen-design.md の 2.4 節「タブが隠れたとき・閉じるときの書きかけの預かり」（ここに書き写さない）。
// 編集の預かりには期限がない（U13）ので、投稿の表（post-hidden-matrix・post-hidden-sending-matrix）の「開き直す時刻」の軸はない。
// 送っていない書きかけは、送った中身（sentBody）のない預かり。
// 表 1（送っていないとき）：隠れる前の預かり（なし・送っていない・送ったことのある）× 入力（読んだ内容のまま・書きかけ）×
//   出来事（hidden・pagehide・visible）× 人（同じ・ログアウトして「このまま書く」）。除くのは「読んだ内容のまま × ログアウト」（理由は行）。
// 表 2（送っている間）：送る前の預かり × 出来事 × 返事（成功・結果が分からない・確かな失敗 400・札切れ・届かないまま開き直す）。除く行はない。
// 落ちる理由（今）：EditView.vue が visibilitychange・pagehide を聞いていない。
import { describe, it, expect, vi } from 'vitest'
import { mountAt, settle, type Ctx, type RecipeInput } from './testing/harness'
import { createFakeApi, type FakeApi, type FakeRecipe, type FakeRequest, type FakeUser } from './testing/fakeApi'
import { classify, crossProduct, type Row } from './testing/matrixRows'
import { PENDING_EDIT_KEY, PENDING_RESTORED } from './draft'

vi.setConfig({ testTimeout: 30000 })

const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const LOADED = '肉じゃが'
const A: RecipeInput = { title: '前に預けた直しかけ' }
const B: RecipeInput = { title: '隠れる前に直した直しかけ', description: '長い説明の途中' }

async function visibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
}
async function fire(ev: 'hidden' | 'pagehide' | 'visible') {
  if (ev === 'pagehide') window.dispatchEvent(new Event('pagehide'))
  else await visibility(ev)
  await settle()
  Reflect.deleteProperty(document, 'visibilityState')
}
/** そのレシピの編集の預かり（なければ null） */
function pendingOf(ctx: Ctx, id: number): any {
  const text = ctx.sessionStorage.getItem(PENDING_EDIT_KEY)
  return text ? (JSON.parse(text)[String(id)] ?? null) : null
}

type World = { api: FakeApi; me: FakeUser; r: FakeRecipe; ctx: Ctx; url: string }
async function open(): Promise<World> {
  const api = createFakeApi()
  const me = api.seedUser()
  const r = api.seedRecipe({ author: me, title: LOADED })
  const url = `/recipes/${r.id}/edit`
  const ctx = await mountAt(url, { api, user: me })
  return { api, me, r, ctx, url }
}
/** 隠れる前の預かりを作る：送っていない＝書きかけで 1 回隠れる／送ったことのある＝保存を送って通信切れ */
async function makeBefore(w: World, before: 'none' | 'unsent' | 'sent') {
  if (before === 'none') return
  await w.ctx.fill(A)
  if (before === 'unsent') await fire('hidden')
  else {
    w.api.networkDown(isPut, { times: 1 })
    await w.ctx.press('保存する')
    await settle(6)
  }
  const p = pendingOf(w.ctx, w.r.id)
  expect(p, '隠れる前の預かり（前提）').not.toBeNull()
  expect(p.sentBody === undefined, '送っていない預かりか（前提）').toBe(before === 'unsent')
}
/** 開き直して、同じ人で開く */
async function reopen(w: World) {
  await w.ctx.reload(w.url)
  await settle(6)
  if (w.ctx.pathname() === '/login') await w.ctx.logIn(w.me)
  await settle(6)
  expect(w.ctx.pathname()).toBe(w.url)
}

// ---------------------------------------------------------------- 表 1：送っていないとき
const AXES1 = {
  before: ['none', 'unsent', 'sent'],
  input: ['clean', 'dirty'],
  event: ['hidden', 'pagehide', 'visible'],
  person: ['same', 'loggedOut'],
} as const
type Cell1 = { [K in keyof typeof AXES1]: (typeof AXES1)[K][number] }
const all1 = crossProduct(AXES1) as Cell1[]
const ROWS1: Row[] = [
  { name: '書きかけ', m: { input: ['dirty'] } },
  { name: '読んだ内容のまま・同じ人', m: { input: ['clean'], person: ['same'] } },
  {
    name: '読んだ内容のまま・ログアウト',
    m: { input: ['clean'], person: ['loggedOut'] },
    impossible:
      '押せない：入力が読んだ内容のままのときにログアウトすると、離れる確認を出さずに詳細へ移り（編集はログインが要る画面）、編集画面が外れるので、「このまま書く」で残った画面に隠れる・閉じるは来ない（確かめ：「読んだ内容のままでログアウトすると、確認を出さずに編集画面を離れる」）',
  },
]
const c1 = classify(all1, ROWS1, { timed: [], untimed: Object.keys(AXES1) })
const cells1 = all1.filter((c) => !c1.byRow.get('読んだ内容のまま・ログアウト')!.includes(c))

describe('U18・U19：編集の送っていない書きかけ（数え方）', () => {
  it('どのマスもちょうど 1 行に当たり、流すマスの数がちょうど', () => {
    expect({ unmatched: c1.unmatched, multi: c1.multi, unusedRows: c1.unusedRows }).toEqual({ unmatched: [], multi: [], unusedRows: [] })
    expect(all1).toHaveLength(3 * 2 * 3 * 2)
    expect(cells1).toHaveLength(36 - 9) // 読んだ内容のまま × ログアウトの 3 × 3＝9 マスを除く
  })
  it('読んだ内容のままでログアウトすると、確認を出さずに編集画面を離れる（直していれば確認が出る＝対）', async () => {
    const w = await open()
    await w.ctx.openMenu()
    await w.ctx.press('ログアウト')
    await settle(6)
    expect(w.ctx.find('このまま書く')).toBeNull()
    expect(w.ctx.pathname()).not.toBe(w.url)
    const w2 = await open()
    await w2.ctx.fill(B)
    await w2.ctx.openMenu()
    await w2.ctx.press('ログアウト')
    await settle(6)
    expect(w2.ctx.find('このまま書く')).not.toBeNull()
  })
})

describe('U18・U19：編集の送っていない書きかけ（画面に当てはめる）', () => {
  it.each(cells1.map((c) => [`${c.before}・${c.input}・${c.event}・${c.person}`, c] as const))('%s', async (_n, c) => {
    const w = await open()
    await makeBefore(w, c.before)
    if (c.input === 'dirty') await w.ctx.fill(B)
    else if (c.before !== 'none') await w.ctx.fill({ title: LOADED }) // A はタイトルだけを変えたので、タイトルを戻すと読んだ内容のまま
    await settle()
    if (c.person === 'loggedOut') {
      await w.ctx.openMenu()
      await w.ctx.press('ログアウト')
      await settle(6)
      if (w.ctx.find('このまま書く')) await w.ctx.press('このまま書く')
      await settle(4)
      expect(w.ctx.pathname(), 'このまま書く（前提）').toBe(w.url)
    }
    await fire(c.event)
    // 預かりがあるか：送ったことのある預かりは残る。送っていない預かりは、読んだ内容に戻すと外れる。なければ、書きかけで hidden・pagehide のときだけ書く
    const held = c.before === 'sent' || (c.before === 'unsent' && c.input === 'dirty') || (c.before === 'none' && c.input === 'dirty' && c.event !== 'visible')
    const p = pendingOf(w.ctx, w.r.id)
    expect(p !== null, '預かりがあるか').toBe(held)
    if (held) expect(p.sentBody === undefined, '送っていない預かりか').toBe(c.before !== 'sent')
    await reopen(w)
    // 開き直すと：書きかけの預かりは戻して一言。読んだ内容と同じ預かりは戻さない（今の決まり）
    const restored = held && c.input === 'dirty'
    expect(w.ctx.field('タイトル').value, '開き直した入力').toBe(restored ? B.title : LOADED)
    expect(w.ctx.has(PENDING_RESTORED), '戻したの一言').toBe(restored)
  })
})

// ---------------------------------------------------------------- 表 2：送っている間
const AXES2 = {
  before: ['none', 'unsent', 'sent'],
  event: ['hidden', 'pagehide', 'visible'],
  reply: ['ok', 'unsure', '400', 'expired', 'never'],
} as const
type Cell2 = { [K in keyof typeof AXES2]: (typeof AXES2)[K][number] }
const cells2 = crossProduct(AXES2) as Cell2[]

describe('U20：編集を送っている間に隠れる（数え方）', () => {
  it('マスの数がちょうど（除く行はない）', () => {
    expect(cells2).toHaveLength(3 * 3 * 5)
  })
})

describe('U20：編集を送っている間に隠れる（画面に当てはめる）', () => {
  it.each(cells2.map((c) => [`${c.before}・${c.event}・${c.reply}`, c] as const))('%s', async (_n, c) => {
    const w = await open()
    await makeBefore(w, c.before)
    await w.ctx.fill(B)
    await settle()
    const pre = pendingOf(w.ctx, w.r.id)
    const gate = w.api.hold(isPut, { mayAbort: c.reply === 'never' })
    await w.ctx.press('保存する')
    expect(gate.pending, '送っている（前提）').toBe(1)
    await fire(c.event)
    const wrote = c.event !== 'visible'
    const now = pendingOf(w.ctx, w.r.id)
    if (wrote) {
      expect(now?.form?.title, '送った中身の預かり').toBe(B.title)
      expect(now?.sentBody?.title, '届いたかもしれない（送った中身つき）').toBe(B.title)
    } else {
      expect(now, 'visible では書かない').toEqual(pre)
    }
    if (c.reply === 'never') {
      await reopen(w)
      const restored = wrote || c.before !== 'none'
      expect(w.ctx.field('タイトル').value, '開き直した入力').toBe(restored ? B.title : LOADED)
      expect(w.ctx.has(PENDING_RESTORED)).toBe(restored)
      return
    }
    if (c.reply === 'ok') gate.release()
    else if (c.reply === 'unsure') gate.fail()
    else if (c.reply === '400') gate.respond(400, { code: 'invalid', detail: '入力内容を確認してください', fields: { title: 'タイトルを確かめてください' } })
    else {
      w.api.expireRefreshTokens()
      gate.respond(401, { code: 'unauthorized', detail: 'もう一度ログインしてください' })
    }
    await settle(10)
    const after = pendingOf(w.ctx, w.r.id)
    if (c.reply === 'ok') expect(after, '成功は外す').toBeNull()
    else if (c.reply === 'unsure') expect(after?.sentBody?.title, '送った中身つきのまま').toBe(B.title)
    else if (wrote) expect(after, '確かな失敗・札切れは送る前の状態に戻す').toEqual(pre)
  })
})
