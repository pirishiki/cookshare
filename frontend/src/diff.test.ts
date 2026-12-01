// 差分画面 /recipes/:id/diff の場面：FA12（画面設計書 screen-design-arrange.md 4 節・8.1 節。API は api-design-arrange.md 5 節）
// 落ちるテストを先に書く（画面はまだない）。画面は差分を自分で計算せず、仕込んだ rows・counts・steps をそのまま出す。
import { describe, it, expect } from 'vitest'
import { mountAt, settle, squash, type Ctx } from './testing/harness'
import { createFakeApi, MSG, SYM, diffBody, dRow, type FakeRequest, type DiffBody, type FakeApi } from './testing/fakeApi'

const { plus, minus, tilde } = SYM
const item = (name: string, amount: string) => ({ name, amount })
const isDiffOf = (id: number) => (r: FakeRequest) => r.method === 'GET' && r.path === `/api/recipes/${id}/diff`
const anyDiff = (r: FakeRequest) => r.method === 'GET' && /^\/api\/recipes\/\d+\/diff$/.test(r.path)
const active = () => document.activeElement as HTMLElement | null
const count = (text: string, part: string) => text.split(part).length - 1

/** 設計書 4 節の図と同じ例：足した 1・減らした 1・変えた 1・同じ 1。手順は 3 番が新しい */
function exampleDiff(parentId: number): DiffBody {
  return diffBody({
    parent: { id: parentId, title: '鶏肉の肉じゃが', deleted: false },
    rows: [
      dRow('same', item('鶏もも肉', '300g'), item('鶏もも肉', '300g')),
      dRow('removed', item('醤油', '大さじ3'), null),
      dRow('added', null, item('カレー粉', '小さじ2')),
      dRow('changed', item('砂糖', '大さじ2'), item('砂糖', '大さじ1')),
    ],
    counts: { added: 1, removed: 1, changed: 1 },
    steps: { added: [{ number: 3, body: 'カレー粉を先に炒める' }], removedCount: 0, reordered: false },
    same: false,
  })
}

function setup() {
  const api = createFakeApi()
  const me = api.seedUser() // みどり
  const mio = api.seedUser({ displayName: 'みお' })
  const yuu = api.seedUser({ displayName: 'ゆう' })
  const parent = api.seedRecipe({ author: mio, title: '鶏肉の肉じゃが', arrange: { familySize: 2, familyAuthorCount: 1 } })
  const child = api.seedRecipe({
    author: yuu,
    title: '鶏肉・カレー風味',
    arrange: { parentRecipeId: parent.id, parentTitle: '鶏肉の肉じゃが', rootRecipeId: parent.id, generation: 1 },
  })
  api.seedDiff(child.id, exampleDiff(parent.id))
  return { api, me, mio, yuu, parent, child }
}
/** 差分の中の言葉は、空白を無視して、見えている文字で探す */
const shows = (ctx: Ctx, text: string) => ctx.has(text)

