// 一覧の帯・合図・読み直し：LS13〜LS23・LS30・LS33〜LS40（screen-design-arrange.md 9 節。決まりの本体は「読み進める間の帯と合図」の表と、状態の組み合わせ表 K1〜K18）
// 偽のサーバーの約束は frontend-test-contract.md 9 節。画面の実装は見ずに、設計書だけから書いた。
// 並びごとに回すもの（LS33〜LS40）は、テスト名に並び（新しい順・更新順・アレンジが多い順）を入れる。
//
// 【ブラウザ側（e2e）で確かめる。ここ（jsdom）では書かない】
//  色（注意の黄・赤・橙）・暗い色でのコントラスト 4.5 以上・360px で横スクロールなし・帯の高さ 44px・文字 200%・
//  帯が出たときに、いま見ているカードの位置が 2px より動かないこと（スクロール位置の見た目）
//  → screen-design-arrange.md 9 節の「通しの確認に足した場面」E1〜E6（`cd e2e && npm run e2e`）。PR の説明文の「実機の確認」に書く。
// ここで確かめるのは：要求の本数・sort と before の値・帯と赤の文言・role・ボタンの名前・aria-disabled・印（document.activeElement）・一覧の並びと件数。
//
// 「ない」を確かめるテストは、先に「画面が動いたこと」（要求の本数・sort の値）を確かめ、対の「ある」のテストを同じ場面に置く。
// 待つのは時間でなく合図（hold・settle・偽の時計）。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { mountAt, settle, squash, isDisabled } from './testing/harness'
import { json, type Gate } from './testing/fakeApi'
import {
  SORTS, ALL_SORTS, NEW_AND_UPDATED, MORE, RETRY, LOAD_FAIL,
  isHeadOf, isContOf, headCount, contCalls,
  name, titles, numbered, cardText, bandButtons, hasBand, statusBoxes, alertBoxes, moreButton,
  active, focusAndClick, clickAway, expectRead, expectFocusOnCard,
  seedNew, seedPattern, goTo, inFlightDelete, inFlightArrangePost,
  type SortKey,
} from './testing/listScenes'
import { isCreateCall } from './testing/fakeApi'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const ARR = SORTS.arranged
const BAND = ARR.band
const RED = ARR.red
const more = async (ctx: Awaited<ReturnType<typeof mountAt>>) => {
  await ctx.press(MORE)
  await settle(4)
}
/** 並びの帯を出した状態（ア 25 か 45：id 24 の子の数を 5→6 にして「さらに読み込む」を 1 回押す） */
async function arrangedBand(n: 25 | 45) {
  const { api, me } = seedPattern(n)
  const ctx = await mountAt(ARR.url, { api })
  expectRead(api, 'arranged')
  api.setChildCount(24, 6)
  await more(ctx)
  expect(bandButtons(ctx, 'arranged'), '先に「ある」：並びの帯が出ている').toHaveLength(1)
  return { api, me, ctx }
}

// ================================================================ LS13〜LS18：アレンジが多い順の帯
describe('LS13: 並びの帯が出たあと、もう一度「さらに読み込む」を押す（K9。アレンジが多い順）', () => {
  it('LS13: 押すたびに先頭の取り直しが 1 本ずつ増え（最初の 1＋2＝3 本）、2 回目で先頭が最初と同じに戻っても帯は消えず 1 つのまま。一覧は 45 件', async () => {
    const { api } = seedPattern(45)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    expect(titles(ctx)).toHaveLength(20)
    expect(headCount(api, 'arranged')).toBe(1)
    api.setChildCount(24, 6) // 出ている先頭の 1 件だけ変える（並びは変わらない）
    await more(ctx)
    expect(headCount(api, 'arranged')).toBe(2)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    expect(titles(ctx)).toHaveLength(40)
    api.setChildCount(24, 5) // 最初と同じに戻す
    await more(ctx)
    expect(headCount(api, 'arranged'), '押すたびに、先頭の取り直しが 1 本ずつ').toBe(3)
    expect(bandButtons(ctx, 'arranged'), '先頭が最初と同じに戻っても、帯は消えない（1 つのまま）').toHaveLength(1)
    expect(titles(ctx)).toHaveLength(45)
    // 取り直しはどれも、目印なしの sort=arranged
    for (const c of api.calls.filter(isHeadOf('arranged'))) expect(c.query.before).toBeUndefined()
  })
})

describe('LS14: 並びの帯が出ている間に「新しい順」を押す（K1）', () => {
  it('LS14: 帯が消え、新しい順の先頭 20 件が出る。待たせておいた arranged の取り直し・続きの返事を届けても、帯は出ず一覧は 20 件のまま', async () => {
    // 続きの返事を待っている状態（帯もある）を作るので、「さらに読み込む」を 2 回押せる 45 件で行う（設計書の「id 25〜6」は 25 件の場合。ここは 45 件なので id 45〜26）
    const { api } = seedPattern(45)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    api.setChildCount(24, 6)
    await more(ctx)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    const gHead = api.hold(isHeadOf('arranged'))
    const gCont = api.hold(isContOf('arranged'))
    await more(ctx)
    expect(gHead.pending, '先頭の取り直しを待たせている').toBe(1)
    expect(gCont.pending, '続きを待たせている').toBe(1)
    await ctx.press(SORTS.created.chip)
    expect(headCount(api, 'created'), '新しい順の先頭を読んだ').toBeGreaterThan(0)
    expect(bandButtons(ctx, 'arranged'), '並びを変えたら帯は消える').toHaveLength(0)
    expect(titles(ctx)).toEqual(numbered(45, 26))
    gHead.releaseAll()
    gCont.releaseAll()
    await settle(8)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(0)
    expect(statusBoxes(ctx, BAND)).toHaveLength(0)
    expect(titles(ctx)).toEqual(numbered(45, 26))
    expect(ctx.path()).not.toContain('sort=')
  })
})

