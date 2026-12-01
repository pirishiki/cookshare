// 道 × 画面の全マス（決まりの本体は docs/change-ledger.md の 3 節「変える道ごとの鍵」・4 節「映す画面ごとの鍵」）。
// 鍵の作り（changeKeys.ts）を見ずに、「その画面が映しているものが、その道で変わるか」を下の shows・changes に書き、
// 鍵が重なるかと全部の組み合わせで突き合わせる。重なるのに変わらない（余分な読み直し）も、変わるのに重ならない（古いまま）も落ちる。
import { describe, expect, it } from 'vitest'
import { ROADS, SCREENS, famFromDetail, roadKeys, screenKeys, type Fam, type RoadCtx, type ScreenCtx } from './changeKeys'

// 家族：1＝元・2＝1 の子・3＝2 の子（孫。元は 1）・9＝関係ないレシピ（自分が元）
const FAM: Record<number, Fam> = {
  1: { id: 1, parent: null, root: 1 },
  2: { id: 2, parent: 1, root: 1 },
  3: { id: 3, parent: 2, root: 1 },
  9: { id: 9, parent: null, root: 9 },
}
const RECIPES = [1, 2, 3, 9]
const ME = 50
const OTHER = 60
const USERS = [ME, OTHER]
const MINE_TABS = ['revenge', 'staples', 'wants', 'stories', 'favorites'] as const
type Tab = (typeof MINE_TABS)[number]
const childrenOf = (id: number) => RECIPES.filter((r) => FAM[r].parent === id)

// ---------------------------------------------------------------- 画面が映すもの（設計書の 4 節の「画面」の意味から）
// 「もの」の名前：content:{id}＝中身（題・材料・手順など）・deleted:{id}＝消えた・kids:{id}＝子の数・famcount:{root}・famtree:{root}＝家系図の枝・題・変更・
// cooks:{id}・tips:{id}・mystate:{id}・tab:{tab}・follow:{user}
type Thing = string
function shows(s: ScreenCtx): Thing[] {
  switch (s.screen) {
    case 'detail': {
      const f = s.recipe
      const t = [`content:${f.id}`, `deleted:${f.id}`, `kids:${f.id}`, `cooks:${f.id}`, `mystate:${f.id}`]
      if (f.parent !== null) t.push(`content:${f.parent}`, `deleted:${f.parent}`) // アレンジ元の題・削除済み
      if (f.parent === null) t.push(`famcount:${f.id}`) // 元のレシピだけ「家系図（N 件）」
      return t
    }
    case 'tips':
      return [`tips:${s.id}`]
    case 'diff':
      return [`content:${s.id}`, `deleted:${s.id}`, ...(s.parent !== null ? [`content:${s.parent}`, `deleted:${s.parent}`] : [])]
    case 'family':
      return [`famtree:${s.root}`]
    case 'mine':
      return [`tab:${s.tab}`]
    case 'user':
      return [`followcount:${s.id}`]
    case 'followList':
      return [`people:${s.id}`]
  }
}
// ---------------------------------------------------------------- 道が変えるもの（設計書の 3 節の「道」の意味から。一覧・写真は台帳の外の橋なので見ない）
function changes(r: RoadCtx): Thing[] {
  switch (r.road) {
    case 'editRecipe':
      // 題が変わるので、マイ記録・お気に入りの行の題も変わる
      return [`content:${r.recipe.id}`, `famtree:${r.recipe.root}`, ...MINE_TABS.map((t) => `tab:${t}`)]
    case 'postRecipe':
      if (r.parent === null) return r.revenge ? ['tab:revenge', 'tab:stories'] : []
      return [`kids:${r.parent.id}`, `famcount:${r.parent.root}`, `famtree:${r.parent.root}`, ...(r.revenge ? ['tab:revenge', 'tab:stories'] : [])]
    case 'deleteRecipe': {
      const f = r.recipe
      // タブはサーバーの一覧の作りから（2026-11-30、再レビュー 1 回目の M1）：作りたい・定番・お気に入りは JOIN recipes（backend/mine.go の 253 行）で
      // 行が消える。リベンジ待ち（mine.go の LEFT JOIN）・物語（backend/revenge.go の LEFT JOIN）は「削除されたレシピ」の表示に変わる＝5 つとも変わる
      const t = [`deleted:${f.id}`, `famcount:${f.root}`, `famtree:${f.root}`, ...MINE_TABS.map((x) => `tab:${x}`)]
      if (f.parent !== null) t.push(`kids:${f.parent}`)
      return t
    }
    case 'putPhoto':
    case 'deletePhoto':
      return [] // 写真は photoSignal（7 節）
    // 詳細で押す作りたい・♡・定番は、詳細の押した状態も変えるが、それは台帳の外（mineToggle.ts の inflights。docs/change-ledger.md の 7 節「押した状態」）
    case 'toggleWant':
      return ['tab:wants']
    case 'toggleFavorite':
      return ['tab:favorites']
    case 'toggleStaple':
      return ['tab:staples']
    case 'toggleFollow':
      // 相手の画面の数は台帳の外（mineToggle.ts のボタンの部品。docs/change-ledger.md の 7 節「押した状態」）。自分の画面の数と、両方の一覧は変わる
      return [`followcount:${r.me}`, `people:${r.target}`, `people:${r.me}`]
    case 'mineRemove':
    case 'mineRestore':
      return [`tab:${r.tab}`, ...(r.tab === 'revenge' ? [] : [`mystate:${r.id}`])]
    case 'postCook':
      return [`cooks:${r.id}`, 'tab:revenge', 'tab:stories']
    case 'putTip':
    case 'deleteTip':
    case 'toggleThanks':
      return [`tips:${r.id}`]
    case 'postComment':
    case 'deleteComment':
      return [] // コメントの欄は台帳の外（commentInflight.ts。LG6）。ここの画面はどれもコメントを映さない
  }
}

