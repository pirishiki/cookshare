// リベンジ版を作る入口（3-3 ②-2）のうち、全マスの表 C（new-revenge-matrix.test.ts）に置けなかった場面。
// 表 C にないマス（表の軸にない出来事）を、ここで 1 つずつ確かめる。理由は各 describe に書いた。
// 決まりの本体は docs/screen-design-stage3.md の 2.3 節「リベンジ版を作る入口」。実装（NewView.vue・NewEntry.vue・draft.ts）は見ていない。
import { describe, it, expect, vi } from 'vitest'
import { settle, squash } from './testing/harness'
import { isCreateCall, MSG } from './testing/fakeApi'
import { holdCreate } from './testing/revengeEntryFake'
import { readRevengeDropped } from './arrangeForm'
import {
  ARR, REV, SERVER, REVENGE_ID, REVENGE_ID_2, EDITED, world, urlFor, openAt, posts, bodies, hasMark, goTo, storedRaw, PENDING_KEY, DRAFT_KEY, noteCount, draftOtherCount, draftRestoredCount, bandOf,
} from './testing/revengeEntryScenes'

vi.setConfig({ testTimeout: 30000 })

const PARENT_FIELD_KEYS = ['parentRecipeId', 'parentVersion', 'parentCopy']

/** 入れ子の中のどこにあっても、その名前の欄を取りのぞく */
function dropDeep(v: unknown, names: string[]): unknown {
  if (Array.isArray(v)) return v.map((x) => dropDeep(x, names))
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) if (!names.includes(k)) o[k] = dropDeep(x, names)
    return o
  }
  return v
}

describe('NewView の「親の欄を外す一覧」に revengeOf を足し忘れると 400 になる（親が見つからず預かりを「ふつうの投稿」に移す道）', () => {
  // 表 C では「預かりから戻した」の親の読み込みを、預かりが親の欄をそろえて持つ場合で確かめた。
  // ここは、預かりの親の欄が壊れていて親を読み直し、親がもう無い場合。預かりを「ふつうの投稿」の預かりに移すとき、
  // 親の欄と一緒に revengeOf も外さないと、親なしの投稿に revengeOf だけが残り、サーバーが 400（fields.revengeOf）にする
  it('revenge つきの預かり（親の写しが壊れている）＋親が削除された：「新しいレシピを書く」から開いた投稿に、revengeOf も親の欄も付かない', async () => {
    const w = world()
    const url = urlFor('ok', w.parent.id)
    const ctx = await openAt(w, url, 'ok')
    await ctx.fill(EDITED)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(6)
    expect(storedRaw(ctx), '預かりに revengeOf が入っている（この確かめが空振りでない）').toContain(`"revengeOf":${REVENGE_ID}`)
    // 預かりの親の写しだけを壊す（親を読み直す道に入る）
    const raw = ctx.sessionStorage.getItem(PENDING_KEY)
    expect(raw).not.toBeNull()
    ctx.sessionStorage.setItem(PENDING_KEY, JSON.stringify(dropDeep(JSON.parse(raw!), ['parentCopy'])))
    w.api.removeBehindTheScenes(w.parent.id)
    await ctx.reload(url)
    expect(ctx.has(ARR.NOT_FOUND), '親が見つからない画面').toBe(true)
    await ctx.press(ARR.NEW_LINK)
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '預かりの入力が、ふつうの投稿に戻る').toBe(EDITED.title)
    expect(hasMark(ctx)).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    const last = bodies(w.api)[bodies(w.api).length - 1]
    expect('revengeOf' in last, '親を外したのに revengeOf だけが残ると、サーバーが 400 にする').toBe(false)
    for (const k of PARENT_FIELD_KEYS) expect(k in last, k).toBe(false)
    expect(w.api.recipes.filter((r) => r.authorId === w.me.id), '投稿できて 1 件').toHaveLength(1)
  })
})