describe('LS15: 並びの帯と赤の帯が同時に出る', () => {
  async function both() {
    const { api } = seedPattern(45)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    api.setChildCount(24, 6)
    await more(ctx) // 1 回目：先頭が変わっている → 並びの帯
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    api.failHeadRefetch('network', { sort: 'arranged' })
    await more(ctx) // 2 回目：先頭の取り直しが通信切れ → 赤
    return { api, ctx }
  }
  it('LS15: 並びの帯（1 つ）と「並びを確かめられませんでした」（1 つ・role="alert"）の両方が出て、上から並びの帯 → 赤の順', async () => {
    const { api, ctx } = await both()
    expect(headCount(api, 'arranged'), '取り直しを 2 回送った（最初の読み込みと合わせて 3 本）').toBe(3)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    const red = alertBoxes(ctx, RED)
    expect(red, '赤の帯は role="alert" で 1 つ').toHaveLength(1)
    const band = bandButtons(ctx, 'arranged')[0]
    expect(band.compareDocumentPosition(red[0]) & Node.DOCUMENT_POSITION_FOLLOWING, '並びの帯のほうが上').toBeTruthy()
    expect(ctx.has('更新を確かめられませんでした'), '更新順の文言とは別').toBe(false)
  })
  it('LS15: 並びの帯を押すと、両方消え、先頭 20 件に戻る', async () => {
    const { ctx } = await both()
    await ctx.press(bandButtons(ctx, 'arranged')[0])
    await settle(6)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(0)
    expect(alertBoxes(ctx, RED)).toHaveLength(0)
    expect(titles(ctx)).toHaveLength(20)
    expect(titles(ctx).slice(0, 3)).toEqual([name(24), name(22), name(20)])
  })
})

describe('LS16: 並びの帯を押して、先頭の読み直しが失敗（通信切れ）', () => {
  it('LS16: 帯が消え、上に赤「読み込めませんでした」＋「もう一度読み込む」が 1 組。出ている一覧は 25 件のまま。印は出てきた上の「もう一度読み込む」。それを押して読めると 20 件・赤は消え、印はチップ', async () => {
    const { api, ctx } = await arrangedBand(25)
    expect(titles(ctx)).toHaveLength(25)
    const h = headCount(api, 'arranged')
    api.networkDown(isHeadOf('arranged'))
    focusAndClick(bandButtons(ctx, 'arranged')[0])
    await settle(6)
    expect(headCount(api, 'arranged'), '読み直しを送った').toBe(h + 1)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(0)
    expect(ctx.containing(LOAD_FAIL), '赤の「読み込めませんでした」は 1 つ').toHaveLength(1)
    expect(ctx.buttons(RETRY), '「もう一度読み込む」は 1 つ').toHaveLength(1)
    expect(titles(ctx), '出ている分は残す').toHaveLength(25)
    expect(active(), '印は出てきた上の「もう一度読み込む」').toBe(ctx.get(RETRY))
    focusAndClick(ctx.get(RETRY))
    await settle(6)
    expect(headCount(api, 'arranged')).toBe(h + 2)
    expect(titles(ctx)).toHaveLength(20)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(squash(active()?.textContent ?? ''), '読めたら印はチップ').toBe(squash(ARR.chip))
  })
})

describe('LS17: 並びの帯を押して読めた（印の行き先）', () => {
  it('LS17: 印はチップ「アレンジが多い順」', async () => {
    const { api, ctx } = await arrangedBand(25)
    const h = headCount(api, 'arranged')
    focusAndClick(bandButtons(ctx, 'arranged')[0])
    await settle(6)
    expect(headCount(api, 'arranged')).toBe(h + 1)
    expect(titles(ctx)).toHaveLength(20)
    expect(squash(active()?.textContent ?? '')).toBe(squash(ARR.chip))
  })
  it('LS17（「ない」の対）: 返事を待つ間に本文の別の場所をクリックしていたら、読めても印を奪わない（body のまま）', async () => {
    const { api, ctx } = await arrangedBand(25)
    const gate = api.hold(isHeadOf('arranged'))
    focusAndClick(bandButtons(ctx, 'arranged')[0])
    await settle(4)
    expect(gate.pending, '読み直しを待っている').toBe(1)
    clickAway()
    gate.release()
    await settle(8)
    expect(titles(ctx), '読み直しは済んだ（先頭 20 件）').toHaveLength(20)
    expect(active()).toBe(document.body)
  })
})

describe('LS18: 帯の作り（アレンジが多い順）', () => {
  it('LS18: 並びの帯は role="status" の入れ物の中のボタン 1 つ（帯の文字が全部ボタンの名前）。赤は role="alert" でボタンなし。どちらも 1 つずつ', async () => {
    const { api } = seedPattern(45)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    api.setChildCount(24, 6)
    await more(ctx)
    api.failHeadRefetch('network', { sort: 'arranged' })
    await more(ctx)
    const boxes = statusBoxes(ctx, BAND)
    expect(boxes, '並びの帯は role="status" の入れ物の中に 1 つ').toHaveLength(1)
    expect(boxes[0].tagName, '入れ物はボタンそのものではない').not.toBe('BUTTON')
    const buttons = boxes[0].querySelectorAll('button')
    expect(buttons, '入れ物の中のボタンは 1 つ').toHaveLength(1)
    expect(buttons[0].getAttribute('role'), 'ボタンに role="status" を付けない').not.toBe('status')
    expect(squash(buttons[0].textContent ?? '')).toBe(squash(BAND))
    expect(squash(boxes[0].textContent ?? ''), '帯の文字が全部ボタンの名前').toBe(squash(BAND))
    expect(ctx.buttons(BAND)).toHaveLength(1)
    const red = alertBoxes(ctx, RED)
    expect(red, '赤は role="alert" で 1 つ').toHaveLength(1)
    expect(red[0].tagName).not.toBe('BUTTON')
    expect(red[0].querySelector('button, a'), '赤にはボタンがない').toBeNull()
    expect(ctx.buttons(RED)).toHaveLength(0)
  })
})

