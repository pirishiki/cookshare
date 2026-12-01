// 変える道ごとの鍵と、映す画面ごとの鍵（決まりの本体は docs/change-ledger.md の 2〜4 節）。
// 画面のコードに鍵の文字列を書かず、ここの 2 つの関数だけが鍵を作る。全マスは src/change-ledger-matrix.test.ts
// （鍵の作りを見ずに書いた「映すもの・変えるもの」と、全部の組み合わせで突き合わせる）。

/** レシピの家族の中の位置。parent＝直接の親（ない・分からないなら null）、root＝元のレシピ（元自身は自分の番号。分からなければ自分の番号） */
export type Fam = { id: number; parent: number | null; root: number }
/** マイ記録・お気に入りのタブ */
export type LedgerTab = 'revenge' | 'staples' | 'wants' | 'stories' | 'favorites'
const ALL_TABS: readonly LedgerTab[] = ['revenge', 'staples', 'wants', 'stories', 'favorites']

export type RoadCtx =
  | { road: 'editRecipe'; recipe: Fam }
  | { road: 'postRecipe'; parent: Fam | null; revenge: boolean }
  | { road: 'deleteRecipe'; recipe: Fam }
  | { road: 'putPhoto' | 'deletePhoto'; id: number }
  | { road: 'toggleWant' | 'toggleFavorite' | 'toggleStaple'; id: number }
  | { road: 'toggleFollow'; target: number; me: number }
  | { road: 'mineRemove' | 'mineRestore'; tab: LedgerTab; id: number }
  | { road: 'postCook'; id: number }
  | { road: 'putTip' | 'deleteTip' | 'toggleThanks'; id: number }
  | { road: 'postComment' | 'deleteComment'; id: number }
export type RoadName = RoadCtx['road']
export const ROADS: readonly RoadName[] = [
  'editRecipe',
  'postRecipe',
  'deleteRecipe',
  'putPhoto',
  'deletePhoto',
  'toggleWant',
  'toggleFavorite',
  'toggleStaple',
  'toggleFollow',
  'mineRemove',
  'mineRestore',
  'postCook',
  'putTip',
  'deleteTip',
  'toggleThanks',
  'postComment',
  'deleteComment',
]

/**
 * 詳細の返事のレシピ（GET /api/recipes/{id} の recipe）から、家族の位置を読む（詳細・編集・アレンジの投稿で同じ）。
 * id が読めなければ null。arrange がない・壊れた値なら、親なし・元は自分（第 1 段階までの形）。元の番号が読めなければ、親（なければ自分）
 */
export function famFromDetail(recipe: unknown): Fam | null {
  if (!recipe || typeof recipe !== 'object') return null
  const r = recipe as { id?: unknown; arrange?: unknown }
  if (!isId(r.id)) return null
  const a = r.arrange && typeof r.arrange === 'object' ? (r.arrange as { parentRecipeId?: unknown; rootRecipeId?: unknown }) : null
  const parent = a && isId(a.parentRecipeId) ? a.parentRecipeId : null
  const root = a && isId(a.rootRecipeId) ? a.rootRecipeId : (parent ?? r.id)
  return { id: r.id, parent, root }
}
const isId = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1

// 編集の画面・アレンジの下書き（親の読み込み）は読み手にしない（docs/change-ledger.md の LG7：古い中身のまま送っても 409 で止まり、
// 食いちがいの画面で両方を見せる。読み込みが預かり・下書きの戻しと一体で、静かに読み直せないため）
export type ScreenCtx =
  | { screen: 'detail'; recipe: Fam }
  | { screen: 'tips'; id: number }
  | { screen: 'diff'; id: number; parent: number | null }
  | { screen: 'family'; root: number }
  | { screen: 'mine'; tab: LedgerTab }
  | { screen: 'user' | 'followList'; id: number }
export type ScreenName = ScreenCtx['screen']
// 届いたこと（ReceivedSection）は読み手にしない：ほかの人の good の記録だけを出す（api-design-stage3.md の 4 節）ので、このタブの道では変わらない
export const SCREENS: readonly ScreenName[] = ['detail', 'tips', 'diff', 'family', 'mine', 'user', 'followList']

/** 一覧への橋の鍵（changeLedger の write が notifyList・rereadListAfter・photoSignal に渡す。7 節） */
export const LIST_KEY = 'list'
export const LIST_KIDS_PREFIX = 'listkids:'
export const PHOTO_PREFIX = 'photo:'

const mineKey = (t: LedgerTab) => `mine:${t}`