describe('FA12: 差分の表示（仕込みのまま出す）', () => {
  it('見出し・数の行・親と子の見出し。ログインしなくても開ける', async () => {
    const { api, child, parent } = setup()
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(ctx.pathname()).toBe(`/recipes/${child.id}/diff`) // ログイン画面へ移らない
    expect(shows(ctx, '「鶏肉・カレー風味」と アレンジ元の比べ')).toBe(true)
    expect(shows(ctx, `${plus}1 足した`)).toBe(true)
    expect(shows(ctx, `${minus}1 減らした`)).toBe(true)
    expect(shows(ctx, `${tilde}1 変えた`)).toBe(true)
    expect(shows(ctx, '親：鶏肉の肉じゃが')).toBe(true)
    expect(shows(ctx, '子：鶏肉・カレー風味')).toBe(true)
    // 親の見出しは、親の詳細へのリンク
    const link = ctx.buttons(/鶏肉の肉じゃが/).find((l) => ctx.hrefOf(l) === `/recipes/${parent.id}`)
    expect(link).toBeTruthy()
  })

  it('材料の行：足した＝＋、減らした＝−、変えた＝～、同じは記号なし。相手がない側は「（なし）」。見える文字に「名前 量」', async () => {
    const { api, child } = setup()
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx, `${minus} 醤油 大さじ3`)).toBe(true) // 親の側
    expect(shows(ctx, `${plus} カレー粉 小さじ2`)).toBe(true) // 子の側
    expect(shows(ctx, `${tilde} 砂糖 大さじ2`)).toBe(true) // 親の側
    expect(shows(ctx, `${tilde} 砂糖 大さじ1`)).toBe(true) // 子の側
    // 同じ行：名前と量は両側に出るが、記号は付かない
    const text = squash(ctx.text())
    expect(count(text, '鶏もも肉300g')).toBe(2)
    for (const s of [plus, minus, tilde]) expect(text).not.toContain(`${s}鶏もも肉`)
    // 相手がない側：減らした行の子の側・足した行の親の側
    expect(count(text, '（なし）')).toBe(2)
    // 反対側に記号は出ない（減らした行の子の側に「−」付きの醤油は出ない）
    expect(count(text, `${minus}醤油`)).toBe(1)
    expect(count(text, `${plus}カレー粉`)).toBe(1)
  })

  it('左右の行は rows の順のまま（画面が並べかえない）', async () => {
    const { api, child, parent } = setup()
    // 並びが「種類順」「名前順」にならない順番で仕込む（変えた → 足した → 同じ → 減らした）
    api.seedDiff(
      child.id,
      diffBody({
        parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false },
        rows: [
          dRow('changed', item('砂糖', '大さじ2'), item('砂糖', '大さじ1')),
          dRow('added', null, item('カレー粉', '小さじ2')),
          dRow('same', item('塩', '少々'), item('塩', '少々')),
          dRow('removed', item('醤油', '大さじ3'), null),
        ],
        counts: { added: 1, removed: 1, changed: 1 },
      }),
    )
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    const text = squash(ctx.text())
    // 親の側の名前は、どちらの並べ方（行ごと・列ごと）でも rows の順に現れる
    const at = (s: string) => text.indexOf(s)
    expect(at(`${tilde}砂糖大さじ2`)).toBeGreaterThan(-1)
    expect(at(`${tilde}砂糖大さじ2`)).toBeLessThan(at('塩少々'))
    expect(at('塩少々')).toBeLessThan(at(`${minus}醤油大さじ3`))
  })

  it('画面は数を数えない：事実とずれた数を仕込んでも、そのまま出る', async () => {
    const { api, child, parent } = setup()
    api.seedDiff(
      child.id,
      diffBody({
        parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false },
        rows: [dRow('added', null, item('カレー粉', '小さじ2'))], // 実際は足した 1 件だけ
        counts: { added: 7, removed: 5, changed: 9 },
      }),
    )
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx, `${plus}7 足した`)).toBe(true)
    expect(shows(ctx, `${minus}5 減らした`)).toBe(true)
    expect(shows(ctx, `${tilde}9 変えた`)).toBe(true)
    expect(shows(ctx, `${plus}1 足した`)).toBe(false)
  })

  it('0 件の種類も数の行に出す', async () => {
    const { api, child, parent } = setup()
    api.seedDiff(
      child.id,
      diffBody({
        parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false },
        rows: [dRow('changed', item('砂糖', '大さじ2'), item('砂糖', '大さじ1'))],
        counts: { added: 0, removed: 0, changed: 1 },
      }),
    )
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx, `${plus}0 足した`)).toBe(true)
    expect(shows(ctx, `${minus}0 減らした`)).toBe(true)
    expect(shows(ctx, `${tilde}1 変えた`)).toBe(true)
  })

  it('画面は kind をそのまま信じる：同じ字でも changed なら「～」、字がちがっても same なら記号なし', async () => {
    const { api, child, parent } = setup()
    api.seedDiff(
      child.id,
      diffBody({
        parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false },
        rows: [
          dRow('changed', item('にんじん', '1 本'), item('にんじん', '1 本')), // 字は同じ。仕込みは changed
          dRow('same', item('たまねぎ', '1 個'), item('タマネギ', '1 個')), // 字はちがう。仕込みは same
        ],
        counts: { added: 0, removed: 0, changed: 1 },
      }),
    )
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    const text = squash(ctx.text())
    expect(count(text, `${tilde}にんじん1本`)).toBe(2)
    expect(text).toContain('たまねぎ1個')
    expect(text).toContain('タマネギ1個')
    expect(text).not.toContain(`${tilde}たまねぎ`)
    expect(text).not.toContain(`${tilde}タマネギ`)
  })

  it('長い名前・量も、そのまま全部出す（途中で切らない）', async () => {
    const { api, child, parent } = setup()
    const longName = 'とても長い名前の材料'.repeat(5)
    const longAmount = 'たっぷり一握りと少し'.repeat(3)
    api.seedDiff(
      child.id,
      diffBody({
        parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false },
        rows: [dRow('added', null, item(longName, longAmount))],
        counts: { added: 1, removed: 0, changed: 0 },
      }),
    )
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx, longName)).toBe(true)
    expect(shows(ctx, longAmount)).toBe(true)
  })

  it('スマホ幅でも、同じ内容が出る（上下に並べる。幅の見た目は実機で確かめる）', async () => {
    const { api, child } = setup()
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api, viewport: 'mobile' })
    expect(shows(ctx, '「鶏肉・カレー風味」と アレンジ元の比べ')).toBe(true)
    expect(shows(ctx, `${minus} 醤油 大さじ3`)).toBe(true)
    expect(shows(ctx, `${plus} カレー粉 小さじ2`)).toBe(true)
    expect(shows(ctx, '親：鶏肉の肉じゃが')).toBe(true)
    expect(shows(ctx, '子：鶏肉・カレー風味')).toBe(true)
  })
})