describe('同じ親で revenge の番号だけが変わったら、画面を作り直す（表 C にないマス：クエリが開いたまま変わる）', () => {
  // NewEntry の作り直しの印が ?parent= の値だけだと、同じ親の別の記録（?revenge=8）へ移っても、前の画面（revengeOf=7）のまま残る
  it('?revenge=7 → ?revenge=8（同じ親）：入力を捨てて移ると、新しい画面は revengeOf=8 で送る。番号札も新しい', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    const firstKey = ctx.randomIds[0]
    await goTo(ctx, `/recipes/new?parent=${w.parent.id}&revenge=${REVENGE_ID_2}`)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(hasMark(ctx)).toBe(true)
    expect(ctx.read().title, '新しい画面は親の中身で開く').toBe(w.parent.title)
    await ctx.press('投稿する')
    await settle(6)
    expect(bodies(w.api)[0].revengeOf, '前の画面の 7 ではなく、いまの URL の 8').toBe(REVENGE_ID_2)
    expect(posts(w.api)[0].headers['idempotency-key'], '前の画面の番号札を持ちこさない').not.toBe(firstKey)
  })
  it('?revenge=7 → revenge なし（同じ親）：印が消え、revengeOf は送らない', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    await goTo(ctx, `/recipes/new?parent=${w.parent.id}`)
    expect(hasMark(ctx)).toBe(false)
    await ctx.press('投稿する')
    await settle(6)
    expect('revengeOf' in bodies(w.api)[0]).toBe(false)
  })
  it('revenge なし → ?revenge=7（同じ親）：印が出て、revengeOf を送る', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('parentOnly', w.parent.id), 'ok')
    await goTo(ctx, urlFor('ok', w.parent.id))
    expect(hasMark(ctx)).toBe(true)
    await ctx.press('投稿する')
    await settle(6)
    expect(bodies(w.api)[0].revengeOf).toBe(REVENGE_ID)
  })
})

describe('預かりを作ったときの開き方と、開き直したときの開き方がちがう（表 C にないマス）', () => {
  // 預かりは親の番号で「どの画面のものか」を決める。revenge のあるなし・番号がちがっても、同じ親なら戻る。
  // 戻すときは、預かりの本文をそのまま送り直す（同じ番号札に別の本文を送ると「中身がちがう」になる）ので、
  // revengeOf も預かりのとおりに戻り、画面の印（🔁）は「いま送る本文に revengeOf があるか」と必ず一致する
  async function pendingAt(firstQ: 'ok' | 'parentOnly') {
    const w = world()
    const ctx = await openAt(w, urlFor(firstQ, w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(6)
    const first = posts(w.api)[0]
    return { w, ctx, first }
  }
  /** notes：開き直した直後（送る前）の、画面の上の一言の数。noteIgnored＝「リベンジ版としては開いていません」・draftOther＝「…別の失敗の記録のリベンジ版として戻しました」 */
  async function assertReplay(
    w: Awaited<ReturnType<typeof pendingAt>>['w'],
    ctx: Awaited<ReturnType<typeof pendingAt>>['ctx'],
    first: Awaited<ReturnType<typeof pendingAt>>['first'],
    url: string,
    notes: { noteIgnored: number; draftOther: number; draftRestored?: number },
  ) {
    await ctx.reload(url)
    await settle(6)
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    expect(noteCount(ctx), '「リベンジ版としては開いていません」の数').toBe(notes.noteIgnored)
    expect(draftOtherCount(ctx), '「前に書いていた内容を、別の失敗の記録のリベンジ版として戻しました」の数').toBe(notes.draftOther)
    expect(draftRestoredCount(ctx), '「前に書いていた内容を、リベンジ版として戻しました」の数').toBe(notes.draftRestored ?? 0)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.headers['idempotency-key'], '同じ番号札').toBe(first.headers['idempotency-key'])
    expect(last.body, '同じ番号札には、預かりと同じ本文').toEqual(first.body)
    expect(hasMark(ctx), '印は、送る本文に revengeOf があるかと一致する').toBe('revengeOf' in last.body)
    expect(w.api.recipes.filter((r) => r.authorId === w.me.id), '1 件').toHaveLength(1)
  }
  it('revenge つきで預けた → revenge なし（?parent= だけ）で開き直す：revengeOf つきのまま戻り、印も出る', async () => {
    const { w, ctx, first } = await pendingAt('ok')
    // URL に revenge がない：押した記録がないので G4（無視の一言）は出さない。でも預かりの記録で戻るので、G9 の一言を 1 つ出す（再レビュー 1 回目の推奨 2・決め＝A）。
    // 比べる番号がないので「別の」とは言わず、「リベンジ版として戻しました」（再レビュー 2 回目の推奨 3・決め＝A）
    await assertReplay(w, ctx, first, urlFor('parentOnly', w.parent.id), { noteIgnored: 0, draftOther: 0, draftRestored: 1 })
    expect(first.body.revengeOf).toBe(REVENGE_ID)
    expect(hasMark(ctx)).toBe(true)
  })
  it('revenge なしで預けた → ?revenge=7 で開き直す：預かりの本文のまま（revengeOf は付かない）で、印も出ない', async () => {
    const { w, ctx, first } = await pendingAt('parentOnly')
    // 預かりがリベンジ版でなかった：URL の revenge は使えなかったので、無視の一言を 1 つ（G4）。番号のちがいは言わない（預かりに番号がない）
    await assertReplay(w, ctx, first, urlFor('ok', w.parent.id), { noteIgnored: 1, draftOther: 0 })
    expect('revengeOf' in first.body).toBe(false)
    expect(hasMark(ctx)).toBe(false)
  })
  it('?revenge=7 で預けた → ?revenge=8 で開き直す：預かりの revengeOf（7）のまま戻る', async () => {
    const { w, ctx, first } = await pendingAt('ok')
    // 押した記録（8）が預かりの記録（7）で黙って使われなくならない：預かりのまま戻し、画面の上に一言を 1 つ出す（G9）。事実でない「リベンジ版としては開いていません」は出さない
    await assertReplay(w, ctx, first, `/recipes/new?parent=${w.parent.id}&revenge=${REVENGE_ID_2}`, { noteIgnored: 0, draftOther: 1 })
    expect(first.body.revengeOf).toBe(REVENGE_ID)
    expect(hasMark(ctx)).toBe(true)
  })
})

describe('400 が fields.parentRecipeId と fields.revengeOf を一緒に返したとき（親の欄の帯を優先する）', () => {
  // 親の欄が断られているのに「アレンジ版として投稿する」（revengeOf だけを外して送る）を出すと、親の欄のまちがいが直らないまま送り直させてしまう。
  // 親の欄の帯（元のレシピの情報が正しくありません）を出し、revengeOf は付いたまま（印が残る）。
  it('親の情報の帯と「元を読み込み直す」が出て、revengeOf の赤の帯・「アレンジ版として投稿する」は出ない', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.replyCreate(400, 'invalid', MSG.invalid, { parentRecipeId: SERVER.badParent, revengeOf: SERVER.revOtherRecipe })
    await ctx.press('投稿する')
    await settle(4)
    expect(bandOf(ctx, 'alert', ARR.BAD_INFO), '親の欄の帯を優先する').toBeTruthy()
    expect(ctx.find(ARR.RELOAD_PARENT)).not.toBeNull()
    expect(ctx.has(REV.BAND), 'revengeOf の赤の帯は出さない').toBe(false)
    expect(ctx.find(REV.AS_ARRANGE), '「アレンジ版として投稿する」は出さない').toBeNull()
    expect(hasMark(ctx), 'revengeOf は付いたまま').toBe(true)
    expect(ctx.read().title, '入力は消えない').toBe(EDITED.title)
  })
})