// ================================================================ LS19〜LS21：合図（listVersion・listCheck）で先頭を読み直す
describe('LS19: 先頭だけ出しているときに listVersion（アレンジの投稿を送っている間に一覧へ移り、201 が届く）', () => {
  it('LS19: 出ている分を残したまま、sort=arranged・目印なしの先頭が 1 本読まれ、id 21 が子 1 件の位置（4 番目）に移って「アレンジ 1 件」が出る。帯は出ない。一覧は 20 件', async () => {
    const { api, me } = seedPattern(25)
    const { ctx, gate } = await inFlightArrangePost(api, me, 21, ARR.url)
    expectRead(api, 'arranged')
    expect(titles(ctx)).toHaveLength(20)
    const h = headCount(api, 'arranged')
    const gHead = api.hold(isHeadOf('arranged'))
    api.setChildCount(21, 1) // 投稿が済んだあとの、サーバーの数
    gate!.release()
    await settle(8)
    expect(gHead.pending, '先頭の読み直しが 1 本').toBe(1)
    expect(headCount(api, 'arranged')).toBe(h + 1)
    const last = api.calls.filter(isHeadOf('arranged')).pop()!
    expect(last.query.sort).toBe('arranged')
    expect(last.query.before, '目印なし').toBeUndefined()
    expect(titles(ctx), '読み直しの返事を待つ間、出ている分は残す').toHaveLength(20)
    expect(cardText(ctx, name(21)), '返事が来るまで、古い数のまま').not.toContain('アレンジ1件')
    gHead.release()
    await settle(8)
    expect(titles(ctx).slice(0, 5)).toEqual([name(24), name(22), name(20), name(21), name(99)])
    expect(cardText(ctx, name(21))).toContain('アレンジ1件')
    expect(titles(ctx)).toHaveLength(20)
    expect(hasBand(ctx, 'arranged')).toBe(false)
  })
})

describe('LS20: 読み進めた（25 件）ときに listVersion（id 1 の子の数を 0→4 にして、id 1 を親にしたアレンジの投稿が届く）', () => {
  async function readThrough() {
    const { api, me } = seedPattern(25)
    const { ctx, gate } = await inFlightArrangePost(api, me, 1, ARR.url)
    expectRead(api, 'arranged')
    await more(ctx)
    expect(titles(ctx)).toHaveLength(25)
    return { api, me, ctx, gate: gate! }
  }
  it('LS20: 先頭のそっと取り直しが 1 本。一覧は 25 件のまま・並びも位置も変わらず（id 1 は最後のまま、印も古いまま）、並びの帯が 1 つ出る', async () => {
    const { api, ctx, gate } = await readThrough()
    const before = titles(ctx)
    const h = headCount(api, 'arranged')
    api.setChildCount(1, 4)
    gate.release()
    await settle(8)
    expect(headCount(api, 'arranged'), 'そっと取り直し 1 本').toBe(h + 1)
    expect(titles(ctx), '並びも位置も変わらない').toEqual(before)
    expect(titles(ctx).at(-1)).toBe(name(1))
    expect(cardText(ctx, name(1)), '印も古いまま').not.toContain('アレンジ4件')
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
  })
  it.each([
    ['500', '500'],
    ['通信切れ', 'network'],
  ] as const)(
    'LS20（番号つき・取り直しの失敗：%s）: 赤は出ない（頼まれていない読み込みで赤を出さない）。帯は、番号のある合図なので、取り直しの結果を待たずに出る（K14a。設計書 LS20 ①）',
    async (_n, kind) => {
      const { api, ctx, gate } = await readThrough()
      const h = headCount(api, 'arranged')
      api.failHeadRefetch(kind, { sort: 'arranged' })
      gate.release()
      await settle(8)
      expect(headCount(api, 'arranged'), '取り直しを送った').toBe(h + 1)
      expect(alertBoxes(ctx, RED)).toHaveLength(0)
      expect(ctx.has(LOAD_FAIL)).toBe(false)
      expect(titles(ctx)).toHaveLength(25)
      expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    },
  )
  describe('LS20（番号なしの合図：親のないレシピの削除）', () => {
    async function noNumber() {
      const { api, me } = seedPattern(25)
      const { ctx, gate } = await inFlightDelete(api, me, 3, ARR.url)
      expectRead(api, 'arranged')
      await more(ctx)
      expect(titles(ctx)).toHaveLength(25)
      return { api, ctx, gate }
    }
    it('LS20（対）: 取り直しが成功し、先頭が変わっていれば帯が出る', async () => {
      const { api, ctx, gate } = await noNumber()
      const h = headCount(api, 'arranged')
      api.setChildCount(1, 4) // id 1 が先頭の 2 番目に上がる
      gate.release()
      await settle(8)
      expect(headCount(api, 'arranged')).toBe(h + 1)
      expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
      expect(titles(ctx), '消えた id 3 だけ外れる').toHaveLength(24)
    })
    it.each([
      ['500', '500'],
      ['通信切れ', 'network'],
      ['読めない返事（HTML）', 'html'],
    ] as const)('LS20: 取り直しの失敗（%s）では、帯も赤も出ない（先頭が変わっている仕込みでも）', async (_n, kind) => {
      const { api, ctx, gate } = await noNumber()
      const h = headCount(api, 'arranged')
      api.setChildCount(1, 4)
      api.failHeadRefetch(kind, { sort: 'arranged' })
      gate.release()
      await settle(8)
      expect(headCount(api, 'arranged'), '取り直しを送った').toBe(h + 1)
      expect(bandButtons(ctx, 'arranged')).toHaveLength(0)
      expect(alertBoxes(ctx, RED)).toHaveLength(0)
      expect(ctx.has(LOAD_FAIL)).toBe(false)
      expect(titles(ctx)).toHaveLength(24) // 削除された id 3 だけ外れる
    })
  })
})