// ---------------------------------------------------------------- 全部の組み合わせ
function allRoads(): RoadCtx[] {
  const out: RoadCtx[] = []
  for (const id of RECIPES) {
    const recipe = FAM[id]
    out.push({ road: 'editRecipe', recipe }, { road: 'deleteRecipe', recipe })
    for (const revenge of [false, true]) out.push({ road: 'postRecipe', parent: recipe, revenge })
    for (const road of ['putPhoto', 'deletePhoto', 'toggleWant', 'toggleFavorite', 'toggleStaple', 'postCook', 'putTip', 'deleteTip', 'toggleThanks', 'postComment', 'deleteComment'] as const) out.push({ road, id })
    for (const tab of MINE_TABS) for (const road of ['mineRemove', 'mineRestore'] as const) out.push({ road, tab: tab as Tab, id })
  }
  for (const revenge of [false, true]) out.push({ road: 'postRecipe', parent: null, revenge })
  for (const target of USERS) if (target !== ME) out.push({ road: 'toggleFollow', target, me: ME })
  return out
}
function allScreens(): ScreenCtx[] {
  const out: ScreenCtx[] = []
  for (const id of RECIPES) {
    const f = FAM[id]
    out.push({ screen: 'detail', recipe: f }, { screen: 'tips', id })
    if (f.parent !== null) out.push({ screen: 'diff', id, parent: f.parent })
    if (f.parent === null) out.push({ screen: 'family', root: id })
  }
  for (const tab of MINE_TABS) out.push({ screen: 'mine', tab })
  for (const id of USERS) out.push({ screen: 'user', id }, { screen: 'followList', id })
  return out
}
const roads = allRoads()
const screens = allScreens()

describe('famFromDetail：詳細の返事から家族の位置を読む（壊れた値でも読める形にする）', () => {
  it.each([
    ['元のレシピ', { id: 5, arrange: { parentRecipeId: null, rootRecipeId: 5 } }, { id: 5, parent: null, root: 5 }],
    ['子', { id: 7, arrange: { parentRecipeId: 5, rootRecipeId: 5 } }, { id: 7, parent: 5, root: 5 }],
    ['孫', { id: 9, arrange: { parentRecipeId: 7, rootRecipeId: 5 } }, { id: 9, parent: 7, root: 5 }],
    ['arrange なし（第 1 段階の形）', { id: 5 }, { id: 5, parent: null, root: 5 }],
    ['元の番号が読めない子：親を元にする', { id: 7, arrange: { parentRecipeId: 5, rootRecipeId: 'x' } }, { id: 7, parent: 5, root: 5 }],
    ['親の番号が壊れている', { id: 7, arrange: { parentRecipeId: 0, rootRecipeId: 5 } }, { id: 7, parent: null, root: 5 }],
    ['arrange が配列・文字', { id: 7, arrange: 'x' }, { id: 7, parent: null, root: 7 }],
  ])('%s', (_n, raw, want) => expect(famFromDetail(raw)).toEqual(want))
  it.each([null, 'x', {}, { id: 0 }, { id: 1.5 }, { id: '5' }])('id が読めなければ null：%j', (raw) => expect(famFromDetail(raw)).toBeNull())
})