describe('「アレンジ版として投稿する」を押したとき、印（フォーカス）が行き場を失わない（C3）', () => {
  // 押したボタンのある帯は、送る間に消える。印がページの先頭へ飛ばないよう、「送っています…」の送信ボタンへ移す
  it('送っている間、印は送信ボタンにある（帯のボタンに印があった場合）', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.replyCreate(400, 'invalid', MSG.invalid, { revengeOf: SERVER.revOtherRecipe })
    await ctx.press('投稿する')
    await settle(4)
    const gate = holdCreate(w.api)
    const btn = ctx.get(REV.AS_ARRANGE)
    btn.focus()
    expect(document.activeElement, '前提：押す前、印は帯のボタンにある').toBe(btn)
    await ctx.press(btn)
    await settle(4)
    expect(gate.pending, '2 回目の要求が止まっている').toBe(1)
    const submit = ctx.get('送っています…')
    expect(document.activeElement, '印はページの先頭へ飛ばず、送信ボタンにある').toBe(submit)
    gate.release()
    await settle(6)
  })
})

describe('青紫の印の見た目の決まり（色だけで区別しない）', () => {
  it('印は文字つき（「🔁 リベンジ版」）で、見出しの近く（フォームより前）に出る', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    const mark = ctx.containing(REV.MARK)[0]
    expect(mark, '印の要素').toBeTruthy()
    const form = ctx.container.querySelector('form')!
    expect(!!(mark.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING), '印がフォームより前にある').toBe(true)
  })
})

describe('自分でリベンジ版を外したあと、ログイン画面へ移って戻っても、事実でない無視の一言を出さない（再レビュー 1 回目の任意 2。表 C にないマス：URL に revenge が残ったまま戻る）', () => {
  // 外したのは利用者自身。URL にはまだ ?revenge= が残るので、預かりに「自分で外した」印がないと、「リベンジ版としては開いていません」（G4）が出てしまう
  it('「新しいレシピとして投稿する」を押したあと 401 → ログインして戻る：G4 は 0・入力は戻る・revengeOf は付かない', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: ARR.NOT_FOUND })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(ctx.get(REV.AS_NEW))
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(String(ctx.query().revenge), '戻った URL にはまだ revenge がある').toBe(String(REVENGE_ID))
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    expect(hasMark(ctx)).toBe(false)
    expect(noteCount(ctx), '自分で外したので、G4 の一言を出さない').toBe(0)
    expect(draftOtherCount(ctx)).toBe(0)
  })
  it('対：外していない（revenge なしで預けた）まま ?revenge=7 で戻ると、G4 は 1 つ出る', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('parentOnly', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(6)
    await ctx.reload(urlFor('ok', w.parent.id))
    await settle(6)
    expect(noteCount(ctx), '利用者は外していない。押した記録が使われなかったことを伝える').toBe(1)
  })
})