describe('FA12: 手順の行（steps をそのまま出す）', () => {
  async function withSteps(steps: DiffBody['steps'], extra: Partial<DiffBody> = {}) {
    const { api, child, parent } = setup()
    api.seedDiff(child.id, diffBody({ parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false }, steps, ...extra }))
    return mountAt(`/recipes/${child.id}/diff`, { api })
  }

  it('新しい手順：「N 番「…」が新しい手順です」を 1 件ごとに出す', async () => {
    const ctx = await withSteps({
      added: [
        { number: 3, body: 'カレー粉を先に炒める' },
        { number: 5, body: '最後にごま油を回しかける' },
      ],
      removedCount: 0,
      reordered: false,
    })
    expect(shows(ctx, '3 番「カレー粉を先に炒める」が新しい手順です')).toBe(true)
    expect(shows(ctx, '5 番「最後にごま油を回しかける」が新しい手順です')).toBe(true)
  })

  it('新しい手順の本文は、改行を改行のまま・長い字を折り返して出す（UserText。4-1 の C-F5）', async () => {
    const ctx = await withSteps({ added: [{ number: 2, body: '一行目\n二行目' }], removedCount: 0, reordered: false })
    const el = Array.from(ctx.container.querySelectorAll<HTMLElement>('.user-text')).find((e) => e.textContent === '一行目\n二行目')
    expect(el, '本文を、改行を残したまま 1 つの user-text で出す').toBeTruthy()
    const st = getComputedStyle(el!)
    expect(st.whiteSpace).toBe('pre-wrap')
    expect(st.overflowWrap).toBe('anywhere')
    expect(shows(ctx, '2 番「一行目\n二行目」が新しい手順です'), '文の形は変えない').toBe(true)
  })

  it('なくなった手順：removedCount が 1 以上のとき「なくなった手順が N 個あります」。0 のときは出さない', async () => {
    const some = await withSteps({ added: [], removedCount: 2, reordered: false })
    expect(shows(some, 'なくなった手順が 2 個あります')).toBe(true)
    some.dispose()
    const none = await withSteps({ added: [{ number: 1, body: '切る' }], removedCount: 0, reordered: false })
    expect(none.has('なくなった手順')).toBe(false)
  })

  it('順番だけ変えた：reordered が真のとき「手順の順番が変わっています」。偽のときは出さない', async () => {
    const yes = await withSteps({ added: [], removedCount: 0, reordered: true })
    expect(shows(yes, '手順の順番が変わっています')).toBe(true)
    yes.dispose()
    const no = await withSteps({ added: [], removedCount: 0, reordered: false })
    expect(no.has('手順の順番が変わっています')).toBe(false)
  })

  it('画面は手順の食いちがいを自分で見つけない：reordered が真なら、足し引きがあっても仕込みのまま出す', async () => {
    const ctx = await withSteps({ added: [{ number: 2, body: '煮る' }], removedCount: 1, reordered: true })
    expect(shows(ctx, '2 番「煮る」が新しい手順です')).toBe(true)
    expect(shows(ctx, 'なくなった手順が 1 個あります')).toBe(true)
    expect(shows(ctx, '手順の順番が変わっています')).toBe(true)
  })

  it('same が真のとき「材料・手順は同じです」（仕込みの same だけで決める）', async () => {
    const { api, child, parent } = setup()
    api.seedDiff(child.id, diffBody({ parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false }, same: true }))
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx, '材料・手順は同じです')).toBe(true)
  })

  it('same が偽なら、rows が全部 same で counts が 0 でも「同じです」とは言わない。same が真なら、rows に変えた行があっても仕込みどおり出す', async () => {
    const { api, child, parent } = setup()
    const same = dRow('same', item('塩', '少々'), item('塩', '少々'))
    api.seedDiff(child.id, diffBody({ parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false }, rows: [same], same: false }))
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(ctx.has('材料・手順は同じです')).toBe(false)
    ctx.dispose()
    api.seedDiff(
      child.id,
      diffBody({
        parent: { id: parent.id, title: '鶏肉の肉じゃが', deleted: false },
        rows: [dRow('changed', item('砂糖', '大さじ2'), item('砂糖', '大さじ1'))],
        counts: { added: 0, removed: 0, changed: 1 },
        same: true,
      }),
    )
    const ctx2 = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx2, '材料・手順は同じです')).toBe(true)
  })
})