describe('LS21: 時間切れ（30 秒）のあとの listCheck（偽の時計で 5 秒・15 秒進める）', () => {
  /** アレンジの投稿が 30 秒の時間切れ → 1 秒あとにサーバーだけが処理を済ませる、状態まで */
  async function timedOut(readThrough: boolean) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me } = seedPattern(25)
    const { ctx } = await inFlightArrangePost(api, me, 21, ARR.url, { timeout: true })
    expectRead(api, 'arranged')
    if (readThrough) {
      await more(ctx)
      expect(titles(ctx)).toHaveLength(25)
    }
    return { api, ctx }
  }
  it('LS21: 先頭だけ：時間切れの直後に 1 本・5 秒後に 1 本・15 秒後に 1 本（合わせて 3 本。それより後は増えない）。変わっていれば先頭を差しかえ、帯は出ない', async () => {
    const { api, ctx } = await timedOut(false)
    const h = headCount(api, 'arranged')
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(headCount(api, 'arranged'), '時間切れの直後の読み直し（listVersion）').toBe(h + 1)
    expect(api.recipes, 'サーバーはまだ処理していない').toHaveLength(25)
    api.setChildCount(21, 1) // サーバーの処理が済んだあとの数
    await vi.advanceTimersByTimeAsync(5_000) // 時間切れから 5 秒（サーバーは 1 秒あとに済んでいる）
    await settle(8)
    expect(headCount(api, 'arranged'), '5 秒後の listCheck').toBe(h + 2)
    expect(titles(ctx).slice(0, 5), '変わっていれば先頭を差しかえ').toEqual([name(24), name(22), name(20), name(21), name(99)])
    await vi.advanceTimersByTimeAsync(10_000) // 時間切れから 15 秒（1 回目の 10 秒後）
    await settle(8)
    expect(headCount(api, 'arranged'), '15 秒後の listCheck').toBe(h + 3)
    await vi.advanceTimersByTimeAsync(120_000)
    await settle(8)
    expect(headCount(api, 'arranged'), 'それより後は増えない').toBe(h + 3)
    expect(hasBand(ctx, 'arranged')).toBe(false)
    expect(titles(ctx)).toHaveLength(20)
  })
  it('LS21: 先頭だけ：5 秒後・15 秒後の取り直しが失敗しても、帯も赤も出さず、出ている一覧はそのまま', async () => {
    const { api, ctx } = await timedOut(false)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    const h = headCount(api, 'arranged')
    const before = titles(ctx)
    api.failHeadRefetch('network', { sort: 'arranged', times: 5 })
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(8)
    await vi.advanceTimersByTimeAsync(10_000)
    await settle(8)
    expect(headCount(api, 'arranged'), '5 秒後・15 秒後に送った').toBe(h + 2)
    expect(hasBand(ctx, 'arranged')).toBe(false)
    expect(alertBoxes(ctx, RED)).toHaveLength(0)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(titles(ctx)).toEqual(before)
  })
  it('LS21: 読み進めた：並びの帯が出る（番号 [21] つきの合図）。5 秒後・15 秒後の取り直しは合わせて 3 本、帯は 1 つのまま、一覧は 25 件', async () => {
    const { api, ctx } = await timedOut(true)
    const h = headCount(api, 'arranged')
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(headCount(api, 'arranged')).toBe(h + 1)
    expect(bandButtons(ctx, 'arranged'), '番号つきの合図で帯').toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(8)
    await vi.advanceTimersByTimeAsync(10_000)
    await settle(8)
    await vi.advanceTimersByTimeAsync(120_000)
    await settle(8)
    expect(headCount(api, 'arranged'), '合図のあと合わせて 3 本').toBe(h + 3)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    expect(titles(ctx)).toHaveLength(25)
  })
  it('LS21: 読み進めた：5 秒後・15 秒後の取り直しが失敗しても、赤は出ない', async () => {
    const { api, ctx } = await timedOut(true)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    const h = headCount(api, 'arranged')
    api.failHeadRefetch('500', { sort: 'arranged', times: 5 })
    await vi.advanceTimersByTimeAsync(15_000)
    await settle(8)
    expect(headCount(api, 'arranged'), '取り直しを送った').toBeGreaterThan(h)
    expect(alertBoxes(ctx, RED)).toHaveLength(0)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
  })
})