describe('自分で外した記録（7）と、戻った URL の記録（8）がちがうとき（任意 2 の対。外した印は番号つき）', () => {
  it('「新しいレシピとして投稿する」で記録 7 を外したあと 401 → ログイン画面で ?revenge=8 を開いて戻る：8 は使われないので G4 を 1 つ出す', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: ARR.NOT_FOUND })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(ctx.get(REV.AS_NEW))
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname()).toBe('/login')
    await ctx.router.push(`/recipes/new?parent=${w.parent.id}&revenge=${REVENGE_ID_2}`)
    await settle(4)
    await ctx.logIn(w.me)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    expect(hasMark(ctx)).toBe(false)
    expect(noteCount(ctx), '外したのは 7。押した 8 は使われなかったので、伝える').toBe(1)
  })
})

// ---------------------------------------------------------------- 再レビュー 2 回目の推奨 1・2（変異 B・D）・推奨 3
// 表 C-2（設計書 2.3 節「リベンジ版を作る入口」の表 C の下）：自分で外した記録の番号（revengeDropped）× 預かりの種類 × URL の番号。
// 決め＝A：revengeDropped は、ログイン画面を経由して戻る預かり（draft）のときだけ G4 を黙らせる。結果が分からない預かり（pending）は使わない（G4 を出す）。
type Route = 'draft' | 'pending'
type UrlKind = 'same' | 'other'
/** 表 C-2 の 4 マス：[預かりの種類, URL の番号, 期待する G4 の数] */
const TABLE_C2: readonly [Route, UrlKind, number][] = [
  ['draft', 'same', 0],
  ['draft', 'other', 1],
  ['pending', 'same', 1],
  ['pending', 'other', 1],
]
const URL_NUM: Record<UrlKind, number> = { same: REVENGE_ID, other: REVENGE_ID_2 }

/** 「新しいレシピとして投稿する」→ 401：ログイン画面にいる（預かりは draft）。revengeDropped=7 が入っている */
async function droppedByDraft(w: ReturnType<typeof world>) {
  const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
  await ctx.fill(EDITED)
  w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: ARR.NOT_FOUND })
  await ctx.press('投稿する')
  await settle(4)
  await ctx.press(ctx.get(REV.AS_NEW))
  w.api.revokeAllSessions()
  await ctx.press('投稿する')
  await settle(6)
  expect(ctx.pathname()).toBe('/login')
  expect(storedRaw(ctx), '前提：預かりに外した記録の番号が入っている（確かめが空振りでない）').toContain(`"revengeDropped":${REVENGE_ID}`)
  return ctx
}
/** 「アレンジ版として投稿する」→ 結果が分からない：預かりは pending。書かれた revengeDropped=7 を、戻すときは使わない */
async function droppedByPending(w: ReturnType<typeof world>) {
  const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
  await ctx.fill(EDITED)
  w.api.replyCreate(400, 'invalid', MSG.invalid, { revengeOf: SERVER.revOtherRecipe })
  await ctx.press('投稿する')
  await settle(4)
  w.api.networkDown(isCreateCall)
  await ctx.press(ctx.get(REV.AS_ARRANGE))
  await settle(6)
  expect(storedRaw(ctx), '前提：預かりに外した記録の番号が入っている（確かめが空振りでない）').toContain(`"revengeDropped":${REVENGE_ID}`)
  expect(storedRaw(ctx), '前提：revengeOf は外れている').not.toContain('"revengeOf"')
  return ctx
}