describe('FA12: 親の見出し（生きている・削除済み・名前が変わった）', () => {
  it('親が削除済み：「親：削除されました」（リンクなし）。左の材料は写しから出す', async () => {
    const { api, child, parent } = setup()
    api.seedDiff(
      child.id,
      diffBody({
        parent: { id: parent.id, title: null, deleted: true },
        rows: [dRow('removed', item('醤油', '大さじ3'), null)],
        counts: { added: 0, removed: 1, changed: 0 },
      }),
    )
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx, '親：削除されました')).toBe(true)
    expect(shows(ctx, `${minus} 醤油 大さじ3`)).toBe(true)
    // 親へのリンクは出さない（削除されていて、開けない）
    expect(ctx.buttons(/./).some((l) => ctx.hrefOf(l) === `/recipes/${parent.id}`)).toBe(false)
    expect(ctx.has('null')).toBe(false)
  })

  it('親の名前はいまのタイトル（diff.parent.title）を出す：親が編集されて名前が変わっていても', async () => {
    const { api, child, parent } = setup()
    api.seedDiff(child.id, diffBody({ ...exampleDiff(parent.id), parent: { id: parent.id, title: '名前を変えた親', deleted: false } }))
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx, '親：名前を変えた親')).toBe(true)
    expect(ctx.has('親：鶏肉の肉じゃが')).toBe(false)
  })

  it('「← 戻る」は、そのレシピ（子）の詳細へ', async () => {
    const { api, child } = setup()
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    const back = ctx.get('← 戻る')
    expect(ctx.hrefOf(back)).toBe(`/recipes/${child.id}`)
    await ctx.press(back)
    expect(ctx.pathname()).toBe(`/recipes/${child.id}`)
  })

  it('ログインしている人にも、ログインなしと同じ内容が出る', async () => {
    const { api, me, child } = setup()
    const out = await mountAt(`/recipes/${child.id}/diff`, { api })
    const textOut = squash(out.text())
    out.dispose()
    const inn = await mountAt(`/recipes/${child.id}/diff`, { api, user: me })
    expect(inn.pathname()).toBe(`/recipes/${child.id}/diff`)
    for (const t of ['「鶏肉・カレー風味」とアレンジ元の比べ', `${plus}1足した`, `${minus}醤油大さじ3`]) {
      expect(textOut).toContain(t)
      expect(squash(inn.text())).toContain(t)
    }
  })
})