// ================================================================ LS22・LS23：読み直し中・読み込み中
describe('LS22: 読み直し中・読み込み中に合図が来る（K3。アレンジが多い順）', () => {
  it('LS22 ①: 並びの帯を押して読み直しを待っている間に listVersion → 読み直しがもう 1 本送られ、先に送った読み直しの返事を後から届けても使わない。読み直しのあと、帯は出ていない', async () => {
    const { api, me } = seedPattern(25)
    const { ctx, gate } = await inFlightArrangePost(api, me, 21, ARR.url)
    expectRead(api, 'arranged')
    api.setChildCount(1, 4)
    await more(ctx)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    const gA = api.hold(isHeadOf('arranged'))
    await ctx.press(bandButtons(ctx, 'arranged')[0])
    expect(gA.pending, '読み直しを待っている').toBe(1)
    const h = headCount(api, 'arranged')
    const gB = api.hold(isHeadOf('arranged'))
    gate!.release() // 投稿の 201 が届く → 合図
    await settle(8)
    expect(headCount(api, 'arranged'), '読み直しがもう 1 本').toBe(h + 1)
    expect(gB.pending).toBe(1)
    gB.release()
    await settle(8)
    // 先に送った読み直しの返事が、あとから届く（中身は古い写し：id 24 が子 77 件）
    gA.releaseMapped((b) => {
      b.items[0].childCount = 77
      return b
    })
    await settle(8)
    expect(ctx.has('アレンジ 77 件')).toBe(false)
    expect(cardText(ctx, name(24))).toContain('アレンジ5件')
    expect(bandButtons(ctx, 'arranged'), '古い先頭と比べた帯を残さない').toHaveLength(0)
    expect(titles(ctx)).toHaveLength(20)
    expect(titles(ctx)[1], '新しい読みの並び（id 1 が子 4 件で 2 番目）').toBe(name(1))
  })
  it('LS22 ②: 最初の読み込みを待っている間に listCheck → 読み込みが送り直される（5 秒進める直前の本数から、ちょうど +1）。一覧は送り直した返事の中身', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me } = seedPattern(25)
    // 一覧を開く直前に仕込む（mountAt のログインのあとの一覧の読み込みを巻き込まないため）。先頭の要求を、来た順に止める
    let g!: Gate
    const { ctx } = await inFlightArrangePost(api, me, 21, ARR.url, {
      timeout: true,
      beforeLeave: () => {
        // 中止されてよい：下で時計を 30 秒より先に進めるので、置きかわった古い読み込みは時間切れになる（その返事は使わないことを確かめる）
        g = api.hold(isHeadOf('arranged'), { times: 20, mayAbort: true })
      },
    })
    expect(headCount(api, 'arranged'), '一覧を開いた時点の先頭の要求').toBe(1)
    expect(g.pending, '最初の読み込みを待っている').toBe(1)
    expect(titles(ctx)).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(30_001) // 時間切れ → listVersion（K3：送り直す）
    await settle(8)
    expect(headCount(api, 'arranged'), 'listVersion の送り直し（K3）').toBe(2)
    // 数え方：listCheck を起こす直前（5 秒進める直前）の本数から、ちょうど 1 本増える（何本目を待たせたかでは数えない）
    const before = headCount(api, 'arranged')
    await vi.advanceTimersByTimeAsync(5_000) // 時間切れから 5 秒 → listCheck
    await settle(8)
    expect(headCount(api, 'arranged') - before, 'listCheck で読み込みがもう一度送り直される（ちょうど +1）').toBe(1)
    expect(g.pending).toBe(3)
    g.releaseLast() // いちばん新しい送り直しが先に届く
    await settle(8)
    expect(titles(ctx).slice(0, 5)).toEqual([name(24), name(22), name(20), name(99), name(25)])
    while (g.pending > 0)
      g.releaseMapped((b: any) => {
        b.items[0].childCount = 77 // 前の送り直しの古い返事
        return b
      })
    await settle(8)
    expect(cardText(ctx, name(24)), '前の返事は捨てる').toContain('アレンジ5件')
    expect(titles(ctx)).toHaveLength(20)
  })
})

describe('LS23: 読み直し中の「さらに読み込む」（K4。アレンジが多い順）', () => {
  it('LS23: 並びの帯を押して読み直しを待つ間、「さらに読み込む」は aria-disabled="true"・「読み込んでいます…」で、押しても続きの要求は 0 本。終わると先頭 20 件と、その返事の nextBefore で押せる形に戻る', async () => {
    // 読み直しのあとも押せる形に戻るので、続きが残る 45 件で行う（設計書の nextBefore「0-6」は 25 件の場合。ここは 45 件なので返事のものを使う）
    const { api } = seedPattern(45)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    api.setChildCount(24, 6)
    await more(ctx)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    expect(titles(ctx)).toHaveLength(40)
    const gHead = api.hold(isHeadOf('arranged'))
    await ctx.press(bandButtons(ctx, 'arranged')[0])
    expect(gHead.pending, '読み直しを待っている').toBe(1)
    const btn = moreButton(ctx)!
    expect(btn, '読み直し中も、押せない形のボタンが出ている').not.toBeNull()
    expect(isDisabled(btn)).toBe(true)
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(squash(btn.textContent ?? '')).toBe(squash('読み込んでいます…'))
    const c = contCalls(api, 'arranged').length
    await ctx.press(btn)
    expect(contCalls(api, 'arranged').length, '押しても続きの要求は 0 本').toBe(c)
    gHead.release()
    await settle(8)
    expect(titles(ctx)).toHaveLength(20)
    const again = ctx.get(MORE)
    expect(isDisabled(again), '読み直しが終わると押せる').toBe(false)
    const lastShown = api.recipes.find((r) => r.title === titles(ctx)[19])!
    await ctx.press(again)
    const cont = contCalls(api, 'arranged').pop()!
    expect(cont.query.before, 'その返事の nextBefore（0-29）で続きを読む').toBe(api.cursorFor('arranged', lastShown))
    expect(cont.query.before).toBe('0-29')
  })
})

// ================================================================ LS30：続きと取り直しは同時に送る
describe('LS30: 続きと取り直しは同時に送り、続きの返事で終える（アレンジが多い順）', () => {
  it('LS30: 待っている要求は 2 本（先頭 1・続き 1）。続きだけ届けると、取り直しを待ったままで続きの 5 件が出て、「さらに読み込む」が消え、印は id 5 のカードへ移る。そのあと取り直しが届いて変わっていれば並びの帯', async () => {
    const { api } = seedPattern(25)
    const ctx = await mountAt(ARR.url, { api })
    expectRead(api, 'arranged')
    const gH = api.hold(isHeadOf('arranged'))
    const gC = api.hold(isContOf('arranged'))
    focusAndClick(ctx.get(MORE))
    await settle(6)
    expect(gH.pending, '先頭の取り直し').toBe(1)
    expect(gC.pending, '続き').toBe(1)
    gC.release()
    await settle(8)
    expect(titles(ctx), '取り直しを待たずに、続きが出る').toHaveLength(25)
    expect(moreButton(ctx), '「さらに読み込む」が消える').toBeNull()
    expectFocusOnCard(ctx, name(5)) // 印は新しく出た最初のカード（id 5）
    expect(hasBand(ctx, 'arranged'), '取り直しはまだ届いていない').toBe(false)
    api.setChildCount(1, 4) // 取り直しが処理される時点で、先頭が変わっている
    gH.release()
    await settle(8)
    expect(bandButtons(ctx, 'arranged')).toHaveLength(1)
    expect(titles(ctx)).toHaveLength(25)
  })
})