describe('表 C-2：自分で外した記録の番号 × 預かりの種類 × URL の番号（draft のときだけ G4 を黙らせる。pending は使わない）', () => {
  it.each(TABLE_C2.map(([route, url, n]) => [`${route}×番号が${url === 'same' ? '同じ' : 'ちがう'}`, route, url, n] as const))('%s', async (_name, route, url, expected) => {
    const w = world()
    const target = `/recipes/new?parent=${w.parent.id}&revenge=${URL_NUM[url]}`
    let ctx
    if (route === 'draft') {
      ctx = await droppedByDraft(w)
      await ctx.router.push(target)
      await settle(4)
      await ctx.logIn(w.me)
    } else {
      ctx = await droppedByPending(w)
      await ctx.reload(target) // 日をあけて、マイ記録の同じ記録から開き直した
    }
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    expect(hasMark(ctx), '自分で外したので、リベンジ版には戻らない').toBe(false)
    expect(noteCount(ctx), 'G4 の一言の数').toBe(expected)
    expect(draftOtherCount(ctx)).toBe(0)
    expect(draftRestoredCount(ctx)).toBe(0)
  })
  it('pending で外して開き直すと G4 が出ても、そのまま送ると預かりの本文（revengeOf なし）で送る（押した「リベンジ版」は使われないことを伝えただけ）', async () => {
    const w = world()
    const ctx = await droppedByPending(w)
    const first = posts(w.api)[posts(w.api).length - 1]
    await ctx.reload(urlFor('ok', w.parent.id))
    await settle(6)
    expect(noteCount(ctx)).toBe(1)
    await ctx.press('投稿する')
    await settle(6)
    const last = posts(w.api)[posts(w.api).length - 1]
    expect(last.headers['idempotency-key'], '同じ番号札').toBe(first.headers['idempotency-key'])
    expect(last.body, '同じ本文').toEqual(first.body)
    expect('revengeOf' in last.body).toBe(false)
  })
})

describe('G4 の文言は、どの場面でも事実になる言い方「リベンジ版としては開いていません」（再レビュー 3 回目の推奨 1。決め＝時間のしきい値は入れず、文言を直す）', () => {
  // 自分で外した直後に開き直した（pending×番号が同じ）のと、日をあけた新しい入口とは、画面からは区別できない。どちらでも事実になる言い方にする
  it('自分で外した直後に同じ URL（?revenge=7）で開き直す（pending×同じ番号）：G4 が新しい文言で 1 つ出る。古い文言（「開けませんでした」）は出ない', async () => {
    const w = world()
    const ctx = await droppedByPending(w)
    await ctx.reload(urlFor('ok', w.parent.id))
    await settle(6)
    expect(ctx.has('リベンジ版としては開いていません'), '新しい文言（設計書どおり）').toBe(true)
    expect(squash(ctx.text()).split(squash('リベンジ版としては開いていません')).length - 1, 'ちょうど 1 つ').toBe(1)
    expect(ctx.has('リベンジ版としては開けませんでした'), '古い文言（「開けませんでした」）は出ない').toBe(false)
    expect(noteCount(ctx)).toBe(1)
  })
  it('文言の定数は、設計書の文のとおり（1 字もちがえない）', () => {
    expect(REV.NOTE_IGNORED).toBe('リベンジ版としては開いていません')
  })
})

describe('穴 b：結果が分からない預かり（pending）にも revengeDropped は書かれる（決め。読まないだけ）', () => {
  // 書く所は arrangeForm.ts の screenFieldsOf の 1 か所。pending と draft で書く・書かないを分けない（分けると、読む側と書く側がずれる）。
  // 変異：pending を書くときだけ revengeDropped を落とす → 下のテストが落ちる（前提の toContain ではなく、決めとして縛る）
  it('「アレンジ版として投稿する」→ 結果が分からない：pending の置き場に revengeDropped=7 があり、revengeOf はない。draft の置き場は空', async () => {
    const w = world()
    const ctx = await droppedByPending(w)
    const pend = ctx.sessionStorage.getItem(PENDING_KEY)
    expect(pend, 'pending の置き場がある').not.toBeNull()
    expect(pend!, 'pending にも revengeDropped が書かれる').toContain(`"revengeDropped":${REVENGE_ID}`)
    expect(pend!, 'revengeOf は書かれない（外したため）').not.toContain('"revengeOf"')
    expect(ctx.sessionStorage.getItem(DRAFT_KEY), 'draft の置き場は使われていない').toBeNull()
  })
  it('「新しいレシピとして投稿する」→ 結果が分からない：detached の pending にも revengeDropped=7 が書かれる', async () => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: ARR.NOT_FOUND })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(ctx.get(REV.AS_NEW))
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(6)
    const pend = ctx.sessionStorage.getItem(PENDING_KEY)
    expect(pend, 'pending の置き場がある').not.toBeNull()
    expect(pend!).toContain(`"revengeDropped":${REVENGE_ID}`)
    expect(pend!).toContain('"detached":true')
  })
})

