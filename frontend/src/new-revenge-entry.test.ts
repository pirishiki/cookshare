// リベンジ版を作る入口（3-3 ②-2）のうち、全マスの表 C（new-revenge-matrix.test.ts）に置けなかった場面。
// 表 C にないマス（表の軸にない出来事）を、ここで 1 つずつ確かめる。理由は各 describe に書いた。
// 決まりの本体は docs/screen-design-stage3.md の 2.3 節「リベンジ版を作る入口」。実装（NewView.vue・NewEntry.vue・draft.ts）は見ていない。
import { describe, it, expect, vi } from 'vitest'
import { settle } from './testing/harness'
import { isCreateCall } from './testing/fakeApi'
import {
  ARR, REV, REVENGE_ID, REVENGE_ID_2, EDITED, world, urlFor, openAt, posts, bodies, hasMark, goTo, storedRaw, PENDING_KEY,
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
  async function assertReplay(w: Awaited<ReturnType<typeof pendingAt>>['w'], ctx: Awaited<ReturnType<typeof pendingAt>>['ctx'], first: Awaited<ReturnType<typeof pendingAt>>['first'], url: string) {
    await ctx.reload(url)
    await settle(6)
    expect(ctx.read().title, '入力が戻る').toBe(EDITED.title)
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
    await assertReplay(w, ctx, first, urlFor('parentOnly', w.parent.id))
    expect(first.body.revengeOf).toBe(REVENGE_ID)
    expect(hasMark(ctx)).toBe(true)
  })
  it('revenge なしで預けた → ?revenge=7 で開き直す：預かりの本文のまま（revengeOf は付かない）で、印も出ない', async () => {
    const { w, ctx, first } = await pendingAt('parentOnly')
    await assertReplay(w, ctx, first, urlFor('ok', w.parent.id))
    expect('revengeOf' in first.body).toBe(false)
    expect(hasMark(ctx)).toBe(false)
  })
  it('?revenge=7 で預けた → ?revenge=8 で開き直す：預かりの revengeOf（7）のまま戻る', async () => {
    const { w, ctx, first } = await pendingAt('ok')
    await assertReplay(w, ctx, first, `/recipes/new?parent=${w.parent.id}&revenge=${REVENGE_ID_2}`)
    expect(first.body.revengeOf).toBe(REVENGE_ID)
    expect(hasMark(ctx)).toBe(true)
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