describe('FA12: 失敗（親のないレシピ・読み込みに失敗）', () => {
  it('親のないレシピ（404）：「このレシピはアレンジではないので、比べる相手がありません」と「← 戻る」。読み込み失敗の文言は出さない', async () => {
    const { api, mio } = setup()
    const lone = api.seedRecipe({ author: mio, title: '一人っ子', arrange: {} }) // 差分を仕込まない＝親がない
    const ctx = await mountAt(`/recipes/${lone.id}/diff`, { api })
    expect(shows(ctx, 'このレシピはアレンジではないので、比べる相手がありません')).toBe(true)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(ctx.find('もう一度読み込む')).toBeNull()
    const back = ctx.get('← 戻る')
    expect(ctx.hrefOf(back)).toBe(`/recipes/${lone.id}`)
    await ctx.press(back)
    expect(ctx.pathname()).toBe(`/recipes/${lone.id}`)
  })

  it('code つきの 404（not_found）の返事も、同じ「比べる相手がありません」', async () => {
    const { api, child } = setup()
    api.replyError(isDiffOf(child.id), 404, 'not_found', MSG.notFound)
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(shows(ctx, 'このレシピはアレンジではないので、比べる相手がありません')).toBe(true)
  })

  type Fail = [string, (api: FakeApi, id: number) => unknown]
  const fails: Fail[] = [
    ['500', (api, id) => api.replyError(isDiffOf(id), 500, 'server_error', MSG.server)],
    ['通信切れ', (api, id) => api.networkDown(isDiffOf(id))],
    ['2xx なのに読めない返事（HTML）', (api, id) => api.replyHtml(isDiffOf(id), 200)],
    ['4xx で code のない返事（HTML）', (api, id) => api.replyHtml(isDiffOf(id), 404)],
    ['4xx で code のない JSON', (api, id) => api.replyWith(isDiffOf(id), 404, { detail: '見つかりません' })],
    ['別の JSON の返事（{}）', (api, id) => api.replyWith(isDiffOf(id), 200, {})],
    ['JSON の null', (api, id) => api.replyRaw(isDiffOf(id), 200, 'null')],
    ['JSON の配列', (api, id) => api.replyRaw(isDiffOf(id), 200, '[]')],
  ]
  it.each(fails)('%s：「読み込めませんでした」と「もう一度読み込む」（「比べる相手がありません」とは言わない）。押すと読み直せる', async (_n, fail) => {
    const { api, child } = setup()
    fail(api, child.id)
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    expect(ctx.has('読み込めませんでした')).toBe(true)
    expect(ctx.has('比べる相手がありません')).toBe(false)
    await ctx.press('もう一度読み込む')
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(shows(ctx, `${minus} 醤油 大さじ3`)).toBe(true)
  })

  it('「もう一度読み込む」が続けて失敗しても、また同じ画面（押せる）。成功したら出る', async () => {
    const { api, child } = setup()
    api.networkDown(isDiffOf(child.id), { times: 2 })
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    await ctx.press('もう一度読み込む')
    expect(ctx.has('読み込めませんでした')).toBe(true)
    await ctx.press('もう一度読み込む')
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(shows(ctx, `${plus} カレー粉 小さじ2`)).toBe(true)
  })

  it('「もう一度読み込む」を続けて 2 回押しても、読み込みは 1 回だけ送る', async () => {
    const { api, child } = setup()
    api.networkDown(isDiffOf(child.id))
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    const gate = api.hold(isDiffOf(child.id))
    const retry = ctx.get('もう一度読み込む')
    retry.click()
    retry.click()
    await settle(6)
    expect(api.callsTo(anyDiff)).toHaveLength(2) // 最初の 1 回＋読み直し 1 回
    gate.releaseAll()
    await settle(6)
    expect(shows(ctx, `${minus} 醤油 大さじ3`)).toBe(true)
  })

  it('入力の印：「もう一度読み込む」が消えたら、見出しへ印を移す（body に飛ばない）。画面は動かさない（preventScroll）', async () => {
    const { api, child } = setup()
    api.networkDown(isDiffOf(child.id))
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    const retry = ctx.get('もう一度読み込む')
    retry.focus()
    retry.click()
    await settle(6)
    expect(ctx.find('もう一度読み込む')).toBeNull()
    expect(active()).not.toBe(document.body)
    expect(active()?.tagName).toMatch(/^H[1-3]$/)
    expect(active()?.textContent).toContain('アレンジ元の比べ')
  })

  it('待っている間に別の場所をクリックしたら、読み込めても印を奪わない', async () => {
    const { api, child } = setup()
    api.networkDown(isDiffOf(child.id))
    const ctx = await mountAt(`/recipes/${child.id}/diff`, { api })
    const gate = api.hold(isDiffOf(child.id))
    const retry = ctx.get('もう一度読み込む')
    retry.focus()
    retry.click()
    await settle()
    // 待っている間に、何もない所をクリックした（印は body に戻る）
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    ;(document.activeElement as HTMLElement | null)?.blur()
    gate.release()
    await settle(6)
    expect(active()).toBe(document.body)
  })
})