describe('道 × 画面の全マス（3 節・4 節）', () => {
  it('道と画面の名前は、全部この表で使う（足した名前が表から漏れない）', () => {
    expect(new Set(roads.map((r) => r.road))).toEqual(new Set(ROADS))
    expect(new Set(screens.map((s) => s.screen))).toEqual(new Set(SCREENS))
  })
  it('マスの数（ちょうど）', () => {
    // 道：レシピ 4 × (編集 1・削除 1・投稿 2・番号の道 11・タブの道 10)＝100、親のない投稿 2、フォロー 1 → 103
    // 画面：レシピ 4 × 2＝8、差分 2（子と孫）、家系図 2（元の 1 と 9）、タブ 5、人 2 × 2＝4 → 21
    // （編集・アレンジの下書きは読み手にしない＝LG7。届いたことは、ほかの人の記録だけで、このタブの道では変わらないので読み手にしない）
    expect({ roads: roads.length, screens: screens.length }).toEqual({ roads: 103, screens: 21 })
  })
  const cells = roads.flatMap((r) => screens.map((s) => [r, s] as const))
  it.each(cells.map(([r, s]) => [`${JSON.stringify(r)} → ${JSON.stringify(s)}`, r, s] as const))('%s', (_n, r, s) => {
    const want = changes(r).some((t) => shows(s).includes(t))
    const keys = roadKeys(r)
    const got = keys.some((k) => screenKeys(s).includes(k))
    expect(got, `道の鍵 ${keys.join(',')}・画面の鍵 ${screenKeys(s).join(',')}`).toBe(want)
  })
  it('付録の表の ✕ だったマスが、重なるようになった（代表）', () => {
    const hit = (r: RoadCtx, s: ScreenCtx) => roadKeys(r).some((k) => screenKeys(s).includes(k))
    expect(hit({ road: 'postCook', id: 2 }, { screen: 'detail', recipe: FAM[2] }), '作ってみた → 詳細').toBe(true)
    expect(hit({ road: 'putTip', id: 2 }, { screen: 'tips', id: 2 }), 'コツ → みんなのコツ').toBe(true)
    expect(hit({ road: 'editRecipe', recipe: FAM[1] }, { screen: 'detail', recipe: FAM[2] }), '親の編集 → 子の詳細').toBe(true)
    expect(hit({ road: 'postRecipe', parent: FAM[2], revenge: false }, { screen: 'detail', recipe: FAM[1] }), '孫のアレンジ → 元の詳細').toBe(true)
    expect(hit({ road: 'mineRemove', tab: 'wants', id: 2 }, { screen: 'detail', recipe: FAM[2] }), '外す → 詳細').toBe(true)
    expect(hit({ road: 'toggleFavorite', id: 2 }, { screen: 'mine', tab: 'favorites' }), '♡ → お気に入り').toBe(true)
    expect(hit({ road: 'deleteRecipe', recipe: FAM[2] }, { screen: 'family', root: 1 }), '削除 → 家系図').toBe(true)
    expect(hit({ road: 'toggleFollow', target: OTHER, me: ME }, { screen: 'followList', id: ME }), 'フォロー → 自分の一覧').toBe(true)
    // 余分に読み直さない（代表）
    expect(hit({ road: 'editRecipe', recipe: FAM[2] }, { screen: 'detail', recipe: FAM[1] }), '子の編集 → 元の詳細').toBe(false)
    expect(hit({ road: 'postCook', id: 2 }, { screen: 'detail', recipe: FAM[9] }), '別のレシピ').toBe(false)
  })
})