// ================================================================ LS33〜LS40：3 つの並びに広げた場面
describe('LS33: 帯の作り（新しい順・更新順）', () => {
  it.each(NEW_AND_UPDATED)('LS33: %s：「更新があります。先頭から読み直す」は role="status" の入れ物の中のボタン 1 つ（帯の文字が全部ボタンの名前）', async (_n, s) => {
    const { api, me } = seedNew(25)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url) // 親のないレシピの削除（番号なしの合図）
    expectRead(api, s)
    await more(ctx) // 25 件読む
    expect(titles(ctx)).toHaveLength(25)
    api.editBehindTheScenes(25, { title: 'レシピ25（直した）' }) // 先頭のレシピ 25 の題名を変える
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '先頭を取り直した').toBe(h + 1)
    const band = SORTS[s].band
    const boxes = statusBoxes(ctx, band)
    expect(boxes, 'role="status" の入れ物に 1 つ').toHaveLength(1)
    expect(boxes[0].tagName).not.toBe('BUTTON')
    const buttons = boxes[0].querySelectorAll('button')
    expect(buttons).toHaveLength(1)
    expect(squash(buttons[0].textContent ?? '')).toBe(squash(band))
    expect(squash(boxes[0].textContent ?? ''), '帯の文字が全部ボタンの名前').toBe(squash(band))
    expect(ctx.buttons(band)).toHaveLength(1)
  })
  it('LS33: 更新順の赤「更新を確かめられませんでした」は role="alert"・ボタンなし。1 つだけ', async () => {
    const { api } = seedNew(25)
    const ctx = await mountAt(SORTS.updated.url, { api })
    expectRead(api, 'updated')
    api.failHeadRefetch('500', { sort: 'updated' })
    const h = headCount(api, 'updated')
    await more(ctx)
    expect(headCount(api, 'updated'), '先頭の取り直しを送った').toBe(h + 1)
    const red = alertBoxes(ctx, SORTS.updated.red)
    expect(red).toHaveLength(1)
    expect(red[0].tagName).not.toBe('BUTTON')
    expect(red[0].querySelector('button, a')).toBeNull()
    expect(ctx.buttons(SORTS.updated.red)).toHaveLength(0)
    expect(titles(ctx)).toHaveLength(25)
  })
  it('LS33: 新しい順で「さらに読み込む」を押しても、先頭の取り直しは 0 本（赤は出ない）。対：更新順は 1 本', async () => {
    const other = seedNew(25)
    const ctxU = await mountAt(SORTS.updated.url, { api: other.api })
    const hu = headCount(other.api, 'updated')
    await more(ctxU)
    expect(headCount(other.api, 'updated'), '対：更新順は取り直す').toBe(hu + 1)
    const { api } = seedNew(25)
    const ctx = await mountAt('/', { api })
    expectRead(api, 'created')
    const h = headCount(api, 'created')
    expect(h).toBe(1)
    await more(ctx)
    expect(contCalls(api, 'created'), '続きは読んだ').toHaveLength(1)
    expect(headCount(api, 'created'), '先頭の取り直しは 0 本').toBe(h)
    expect(ctx.has('更新を確かめられませんでした')).toBe(false)
    expect(titles(ctx)).toHaveLength(25)
  })
})

describe('LS34: 続きと取り直しは同時に送り、続きの返事で終える（更新順）', () => {
  it('LS34: 先頭と続きを待たせて「さらに読み込む」→ 待っている要求 2 本。続きだけ届けると、レシピ05〜01 が出て「さらに読み込む」が消え、印はレシピ05。そのあと取り直しを届けて変わっていれば帯', async () => {
    const { api } = seedNew(25)
    const ctx = await mountAt(SORTS.updated.url, { api })
    expectRead(api, 'updated')
    const gH = api.hold(isHeadOf('updated'))
    const gC = api.hold(isContOf('updated'))
    focusAndClick(ctx.get(MORE))
    await settle(6)
    expect(gH.pending, '先頭').toBe(1)
    expect(gC.pending, '続き').toBe(1)
    gC.release()
    await settle(8)
    expect(titles(ctx).slice(20)).toEqual(numbered(5, 1))
    expect(moreButton(ctx)).toBeNull()
    expectFocusOnCard(ctx, name(5)) // 印は新しく出た最初のカード
    expect(hasBand(ctx, 'updated'), '取り直しはまだ届いていない').toBe(false)
    api.editBehindTheScenes(2) // 取り直しが処理される時点で、先頭が変わっている
    gH.release()
    await settle(8)
    expect(bandButtons(ctx, 'updated')).toHaveLength(1)
  })
})