describe('穴 a：draft を戻す → 結果が分からない失敗で pending → 再読み込み → さらに 401（draft）の連鎖で、一言の数と revengeOf・revengeDropped の持ち回りを確かめる', () => {
  // 決め：revengeDropped を読むのは draft の復元だけ。pending は読まないので、pending を戻した画面は revengeDropped を持たない（null）。
  // よって、その画面からの 401（draft）には revengeDropped が書かれず、ログインから戻った画面でも G4 が出る（事実になる文言なので許す）
  it('連鎖の各段で、G4・G9 の一言の数と、預かりの revengeOf・revengeDropped が決めどおり', async () => {
    const w = world()
    const url = urlFor('ok', w.parent.id)
    // 段 1：自分で外して 401（draft に revengeDropped=7）→ ログインして戻る：G4 は出さない
    const ctx = await droppedByDraft(w)
    await ctx.logIn(w.me)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(noteCount(ctx), '段 1：自分で外したので G4 は 0').toBe(0)
    expect(draftOtherCount(ctx) + draftRestoredCount(ctx), '段 1：G9 は 0').toBe(0)
    expect(hasMark(ctx)).toBe(false)
    // 段 2：結果が分からない失敗 → pending。draft から戻した画面は revengeDropped=7 を持ち回って書く
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(6)
    const pend = ctx.sessionStorage.getItem(PENDING_KEY)
    expect(pend, '段 2：pending がある').not.toBeNull()
    expect(pend!, '段 2：revengeDropped=7 が持ち回られて pending に書かれる').toContain(`"revengeDropped":${REVENGE_ID}`)
    expect(pend!, '段 2：revengeOf は書かれない').not.toContain('"revengeOf"')
    // 段 3：再読み込み（同じ URL）：pending は revengeDropped を読まないので G4 が 1 つ出る。G9 は 0。revengeOf は戻らない
    await ctx.reload(url)
    await settle(6)
    expect(ctx.read().title, '段 3：入力が戻る').toBe(EDITED.title)
    expect(noteCount(ctx), '段 3：pending は revengeDropped を読まない → G4 が 1 つ').toBe(1)
    expect(draftOtherCount(ctx) + draftRestoredCount(ctx), '段 3：G9 は 0（預かりに revengeOf がない）').toBe(0)
    expect(hasMark(ctx), '段 3：revengeOf は戻らない').toBe(false)
    // 段 4：さらに 401（draft に変わる）：読まなかった revengeDropped は、draft には書かれない（持ち回られない）。revengeOf も書かれない
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname(), '段 4：ログイン画面').toBe('/login')
    const draft = ctx.sessionStorage.getItem(DRAFT_KEY)
    expect(draft, '段 4：draft がある').not.toBeNull()
    expect(draft!, '段 4：draft に revengeDropped は書かれない（pending で読まなかったため）').not.toContain('revengeDropped')
    expect(draft!, '段 4：draft に revengeOf は書かれない').not.toContain('"revengeOf"')
    expect(draft!, '段 4：入力は draft に残る（空振りでない）').toContain('カレー粉')
    // 段 5：ログインして戻る：G4 は 1 つ（事実になる文言）。G9 は 0。入力は戻り、revengeOf は付かない
    await ctx.logIn(w.me)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '段 5：入力が戻る').toBe(EDITED.title)
    expect(noteCount(ctx), '段 5：G4 が 1 つ').toBe(1)
    expect(draftOtherCount(ctx) + draftRestoredCount(ctx), '段 5：G9 は 0').toBe(0)
    expect(hasMark(ctx), '段 5：revengeOf は付かない').toBe(false)
  })
})

