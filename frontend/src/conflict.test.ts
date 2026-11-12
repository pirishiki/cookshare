// 編集が重なったとき（409）・先に削除されていたとき（404）：F18・F19・F27・F35・F38（画面設計書 5.1 節、編集・削除の場面 3.3 節）
import { describe, it, expect } from 'vitest'
import { mountAt, settle, isDisabled, squash, click, fireBeforeUnload, rowValues, type Ctx } from './testing/harness'
import { createFakeApi, MSG, type FakeApi, type FakeRequest } from './testing/fakeApi'

const isPut = (r: FakeRequest) => r.method === 'PUT' && /^\/api\/recipes\/\d+$/.test(r.path)
const isPost = (r: FakeRequest) => r.method === 'POST' && r.path === '/api/recipes'
const CONFIRM = '入力が消えます。移りますか？'
const SAVE_MINE = '自分の入力で保存する'
const USE_THEIRS = '先に保存された内容を使う'

/** 開いたあとに別の場所で調理時間が 35 に変えられ、自分は 40 にして保存 → 409 まで進める */
async function conflict(viewport: 'desktop' | 'mobile' = 'desktop') {
  const api = createFakeApi()
  const me = api.seedUser()
  const r = api.seedRecipe({
    author: me,
    title: '肉じゃが',
    description: 'しっかり味がしみる定番です。',
    cookingMinutes: 30,
    servings: 2,
    ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '牛肉', amount: '200g' }],
    steps: ['じゃがいもを切る', '肉を炒める'],
  })
  const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport })
  api.editBehindTheScenes(r.id, { cookingMinutes: 35 }) // version 2
  await ctx.fill({ title: '肉じゃが（改）', minutes: 40 })
  await ctx.press('保存する')
  await settle(4)
  return { api, me, r, ctx }
}
const puts = (api: FakeApi) => api.calls.filter(isPut)
const saveButtons = (ctx: Ctx) => ctx.buttons(new RegExp(`${SAVE_MINE}|送っています…`))
/** 409 の画面のまま、自分の入力（調理時間 40）が見えていて、入力欄にも入っている */
const stillOwnInput = (ctx: Ctx) => ctx.has('調理時間 40 分') && ctx.field('調理時間').value === '40'