describe('LS35: 読み直し中の「さらに読み込む」（新しい順・更新順）', () => {
  it('LS35: 新しい順：先頭だけ出している一覧に削除の合図 → 先頭の読み直しを待たせる間、「さらに読み込む」は aria-disabled="true"・「読み込んでいます…」で、押しても続きの要求 0 本。読み直しが終わると押せる', async () => {
    const { api, me } = seedNew(25)
    const { ctx, gate } = await inFlightDelete(api, me, 3, '/')
    expectRead(api, 'created')
    expect(titles(ctx)).toHaveLength(20)
    const gHead = api.hold(isHeadOf('created'))
    gate.release()
    await settle(8)
    expect(gHead.pending, '先頭の読み直しを待っている').toBe(1)
    const btn = moreButton(ctx)!
    expect(btn).not.toBeNull()
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(squash(btn.textContent ?? '')).toBe(squash('読み込んでいます…'))
    await ctx.press(btn)
    expect(contCalls(api, 'created'), '押しても続きの要求は 0 本').toHaveLength(0)
    gHead.release()
    await settle(8)
    const again = ctx.get(MORE)
    expect(isDisabled(again)).toBe(false)
    await ctx.press(again)
    expect(contCalls(api, 'created'), '終わったあとは押せる').toHaveLength(1)
  })
  it('LS35: 更新順：帯を押して読み直しを待つ間、同じ', async () => {
    const { api } = seedNew(45) // 読み直しのあとも続きが残るよう 45 件（設計書は 25 件。25 件では続きが残らず、押せない形のボタン自体が出ない）
    const ctx = await mountAt(SORTS.updated.url, { api })
    expectRead(api, 'updated')
    api.editBehindTheScenes(2)
    await more(ctx)
    expect(bandButtons(ctx, 'updated')).toHaveLength(1)
    const gHead = api.hold(isHeadOf('updated'))
    await ctx.press(bandButtons(ctx, 'updated')[0])
    expect(gHead.pending).toBe(1)
    const btn = moreButton(ctx)!
    expect(btn).not.toBeNull()
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(squash(btn.textContent ?? '')).toBe(squash('読み込んでいます…'))
    const c = contCalls(api, 'updated').length
    await ctx.press(btn)
    expect(contCalls(api, 'updated').length).toBe(c)
    gHead.release()
    await settle(8)
    expect(isDisabled(ctx.get(MORE))).toBe(false)
  })
})

describe('LS36: 読み直し中・読み込み中に合図（K3。新しい順・更新順）', () => {
  it('LS36 ①（更新順）: 帯を押して読み直しを待つ間に削除の合図 → 読み直しがもう 1 本。先に送った読み直しの返事を後から届けても使わない。読み直しのあと帯は出ていない', async () => {
    const { api, me } = seedNew(25)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS.updated.url)
    expectRead(api, 'updated')
    api.editBehindTheScenes(2)
    await more(ctx)
    expect(bandButtons(ctx, 'updated')).toHaveLength(1)
    const gA = api.hold(isHeadOf('updated'))
    await ctx.press(bandButtons(ctx, 'updated')[0])
    expect(gA.pending, '読み直しを待っている').toBe(1)
    const h = headCount(api, 'updated')
    const gB = api.hold(isHeadOf('updated'))
    gate.release()
    await settle(8)
    expect(headCount(api, 'updated'), '読み直しがもう 1 本').toBe(h + 1)
    expect(gB.pending).toBe(1)
    gB.release()
    await settle(8)
    gA.releaseMapped((b) => {
      b.items[0].title = '古い写し'
      return b
    })
    await settle(8)
    expect(ctx.has('古い写し')).toBe(false)
    expect(hasBand(ctx, 'updated'), '古い先頭と比べた帯を残さない').toBe(false)
    expect(titles(ctx)).toHaveLength(20)
  })
  it('LS36 ②（新しい順）: 最初の読み込みを待っている間に listCheck（時間切れの投稿の 5 秒あと）→ 読み込みが送り直される（5 秒進める直前の本数から、ちょうど +1）', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { api, me } = seedNew(25)
    const ctx = await mountAt('/recipes/new', { api, user: me })
    await ctx.fill({ title: 'レシピ99', ingredients: [['鶏肉', '300g']], steps: ['煮る'] })
    api.hangUntilTimeout(isCreateCall, { processAfterMs: 1000 })
    await ctx.press('投稿する')
    // 一覧を開く直前に仕込む（ログインのあとの一覧の読み込みを巻き込まない）
    // 中止されてよい：下で時計を 30 秒より先に進めるので、置きかわった古い読み込みは時間切れになる（その返事は使わないことを確かめる）
    const g = api.hold(isHeadOf('created'), { times: 20, mayAbort: true })
    await goTo(ctx, '/')
    expect(headCount(api, 'created'), '一覧を開いた時点の先頭の要求').toBe(1)
    expect(g.pending, '最初の読み込みを待っている').toBe(1)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(8)
    expect(headCount(api, 'created'), 'listVersion の送り直し（K3）').toBe(2)
    const before = headCount(api, 'created') // 5 秒進める直前の本数
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(8)
    expect(headCount(api, 'created') - before, 'listCheck でちょうど +1').toBe(1)
    expect(g.pending).toBe(3)
    g.releaseLast()
    await settle(8)
    expect(titles(ctx)[0], '送り直した返事の中身（サーバーが済ませたレシピ 99）').toBe(name(99))
    while (g.pending > 0)
      g.releaseMapped((b: any) => {
        b.items[0].title = '古い写し'
        return b
      })
    await settle(8)
    expect(ctx.has('古い写し')).toBe(false)
    expect(titles(ctx)[0]).toBe(name(99))
  })
})