describe('穴 a の別の連鎖：「新しいレシピとして投稿する」（detached）の pending・draft を戻したあと 401。再読み込みの URL は同じ番号（7）か別の番号（8）', () => {
  // 決め：pending は revengeOf も revengeDropped も読まない（detached の pending は revengeOf を持たない）。よって戻した画面は revengeDropped を持たず、
  // そこからの 401（draft）に revengeDropped は書かれない。revengeOf は detached では書かれも読まれもしないので、G9（revengeOf があるときだけ）は URL の番号によらず出ない。出るのは G4 だけ
  /** 「新しいレシピとして投稿する」→ 結果が分からない：detached の pending（revengeDropped=7 つき） */
  async function detachedPending(w: ReturnType<typeof world>) {
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.replyCreate(404, 'not_found', MSG.notFound, { parentRecipeId: ARR.NOT_FOUND })
    await ctx.press('投稿する')
    await settle(4)
    await ctx.press(ctx.get(REV.AS_NEW))
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(6)
    const pend = ctx.sessionStorage.getItem(PENDING_KEY)
    expect(pend, '前提：detached の pending がある（確かめが空振りでない）').toContain('"detached":true')
    expect(pend!, '前提：pending に revengeDropped=7 が書かれている').toContain(`"revengeDropped":${REVENGE_ID}`)
    return ctx
  }
  it.each([
    ['pending 起点・再読み込みも同じ番号（7）', 'pending', REVENGE_ID],
    ['pending 起点・再読み込みは別の番号（8）', 'pending', REVENGE_ID_2],
    ['draft（detached）起点 → ログインして戻る → pending → 再読み込みは別の番号（8）', 'draft', REVENGE_ID_2],
  ] as const)('%s', async (_name, start, reloadNum) => {
    const w = world()
    const reloadUrl = `/recipes/new?parent=${w.parent.id}&revenge=${reloadNum}`
    let ctx
    if (start === 'pending') {
      ctx = await detachedPending(w)
    } else {
      ctx = await droppedByDraft(w)
      await ctx.logIn(w.me)
      await settle(6)
      w.api.networkDown(isCreateCall)
      await ctx.press('投稿する')
      await settle(6)
      expect(ctx.sessionStorage.getItem(PENDING_KEY), '前提：draft から戻した画面が書いた pending がある').toContain('"detached":true')
    }
    // 再読み込み：detached の pending は revengeOf も revengeDropped も読まない → G4 が 1 つ。G9 は 0（revengeOf がない）。ふつうの投稿として入力が戻る
    await ctx.reload(reloadUrl)
    await settle(6)
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    expect(noteCount(ctx), 'G4 が 1 つ（pending は revengeDropped を使わない）').toBe(1)
    expect(draftOtherCount(ctx) + draftRestoredCount(ctx), 'G9 は 0（detached に revengeOf はない。URL の番号が別でも出ない）').toBe(0)
    expect(hasMark(ctx), 'revengeOf は戻らない').toBe(false)
    // さらに 401（draft）：読まなかった revengeDropped は draft に書かれない（持ち回らない）。revengeOf も書かれない。detached は残る
    w.api.revokeAllSessions()
    await ctx.press('投稿する')
    await settle(6)
    expect(ctx.pathname(), 'ログイン画面').toBe('/login')
    const draft = ctx.sessionStorage.getItem(DRAFT_KEY)
    expect(draft, 'draft がある').not.toBeNull()
    expect(draft!, 'draft に revengeDropped は書かれない').not.toContain('revengeDropped')
    expect(draft!, 'draft に revengeOf は書かれない').not.toContain('"revengeOf"')
    expect(draft!, 'detached は残る（親なしの投稿として戻る）').toContain('"detached":true')
    expect(draft!, '入力は draft に残る（空振りでない）').toContain('カレー粉')
    // ログインして戻る：G4 が 1 つ。G9 は 0。入力は戻り、revengeOf は付かない
    await ctx.logIn(w.me)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
    expect(noteCount(ctx), 'ログイン後も G4 が 1 つ').toBe(1)
    expect(draftOtherCount(ctx) + draftRestoredCount(ctx), 'ログイン後も G9 は 0').toBe(0)
    expect(hasMark(ctx), 'revengeOf は付かない').toBe(false)
  })
})

describe('G9 の一言の文言：URL に revenge がない・読めない・別の番号の 3 通りで分かれる（再レビュー 2 回目の推奨 3）', () => {
  it.each([
    ['URL に revenge がない', (pid: number) => `/recipes/new?parent=${pid}`, { draftOther: 0, draftRestored: 1 }],
    ['URL の revenge が読めない（abc）', (pid: number) => `/recipes/new?parent=${pid}&revenge=abc`, { draftOther: 0, draftRestored: 1 }],
    ['URL の revenge が別の番号（8）', (pid: number) => `/recipes/new?parent=${pid}&revenge=${REVENGE_ID_2}`, { draftOther: 1, draftRestored: 0 }],
  ] as const)('%s', async (_name, urlOf, want) => {
    const w = world()
    const ctx = await openAt(w, urlFor('ok', w.parent.id), 'ok')
    await ctx.fill(EDITED)
    w.api.networkDown(isCreateCall)
    await ctx.press('投稿する')
    await settle(6)
    await ctx.reload(urlOf(w.parent.id))
    await settle(6)
    expect(draftOtherCount(ctx), '「別の失敗の記録の…」').toBe(want.draftOther)
    expect(draftRestoredCount(ctx), '「リベンジ版として戻しました」（「別の」なし）').toBe(want.draftRestored)
    expect(noteCount(ctx), 'G4 は出さない（預かりに revengeOf がある）').toBe(0)
    expect(hasMark(ctx)).toBe(true)
  })
  it('文言どうしは取りちがえない（「別の」あり・なしは、互いの部分文字列でない）', () => {
    expect(REV.NOTE_DRAFT_OTHER.includes(REV.NOTE_DRAFT_RESTORED)).toBe(false)
    expect(REV.NOTE_DRAFT_RESTORED.includes(REV.NOTE_DRAFT_OTHER)).toBe(false)
    expect(REV.NOTE_DRAFT_RESTORED).not.toContain('別の')
  })
})