describe('F18: 保存で 409', () => {
  it('F18: パソコン。入力は消えず、自分の入力と先に保存された内容を左右に出し、食いちがう欄が見える。選べるボタンと、それぞれの説明がある', async () => {
    const { api, ctx, r } = await conflict('desktop')
    expect(puts(api)).toHaveLength(1)
    expect(puts(api)[0].body.version).toBe(1)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has('保存する前に、別の場所で変更')).toBe(true)
    // 左右の見出し（ボタンの字「自分の入力で保存する」「先に保存された内容を使う」とは別の、ちょうどその字の要素）
    expect(ctx.exact('自分の入力').length).toBeGreaterThan(0)
    expect(ctx.exact('先に保存された内容').length).toBeGreaterThan(0)
    expect(ctx.has('調理時間 40 分')).toBe(true)
    expect(ctx.has('調理時間 35 分')).toBe(true)
    expect(ctx.has('肉じゃが（改）')).toBe(true) // 自分の入力（タイトル）も消えていない
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(ctx.find(USE_THEIRS)).not.toBeNull()
    expect(ctx.has('先に保存された内容は上書き')).toBe(true)
    expect(ctx.has('自分の入力は破棄されます')).toBe(true)
  })

  it('F18: スマホ。食いちがう欄だけを縦に出し（自分：40 分／先に保存：35 分）、先に保存された内容の全体は折りたたむ', async () => {
    const { ctx } = await conflict('mobile')
    expect(ctx.has('別の場所で変更されました')).toBe(true)
    // 見出し「調理時間」の下に、自分と先に保存された内容が縦に並ぶ（ラベルだけで通らないよう、続けて読めることを確かめる）
    expect(squash(ctx.text())).toContain(squash('調理時間 自分：40 分 先に保存：35 分'))
    // 食いちがわない欄（人数分・説明など）は出さない
    expect(squash(ctx.text())).not.toMatch(/人数分自分：/)
    expect(squash(ctx.text())).not.toMatch(/説明自分：/)
    // 先に保存された内容の全体は、折りたたまれていて見えない。開くと見える（aria-expanded などの作りには頼らず、見えるかどうかで確かめる）
    // 食いちがわない欄（説明）の字。差分の表には出ないので、折りたたみの中にだけ出る（入力欄の値は「見える字」として数えない）
    const hiddenStep = 'しっかり味がしみる定番です。'
    expect(ctx.has(hiddenStep)).toBe(false)
    await ctx.press(/先に保存された内容を全部見る/)
    expect(ctx.has(hiddenStep)).toBe(true)
    expect(ctx.has('じゃがいもを切る')).toBe(true)
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(ctx.find(USE_THEIRS)).not.toBeNull()
  })

  it.each(['desktop', 'mobile'] as const)('F18: 材料・手順の「並びだけ」がちがう 409（%s）でも、食いちがう欄として出る（食いちがいなしと見なして黙って上書きしない）', async (viewport) => {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({
      author: me,
      title: '肉じゃが',
      cookingMinutes: 30,
      servings: 2,
      ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '牛肉', amount: '200g' }],
      steps: ['じゃがいもを切る', '肉を炒める'],
    })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me, viewport })
    // 別の場所で、中身は同じまま並びだけが入れかわった
    api.editBehindTheScenes(r.id, {
      ingredients: [{ name: '牛肉', amount: '200g' }, { name: 'じゃがいも', amount: '3 個' }],
      steps: ['肉を炒める', 'じゃがいもを切る'],
    })
    await ctx.press('保存する') // 自分は何も変えていない
    await settle(4)
    expect(puts(api)).toHaveLength(1)
    expect(puts(api)[0].body.version).toBe(1)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has(viewport === 'mobile' ? '別の場所で変更されました' : '保存する前に、別の場所で変更')).toBe(true)
    expect(ctx.find(SAVE_MINE)).not.toBeNull()
    expect(ctx.find(USE_THEIRS)).not.toBeNull()
    if (viewport === 'mobile') {
      // 食いちがう欄だけが縦に出る：材料は「自分」が元の並び、「先に保存」が入れかわった並び
      expect(squash(ctx.text())).toMatch(/自分：.*じゃがいも.*牛肉.*先に保存：.*牛肉.*じゃがいも/)
      expect(squash(ctx.text())).not.toMatch(/調理時間自分：/)
    }
    // 「自分の入力で保存する」は、自分の並びのまま返事の version（2）で送る
    await ctx.press(SAVE_MINE)
    await settle(4)
    expect(puts(api)).toHaveLength(2)
    expect(puts(api)[1].body.version).toBe(2)
    expect(puts(api)[1].body.ingredients.map((i: any) => i.name)).toEqual(['じゃがいも', '牛肉'])
    expect(puts(api)[1].body.steps).toEqual(['じゃがいもを切る', '肉を炒める'])
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F18: 「自分の入力で保存する」は、返事の version（2）でもう一度保存する。先に保存された内容は上書きされ、成功したら詳細へ移る', async () => {
    const { api, ctx, r } = await conflict()
    await ctx.press(SAVE_MINE)
    await settle(4)
    const p = puts(api)
    expect(p).toHaveLength(2)
    expect(p[1].body.version).toBe(2)
    expect(p[1].body.title).toBe('肉じゃが（改）')
    expect(p[1].body.cookingMinutes).toBe(40)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('40 分')).toBe(true)
    expect(api.recipes[0].version).toBe(3)
  })

  it('F18: そこでまた 409（さらに別の場所で変更された）なら、もう一度この画面を出す。次はその新しい version で保存できる', async () => {
    const { api, ctx, r } = await conflict()
    api.editBehindTheScenes(r.id, { cookingMinutes: 36 }) // version 3
    await ctx.press(SAVE_MINE)
    await settle(4)
    expect(puts(api)).toHaveLength(2)
    expect(puts(api)[1].body.version).toBe(2)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has('調理時間 36 分')).toBe(true)
    expect(ctx.has('調理時間 40 分')).toBe(true)
    await ctx.press(SAVE_MINE)
    await settle(4)
    expect(puts(api)).toHaveLength(3)
    expect(puts(api)[2].body.version).toBe(3)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F18: 「先に保存された内容を使う」は API を呼ばず（画面を切りかえるだけ）、先に保存された内容（調理時間 35）になる', async () => {
    const { api, ctx } = await conflict()
    const callsBefore = api.calls.length
    await ctx.press(USE_THEIRS)
    expect(api.calls.length).toBe(callsBefore)
    expect(ctx.field('調理時間').value).toBe('35')
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
  })

  it('F18: 押してもすぐには消えず、「自分の入力を見る」から、破棄したあとも自分の入力（調理時間 40・タイトル）を見られる', async () => {
    const { api, ctx } = await conflict()
    await ctx.press(USE_THEIRS)
    // 押す前（「使う」のあと）は、自分の入力はもう見えていない（画面は先に保存された内容に切りかわっている）
    const digits40 = /(?<![0-9])40(?![0-9])/
    expect(ctx.has('肉じゃが（改）')).toBe(false)
    expect(squash(ctx.text())).not.toMatch(digits40)
    expect(ctx.field('タイトル').value).toBe('肉じゃが')
    expect(ctx.field('調理時間').value).toBe('35')
    const callsBefore = api.calls.length
    await ctx.press('自分の入力を見る')
    expect(ctx.has('肉じゃが（改）')).toBe(true)
    expect(squash(ctx.text())).toMatch(digits40)
    expect(api.calls.length).toBe(callsBefore)
  })

  it('F18: 切りかえたあとに保存すると、返事の version（2）と先に保存された内容で送る（また 409 にならない）', async () => {
    const { api, ctx, r } = await conflict()
    await ctx.press(USE_THEIRS)
    await ctx.press('保存する')
    await settle(4)
    const p = puts(api)
    expect(p).toHaveLength(2)
    expect(p[1].body.version).toBe(2)
    expect(p[1].body.cookingMinutes).toBe(35)
    expect(p[1].body.title).toBe('肉じゃが')
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

})