describe('FA12: 古い返事・離れる・2 回開く', () => {
  function twoChildren() {
    const s = setup()
    const other = s.api.seedRecipe({
      author: s.yuu,
      title: 'ひじきの煮物（アレンジ）',
      arrange: { parentRecipeId: s.parent.id, parentTitle: '鶏肉の肉じゃが', rootRecipeId: s.parent.id, generation: 1 },
    })
    s.api.seedDiff(
      other.id,
      diffBody({
        parent: { id: s.parent.id, title: '鶏肉の肉じゃが', deleted: false },
        rows: [dRow('added', null, item('ひじき', '10g'))],
        counts: { added: 1, removed: 0, changed: 0 },
      }),
    )
    return { ...s, other }
  }
  const noTraceOfFirst = (ctx: Ctx) => {
    for (const t of ['鶏肉・カレー風味', '醤油', 'カレー粉', '砂糖']) expect(ctx.has(t), t).toBe(false)
  }

  it('別のレシピへ移ったあとに、前のレシピの返事が遅れて届いても、画面は新しいほうのまま', async () => {
    const { api, child, other } = twoChildren()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isDiffOf(child.id))
    void ctx.router.push(`/recipes/${child.id}/diff`)
    await settle()
    expect(gate.pending).toBe(1)
    void ctx.router.push(`/recipes/${other.id}/diff`)
    await settle(6)
    expect(shows(ctx, `${plus} ひじき 10g`)).toBe(true)
    gate.release() // 前の返事があとから届く
    await settle(8)
    expect(ctx.pathname()).toBe(`/recipes/${other.id}/diff`)
    expect(shows(ctx, '「ひじきの煮物（アレンジ）」と アレンジ元の比べ')).toBe(true)
    expect(shows(ctx, `${plus} ひじき 10g`)).toBe(true)
    noTraceOfFirst(ctx)
  })

  it('前のレシピの読み込みが遅れて失敗しても、新しい画面に赤い失敗の文言を出さない', async () => {
    const { api, child, other } = twoChildren()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isDiffOf(child.id))
    void ctx.router.push(`/recipes/${child.id}/diff`)
    await settle()
    void ctx.router.push(`/recipes/${other.id}/diff`)
    await settle(6)
    gate.fail()
    await settle(8)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(shows(ctx, `${plus} ひじき 10g`)).toBe(true)
  })

  it('前のレシピに「親がない（404）」の返事が遅れて届いても、新しい画面に出さない', async () => {
    const { api, child, other } = twoChildren()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isDiffOf(child.id))
    void ctx.router.push(`/recipes/${child.id}/diff`)
    await settle()
    void ctx.router.push(`/recipes/${other.id}/diff`)
    await settle(6)
    gate.respond(404, { code: 'not_found', detail: MSG.notFound })
    await settle(8)
    expect(ctx.has('比べる相手がありません')).toBe(false)
    expect(shows(ctx, `${plus} ひじき 10g`)).toBe(true)
  })

  it('読み込み中に別の画面（一覧）へ離れたら、返事が届いても引き戻さず、何も出さない', async () => {
    const { api, child } = twoChildren()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isDiffOf(child.id))
    void ctx.router.push(`/recipes/${child.id}/diff`)
    await settle()
    expect(gate.pending).toBe(1) // 差分の読み込みが本当に始まっている
    await ctx.router.push('/')
    await settle(4)
    gate.release()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('アレンジ元の比べ')).toBe(false)
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })

  it('読み込み中に離れて、そのまま通信が切れても、離れた先に赤い文言を出さない', async () => {
    const { api, child } = twoChildren()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isDiffOf(child.id))
    void ctx.router.push(`/recipes/${child.id}/diff`)
    await settle()
    expect(gate.pending).toBe(1)
    await ctx.router.push('/')
    await settle(4)
    gate.fail()
    await settle(8)
    expect(ctx.pathname()).toBe('/')
    expect(ctx.has('読み込めませんでした')).toBe(false)
  })

  it('同じ差分の画面を開き直したとき、前に開いた画面の遅れた返事が来ても、内容は 1 回だけ出る', async () => {
    const { api, child } = twoChildren()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isDiffOf(child.id)) // 最初に開いた 1 回目だけ止める
    void ctx.router.push(`/recipes/${child.id}/diff`)
    await settle()
    await ctx.router.push('/')
    await ctx.router.push(`/recipes/${child.id}/diff`) // 2 回目は止めない
    await settle(6)
    expect(shows(ctx, `${minus} 醤油 大さじ3`)).toBe(true)
    gate.release()
    await settle(8)
    const text = squash(ctx.text())
    expect(count(text, `${minus}醤油大さじ3`)).toBe(1)
    expect(count(text, '足した')).toBe(1)
  })

  it('開き直した前の画面の返事が、遅れて失敗しても、いまの画面に赤い文言を出さない', async () => {
    const { api, child } = twoChildren()
    const ctx = await mountAt('/', { api })
    const gate = api.hold(isDiffOf(child.id))
    void ctx.router.push(`/recipes/${child.id}/diff`)
    await settle()
    await ctx.router.push('/')
    await ctx.router.push(`/recipes/${child.id}/diff`)
    await settle(6)
    gate.fail()
    await settle(8)
    expect(ctx.has('読み込めませんでした')).toBe(false)
    expect(shows(ctx, `${minus} 醤油 大さじ3`)).toBe(true)
  })
})