describe('readRevengeDropped の読み方（変異 D：形のちがい・古い版の預かり）', () => {
  it.each([
    ['正の整数', 7, 7],
    ['最大の安全な整数', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
    ['0', 0, null],
    ['負', -3, null],
    ['小数', 1.5, null],
    ['文字の数', '7', null],
    ['文字', 'abc', null],
    ['null', null, null],
    ['真偽', true, null],
    ['配列', [7], null],
    ['安全でない大きな数', 1e21, null],
    ['NaN', NaN, null],
  ] as const)('%s → %s', (_n, v, want) => {
    expect(readRevengeDropped({ revengeDropped: v })).toBe(want)
  })
  it('欄がない（古い版の預かり）・オブジェクトでない・null は null（壊れない）', () => {
    expect(readRevengeDropped({ revengeOf: 7 })).toBeNull()
    expect(readRevengeDropped({})).toBeNull()
    expect(readRevengeDropped(null)).toBeNull()
    expect(readRevengeDropped(undefined)).toBeNull()
    expect(readRevengeDropped('7')).toBeNull()
    expect(readRevengeDropped(7)).toBeNull()
  })
})

/** 保存された預かりの revengeDropped を、入れ子のどこにあっても書きかえる（value が undefined なら欄ごと消す＝古い版の預かり） */
function setDropped(v: unknown, value: unknown): unknown {
  if (Array.isArray(v)) return v.map((x) => setDropped(x, value))
  if (v && typeof v === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) {
      if (k === 'revengeDropped') {
        if (value !== undefined) o[k] = value
      } else o[k] = setDropped(x, value)
    }
    return o
  }
  return v
}

describe('壊れた・古い版の revengeDropped を持つ預かり（draft）が戻っても、画面は壊れず、G4 を出す側に倒れる', () => {
  it.each([
    ['欄がない（古い版の預かり）', undefined],
    ['文字', 'abc'],
    ['0', 0],
    ['負', -7],
    ['小数', 7.5],
    ['文字の 7', '7'],
    ['null', null],
  ] as const)('%s：入力は戻り、自分で外したとは見なさず G4 を 1 つ出す', async (_n, value) => {
    const w = world()
    const ctx = await droppedByDraft(w)
    const raw = ctx.sessionStorage.getItem(DRAFT_KEY)
    expect(raw).not.toBeNull()
    ctx.sessionStorage.setItem(DRAFT_KEY, JSON.stringify(setDropped(JSON.parse(raw!), value)))
    await ctx.logIn(w.me)
    await settle(6)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '壊れずに入力が戻る').toBe(EDITED.title)
    expect(hasMark(ctx)).toBe(false)
    expect(noteCount(ctx), '外した記録の番号が読めないので、G4 を出す側（黙らせない）').toBe(1)
  })
  it('対：正しい番号（7）のままなら、G4 は 0（上の 7 つが「読めないから出た」ことの確かめ）', async () => {
    const w = world()
    const ctx = await droppedByDraft(w)
    await ctx.logIn(w.me)
    await settle(6)
    expect(noteCount(ctx)).toBe(0)
  })
})

describe('revengeDropped は親の欄と同じ組として扱われる（変異 B）：親を外す一覧から漏れると、ふつうの投稿の預かりに残る', () => {
  it('親が見つからず「新しいレシピを書く」へ移す：ふつうの投稿の預かりに revengeDropped が残らない（対：移す前の預かりには入っている）', async () => {
    const w = world()
    const url = urlFor('ok', w.parent.id)
    const ctx = await droppedByPending(w)
    // 預かりの親の写しだけを壊す（親を読み直す道に入る）。親はもう無い
    const raw = ctx.sessionStorage.getItem(PENDING_KEY)
    expect(raw).not.toBeNull()
    expect(raw!, '対：移す前の預かりには revengeDropped がある').toContain('"revengeDropped"')
    ctx.sessionStorage.setItem(PENDING_KEY, JSON.stringify(dropDeep(JSON.parse(raw!), ['parentCopy'])))
    w.api.removeBehindTheScenes(w.parent.id)
    await ctx.reload(url)
    expect(ctx.has(ARR.NOT_FOUND), '親が見つからない画面').toBe(true)
    await ctx.press(ARR.NEW_LINK)
    await settle(4)
    expect(ctx.pathname()).toBe('/recipes/new')
    expect(ctx.read().title, '預かりの入力が、ふつうの投稿に戻る').toBe(EDITED.title)
    expect(storedRaw(ctx), 'ふつうの投稿の預かりに、親の欄と一緒に revengeDropped も残らない').not.toContain('revengeDropped')
    expect(storedRaw(ctx), '入力は預かりに残っている（空振りでない）').toContain('カレー粉')
  })
})