/** 変える道の鍵（3 節の表） */
export function roadKeys(r: RoadCtx): string[] {
  switch (r.road) {
    case 'editRecipe':
      // 題が変わるので、家系図の題・変更の 1 行・マイ記録とお気に入りの行の題も古くなる
      return [`recipe:${r.recipe.id}`, `family:${r.recipe.root}`, ...ALL_TABS.map(mineKey), LIST_KEY]
    case 'postRecipe': {
      const k = [LIST_KEY]
      if (r.parent !== null) {
        const p = r.parent
        // 親の子の数・元の「家系図（N 件）」・家系図の枝
        k.push(`kidcount:${p.id}`, `famcount:${p.root}`, `family:${p.root}`, `${LIST_KIDS_PREFIX}${p.id}`)
      }
      if (r.revenge) k.push(mineKey('revenge'), mineKey('stories'))
      return k
    }
    case 'deleteRecipe': {
      const f = r.recipe
      // recipe:{id} は、そのレシピを映す画面と、子から見た「アレンジ元：削除されたレシピ」。
      // マイ記録・お気に入りは 5 つのタブ全部：作りたい・定番・お気に入りは行が消え、リベンジ待ち・物語は「削除されたレシピ」の表示に変わる
      // （サーバーの一覧が LEFT JOIN で消えたレシピを残すため。backend/mine.go・revenge.go。2026-11-30、再レビュー 1 回目の M1）
      const k = [`recipe:${f.id}`, `famcount:${f.root}`, `family:${f.root}`, ...ALL_TABS.map(mineKey), LIST_KEY]
      if (f.parent !== null) k.push(`kidcount:${f.parent}`, `${LIST_KIDS_PREFIX}${f.parent}`)
      return k
    }
    case 'putPhoto':
    case 'deletePhoto':
      return [`${PHOTO_PREFIX}${r.id}`, LIST_KEY]
    // 詳細で押す作りたい・♡・定番は、詳細の押した状態（mystate）の鍵を出さない：同じレシピの詳細の押した状態と ♡ の数は、
    // mineToggle.ts の送っている最中の記録（inflights・judgeToggleStart）がもう直す（A→B→A・送っている間に出た GET）。
    // 出すと詳細が余分に読み直し、404 のときは帯の代わりに「見つかりませんでした」になる（2026-11-30、既存のテストで分かった）
    case 'toggleWant':
      return [mineKey('wants')]
    case 'toggleFavorite':
      return [mineKey('favorites'), LIST_KEY] // 一覧のカードの ♡ の数
    case 'toggleStaple':
      return [mineKey('staples')]
    case 'toggleFollow':
      // 相手のユーザーの画面の数・押した状態は、mineToggle.ts のボタンの部品（inflights・countStep）が直すので、相手の user は出さない
      // （出すと数の読み直しが 1 本ふえる。2026-11-30、follow-count-matrix で分かった。作りたいの mystate と同じ）。自分の画面の「フォロー N 人」と、
      // 両方の人の一覧（people）は出す
      return [`user:${r.me}`, `people:${r.target}`, `people:${r.me}`]
    case 'mineRemove':
    case 'mineRestore': {
      const k = [mineKey(r.tab)]
      if (r.tab !== 'revenge') k.push(`mystate:${r.id}`) // リベンジ待ちは詳細の押した状態と関係がない
      if (r.tab === 'favorites') k.push(LIST_KEY)
      return k
    }
    case 'postCook':
      return [`cooks:${r.id}`, mineKey('revenge'), mineKey('stories')]
    case 'putTip':
    case 'deleteTip':
    case 'toggleThanks':
      return [`tips:${r.id}`]
    case 'postComment':
    case 'deleteComment':
      // コメントは commentInflight.ts のまま（戻った画面が送っている最中を引き継ぐ。LG6）。write は通すが鍵は出さない
      return []
  }
}

/** 映す画面の鍵（4 節の表） */
export function screenKeys(s: ScreenCtx): string[] {
  switch (s.screen) {
    case 'detail': {
      const f = s.recipe
      const k = [`recipe:${f.id}`, `kidcount:${f.id}`, `cooks:${f.id}`, `mystate:${f.id}`]
      if (f.parent !== null) k.push(`recipe:${f.parent}`) // アレンジ元の題・削除済み
      else k.push(`famcount:${f.id}`) // 元のレシピだけ「家系図（N 件）」「N 人がアレンジしました」
      return k
    }
    case 'tips':
      return [`tips:${s.id}`]
    case 'diff':
      return [`recipe:${s.id}`, ...(s.parent !== null ? [`recipe:${s.parent}`] : [])]
    case 'family':
      return [`family:${s.root}`]
    case 'mine':
      return [mineKey(s.tab)]
    case 'user':
      return [`user:${s.id}`]
    case 'followList':
      return [`people:${s.id}`]
  }
}