// 5.1 節：「先に保存された内容を使う」を押したあとも、残してある「自分の入力」があれば、離れるときに書きかけの確認を出す
describe('F38: 409 のあと「先に保存された内容を使う」を押して、自分の入力が残っている状態で離れる', () => {
  it('F38: 「やめる」を押すと「入力が消えます。移りますか？」が出る。「このまま書く」なら残り、「移る」なら詳細へ移る', async () => {
    const { ctx, r } = await conflict()
    await ctx.press(USE_THEIRS)
    expect(ctx.field('調理時間').value).toBe('35') // 画面は先に保存された内容に切りかわっている
    await ctx.press('やめる')
    expect(ctx.has(CONFIRM)).toBe(true)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    await ctx.press('このまま書く')
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    // 残してある自分の入力は、確認で「このまま書く」を選んだあとも見られる
    await ctx.press('自分の入力を見る')
    expect(ctx.has('肉じゃが（改）')).toBe(true)
    await ctx.press('やめる')
    await ctx.press('移る')
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
  })

  it('F38: 画面の中の移動（router の移動）でも、タブを閉じる・再読み込み（ブラウザの標準の確認）でも、同じ判定になる', async () => {
    const { ctx, r } = await conflict()
    await ctx.press(USE_THEIRS)
    expect(fireBeforeUnload()).toBe(true)
    const nav = ctx.router.push('/')
    await settle()
    expect(ctx.has(CONFIRM)).toBe(true)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    await ctx.press('このまま書く')
    await nav
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
  })

  it('F38: 切りかえたあとに保存が済んだら（詳細へ移ったあとは）、確認もブラウザの確認も出ない', async () => {
    const { api, ctx, r } = await conflict()
    await ctx.press(USE_THEIRS)
    await ctx.press('保存する')
    await settle(4)
    expect(puts(api)).toHaveLength(2)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has(CONFIRM)).toBe(false)
    expect(fireBeforeUnload()).toBe(false)
  })
})

describe('F27: 409 のあと「自分の入力で保存する」を 2 回押す', () => {
  it('F27: 送っている間は両方のボタンが押せず、送るのは 1 本。返事が来たら成功する', async () => {
    const { api, ctx, r } = await conflict()
    const gate = api.hold(isPut)
    await ctx.press(SAVE_MINE)
    expect(gate.pending).toBe(1)
    const mine = saveButtons(ctx)
    const theirs = ctx.buttons(USE_THEIRS)
    expect(mine.length).toBeGreaterThan(0)
    expect(theirs.length).toBeGreaterThan(0)
    for (const b of [...mine, ...theirs]) expect(isDisabled(b)).toBe(true)
    await ctx.press(mine[0])
    await ctx.press(mine[0])
    await ctx.press(theirs[0])
    expect(puts(api)).toHaveLength(2) // 最初の 409 になった 1 本と、いま送っている 1 本
    gate.release()
    await settle(6)
    expect(puts(api)).toHaveLength(2)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(api.recipes[0].version).toBe(3)
  })

  it('F27: 送っている途中で「先に保存された内容を使う」を押しても、何も起きない（切りかわらない）', async () => {
    const { api, ctx } = await conflict()
    const gate = api.hold(isPut)
    await ctx.press(SAVE_MINE)
    await ctx.press(USE_THEIRS)
    expect(stillOwnInput(ctx)).toBe(true) // 切りかわっていない（自分の入力のまま）
    gate.release()
    await settle(6)
    expect(puts(api)).toHaveLength(2)
  })

  it('F27: 送っている途中で通信が切れたら、また押せる状態に戻り、入力は消えない', async () => {
    const { api, ctx } = await conflict()
    const gate = api.hold(isPut)
    await ctx.press(SAVE_MINE)
    gate.fail()
    await settle(4)
    expect(ctx.has('保存できたか分かりません')).toBe(true) // 結果が分からない失敗の 1 行目（2.2 節・2026-11-13）
    expect(isDisabled(saveButtons(ctx)[0])).toBe(false)
    expect(stillOwnInput(ctx)).toBe(true)
  })
})