describe('LS37: 「読み進めたか」は続きを使ったかで決める（新しい順・更新順）', () => {
  it.each(NEW_AND_UPDATED)('LS37: %s：続きの items を先頭の 20 件と同じ id に差しかえる → 一覧は 20 件のまま。削除の合図 → 先頭の差しかえ（読み直し）はせず、そっと取り直し 1 本。次の「さらに読み込む」の目印は続きの返事の nextBefore', async (_n, s) => {
    const { api, me } = seedNew(45)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url)
    expectRead(api, s)
    const headIds = Array.from({ length: 20 }, (_, i) => 45 - i)
    let contNext: string | null = null
    api.intercept(
      isContOf(s),
      async (_req, next) => {
        const data: any = await (await next()).json()
        contNext = data.nextBefore
        data.items = headIds.map((id) => api.listItemOf(id)) // すでに出ている 20 件が、続きにもう一度出た
        return json(200, data)
      },
      { times: 1 },
    )
    await more(ctx)
    expect(contNext, '続きの返事の nextBefore がある').not.toBeNull()
    expect(titles(ctx), '件数が増えない').toEqual(numbered(45, 26))
    const h = headCount(api, s)
    const gH = api.hold(isHeadOf(s))
    gate.release()
    await settle(8)
    expect(gH.pending, 'そっと取り直し 1 本').toBe(1)
    expect(headCount(api, s)).toBe(h + 1)
    expect(isDisabled(moreButton(ctx)), '読み直し中ではない（「さらに読み込む」は押せる）').toBe(false)
    gH.release()
    await settle(8)
    expect(titles(ctx)).toEqual(numbered(45, 26))
    await ctx.press(MORE)
    const cont = contCalls(api, s).pop()!
    expect(cont.query.before, '続きの返事の nextBefore（先頭の返事の目印に戻らない）').toBe(contNext)
  })
})

describe('LS38: 印の行き先（また失敗。新しい順・更新順）', () => {
  it.each(NEW_AND_UPDATED)('LS38: %s：失敗の画面の「もう一度読み込む」→ また失敗 → 印は出し直した「もう一度読み込む」。読めたらチップ', async (_n, s) => {
    const { api } = seedNew(25)
    api.networkDown(isHeadOf(s)) // 最初の読み込み
    const ctx = await mountAt(SORTS[s].url, { api })
    expect(headCount(api, s)).toBe(1)
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    api.networkDown(isHeadOf(s)) // 押し直しも失敗
    focusAndClick(ctx.get(RETRY))
    await settle(6)
    expect(headCount(api, s), '押し直した').toBe(2)
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    expect(active(), '印は出し直した「もう一度読み込む」').toBe(ctx.get(RETRY))
    focusAndClick(ctx.get(RETRY))
    await settle(6)
    expect(titles(ctx)).toHaveLength(20)
    expect(squash(active()?.textContent ?? ''), '読めたらチップ').toBe(squash(SORTS[s].chip))
  })
  it('LS38: 更新順：帯を押した読み直しが失敗 → 印は上の「もう一度読み込む」。押して読めたらチップ', async () => {
    const { api } = seedNew(25)
    const ctx = await mountAt(SORTS.updated.url, { api })
    expectRead(api, 'updated')
    api.editBehindTheScenes(2)
    await more(ctx)
    expect(bandButtons(ctx, 'updated')).toHaveLength(1)
    api.networkDown(isHeadOf('updated'))
    focusAndClick(bandButtons(ctx, 'updated')[0])
    await settle(6)
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    expect(active(), '印は上の「もう一度読み込む」').toBe(ctx.get(RETRY))
    focusAndClick(ctx.get(RETRY))
    await settle(6)
    expect(ctx.has(LOAD_FAIL)).toBe(false)
    expect(squash(active()?.textContent ?? '')).toBe(squash(SORTS.updated.chip))
  })
})

describe('LS39: 印の行き先の失敗の場面（3 つの並び）', () => {
  it.each(ALL_SORTS)('LS39: %s：失敗の画面の「もう一度読み込む」が 2 回続けて失敗しても、毎回、出し直した「もう一度読み込む」に印がある。そのあと読めたらチップ', async (_n, s) => {
    const { api } = seedPattern(25)
    api.networkDown(isHeadOf(s), { times: 3 }) // 最初の読み込み・押し直し 2 回が失敗、3 回目の押し直しで読める
    const ctx = await mountAt(SORTS[s].url, { api })
    expect(headCount(api, s)).toBe(1)
    expect(ctx.has(LOAD_FAIL)).toBe(true)
    for (const n of [2, 3]) {
      focusAndClick(ctx.get(RETRY))
      await settle(6)
      expect(headCount(api, s), `${n} 回目の読み込み`).toBe(n)
      expect(ctx.has(LOAD_FAIL)).toBe(true)
      const btn = ctx.get(RETRY)
      expect(btn.isConnected).toBe(true)
      expect(active(), `${n} 回目の失敗のあと、印は出し直した「もう一度読み込む」`).toBe(btn)
    }
    focusAndClick(ctx.get(RETRY))
    await settle(6)
    expect(headCount(api, s)).toBe(4)
    expect(titles(ctx)).toHaveLength(20)
    expect(squash(active()?.textContent ?? '')).toBe(squash(SORTS[s].chip))
  })
})

describe('LS40: 比べる値に印の 2 つが入る（新しい順・更新順）', () => {
  async function readThrough(s: SortKey) {
    const { api, me } = seedNew(25)
    const { ctx, gate } = await inFlightDelete(api, me, 3, SORTS[s].url) // 親のないレシピの削除（番号なしの合図）
    expectRead(api, s)
    await more(ctx)
    expect(titles(ctx)).toHaveLength(25)
    return { api, ctx, gate }
  }
  it.each(NEW_AND_UPDATED)('LS40: %s：先頭のレシピ25 の childCount だけを 0→2 にして削除の合図で先頭を取り直すと「更新があります」が出る', async (_n, s) => {
    const { api, ctx, gate } = await readThrough(s)
    api.setChildCount(25, 2)
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '先頭を取り直した').toBe(h + 1)
    expect(bandButtons(ctx, s)).toHaveLength(1)
  })
  it.each(NEW_AND_UPDATED)('LS40（対）: %s：childCount を変えない仕込みでは帯が出ない（先頭を取り直したうえで）', async (_n, s) => {
    const { api, ctx, gate } = await readThrough(s)
    const h = headCount(api, s)
    gate.release()
    await settle(8)
    expect(headCount(api, s), '先頭を取り直した').toBe(h + 1)
    expect(hasBand(ctx, s)).toBe(false)
    expect(ctx.has('更新を確かめられませんでした')).toBe(false)
  })
})