describe('F19: 保存しようとしたら、レシピがすでに削除されていた（404）', () => {
  async function deletedElsewhere() {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({
      author: me,
      title: '肉じゃが',
      cookingMinutes: 30,
      servings: 2,
      ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '牛肉', amount: '200g' }],
      steps: ['じゃがいもを切る', '肉を炒める'],
    })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '肉じゃが（改）', minutes: 40 })
    api.removeBehindTheScenes(r.id)
    await ctx.press('保存する')
    await settle(4)
    return { api, ctx, r }
  }
  const REPOST = '新しいレシピとして投稿し直す'

  it('F19: 「このレシピは削除されました」と出る。入力は画面に残り、消えない', async () => {
    const { ctx, r } = await deletedElsewhere()
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.find(REPOST)).not.toBeNull()
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが（改）')
    expect(v.minutes).toBe('40')
    expect(v.ingredients).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(v.steps).toEqual([['じゃがいもを切る'], ['肉を炒める']])
  })

  // 5.1 節：押すと、入力を引き継いだ新しい投稿画面（/recipes/new）が開く。押しただけでは送らない
  it('F35: 「新しいレシピとして投稿し直す」を押すと、入力を引き継いだ新しい投稿画面（/recipes/new）が開く。押しただけでは POST しない', async () => {
    const { api, ctx } = await deletedElsewhere()
    api.clearCalls()
    await ctx.press(REPOST)
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(api.calls.filter(isPost)).toHaveLength(0)
    expect(ctx.has('このレシピは削除されました')).toBe(false)
    const v = ctx.read()
    expect(v.title).toBe('肉じゃが（改）')
    expect(v.minutes).toBe('40')
    expect(v.servings).toBe('2')
    expect(rowValues(ctx.section('材料'))).toEqual([['じゃがいも', '3 個'], ['牛肉', '200g']])
    expect(rowValues(ctx.section('手順'))).toEqual([['じゃがいもを切る'], ['肉を炒める']])
    expect(ctx.find('投稿する')).not.toBeNull() // 編集の「保存する」ではなく、投稿の画面
    expect(ctx.find('保存する')).toBeNull()
  })

  it('F35: 番号札はその新しい投稿画面で新しく作られる。「投稿する」を押すと、version は送らず、その番号札つきで POST し、できたレシピの詳細へ移る', async () => {
    const { api, ctx } = await deletedElsewhere()
    const before = ctx.randomIds.length
    await ctx.press(REPOST)
    await settle(4)
    expect(ctx.randomIds.length).toBeGreaterThan(before) // randomId が呼ばれて、新しい番号札ができた
    const fresh = ctx.randomIds.slice(before)
    await ctx.press('投稿する')
    await settle(4)
    const p = api.calls.filter(isPost)
    expect(p).toHaveLength(1)
    expect(p[0].body.version).toBeUndefined()
    expect(p[0].body.title).toBe('肉じゃが（改）')
    expect(p[0].body.cookingMinutes).toBe(40)
    expect(p[0].headers['idempotency-key']).toBeTruthy()
    expect(fresh).toContain(p[0].headers['idempotency-key']) // 押したあとに作った番号札
    expect(ctx.randomIds.slice(0, before)).not.toContain(p[0].headers['idempotency-key'])
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })

  it('F35: 開くまでは押せない。「新しいレシピとして投稿し直す」を続けて 2 回押しても、POST は 1 本・レシピは 1 件', async () => {
    const { api, ctx } = await deletedElsewhere()
    const btn = ctx.get(REPOST)
    // 描画を待たずに続けて押す（開くまでの間の 2 回押し）
    const keysBefore = ctx.randomIds.length
    click(btn)
    // 1 回目の直後（settle の前）：もう押せない状態か、このボタンが作った番号札が 1 回分までのどちらか
    const disabledNow = isDisabled(btn)
    click(btn)
    expect(disabledNow || ctx.randomIds.length - keysBefore <= 1, '1 回押した直後は押せない状態か、番号札は 1 回分まで').toBe(true)
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.has(CONFIRM)).toBe(false)
    const submit = ctx.submitButton()
    click(submit)
    click(submit)
    await settle(4)
    expect(api.calls.filter(isPost)).toHaveLength(1)
    expect(api.recipes).toHaveLength(1)
    expect(ctx.pathname()).toBe(`/recipes/${api.recipes[0].id}`)
  })

  it('F19: 409 のあと「自分の入力で保存する」を押したら、その間に削除されていた（404）場合も「このレシピは削除されました」。入力は残る', async () => {
    const { api, ctx, r } = await conflict()
    api.removeBehindTheScenes(r.id)
    await ctx.press(SAVE_MINE)
    await settle(4)
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.read().minutes).toBe('40')
    expect(ctx.read().title).toBe('肉じゃが（改）')
    expect(ctx.find(REPOST)).not.toBeNull()
  })

  it('F19: 編集画面のまま「削除されました」と出す（「見つかりませんでした」のページに切りかえて入力を失わない）', async () => {
    const { ctx } = await deletedElsewhere()
    expect(ctx.has('このレシピは削除されました')).toBe(true)
    expect(ctx.has(MSG.notFound)).toBe(false)
  })
})

// PR③ から持ち越し（#3）：保存の返事だけが消えて、もう一度押したとき。サーバーでは自分の保存が済んで version が進んでいるので、
// 送り直しは 409 になる。そのとき、先に保存された内容が自分の送った内容と同じなら、成功として扱う（409 の画面にしない）
describe('F39: 保存の返事が消えて、送り直した', () => {
  async function lostThenRetry() {
    const api = createFakeApi()
    const me = api.seedUser()
    const r = api.seedRecipe({
      author: me,
      title: '肉じゃが',
      cookingMinutes: 30,
      servings: 2,
      ingredients: [{ name: 'じゃがいも', amount: '3 個' }],
      steps: ['じゃがいもを切る'],
    })
    const ctx = await mountAt(`/recipes/${r.id}/edit`, { api, user: me })
    await ctx.fill({ title: '肉じゃが（改）', minutes: 40 })
    api.lostReply(isPut) // 1 回目：サーバーでは保存が済み（version 2）、返事だけが届かない
    await ctx.press('保存する')
    await settle(4)
    return { api, ctx, r }
  }

  it('F39: 1 回目は「保存できたか分かりません」で入力が残る。2 回目は 409 になるが、中身が同じなので成功して詳細へ移る（version は進めすぎない）', async () => {
    const { api, ctx, r } = await lostThenRetry()
    expect(ctx.has('保存できたか分かりません')).toBe(true) // 結果が分からない失敗の 1 行目（2.2 節・2026-11-13）
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(api.recipes[0].version).toBe(2) // 返事は消えたが、保存は済んでいる
    await ctx.press('保存する')
    await settle(4)
    expect(puts(api)).toHaveLength(2)
    expect(puts(api)[1].body.version).toBe(1) // 送り直しは、読んだ version のまま
    expect(ctx.has('保存する前に、別の場所で変更')).toBe(false) // 409 の画面は出ない
    expect(ctx.pathname()).toBe(`/recipes/${r.id}`)
    expect(ctx.has('肉じゃが（改）')).toBe(true)
    expect(api.recipes[0].version).toBe(2) // 2 回目で、さらに保存されてはいない
  })

  it('F39: 送り直すまでの間に、別の場所でさらに変えられていたら（中身がちがう）、ふつうの 409 の画面になる（黙って上書きしない）', async () => {
    const { api, ctx, r } = await lostThenRetry()
    api.editBehindTheScenes(r.id, { cookingMinutes: 35 }) // version 3
    await ctx.press('保存する')
    await settle(4)
    expect(ctx.pathname()).toBe(`/recipes/${r.id}/edit`)
    expect(ctx.has('保存する前に、別の場所で変更')).toBe(true)
    expect(ctx.has('調理時間 35 分')).toBe(true)
    expect(api.recipes[0].cookingMinutes).toBe(35) // サーバーの内容は上書きされていない
  })
})
